import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { endpoint } from '../api/network.ts'
import { collect, Problem } from '../lib/github.ts'

const root = { login: 'Root', id: 1, type: 'User', followers: 2, following: 0, public_repos: 1 }
const contacts = [
  { login: 'Alice', id: 2 },
  { login: 'Bob', id: 3 },
]
const query = () => new Request('http://localhost/api/network?user=root')
const tomorrow = () => String(Math.ceil(Date.now() / 1000) + 3600)
const exhausted = () => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': tomorrow() })

// Supply only the deviations from a healthy two-contact network.
function fixture(
  override: (
    path: string,
    page: number,
    call: number,
    init?: RequestInit,
  ) => Response | undefined | Promise<Response | undefined>,
) {
  const calls: string[] = []
  const request: typeof fetch = async (url, init) => {
    const { pathname: path, searchParams } = new URL(String(url))
    calls.push(path)
    const response = await override(path, Number(searchParams.get('page')), calls.length, init)
    if (response) return response
    if (path === '/users/root') return Response.json(root)
    if (path === '/users/root/followers') return Response.json(contacts)
    return Response.json([])
  }
  return { calls, request }
}

test('a healthy search fetches each resource once', async () => {
  const { request, calls } = fixture(() => undefined)
  const report = await collect('root', undefined, request)
  assert.equal(report.coverage.partial, false)
  assert.equal(calls.length, 8)
  assert.equal(new Set(calls).size, 8)
})

test('wrong profile, missing identity, invalid ID and partial HTTP responses never become reports', async () => {
  for (const bad of [
    () => Response.json({ ...root, login: 'Other' }),
    () => Response.json({ ...root, type: undefined }),
    () => Response.json({ ...root, id: 0 }),
    () => Response.json(root, { status: 206 }),
    () => new Response('{"truncated":'),
  ]) {
    const { request, calls } = fixture((path) => (path === '/users/root' ? bad() : undefined))
    const handler = endpoint((name) => collect(name, undefined, request))
    assert.equal((await handler(query())).status, 502)
    assert.equal(calls.length, 1)
  }
})

test('bounded retries recover a dropped connection and a transient follow page failure', async () => {
  let resets = 0,
    unavailable = 0
  const { request, calls } = fixture((path) => {
    if (path === '/users/root' && resets++ === 0)
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
    if (path === '/users/root/following' && unavailable++ === 0)
      return new Response(null, { status: 503 })
  })
  const report = await collect('root', undefined, request)
  assert.equal(report.coverage.partial, false)
  assert.equal(calls.length, 10)
})

test('no retry on access restrictions, quota limits, or server-directed backoff', async () => {
  for (const code of [401, 403, 404, 429, 503]) {
    const { request, calls } = fixture(
      () => new Response(null, { status: code, headers: code === 503 ? { 'Retry-After': '45' } : {} }),
    )
    await assert.rejects(collect('root', undefined, request), Problem)
    assert.equal(calls.length, 1)
  }
})

test('one failed direct list preserves known connections while access denials remain fatal', async () => {
  for (const status of [502, 403, 404, 429]) {
    const { request } = fixture((path) =>
      path === '/users/root/following' ? new Response(null, { status }) : undefined,
    )
    const handler = endpoint((name) => collect(name, undefined, request))
    const result = await handler(query())
    if (status === 403 || status === 404) {
      assert.equal(result.status, status)
      continue
    }
    assert.equal(result.status, 200)
    const body = await result.json()
    assert.equal(body.people.length, 2)
    assert(body.coverage.directIncomplete && body.coverage.partial)
    if (status === 429) {
      assert.equal(result.headers.get('cache-control'), 'no-store')
      assert(Number(result.headers.get('retry-after')) > 0)
    }
  }
})

test('failure of both direct lists never looks like a user with no connections', async () => {
  const { request } = fixture((path) =>
    path === '/users/root' ? undefined : new Response(null, { status: 503 }),
  )
  await assert.rejects(collect('root', undefined, request), { status: 502 })
})

test('a successful response spending the last request stops both this lookup and the next one', async () => {
  const { request, calls } = fixture((path) =>
    path === '/users/root' ? Response.json(root, { headers: exhausted() }) : undefined,
  )
  const cooldown = {}
  for (let i = 0; i < 2; i++) {
    await assert.rejects(
      collect('root', undefined, request, 5000, cooldown),
      (e) => e instanceof Problem && e.status === 429 && Number(e.retryAt) > Date.now() + 3500000,
    )
  }
  assert.equal(calls.length, 1)
})

test('retries stay bounded across an outage affecting every optional resource', async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ login: 'person' + i, id: i + 2 }))
  const { request, calls } = fixture((path) => {
    if (path === '/users/root') return Response.json({ ...root, followers: many.length })
    if (path === '/users/root/followers') return Response.json(many)
    if (path !== '/users/root/following') return new Response(null, { status: 503 })
  })
  const report = await collect('root', undefined, request)
  assert.equal(report.people.length, 40)
  assert(report.coverage.partial)
  // Allow for the initial requests and other workers already in flight.
  assert(calls.length >= 3 + 12 && calls.length <= 3 + 12 + 5)
  assert(calls.length - new Set(calls).size <= 4)
})

test('the overall deadline interrupts retry backoff', async () => {
  const { request, calls } = fixture(() => new Response(null, { status: 502 }))
  await assert.rejects(collect('root', undefined, request, 25), { status: 504 })
  assert.equal(calls.length, 1)
})

test('pagination that advances by one account per page cannot exhaust the request budget', async () => {
  const { request, calls } = fixture((path, page) => {
    if (path === '/users/root/followers')
      return Response.json([{ login: 'p' + page, id: 2 + page }], {
        headers: { link: '<https://example.invalid/wrong>; rel="next"' },
      })
  })
  const r = await collect('root', undefined, request)
  // Profile, five follower pages, following, then stars and five follow lists.
  assert.equal(calls.length, 1 + 5 + 1 + 6 + 5)
  assert.equal(calls.filter((p) => p === '/users/root/followers').length, 5)
  assert(r.coverage.directIncomplete && r.coverage.partial)
  assert.equal(r.people.length, 5)
  assert(!r.coverage.limited)
})

test('legacy GitHub logins remain on the map and do not mark valid follow lists incomplete', async () => {
  const legacy = [
    { login: 'Rob--W', id: 5 },
    { login: 'up_the_irons', id: 6 },
  ]
  const { request } = fixture((path) => {
    if (path === '/users/root/followers') return Response.json(legacy)
    if (path === '/users/Rob--W/following') return Response.json([legacy[1]])
    if (path.endsWith('/starred'))
      return Response.json([{ full_name: 'up_the_irons/example', private: false }])
  })
  const r = await collect('root', undefined, request)
  assert(!r.coverage.partial)
  assert.equal(r.people.length, 2)
  assert(r.links.some(([a, b]) => a === 'Rob--W' && b === 'up_the_irons'))
  assert.equal(r.projects[0].fans.length, 3)
})

test('malformed or repeated follow rows cannot justify introductions', async () => {
  for (const invalid of [null, { login: 'bad name', id: 4 }, { login: 'ROOT', id: 1 }]) {
    const { request } = fixture((path) => {
      if (path === '/users/root') return Response.json({ ...root, following: 2 })
      if (path === '/users/root/following') return Response.json(contacts)
      if (path === '/users/Alice/following') return Response.json([root, invalid])
    })
    const r = await collect('root', undefined, request)
    assert.equal(r.people.length, 2)
    assert(r.coverage.partial)
    assert.equal(r.coverage.incompleteFollows, 1)
    assert.deepEqual(r.introductions, [])
  }
})

test('a full neighbor page without a Link header is checked for a missing edge', async () => {
  const { request } = fixture((path, page) => {
    if (path === '/users/root') return Response.json({ ...root, following: 2 })
    if (path === '/users/root/following') return Response.json(contacts)
    if (path === '/users/Alice/following')
      return Response.json(
        page === 1
          ? Array.from({ length: 100 }, (_, i) => ({ login: 'other' + i, id: i + 10 }))
          : [contacts[1]],
      )
  })
  const r = await collect('root', undefined, request)
  assert(r.links.some(([a, b]) => a === 'Alice' && b === 'Bob'))
  assert.deepEqual(r.introductions, [])
  assert(!r.coverage.partial)
})

test('a denied, deleted or reassigned account cannot reappear through stale fallback', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const report = await collect('root', undefined, fixture(() => undefined).request)
  for (const status of [403, 404, 422, 200]) {
    let calls = 0
    const handler = endpoint(async () => {
      if (++calls === 1) return report
      if (calls === 2) {
        if (status !== 200) throw new Problem(status, 'no longer available')
        return {
          ...report,
          profile: { ...report.profile, id: 500 },
          coverage: { ...report.coverage, partial: true },
        }
      }
      throw new Problem(429, 'throttled', Date.now() + 60000)
    })
    assert.equal((await handler(query())).status, 200)
    now += 601000
    assert.equal((await handler(query())).status, status)
    now += 31000
    assert.equal((await handler(query())).status, 429)
  }
})

test('100 simultaneous readers share one search and one real socket recovery', async () => {
  let calls = 0
  const server = createServer((req, res) => {
    if (++calls === 1) {
      req.socket.destroy()
      return
    }
    const path = req.url?.split('?')[0]
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify(path === '/users/root' ? root : path === '/users/root/followers' ? contacts : []),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    assert(addr && typeof addr !== 'string')
    const local: typeof fetch = (url, options) => {
      const { pathname, search } = new URL(String(url))
      return fetch('http://127.0.0.1:' + addr.port + pathname + search, options)
    }
    const handler = endpoint((name) => collect(name, undefined, local, 5000))
    const results = await Promise.all(Array.from({ length: 100 }, () => handler(query())))
    for (const result of results) {
      assert.equal(result.status, 200)
      const report = await result.json()
      assert.equal(report.coverage.partial, false)
      assert.equal(report.people.length, 2)
    }
    assert.equal((await handler(query())).status, 200)
    assert.equal(calls, 9)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('concurrent workers reserve the last ten REST requests before scheduling', async () => {
  const { request, calls } = fixture((path) => {
    if (path.startsWith('/users/root/'))
      return Response.json(path.endsWith('followers') ? contacts : [], {
        headers: { 'x-ratelimit-remaining': '11' },
      })
  })
  const report = await collect('root', undefined, request)
  assert.equal(calls.length, 4)
  assert.equal(report.coverage.partial, true)
  assert.equal(report.people.length, 2)
})

test('a 403 on a later direct page discards the earlier pages', async () => {
  const { request } = fixture((path, page) => {
    if (path === '/users/root/followers')
      return page === 1
        ? Response.json(contacts, { headers: { link: '<https://api.github.com/next>; rel="next"' } })
        : new Response(null, { status: 403 })
  })
  await assert.rejects(collect('root', undefined, request), { status: 403 })
})

test('a failed shared request releases the slot and is not cached', async () => {
  let starts = 0
  const handler = endpoint(async (name) => {
    if (++starts === 1) throw new Problem(502, 'temporary failure')
    return collect(name, undefined, fixture(() => undefined).request)
  })
  const results = await Promise.all(Array.from({ length: 16 }, () => handler(query())))
  assert(results.every((r) => r.status === 502 && r.headers.get('cache-control') === 'no-store'))
  assert.equal(starts, 1)
  assert.equal((await handler(query())).status, 200)
  assert.equal(starts, 2)
})

test('a 503 with Retry-After suspends new searches until recovery', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { request, calls } = fixture((_path, _page, n) =>
    n === 1 ? new Response(null, { status: 503, headers: { 'Retry-After': '75' } }) : undefined,
  )
  const cooldown = {}
  const handler = endpoint((name) => collect(name, undefined, request, 5000, cooldown))
  const first = await handler(query())
  assert.equal(first.status, 503)
  assert.equal(first.headers.get('retry-after'), '75')
  now += 40000
  const blocked = await handler(query())
  assert.equal(blocked.status, 503)
  assert.equal(blocked.headers.get('retry-after'), '35')
  assert.equal(calls.length, 1)
  now += 36000
  assert.equal((await handler(query())).status, 200)
  assert.equal(calls.length, 9)
})

test('isolated transient failures use four retries at most and preserve unrelated lists', async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ login: 'person' + i, id: i + 2 }))
  const dropped = new Set<string>()
  const { request, calls } = fixture((path) => {
    if (path === '/users/root') return Response.json({ ...root, followers: many.length })
    if (path === '/users/root/followers') return Response.json(many)
    if (/^\/users\/person[0-5]\/starred$/.test(path) && !dropped.has(path)) {
      dropped.add(path)
      return new Response(null, { status: 502 })
    }
  })
  const report = await collect('root', undefined, request)
  assert.equal(report.coverage.partial, true)
  assert.equal(report.coverage.outgoing, 40)
  assert.equal(report.coverage.stars, 39)
  assert.equal(calls.length, 3 + 81 + 4)
})
