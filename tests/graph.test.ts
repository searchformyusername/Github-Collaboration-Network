import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { analyze, circles, parseLogin, selectPeople } from '../lib/graph.ts'
import type { Sample, Person } from '../lib/graph.ts'

const p = (login: string): Person => ({ login, id: login.charCodeAt(0) })
const profile = { ...p('root'), name: 'Root', followers: 2, following: 2, repos: 0 }
function fixture(): Sample {
  const followers = [p('A'), p('B')],
    following = [p('a'), p('C')]
  const people = selectPeople('root', followers, following, 30)
  const outgoing = new Map([
    ['a', ['root', 'B', 'b', 'A', 'outside']],
    ['B', ['a']],
    ['C', [] as string[]],
  ])
  return { profile, people, outgoing, followers, following, stars: new Map() }
}
test('validates handles before building URLs', () => {
  for (const s of ['', '@', '@@ok', '_ab', '-x', './x', 'x/y', 'x?uid', 'a%2fb', 'x y', 'x'.repeat(40)])
    assert.equal(parseLogin(s), null)
  assert.equal(parseLogin('LingDong-'), 'lingdong-')
  assert.equal(parseLogin('Rob--W'), 'rob--w')
  assert.equal(parseLogin('@up_the_irons'), 'up_the_irons')
  assert.equal(parseLogin(' @Root-A '), 'root-a')
  assert.equal(parseLogin('x'.repeat(39)), 'x'.repeat(39))
})
test('balances both lists, puts mutuals first, excludes self and deduplicates', () => {
  assert.deepEqual(
    selectPeople('a', ['a', 'f', 'F', 'x', 'm'].map(p), ['M', 'g', 'h'].map(p), 4).map((x) => x.login),
    ['M', 'g', 'f', 'h'],
  )
  assert.equal(
    selectPeople(
      'r',
      Array.from({ length: 100 }, (_, i) => p('p' + i)),
      [],
      10,
    ).length,
    10,
  )
})
test('direction, duplicate casing, self-loops, and unobserved edges', () => {
  const g = analyze(fixture())
  assert.equal(g.links.length, 6)
  assert.deepEqual(
    g.people.map((p) => [p.login, p.inbound, p.kind]),
    [
      ['a', 2, 'mutual'],
      ['B', 1, 'follower'],
      ['C', 1, 'following'],
    ],
  )
  assert.deepEqual(g.circles, [])
  assert.deepEqual(g.introductions, [{ a: 'a', b: 'C', shared: ['root'] }])
})
test('mutual groups require both directions for every pair and are maximal', () => {
  const s = fixture()
  s.following.push(p('B'))
  s.outgoing.set('C', ['root', 'B'])
  s.outgoing.get('B')!.push('C')
  const g = analyze(s)
  assert.deepEqual(g.circles, [
    ['a', 'B', 'root'],
    ['B', 'C', 'root'],
  ])
  assert(!g.introductions.some((p) => p.a === 'B' && p.b === 'C'))
})
test('no recommendations that rely on a failed follow list', () => {
  const s = fixture()
  s.outgoing.delete('C')
  const g = analyze(s)
  assert(g.coverage.partial)
  assert.equal(g.introductions.length, 0)
})
test('Jaccard similarity uses owner and project, ignores duplicates and unrelated stars', () => {
  const s = fixture()
  const projects = (...names: string[]) => names.map((name) => ({ name, language: null }))
  s.stars.set('a', projects('one/app', 'two/app', 'ONE/APP'))
  s.stars.set('B', projects('one/app', 'three/app'))
  s.stars.set('C', projects('four/app'))
  s.stars.set('root', [])
  const g = analyze(s)
  assert.deepEqual(g.matches, [{ a: 'a', b: 'B', shared: ['one/app'], score: 1 / 3 }])
  assert.deepEqual(g.projects, [{ name: 'one/app', language: null, fans: ['a', 'B'] }])
  assert.equal(g.coverage.partial, false)
})
test('isolated and small networks return finite results', () => {
  const s = fixture()
  const g = analyze({
    ...s,
    followers: [],
    following: [],
    people: [],
    outgoing: new Map(),
    stars: new Map([['root', []]]),
  })
  for (const list of [g.links, g.matches, g.circles, g.introductions, g.projects])
    assert.deepEqual(list, [])
  assert(!g.coverage.partial)
})
test('clique ranking agrees with exhaustive subset enumeration over 100 seeded graphs', () => {
  let state = 42
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32
  for (let round = 0; round < 100; round++) {
    const nodes = 'abcdefgh'.split('')
    const graph = new Map(nodes.map((n) => [n, new Set<string>()]))
    for (const u of nodes)
      for (const v of nodes)
        if (u < v && random() < (round + 1) / 101) {
          graph.get(u)!.add(v)
          graph.get(v)!.add(u)
        }
    const expected: string[][] = []
    for (let mask = 1; mask < 2 ** nodes.length; mask++) {
      const group = nodes.filter((_, i) => mask & (1 << i))
      const adjacent = (n: string) => group.every((m) => n === m || graph.get(n)!.has(m))
      if (
        group.length >= 3 &&
        group.every(adjacent) &&
        !nodes.some((n) => !group.includes(n) && adjacent(n))
      )
        expected.push(group)
    }
    expected.sort((a, b) => b.length - a.length || a.join().localeCompare(b.join(), 'en'))
    assert.deepEqual(circles(graph), expected.slice(0, 5))
  }
})

test('a truncated following list cannot support an introduction', () => {
  const sample = fixture()
  assert.deepEqual(analyze(sample).introductions, [{ a: 'a', b: 'C', shared: ['root'] }])
  sample.incompleteFollows = new Set(['C'])
  const result = analyze(sample)
  assert.equal(result.introductions.length, 0)
  assert.equal(result.coverage.incompleteFollows, 1)
})
