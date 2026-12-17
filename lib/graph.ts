export type Person = { login: string; id: number }
export type Profile = Person & { name: string; followers: number; following: number; repos: number }
export type Repository = { name: string; language: string | null }
export type Sample = {
  profile: Profile
  followers: Person[]
  following: Person[]
  people: Person[]
  // Missing entries mean unavailable, distinct from a successful empty response.
  outgoing: Map<string, string[]>
  stars: Map<string, Repository[]>
}
export type Kind = 'mutual' | 'following' | 'follower'
export type Contact = Person & { kind: Kind; inbound: number; outbound: number }
export type Pair = { a: string; b: string; shared: string[] }
export type Report = {
  profile: Profile
  people: Contact[]
  links: [string, string][]
  circles: string[][]
  matches: (Pair & { score: number })[]
  introductions: Pair[]
  projects: (Repository & { fans: string[] })[]
  captured: string
  coverage: { followers: number; following: number; outgoing: number; stars: number; partial: boolean }
}

export function parseLogin(value: string) {
  const raw = value.trim().replace(/^@/, '')
  // Existing accounts such as LingDong- predate the current signup restrictions.
  return /^(?!-)(?!.*--)[a-zA-Z0-9-]{1,39}$/.test(raw) ? raw.toLowerCase() : null
}
const key = (s: string) => s.toLowerCase()
function order(a: string, b: string) {
  const left = key(a),
    right = key(b)
  return left < right ? -1 : left > right ? 1 : 0
}
const names = (people: Person[]) => {
  const result = new Map<string, Person>()
  for (const person of people) if (!result.has(key(person.login))) result.set(key(person.login), person)
  return result
}

// Round-robin across the three observed groups so a large group cannot
// crowd the others out. Follow lists can overlap, repeat or differ in casing.
export function selectPeople(root: string, followers: Person[], following: Person[], limit: number) {
  const incoming = names(followers),
    outgoing = names(following)
  incoming.delete(key(root))
  outgoing.delete(key(root))
  const mutual: Person[] = [],
    sent: Person[] = [],
    received: Person[] = []
  for (const [name, p] of outgoing) (incoming.has(name) ? mutual : sent).push(p)
  for (const [name, p] of incoming) if (!outgoing.has(name)) received.push(p)
  const selected: Person[] = []
  const groups = [mutual, sent, received]
  for (let i = 0; i < Math.max(...groups.map((g) => g.length)); i++) {
    for (const group of groups) {
      if (selected.length === limit) return selected
      if (group[i]) selected.push(group[i])
    }
  }
  return selected
}

// Pivoted Bron–Kerbosch on at most 31 nodes. Keep the top five maximal
// reciprocal groups instead of materializing and sorting all maximal cliques.
export function circles(mutual: Map<string, Set<string>>) {
  const top: string[][] = []
  const intersection = (list: Set<string>, withSet: Set<string>) =>
    new Set([...list].filter((n) => withSet.has(n)))
  function expand(group: string[], possible: Set<string>, excluded: Set<string>) {
    if (group.length + possible.size < (top[4]?.length ?? 3)) return
    if (!possible.size && !excluded.size) {
      top.push(group.slice().sort(order))
      top.sort((a, b) => b.length - a.length || order(a.join(','), b.join(',')))
      if (top.length > 5) top.pop()
      return
    }
    let skip = new Set<string>(),
      best = -1
    for (const p of [...possible, ...excluded]) {
      const neighbors = mutual.get(p)!
      let count = 0
      for (const n of possible) if (neighbors.has(n)) count++
      if (count > best) {
        best = count
        skip = neighbors
      }
    }
    for (const v of possible) {
      if (skip.has(v)) continue
      const adjacent = mutual.get(v)!
      expand([...group, v], intersection(possible, adjacent), intersection(excluded, adjacent))
      possible.delete(v)
      excluded.add(v)
    }
  }
  expand([], new Set(mutual.keys()), new Set())
  return top
}

// Index by shared evidence. Only pairs with at least one common item are generated.
function pairs(
  index: Map<string, Set<string>>,
  allowed: (a: string, b: string) => boolean = () => true,
) {
  const counts = new Map<string, Pair>()
  for (const [item, nodes] of index) {
    const list = [...nodes].sort(order)
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i],
          b = list[j]
        if (!allowed(a, b)) continue
        const k = a + '|' + b
        let pair = counts.get(k)
        if (!pair) {
          pair = { a, b, shared: [] }
          counts.set(k, pair)
        }
        pair.shared.push(item)
      }
  }
  return [...counts.values()]
}
function byEvidence(x: Pair, y: Pair) {
  return y.shared.length - x.shared.length || order(x.a, y.a) || order(x.b, y.b)
}

export function analyze(input: Sample, captured = new Date().toISOString()): Report {
  const { profile, people, followers, following, outgoing, stars } = input
  const root = profile.login
  const users = names([profile, ...people])
  const lists = () => new Map([...users.values()].map((p) => [p.login, new Set<string>()]))
  const out = lists(),
    incoming = lists(),
    mutual = lists()
  function add(a: string, b: string) {
    const from = users.get(key(a))?.login,
      to = users.get(key(b))?.login
    if (!from || !to || from === to) return
    out.get(from)!.add(to)
    incoming.get(to)!.add(from)
  }
  for (const p of following) add(root, p.login)
  for (const p of followers) add(p.login, root)
  for (const [a, targets] of outgoing) for (const b of targets) add(a, b)

  const links: Report['links'] = []
  for (const [a, targets] of out)
    for (const b of targets) {
      links.push([a, b])
      if (out.get(b)!.has(a)) mutual.get(a)!.add(b)
    }
  const contacts = people
    .map((p): Contact => ({
      ...p,
      inbound: incoming.get(p.login)!.size,
      outbound: out.get(p.login)!.size,
      kind: mutual.get(root)!.has(p.login)
        ? 'mutual'
        : out.get(root)!.has(p.login)
          ? 'following'
          : 'follower',
    }))
    .sort((a, b) => b.inbound - a.inbound || b.outbound - a.outbound || order(a.login, b.login))

  const fanIndex = new Map<string, Set<string>>(),
    projects = new Map<string, Repository>()
  const totals = new Map<string, number>()
  for (const [user, items] of stars) {
    const person = users.get(key(user))
    if (!person) continue
    const unique = new Set<string>()
    for (const item of items) {
      const id = key(item.name)
      if (unique.has(id)) continue
      unique.add(id)
      if (!projects.has(id)) projects.set(id, item)
      const name = projects.get(id)!.name
      if (!fanIndex.has(name)) fanIndex.set(name, new Set())
      fanIndex.get(name)!.add(person.login)
    }
    totals.set(person.login, unique.size)
  }
  const matches = pairs(fanIndex)
    .map((pair) => {
      const common = pair.shared.length
      return { ...pair, score: common / (totals.get(pair.a)! + totals.get(pair.b)! - common) }
    })
    .sort((a, b) => b.score - a.score || byEvidence(a, b))
    .slice(0, 10)
  const introductions = pairs(
    out,
    (a, b) =>
      a !== root &&
      b !== root &&
      outgoing.has(a) &&
      outgoing.has(b) &&
      !out.get(a)!.has(b) &&
      !out.get(b)!.has(a),
  )
    .sort(byEvidence)
    .slice(0, 10)
  const popular = [...fanIndex]
    .filter(([, fans]) => fans.size >= 2)
    .map(([name, fans]) => ({ ...projects.get(key(name))!, fans: [...fans].sort(order) }))
    .sort((a, b) => b.fans.length - a.fans.length || order(a.name, b.name))
    .slice(0, 10)
  return {
    profile,
    people: contacts,
    links,
    circles: circles(mutual),
    matches,
    introductions,
    projects: popular,
    captured,
    coverage: {
      followers: followers.length,
      following: following.length,
      outgoing: outgoing.size,
      stars: stars.size,
      partial: outgoing.size < people.length || stars.size < people.length + 1,
    },
  }
}
