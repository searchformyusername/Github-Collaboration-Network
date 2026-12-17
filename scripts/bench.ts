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
const input = makeSample(30)
let edges = 0
const timings: number[] = []
for (let i = 0; i < 120; i++) {
  const start = performance.now()
  const report = analyze(input)
  const elapsed = performance.now() - start
  edges = report.links.length
  assert.equal(report.people.length, 30)
  assert.equal(report.projects.length, 10)
  assert.equal(report.matches.length, 10)
  assert.equal(report.introductions.length, 10)
  if (i >= 20) timings.push(elapsed)
}
timings.sort((a, b) => a - b)
console.log(
  process.version,
  edges,
  'directed edges. Median',
  ((timings[49] + timings[50]) / 2).toFixed(3),
  'ms, p95',
  timings[94].toFixed(3),
  'ms',
)
