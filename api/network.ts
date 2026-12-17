import { collect, Problem } from '../lib/github.ts'
import { parseLogin } from '../lib/graph.ts'
import type { Report } from '../lib/graph.ts'

// A dense network of 501 accounts can exceed Vercel's buffered response limit.
// Stream the same JSON shape in chunks, without dropping links.
function largeReport({ links, ...details }: Report) {
  const encoder = new TextEncoder()
  let offset = 0
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify(details).slice(0, -1) + ',"links":['))
    },
    pull(controller) {
      const batch = links.slice(offset, offset + 4096)
      const prefix = offset ? ',' : ''
      offset += batch.length
      const end = offset === links.length
      controller.enqueue(encoder.encode(prefix + JSON.stringify(batch).slice(1, -1) + (end ? ']}' : '')))
      if (end) controller.close()
    },
  })
}

export function endpoint(load: (name: string) => Promise<Report>) {
  type Entry = { until: number; data: Report }
  const cache = new Map<string, Entry & { fallback?: Entry }>()
  const pending = new Map<string, Promise<Report>>()
  const active = new Set<string>()
  const starts = new Map<string, number[]>()
  return async (request: Request) => {
    const json = (body: Report | { error: string }, status = 200, age = 0, retryAt?: number) => {
      const init = {
        status,
        headers: {
          'Content-Type': 'application/json',
          ...(retryAt
            ? { 'Retry-After': String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000))) }
            : {}),
          'Cache-Control': age
            ? 'public, max-age=0, s-maxage=' + age + ', stale-while-revalidate=60'
            : 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...(status === 405 ? { Allow: 'GET' } : {}),
        },
      }
      return 'links' in body && body.links.length > 40000
        ? new Response(largeReport(body), init)
        : Response.json(body, init)
    }
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405)
    const name = parseLogin(new URL(request.url).searchParams.get('user') ?? '')
    if (!name) return json({ error: 'Enter a valid GitHub username.' }, 400)
    const cached = cache.get(name)
    if (cached && cached.until > Date.now())
      return json(cached.data, 200, Math.ceil((cached.until - Date.now()) / 1000))
    // Fall back only to a recent successful report for the same public profile.
    let lastGood = cached?.data.coverage.partial ? cached.fallback : cached
    const onLimit = (retryAt?: number) => {
      if (!lastGood || Date.now() - lastGood.until > 50 * 60000) return
      return { ...lastGood.data, coverage: { ...lastGood.data.coverage, stale: true, retryAt } }
    }
    let result = pending.get(name)
    if (!result) {
      if (pending.size >= 4)
        return json({ error: 'GitGram is busy. Please retry in a few seconds.' }, 503)
      // Vercel sets this header. The local server supplies the socket address.
      // Cache hits and joins of an in-flight search consume no GitHub quota.
      const client = request.headers.get('x-vercel-forwarded-for') || 'local'
      const now = Date.now()
      if (active.has(client))
        return json({ error: 'A search is already running for this address.' }, 429, 0, now + 10000)
      for (const [key, times] of starts) {
        if (times[times.length - 1] <= now - 60000) starts.delete(key)
      }
      const recent = (starts.get(client) ?? []).filter((time) => time > now - 60000)
      if (recent.length >= 4)
        return json({ error: 'Too many live searches from this address.' }, 429, 0, recent[0] + 60000)
      if (!recent.length && starts.size >= 1024)
        return json({ error: 'GitGram is busy. Please retry shortly.' }, 503)
      starts.set(client, [...recent, now])
      active.add(client)
      result = Promise.resolve()
        .then(() => load(name))
        .then((data) => {
          // A login can be reassigned. Never reuse its previous owner's graph.
          if (lastGood && lastGood.data.profile.id !== data.profile.id) {
            cache.delete(name)
            lastGood = undefined
          }
          if (data.coverage.retryAt) return onLimit(data.coverage.retryAt) ?? data
          const ttl = data.coverage.partial ? 30 : 600
          cache.delete(name)
          // A short-lived partial refresh must not reset the last complete report's age.
          const fallback =
            data.coverage.partial &&
            lastGood &&
            Date.now() - lastGood.until <= 50 * 60000 &&
            data.links.length + lastGood.data.links.length <= 500000
              ? lastGood
              : undefined
          let links = data.links.length + (fallback?.data.links.length ?? 0)
          let reports = fallback ? 2 : 1
          for (const item of cache.values()) {
            links += item.data.links.length + (item.fallback?.data.links.length ?? 0)
            reports += item.fallback ? 2 : 1
          }
          for (const [key, item] of cache) {
            if (reports <= 64 && links <= 500000) break
            links -= item.data.links.length + (item.fallback?.data.links.length ?? 0)
            reports -= item.fallback ? 2 : 1
            cache.delete(key)
          }
          cache.set(name, { data, until: Date.now() + ttl * 1000, fallback })
          return data
        })
        .finally(() => {
          pending.delete(name)
          active.delete(client)
        })
      pending.set(name, result)
    }
    try {
      const data = await result
      if (data.coverage.retryAt || data.coverage.stale) return json(data, 200, 0, data.coverage.retryAt)
      return json(data, 200, data.coverage.partial ? 30 : 600)
    } catch (e) {
      if (e instanceof Problem && [403, 404, 422].includes(e.status)) cache.delete(name)
      if (e instanceof Problem && e.status === 429) {
        const stale = onLimit(e.retryAt)
        return stale ? json(stale, 200, 0, e.retryAt) : json({ error: e.message }, 429, 0, e.retryAt)
      }
      return e instanceof Problem
        ? json({ error: e.message }, e.status, 0, e.retryAt)
        : json({ error: 'Could not load this network. Please try again.' }, 502)
    }
  }
}
// Reuse GitHub cooldowns across searches in this function instance.
const cooldown = {}
export default {
  fetch: endpoint((name) => collect(name, process.env.GITHUB_TOKEN, fetch, undefined, cooldown)),
}
