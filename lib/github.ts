import { setTimeout as delay } from 'node:timers/promises'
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
const timedOut = () => new Problem(504, 'GitHub took too long. Please try again.')
const unavailable = (until: number) => new Problem(503, 'GitHub is temporarily unavailable.', until)
const optionalFailure = (error: unknown) =>
  error instanceof Problem && [429, 502, 504].includes(error.status)
const PAGE_SIZE = 100
const MAX_PAGES = Math.ceil(MAX_CONNECTIONS / PAGE_SIZE)
function transient(error: unknown, response?: Response) {
  if (response && response.status !== 200)
    return [500, 502, 503, 504].includes(response.status) && !response.headers.has('retry-after')
  if (!(error instanceof TypeError)) return false
  const code = (error.cause as { code?: string } | undefined)?.code
  return ['ECONNRESET', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(
    code ?? '',
  )
}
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
  const id = count(value.id)
  if (!id) throw incomplete()
  return { login, id }
}
function accounts(value: unknown) {
  if (!Array.isArray(value) || value.length > PAGE_SIZE) throw incomplete()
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
  return { items: valid, received: value.length }
}
function repos(items: unknown): Repository[] {
  const result: Repository[] = []
  for (const item of rows(items)) {
    const name = item.full_name
    if ((item.visibility ?? 'PUBLIC').toString().toUpperCase() !== 'PUBLIC' || item.private !== false)
      continue
    if (
      typeof name !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{0,38}\/[\w.-]+$/i.test(name) ||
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
  cooldown: { anonymous?: number; authenticated?: number; graphql?: number; unavailable?: number } = {},
) {
  if (!parseLogin(login) || login !== parseLogin(login))
    throw new Problem(400, 'Enter a valid GitHub username.')
  const signal = AbortSignal.timeout(timeout)
  let stopped = false
  let limitedUntil: number | undefined
  let enriching = false
  let remainingQuota: number | undefined
  const reserve = 10
  let retriesLeft = 4
  let failures = 0
  let owner = ''
  async function read(path: string, retried = false): Promise<{ value: unknown; more?: boolean }> {
    if (signal.aborted) throw timedOut()
    if (cooldown.unavailable && cooldown.unavailable > Date.now())
      throw unavailable(cooldown.unavailable)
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
    // Reserve the request before yielding to another worker. Late responses
    // may lower the remaining budget but should never replenish it.
    if (enriching && remainingQuota !== undefined && (sendToken || !token)) remainingQuota--
    // A slow optional page should not consume the whole search deadline.
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(12000)])
    let response: Response | undefined
    try {
      response = await request('https://api.github.com/' + path, {
        redirect: 'error',
        signal: attempt,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'GitGram-Network',
          ...(sendToken ? { Authorization: 'Bearer ' + token } : {}),
        },
      })
      const retry = retryAt(response)
      // Only a 403 without quota headers needs its body for classification.
      if (response.status !== 200 && (response.status !== 403 || retry !== null))
        await response.body?.cancel().catch(() => {})
      if (retry !== null) throw limit(retry)
      if (response.status === 503 && response.headers.has('retry-after')) {
        const reset = retryAt(new Response(null, { status: 429, headers: response.headers }))!
        cooldown.unavailable = Math.max(cooldown.unavailable ?? 0, reset)
        stopped = true
        throw unavailable(cooldown.unavailable)
      }
      if (response.status === 403) {
        const reason = await response.json().catch(() => null)
        if (typeof reason?.message === 'string' && /rate limit/i.test(reason.message))
          throw limit(Date.now() + 60000)
        throw new Problem(403, 'GitHub restricted access to this resource.')
      }
      if (response.status === 401) throw new Problem(503, 'GitGram’s GitHub credentials need attention.')
      if (response.status === 404)
        throw new Problem(404, 'No public GitHub user found with that username.')
      if (response.status !== 200) throw incomplete()
      const remaining = response.headers.get('x-ratelimit-remaining')
      if (remaining === '0') {
        // This response is valid. Pause subsequent calls until the bucket resets.
        const reset = retryAt(new Response(null, { status: 429, headers: response.headers }))!
        cooldown[bucket] = Math.max(cooldown[bucket] ?? 0, reset)
      }
      if (remaining !== null && /^\d+$/.test(remaining) && (sendToken || !token))
        remainingQuota = Math.min(remainingQuota ?? Infinity, Number(remaining))
      const link = response.headers.get('link')
      const value: unknown = await response.json()
      failures = 0
      return {
        value,
        more: link === null ? undefined : link.includes('rel="next"'),
      }
    } catch (e) {
      const retryable = transient(e, response)
      // Twelve consecutive transport or server failures suggest an outage.
      // Leave individual 403s and deleted accounts isolated to their own lists.
      if (enriching && (retryable || attempt.aborted || (!response && e instanceof TypeError))) {
        if (++failures >= 12) stopped = true
      }
      if (attempt.aborted) throw timedOut()
      // Retry a transient GET once. Share a small budget across all workers so
      // a widespread outage cannot double the traffic for a large network.
      if (
        !retried &&
        !stopped &&
        retriesLeft > 0 &&
        (remainingQuota ?? Infinity) > reserve &&
        (cooldown[bucket] ?? 0) <= Date.now() &&
        retryable
      ) {
        retriesLeft--
        try {
          await delay(150 + Math.random() * 150, undefined, { signal })
        } catch {
          throw timedOut()
        }
        return read(path, true)
      }
      if (e instanceof Problem) throw e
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
  const identity = person(user)
  if (identity.login.toLowerCase() !== login || typeof user.type !== 'string') throw incomplete()
  if (user.type !== 'User')
    throw new Problem(
      422,
      'Enter a personal GitHub username. Organization accounts have no follow graph.',
    )
  const profile: Profile = {
    ...identity,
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
        const { value, more } = await rest(login, kind + '?per_page=' + PAGE_SIZE + '&page=' + page)
        const { items, received } = accounts(value)
        const before = found.size
        for (const p of items) {
          const key = p.login.toLowerCase()
          if (key !== login) found.set(key, p)
        }
        if (found.size - before < received) directIncomplete = true
        const next = more ?? (received === PAGE_SIZE && found.size < profile[kind])
        if (found.size >= MAX_CONNECTIONS) {
          if (next || found.size > MAX_CONNECTIONS || profile[kind] > MAX_CONNECTIONS) limited = true
          break
        }
        if (!next || found.size === before || page >= MAX_PAGES) {
          if (found.size < profile[kind] || next) directIncomplete = true
          break
        }
      } catch (error) {
        if (page === 1 || !optionalFailure(error)) throw error
        directIncomplete = true
        break
      }
    }
    return [...found.values()]
  }
  // A single unavailable side can still leave a useful, explicitly partial map.
  // Never treat a denial, a missing profile, or two failures as an empty list.
  const sides = await Promise.allSettled([direct('followers'), direct('following')])
  const [followers, following] = sides.map((side) => (side.status === 'fulfilled' ? side.value : []))
  for (const side of sides) {
    if (side.status === 'fulfilled') continue
    const error = side.reason
    if (!optionalFailure(error)) throw error
    directIncomplete = true
  }
  if (!followers.length && !following.length) {
    const failed = sides.find((side) => side.status === 'rejected')
    if (failed) throw failed.reason
  }
  const candidates = selectPeople(profile.login, followers, following, MAX_CONNECTIONS + 1)
  if (candidates.length > MAX_CONNECTIONS) limited = true
  const people = candidates.slice(0, MAX_CONNECTIONS)
  enriching = true
  const truncated = new Set<string>()
  const interrupted = new Set<string>()
  const damaged = new Set<string>()
  const nextPages = new Map<string, number>()
  async function followPage(name: string, page: number) {
    const { value, more } = await rest(name, 'following?per_page=' + PAGE_SIZE + '&page=' + page)
    const { items, received } = accounts(value)
    const previous = outgoing.get(name) ?? []
    const entries = new Set(previous)
    for (const p of items) entries.add(p.login.toLowerCase())
    // Keep confirmed edges, but missing or repeated rows make absence unreliable.
    if (entries.size - previous.length < received || (more && !received)) damaged.add(name)
    outgoing.set(name, [...entries])
    const next = more ?? received === PAGE_SIZE
    if (next && entries.size > previous.length && page < MAX_PAGES) nextPages.set(name, page + 1)
    else if (next) truncated.add(name)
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
    incompleteFollows: new Set([...truncated, ...interrupted, ...damaged]),
  }
  const report = analyze(input)
  report.coverage.limited = limited
  report.coverage.directIncomplete = directIncomplete
  report.coverage.partial ||= directIncomplete || interrupted.size > 0 || damaged.size > 0
  if (remainingQuota === 0 && report.coverage.partial) {
    const reset = token ? cooldown.authenticated : cooldown.anonymous
    limitedUntil = Math.max(limitedUntil ?? 0, reset ?? 0)
  }
  if (limitedUntil) report.coverage.retryAt = limitedUntil
  return report
}
