import { analyze, parseLogin, selectPeople } from './graph.ts'
import type { Person, Profile, Repository, Sample } from './graph.ts'

export class Problem extends Error {
  status: number
  constructor(status: number, text: string) {
    super(text)
    this.status = status
  }
}
const incomplete = () => new Problem(502, 'GitHub returned incomplete data. Try again shortly.')
const rateLimit = () =>
  new Problem(429, 'GitHub’s request limit was reached. Try later or open the example network.')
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
      valid.push(person(record(entry)))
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
  timeout = 20000,
) {
  if (!parseLogin(login) || login !== parseLogin(login))
    throw new Problem(400, 'Enter a valid GitHub username.')
  const signal = AbortSignal.timeout(timeout)
  let stopped = false
  let owner = ''
  async function read(path: string) {
    if (stopped) throw rateLimit()
    // A profile can be hidden to the public but visible through its own token.
    // Never authenticate a request for the token owner's profile or lists.
    const sendToken = token && (!owner || path.split('/')[1]?.toLowerCase() !== owner)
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
      if (response.status === 429 || response.status === 403) {
        stopped = true
        throw rateLimit()
      }
      if (response.status === 401) throw new Problem(503, 'GitGram’s GitHub credentials need attention.')
      if (response.status === 404)
        throw new Problem(404, 'No public GitHub user found with that username.')
      if (!response.ok) throw incomplete()
      return (await response.json()) as unknown
    } catch (e) {
      if (e instanceof Problem) throw e
      if (signal.aborted) throw new Problem(504, 'GitHub took too long. Please try again.')
      throw new Problem(502, 'Could not reach GitHub. Please try again.')
    }
  }
  if (token) {
    const viewer = record(await read('user'))
    owner = person(viewer).login.toLowerCase()
  }
  const outgoing = new Map<string, string[]>(),
    stars = new Map<string, Repository[]>()
  const fullName = (p: Row) =>
    typeof p.name === 'string' && p.name.trim() ? p.name.trim() : person(p).login
  const rest = (user: string, part: string) => read('users/' + encodeURIComponent(user) + '/' + part)
  const user = record(await read('users/' + encodeURIComponent(login)))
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
  const [a, b, s] = await Promise.all([
    rest(login, 'followers?per_page=100'),
    rest(login, 'following?per_page=100'),
    rest(login, 'starred?per_page=50').catch(() => null),
  ])
  const followers = accounts(a)
  const following = accounts(b)
  if (s) stars.set(profile.login, repos(s))
  const people = selectPeople(profile.login, followers, following, token ? 30 : 10)
  const tasks = people.flatMap((p) => [
    async () =>
      outgoing.set(
        p.login,
        accounts(await rest(p.login, 'following?per_page=100')).map((p) => p.login),
      ),
    async () => stars.set(p.login, repos(await rest(p.login, 'starred?per_page=50'))),
  ])
  await parallel(tasks, 6, async (task) => {
    if (signal.aborted || stopped) return
    await task().catch(() => undefined)
  })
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
  }
  return analyze(input)
}
