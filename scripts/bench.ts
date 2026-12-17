import { strict as assert } from 'node:assert'
import { analyze } from '../lib/graph.ts'
import type { Sample } from '../lib/graph.ts'

// Same formula as scripts/legacy_bench.py. No network, parsing or startup in either timer.
function makeSample(n: number): Sample {
  const profile = { login: 'root', name: 'Root', id: 900, followers: n, following: n, repos: 0 }
  const people = Array.from({ length: n }, (_, id) => ({ id, login: 'person' + id }))
  const outgoing = new Map<string, string[]>()
  const stars: Sample['stars'] = new Map([['root', []]])
  for (const p of people) {
    outgoing.set(p.login, [
      'root',
      ...people.filter((q) => p.id !== q.id && (p.id * 17 + q.id * 11) % 31 < 6).map((q) => q.login),
    ])
    stars.set(
      p.login,
      Array.from({ length: 50 }, (_, j) => ({
        name: 'org/repo' + ((p.id * 37 + j * 11) % 701),
        language: null,
      })),
    )
  }
  return { profile, people, followers: people, following: people, outgoing, stars }
}
const size = Number(process.argv[2] ?? 30)
assert([30, 242, 500].includes(size), 'Choose a fixture size of 30, 242 or 500')
const input = makeSample(size)
const runs = size === 30 ? 100 : 20
const warmup = size === 30 ? 20 : 3
let edges = 0
const timings: number[] = []
for (let i = 0; i < runs + warmup; i++) {
  const start = performance.now()
  const report = analyze(input)
  const elapsed = performance.now() - start
  edges = report.links.length
  assert.equal(report.people.length, size)
  assert.equal(report.projects.length, 10)
  assert.equal(report.matches.length, 10)
  assert.equal(report.introductions.length, 10)
  if (i >= warmup) timings.push(elapsed)
}
timings.sort((a, b) => a - b)
console.log(
  process.version,
  size,
  'connections,',
  edges,
  'directed edges. Median',
  ((timings[runs / 2 - 1] + timings[runs / 2]) / 2).toFixed(3),
  'ms, p95',
  timings[runs * 0.95 - 1].toFixed(3),
  'ms',
)
