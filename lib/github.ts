import { retryAt } from './vendor/fastproxy.js'
import { batchStars } from './graphql.ts'
import { analyze, parseLogin, selectPeople, MAX_CONNECTIONS } from './graph.ts'
import type { Person, Profile, Repository, Sample } from './graph.ts'

export class Problem extends Error {
  status: number
  retryAt?: number
  constructor(status: number, text: string, retryAt?: number) {
    super(text)
    this.status = status
    this.retryAt = retryAt
  }
}
const incomplete = () => new Problem(502, 'GitHub returned incomplete data. Try again shortly.')
const rateLimit = (retryAt?: number) =>
  new Problem(429, 'GitHub’s request limit was reached. Try later or open the example network.', retryAt)
type Row = Record<string, unknown>
function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw incomplete()
  return value as Row
}
function rows(value: unknown) {
  if (!Array.isArray(value)) throw incomplete()
  return value.map(record)
}
function count(n: unknown) {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw incomplete()
  return n
}
function person(value: Row): Person {
  const login = value.login
  if (typeof login !== 'string' || !parseLogin(login) || login !== login.trim() || login.startsWith('@'))
    throw incomplete()
  return { login, id: count(value.id) }
}
function accounts(value: unknown): Person[] {
  if (!Array.isArray(value)) throw incomplete()
  const valid: Person[] = []
  for (const entry of value) {
    try {
      const row = record(entry)
      const p = person(row)
      if (row.type === 'Organization') p.organization = true
      valid.push(p)
    } catch {
      /* Ignore unsupported or deleted accounts. */
    }
  }
  if (value.length && !valid.length) throw incomplete()
  return valid
}
function repos(items: unknown): Repository[] {
  const result: Repository[] = []
  for (const item of rows(items)) {
    const name = item.full_name
    if ((item.visibility ?? 'PUBLIC').toString().toUpperCase() !== 'PUBLIC' || item.private !== false)
      continue
    if (
      typeof name !== 'string' ||
      !/^[-a-z0-9]+\/[\w.-]+$/i.test(name) ||
      ['.', '..'].includes(name.split('/')[1])
    )
      continue
    const language = item.language
    result.push({ name, language: typeof language === 'string' ? language : null })
  }
  return result
}
async function parallel<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  const queue = items.values()
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (const item of queue) await work(item)
    }),
  )
}

export async function collect(
  login: string,
  token?: string,
  request: typeof fetch = fetch,
  timeout = 240000,
  cooldown: { anonymous?: number; authenticated?: number; graphql?: number } = {},
) {
  if (!parseLogin(login) || login !== parseLogin(login))
    throw new Problem(400, 'Enter a valid GitHub username.')
  const signal = AbortSignal.timeout(timeout)
  let stopped = false
  let limitedUntil: number | undefined
  let enriching = false
  let remainingQuota: number | undefined
  const reserve = 10
  let owner = ''
  async function read(path: string) {
    if (signal.aborted) throw new Problem(504, 'GitHub took too long. Please try again.')
    if (stopped || (enriching && (remainingQuota ?? Infinity) <= reserve)) throw rateLimit()
    // A profile can be hidden to the public but visible through its own token.
    // Never authenticate a request for the token owner's profile or lists.
    const sendToken = token && (!owner || path.split('/')[1]?.toLowerCase() !== owner)
    const bucket = sendToken ? 'authenticated' : 'anonymous'
    const limit = (until: number) => {
      cooldown[bucket] = Math.max(cooldown[bucket] ?? 0, until)
      limitedUntil = Math.max(limitedUntil ?? 0, cooldown[bucket])
      if (sendToken || !token) stopped = true
      return rateLimit(cooldown[bucket])
    }
    const until = cooldown[bucket]
    if (until && until > Date.now()) throw limit(until)
    let response: Response
    try {
      response = await request('https://api.github.com/' + path, {
        redirect: 'error',
        signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'GitGram-Network',
          ...(sendToken ? { Authorization: 'Bearer ' + token } : {}),
        },
      })
      const retry = retryAt(response)
      // Only a 403 without quota headers needs its body for classification.
      if (!response.ok && (response.status !== 403 || retry !== null))
        await response.body?.cancel().catch(() => {})
      if (retry !== null) throw limit(retry)
      if (response.status === 403) {
        const reason = await response.json().catch(() => null)
        if (typeof reason?.message === 'string' && /rate limit/i.test(reason.message))
          throw limit(Date.now() + 60000)
        throw new Problem(403, 'GitHub restricted access to this resource.')
      }
      if (response.status === 401) throw new Problem(503, 'GitGram’s GitHub credentials need attention.')
      if (response.status === 404)
        throw new Problem(404, 'No public GitHub user found with that username.')
      if (!response.ok) throw incomplete()
      const remaining = response.headers.get('x-ratelimit-remaining')
      if (remaining !== null && Number.isFinite(Number(remaining)) && (sendToken || !token))
        remainingQuota = Math.min(remainingQuota ?? Infinity, Number(remaining))
      const link = response.headers.get('link')
      return {
        value: (await response.json()) as unknown,
        more: link === null ? undefined : link.includes('rel="next"'),
      }
    } catch (e) {
      if (e instanceof Problem) throw e
      if (signal.aborted) throw new Problem(504, 'GitHub took too long. Please try again.')
      throw new Problem(502, 'Could not reach GitHub. Please try again.')
    }
  }
  if (token) {
    const viewer = record((await read('user')).value)
    owner = person(viewer).login.toLowerCase()
  }
  const outgoing = new Map<string, string[]>(),
    stars = new Map<string, Repository[]>()
  const fullName = (p: Row) =>
    typeof p.name === 'string' && p.name.trim() ? p.name.trim() : person(p).login
  const rest = (user: string, part: string) => read('users/' + encodeURIComponent(user) + '/' + part)
  const user = record((await read('users/' + encodeURIComponent(login))).value)
  if (user.type !== 'User')
    throw new Problem(
      422,
      'Enter a personal GitHub username. Organization accounts have no follow graph.',
    )
  const profile: Profile = {
    ...person(user),
    name: fullName(user),
    followers: count(user.followers),
    following: count(user.following),
    repos: count(user.public_repos),
  }
  // Finish both direct lists before spending requests on optional details.
  // Use the Link header only as a continuation flag. Never follow upstream URLs.
  let directIncomplete = false
  let limited = false
  async function direct(kind: 'followers' | 'following') {
    const found = new Map<string, Person>()
    for (let page = 1; ; page++) {
      try {
        const { value, more } = await rest(login, kind + '?per_page=100&page=' + page)
        const items = accounts(value)
        const before = found.size
        for (const p of items) {
          const key = p.login.toLowerCase()
          if (key !== login) found.set(key, p)
        }
        const next = more ?? (Array.isArray(value) && value.length === 100 && found.size < profile[kind])
        if (found.size >= MAX_CONNECTIONS) {
          if (next || found.size > MAX_CONNECTIONS || profile[kind] > MAX_CONNECTIONS) limited = true
          break
        }
        if (!next || found.size === before) {
          if (found.size < profile[kind] || next) directIncomplete = true
          break
        }
      } catch (error) {
        if (page === 1) throw error
        directIncomplete = true
        break
      }
    }
    return [...found.values()]
  }
  const [followers, following] = await Promise.all([direct('followers'), direct('following')])
  const candidates = selectPeople(profile.login, followers, following, MAX_CONNECTIONS + 1)
  if (candidates.length > MAX_CONNECTIONS) limited = true
  const people = candidates.slice(0, MAX_CONNECTIONS)
  enriching = true
  const truncated = new Set<string>()
  const interrupted = new Set<string>()
  const nextPages = new Map<string, number>()
  async function followPage(name: string, page: number) {
    const { value, more } = await rest(name, 'following?per_page=100&page=' + page)
    const entries = accounts(value).map((p) => p.login)
    outgoing.set(name, [...(outgoing.get(name) ?? []), ...entries])
    if (more && page * 100 < MAX_CONNECTIONS) nextPages.set(name, page + 1)
    else if (more) truncated.add(name)
  }
  async function projects(name: string) {
    stars.set(name, repos((await rest(name, 'starred?per_page=50')).value))
  }
  type Job = () => Promise<void>
  const small = people.length <= 30
  // REST was faster with ample quota. At most five follow pages and one star
  // page per neighbor may be needed. Save REST calls if that budget is tight.
  const useBatches =
    small && (remainingQuota === undefined || remainingQuota <= reserve + 1 + 6 * people.length)
  const run = async (tasks: Job[]) =>
    parallel(tasks, token && small ? 8 : 6, async (task) => {
      if (!stopped && (remainingQuota ?? Infinity) > reserve && !signal.aborted)
        await task().catch(() => undefined)
    })
  // Finish cheap first pages across the network before expanding very active accounts.
  const jobs: Job[] = []
  // GraphQL User.following omits organizations present in the REST lists.
  // Only batch stars, keeping all relationship data on the same API.
  const grouped: Person[] = []
  for (const p of [profile, ...people]) {
    if (token && useBatches && p.login.toLowerCase() !== owner && !p.organization) grouped.push(p)
    else jobs.push(() => projects(p.login))
  }
  const batches: Job[] = []
  for (let i = 0; i < grouped.length; i += 2) {
    const group = grouped.slice(i, i + 2)
    batches.push(async () => {
      if ((cooldown.graphql ?? 0) > Date.now()) return
      await batchStars(
        group,
        token!,
        request,
        signal,
        (login, items) => stars.set(login, repos(items)),
        (until, primary) => {
          cooldown.graphql = Math.max(cooldown.graphql ?? 0, until)
          // A secondary limit can apply across both APIs.
          if (!primary) {
            cooldown.authenticated = Math.max(cooldown.authenticated ?? 0, until)
            limitedUntil = Math.max(limitedUntil ?? 0, until)
            stopped = true
          }
        },
      )
    })
  }
  // Start the slower GraphQL batches early, leaving workers for REST follow lists.
  const merged: Job[] = batches.splice(0, 4)
  jobs.push(...batches)
  for (let i = 0; i < Math.max(jobs.length, people.length); i++) {
    if (i < jobs.length) merged.push(jobs[i])
    if (i < people.length) merged.push(() => followPage(people[i].login, 1))
  }
  await run(merged)
  const retries: Job[] = []
  for (const { login: name } of grouped) {
    if (!stars.has(name)) retries.push(() => projects(name))
  }
  await run(retries)
  while (nextPages.size) {
    const jobs = [...nextPages].map(([name, page]) => {
      interrupted.add(name)
      return async () => {
        await followPage(name, page)
        interrupted.delete(name)
      }
    })
    nextPages.clear()
    await run(jobs)
  }
  // Stable ordering regardless of the order in which requests finished.
  const ordered = <T>(m: Map<string, T>) =>
    new Map([profile, ...people].filter((p) => m.has(p.login)).map((p) => [p.login, m.get(p.login)!]))
  const input: Sample = {
    profile,
    followers,
    following,
    people,
    outgoing: ordered(outgoing),
    stars: ordered(stars),
    incompleteFollows: new Set([...truncated, ...interrupted]),
  }
  const report = analyze(input)
  if (limitedUntil) report.coverage.retryAt = limitedUntil
  report.coverage.limited = limited
  report.coverage.directIncomplete = directIncomplete
  report.coverage.partial ||= directIncomplete || interrupted.size > 0
  return report
}
