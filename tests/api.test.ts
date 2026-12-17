import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { endpoint } from '../api/network.ts'
import { collect, Problem } from '../lib/github.ts'
import { readFileSync } from 'node:fs'
import type { Report } from '../lib/graph.ts'

const report: Report = JSON.parse(
  readFileSync(new URL('../public/example.json', import.meta.url), 'utf8'),
)
const query = (name: string) =>
  new Request('https://example.com/api/network?user=' + encodeURIComponent(name))
const visitor = (name: string, id: number) =>
  new Request(query(name), { headers: { 'x-vercel-forwarded-for': '192.0.2.' + id } })
const user = {
  login: 'Main',
  type: 'User',
  id: 1,
  name: null,
  followers: 5000,
  following: 10000,
  public_repos: 60,
}
const list = Array.from({ length: 100 }, (_, i) => ({ login: 'member' + i, id: i + 2 }))
test('validates names and methods, rejects untrusted targets without a request', async () => {
  const handler = endpoint(() => {
    throw Error('unreachable')
  })
  assert.equal((await handler(query('https://example.org'))).status, 400)
  assert.equal((await handler(new Request(query('main'), { method: 'POST' }))).status, 405)
  await assert.rejects(
    collect('../unsafe', undefined, async () => {
      throw Error('unexpected network')
    }),
    { status: 400 },
  )
})
test('collapses parallel and mixed-case profile requests and caches only successes', async () => {
  let calls = 0
  const handler = endpoint(async () => {
    calls++
    if (calls === 1) throw new Problem(404, 'Unknown user')
    return report
  })
  assert.equal((await handler(query('abc'))).status, 404)
  const [a, b] = await Promise.all(['@abc', 'ABC'].map((name) => handler(query(name))))
  assert.equal(a.status, 200)
  assert.deepEqual(await a.json(), await b.json())
  assert.match((await handler(query('abc'))).headers.get('cache-control')!, /s-maxage=600/)
  assert.equal(calls, 2)
})
test('never returns exceptions from upstream', async () => {
  const response = await endpoint(async () => {
    throw Error('private')
  })(query('user'))
  assert.equal(response.status, 502)
  assert(!(await response.text()).includes('private'))
})
test('bounds distinct in-flight searches while allowing a duplicate', async () => {
  const { promise, resolve } = Promise.withResolvers<Report>()
  const handler = endpoint(() => promise)
  const waiting = ['a', 'b', 'c', 'd', 'd'].map((n, i) => handler(visitor(n, i + 1)))
  assert.equal((await handler(query('new'))).status, 503)
  resolve(report)
  for (const res of await Promise.all(waiting)) assert.equal(res.status, 200)
})
test('limits new work per client while keeping shared and cached searches available', async (t) => {
  const { promise, resolve } = Promise.withResolvers<Report>()
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let calls = 0
  const handler = endpoint(() => {
    calls++
    return promise
  })
  const first = handler(visitor('a', 1))
  const duplicate = handler(visitor('a', 1))
  assert.equal((await handler(visitor('b', 1))).status, 429)
  resolve(report)
  for (const res of await Promise.all([first, duplicate])) assert.equal(res.status, 200)
  now += 5000
  for (const n of ['b', 'c', 'd']) assert.equal((await handler(visitor(n, 1))).status, 200)
  const limited = await handler(visitor('e', 1))
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '55')
  assert.equal((await handler(visitor('a', 1))).status, 200)
  assert.equal(calls, 4)
  assert.equal((await handler(visitor('e', 2))).status, 200)
  now += 55000
  assert.equal((await handler(visitor('f', 1))).status, 200)
  assert.equal(calls, 6)
})
for (const token of [undefined, 'test-token']) {
  test(
    'bounds high-follower profiles and filters private data ' + (token ? 'with token' : 'without token'),
    async () => {
      const urls = new Set<string>()
      let active = 0,
        max = 0
      const result = await collect('main', token, async (resource, options) => {
        const url = new URL(String(resource))
        assert.equal(url.origin, 'https://api.github.com')
        assert.equal(options?.redirect, 'error')
        assert.equal(
          new Headers(options?.headers).get('Authorization'),
          token ? 'Bearer ' + token : null,
        )
        assert(!urls.has(url.href))
        urls.add(url.href)
        active++
        max = Math.max(active, max)
        await new Promise((r) => setTimeout(r, 2))
        active--
        if (url.pathname === '/user') return Response.json({ login: 'service', id: 440 })
        if (url.pathname === '/users/main') return Response.json(user)
        if (url.pathname.endsWith('/starred'))
          return Response.json([
            { full_name: 'org/test', private: false, language: 'Python' },
            { full_name: 'org/sensitive', private: true },
            { full_name: 'org/sensitive', visibility: 'internal', private: false },
            { full_name: 'org/unknown' },
            { full_name: 'org/..', private: false },
          ])
        if (!url.pathname.startsWith('/users/main/')) return Response.json([])
        const page = Number(url.searchParams.get('page'))
        return Response.json(
          list.map((p) => ({ login: 'member' + page + '-' + p.login, id: p.id + page * 100 })),
          {
            headers: { link: '<https://example.invalid/wrong-host>; rel="next"' },
          },
        )
      })
      const n = 500
      assert(result.coverage.limited)
      assert.equal(result.coverage.followers, 500)
      assert.equal(result.coverage.following, 500)
      assert.equal(result.people.length, n)
      assert.equal(urls.size, (token ? 13 : 12) + 2 * n)
      assert(max <= 6 && max > 1)
      assert(!result.coverage.partial)
      assert.deepEqual(
        result.projects.map((p) => p.name),
        ['org/test'],
      )
      assert.equal(result.projects[0].fans.length, n + 1)
      assert(!JSON.stringify(result).includes('test-token'))
    },
  )
}
test('a partial result survives missing stars and malformed neighborhood data', async () => {
  const handler = endpoint((name) =>
    collect(name, undefined, async (resource) => {
      const path = new URL(String(resource)).pathname
      if (path === '/users/main') return Response.json(user)
      if (path.endsWith('starred')) return new Response(null, { status: 500 })
      if (path.startsWith('/users/main/')) return Response.json(list.slice(0, 1))
      return Response.json([{ login: '../faked' }])
    }),
  )
  const response = await handler(query('main'))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control')!, /s-maxage=30/)
  const data = await response.json()
  assert.equal(data.coverage.partial, true)
  assert.equal(data.people.length, 1)
  assert.equal(data.links.length, 2)
})
test('stops scheduling on rate limits', async () => {
  let calls = 0
  const g = await collect('main', undefined, async (resource) => {
    calls++
    if (String(resource).endsWith('/users/main'))
      return Response.json({ ...user, followers: 100, following: 100 })
    if (String(resource).includes('/main/'))
      return Response.json(String(resource).includes('starred') ? [] : list)
    return new Response(null, { status: 429 })
  })
  assert(g.coverage.partial)
  assert(calls <= 10)
})
test('an upstream timeout returns a specific error', async () => {
  const handler = endpoint((name) =>
    collect(
      name,
      undefined,
      (_, options) =>
        new Promise((_, reject) => {
          const timer = setTimeout(() => reject(Error()), 200)
          options?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(Error())
          })
        }),
      12,
    ),
  )
  assert.equal((await handler(query('main'))).status, 504)
})
for (const [upstream, code] of [
  [401, 503],
  [403, 403],
  [429, 429],
  [404, 404],
  [503, 502],
]) {
  test('maps GitHub response ' + upstream, async () => {
    const error = new Response('sensitive', { status: upstream })
    const result = await endpoint((name) => collect(name, undefined, async () => error))(query('main'))
    assert.equal(result.status, code)
    assert(error.bodyUsed)
    assert(!JSON.stringify(await result.json()).includes('sensitive'))
  })
}

test('uses a public view for the token owner in root or neighbor position', async () => {
  for (const requested of ['main', 'other']) {
    const seen: string[] = []
    const g = await collect(requested, 'token', async (url, opts) => {
      const path = new URL(String(url)).pathname
      const authenticated = new Headers(opts?.headers).has('authorization')
      if (path === '/user') return Response.json(user)
      if (path === '/graphql') {
        if (String(opts?.body).toLowerCase().includes('"main"')) seen.push(path)
        return new Response(null, { status: 503 })
      }
      if (path.toLowerCase().startsWith('/users/main')) {
        if (authenticated) seen.push(path)
        if (path === '/users/main') return Response.json({ ...user, followers: 0, following: 0 })
        return Response.json([])
      }
      if (path === '/users/other')
        return Response.json({ ...user, id: 4, login: 'Other', followers: 1, following: 1 })
      if (path.endsWith('/starred')) return Response.json([])
      return Response.json([user])
    })
    assert.deepEqual(seen, [])
    assert.equal(g.profile.login.toLowerCase(), requested)
    assert(!g.coverage.partial)
  }
})
test('unsupported usernames in a mixed list do not erase legitimate accounts', async () => {
  const g = await collect('main', undefined, async (url) => {
    const path = new URL(String(url)).pathname
    if (path === '/users/main') return Response.json(user)
    if (path === '/users/main/following')
      return Response.json([null, { login: 'user-', id: 55 }, { login: '../broken' }])
    return Response.json([])
  })
  assert.deepEqual(
    g.people.map((p) => p.login),
    ['user-'],
  )
})

test('paginates both lists and applies 500 only after removing overlap', async () => {
  for (const count of [242, 500, 501]) {
    const followers = Array.from({ length: count - 10 }, (_, i) => ({ id: i + 2, login: 'person' + i }))
    const following = Array.from({ length: 20 }, (_, i) => ({
      id: i + 2 + count - 20,
      login: 'PERSON' + (i + count - 20),
    }))
    const result = await collect('main', undefined, async (url) => {
      const u = new URL(String(url))
      if (u.pathname === '/users/main')
        return Response.json({ ...user, followers: followers.length, following: following.length })
      const start = (Number(u.searchParams.get('page')) - 1) * 100
      if (u.pathname === '/users/main/followers')
        return Response.json(followers.slice(start, start + 100))
      if (u.pathname === '/users/main/following') return Response.json(following)
      return Response.json([])
    })
    assert.equal(result.people.length, Math.min(count, 500))
    assert.equal(result.coverage.limited, count > 500)
    assert.equal(result.people.filter((p) => p.kind === 'mutual').length, 10)
    assert.equal(result.coverage.partial, false)
    assert.equal(result.coverage.stars, result.people.length + 1)
  }
})

test('30 is the authenticated GraphQL threshold, with per-account REST fallback', async () => {
  for (const n of [30, 31]) {
    let batches = 0
    const restStars: string[] = []
    const result = await collect('main', 'token', async (url, opts) => {
      const { pathname } = new URL(String(url))
      if (pathname === '/user') return Response.json({ login: 'viewer', id: 900 })
      if (pathname === '/users/main') return Response.json({ ...user, followers: n, following: 0 })
      if (pathname === '/users/main/followers') return Response.json(list.slice(0, n))
      if (pathname === '/graphql') {
        batches++
        const query = JSON.parse(String(opts?.body)).query
        const data: Record<string, unknown> = {}
        for (const [, alias, login] of query.matchAll(/(u\d+): user\(login:"([^"]+)"\)/g)) {
          if (login === 'member1') continue
          data[alias] = {
            login,
            starredRepositories: {
              nodes: [
                {
                  nameWithOwner: 'org/repo',
                  visibility: 'PUBLIC',
                  isPrivate: false,
                  primaryLanguage: { name: 'Rust' },
                },
                { nameWithOwner: 'org/secret', visibility: 'PRIVATE', isPrivate: true },
                { nameWithOwner: 'org/internal', visibility: 'INTERNAL', isPrivate: false },
              ],
            },
          }
        }
        return Response.json({ data })
      }
      if (pathname.endsWith('/starred')) {
        restStars.push(pathname.split('/')[2])
        return Response.json([{ full_name: 'org/repo', private: false, language: 'Rust' }])
      }
      return Response.json([])
    })
    assert.equal(result.people.length, n)
    assert.equal(batches, n === 30 ? 16 : 0)
    if (n === 30) assert.deepEqual(restStars, ['member1'])
    else assert.equal(restStars.length, 32)
    assert.equal(result.projects.length, 1)
    assert.equal(result.projects[0].fans.length, n + 1)
    assert(!result.coverage.partial)
  }
})

test('GraphQL honors primary resets and secondary throttling across searches', async () => {
  for (const primary of [true, false]) {
    const cooldown = {}
    let batches = 0
    const load = () =>
      collect(
        'main',
        'token',
        async (url) => {
          const { pathname } = new URL(String(url))
          if (pathname === '/user') return Response.json({ login: 'viewer', id: 900 })
          if (pathname === '/users/main') return Response.json({ ...user, followers: 30, following: 0 })
          if (pathname === '/users/main/followers') return Response.json(list.slice(0, 30))
          if (pathname !== '/graphql') return Response.json([])
          batches++
          if (!primary)
            return new Response('too many', { status: 429, headers: { 'Retry-After': '120' } })
          return Response.json(
            { errors: [{ type: 'RATE_LIMITED' }] },
            {
              headers: {
                'X-RateLimit-Remaining': '0',
                'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + 120),
              },
            },
          )
        },
        5000,
        cooldown,
      )
    const first = await load()
    const started = batches
    assert(started > 0 && started < 16)
    if (primary) {
      assert.equal(first.coverage.stars, 31)
      assert.equal((await load()).coverage.stars, 31)
    } else {
      assert(first.coverage.retryAt! > Date.now() + 110000)
      await assert.rejects(load(), { status: 429 })
    }
    assert.equal(batches, started)
  }
})
test('an unavailable GraphQL batch falls back to REST, including follows to organizations', async () => {
  const org = { id: 4, login: 'organization', type: 'Organization' }
  let query = ''
  const result = await collect('main', 'token', async (url, opts) => {
    const { pathname } = new URL(String(url))
    if (pathname === '/user') return Response.json({ login: 'viewer', id: 100 })
    if (pathname === '/users/main') return Response.json({ ...user, followers: 1, following: 1 })
    if (pathname === '/users/main/following') return Response.json([org])
    if (pathname === '/users/main/followers') return Response.json([list[0]])
    if (pathname === '/users/member0/following') return Response.json([org])
    if (pathname === '/graphql') {
      query = String(opts?.body)
      throw new Error('timeout')
    }
    return Response.json([])
  })
  assert(query.includes('member0') && !query.includes('organization'))
  assert(result.people.find((p) => p.login === org.login)?.organization)
  assert.equal(result.people[0].inbound, 2)
  assert.equal(result.coverage.stars, 3)
  assert(!result.coverage.partial)
})

test('keeps earlier pages on failure and flags incomplete direct and secondary lists', async () => {
  const result = await collect('main', undefined, async (url) => {
    const u = new URL(String(url))
    if (u.pathname === '/users/main') return Response.json({ ...user, followers: 101, following: 2 })
    if (u.searchParams.get('page') === '2') return new Response(null, { status: 502 })
    if (u.pathname === '/users/main/followers' || u.pathname === '/users/member0/following')
      return Response.json(list, { headers: { link: '<https://example.invalid/>; rel="next"' } })
    if (u.pathname === '/users/main/following') return Response.json(list.slice(0, 2))
    return Response.json([])
  })
  assert(result.coverage.partial && result.coverage.directIncomplete)
  assert.equal(result.coverage.incompleteFollows, 1)
  assert.equal(result.people.length, 100)
  assert(result.links.some(([a, b]) => a === 'member0' && b === 'member99'))
  assert(result.introductions.every((p) => p.a !== 'member0' && p.b !== 'member0'))
})

test('preserves all direct accounts when API budget is too low for enrichment', async () => {
  let calls = 0
  const result = await collect('main', undefined, async (url) => {
    calls++
    const u = new URL(String(url))
    const json =
      u.pathname === '/users/main'
        ? { ...user, followers: 100, following: 0 }
        : u.pathname.endsWith('/followers')
          ? list
          : []
    return Response.json(json, { headers: { 'x-ratelimit-remaining': '3' } })
  })
  assert.equal(calls, 3)
  assert.equal(result.people.length, 100)
  assert(result.coverage.partial)
  assert(!result.coverage.limited)
  assert.equal(result.introductions.length, 0)
})

test('with ample REST quota a small graph takes the faster REST path', async () => {
  const urls: string[] = []
  const r = await collect('main', 'token', async (url) => {
    const { pathname } = new URL(String(url))
    urls.push(pathname)
    const data =
      pathname === '/user'
        ? { login: 'server', id: 500 }
        : pathname === '/users/main'
          ? { ...user, followers: 1, following: 0 }
          : pathname.endsWith('/followers')
            ? [list[0]]
            : []
    return Response.json(data, { headers: { 'x-ratelimit-remaining': '1000' } })
  })
  assert.equal(urls.includes('/graphql'), false)
  assert.equal(r.people.length, 1)
  assert(!r.coverage.partial)
})

test('streams dense results without dropping links or changing the JSON contract', async () => {
  const names = Array.from({ length: 300 }, (_, i) => 'member' + String(i).padStart(32, '0'))
  const links: [string, string][] = names.flatMap((a) =>
    names.filter((b) => a !== b).map((b) => [a, b] as [string, string]),
  )
  const handler = endpoint(async () => ({ ...report, links }))
  const response = await handler(query('dense'))
  assert.equal(response.headers.get('content-type'), 'application/json')
  const data = await response.json()
  assert.deepEqual(data.links, links)
  assert.deepEqual(data.profile, report.profile)
})

test('respects Retry-After across searches and does not expose upstream errors', async () => {
  const cooldown = {}
  let calls = 0
  const handler = endpoint((name) =>
    collect(
      name,
      undefined,
      async () => {
        calls++
        return new Response('private', { status: 429, headers: { 'Retry-After': '120' } })
      },
      1000,
      cooldown,
    ),
  )
  for (const name of ['first', 'other']) {
    const res = await handler(query(name))
    assert.equal(res.status, 429)
    assert(Number(res.headers.get('retry-after')) > 110)
    assert(!(await res.text()).includes('private'))
  }
  assert.equal(calls, 1)
})
test('an organization access restriction affects only its missing list', async () => {
  const r = await collect('main', undefined, async (url) => {
    const { pathname } = new URL(String(url))
    if (pathname === '/users/main') return Response.json({ ...user, followers: 15, following: 0 })
    if (pathname === '/users/main/followers') return Response.json(list.slice(0, 15))
    if (pathname === '/users/member0/following')
      return Response.json({ message: 'Restricted by an IP allow list' }, { status: 403 })
    return Response.json([])
  })
  assert.equal(r.coverage.outgoing, 14)
  assert.equal(r.coverage.stars, 16)
  assert.equal(r.coverage.partial, true)
  assert.equal(r.coverage.retryAt, undefined)
})
test('returns a recent cached result only for the same account on throttling', async (t) => {
  let calls = 0
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + elapsed)
  let elapsed = 0
  const handler = endpoint(async () => {
    if (++calls === 1) return report
    if (calls === 2) return { ...report, coverage: { ...report.coverage, partial: true } }
    throw new Problem(429, 'Rate limit', Date.now() + 90000)
  })
  await handler(query(report.profile.login))
  elapsed = 601000
  const partial = await handler(query(report.profile.login))
  assert.equal((await partial.json()).coverage.partial, true)
  elapsed += 31000
  const fallback = await handler(query(report.profile.login))
  assert.equal(fallback.status, 200)
  assert.equal(fallback.headers.get('cache-control'), 'no-store')
  assert.equal(fallback.headers.get('retry-after'), '90')
  const restored = await fallback.json()
  assert.equal(restored.coverage.stale, true)
  assert.equal(restored.coverage.partial, false)
  assert.equal((await handler(query('other'))).status, 429)
  elapsed = 3601000
  assert.equal((await handler(query(report.profile.login))).status, 429)
})
