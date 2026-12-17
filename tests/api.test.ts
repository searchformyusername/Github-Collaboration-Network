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
  const waiting = ['a', 'b', 'c', 'd', 'd'].map((n) => handler(query(n)))
  assert.equal((await handler(query('new'))).status, 503)
  resolve(report)
  for (const res of await Promise.all(waiting)) assert.equal(res.status, 200)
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
        return Response.json(url.pathname.startsWith('/users/main/') ? list : [])
      })
      const n = token ? 30 : 10
      assert.equal(result.people.length, n)
      assert.equal(urls.size, (token ? 5 : 4) + 2 * n)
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
    if (String(resource).endsWith('/users/main')) return Response.json(user)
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
  [403, 429],
  [429, 429],
  [404, 404],
  [503, 502],
]) {
  test('maps GitHub response ' + upstream, async () => {
    const result = await endpoint((name) =>
      collect(name, undefined, async () => new Response('sensitive', { status: upstream })),
    )(query('main'))
    assert.equal(result.status, code)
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
      if (path.toLowerCase().startsWith('/users/main')) {
        if (authenticated) seen.push(path)
        if (path === '/users/main') return Response.json({ ...user, followers: 0, following: 0 })
        return Response.json([])
      }
      if (path === '/users/other') return Response.json({ ...user, id: 4, login: 'Other' })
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
