import type { Person } from './graph.ts'

// Keep requests small. A single unavailable list must not discard its siblings.
export async function batchStars(
  people: Person[],
  token: string,
  request: typeof fetch,
  signal: AbortSignal,
  save: (login: string, items: unknown[]) => void,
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
  if (!response.ok) return
  const { data, errors } = await response.json()
  if (!data || errors?.some((e: { path?: string[] }) => !e.path?.length)) return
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
