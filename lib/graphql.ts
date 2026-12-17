import type { Person } from './graph.ts'
import { retryAt } from './vendor/fastproxy.js'

// Keep requests small. A single unavailable list must not discard its siblings.
export async function batchStars(
  people: Person[],
  token: string,
  request: typeof fetch,
  signal: AbortSignal,
  save: (login: string, items: unknown[]) => void,
  pause: (until: number, primary: boolean) => void,
) {
  const query =
    'query {' +
    people
      .map(
        ({ login }, i) =>
          'u' +
          i +
          ': user(login:' +
          JSON.stringify(login) +
          ') { login ' +
          'starredRepositories(first:50,orderBy:{field:STARRED_AT,direction:DESC}) {' +
          'nodes { nameWithOwner visibility isPrivate primaryLanguage { name } } } }',
      )
      .join('\n') +
    '}'
  const response = await request('https://api.github.com/graphql', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
    headers: {
      'User-Agent': 'GitGram-Network',
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
  })
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0'
  const retry = retryAt(response)
  if (retry !== null) {
    pause(retry, exhausted)
    await response.body?.cancel().catch(() => {})
    return
  }
  if (response.status !== 200 && response.status !== 403) {
    await response.body?.cancel().catch(() => {})
    return
  }
  const { data, errors, message } = await response.json()
  // GraphQL can report a rate limit inside an HTTP 200 response.
  const limited = (text?: string) => typeof text === 'string' && /rate limit/i.test(text)
  if (
    exhausted ||
    limited(message) ||
    errors?.some(
      (e: { type?: string; message?: string }) => e.type === 'RATE_LIMITED' || limited(e.message),
    )
  ) {
    const throttled = new Response(null, { status: 429, headers: response.headers })
    pause(retryAt(throttled)!, exhausted)
  }
  if (!response.ok || !data || errors?.some((e: { path?: string[] }) => !e.path?.length)) return
  for (const [i, { login }] of people.entries()) {
    const user = data['u' + i]
    if (user?.login !== login || errors?.some((e: { path: string[] }) => e.path[0] === 'u' + i)) continue
    const projects = user.starredRepositories?.nodes
    if (Array.isArray(projects)) {
      save(
        login,
        projects.map(
          (repo: {
            nameWithOwner: string
            isPrivate: boolean
            visibility: string
            primaryLanguage?: { name: string }
          }) => ({
            full_name: repo.nameWithOwner,
            private: repo.isPrivate,
            visibility: repo.visibility ?? 'UNKNOWN',
            language: repo.primaryLanguage?.name,
          }),
        ),
      )
    }
  }
}
