import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { Plus, Minus, Scan, Move, Network, List, Maximize2, GitFork } from 'lucide-react'
import type { Report, Kind, Contact, Person } from '../lib/graph.ts'
import { avatar, Avatar, label, filters, Modal } from './ui.tsx'
type GraphProps = {
  data: Report
  focus: string[]
  select: (name: string) => void
  hover: (name: string) => void
}
type Point = { x: number; y: number }
type Node = Point & Person & { radius: number; kind: Kind | 'root'; showLabel: boolean }
const origin = { x: 0, y: 0 }
function layout(profile: Person, people: Contact[], w: number, h: number) {
  const small = w < 600,
    factor = Math.min(1, w / 520 + 0.03, h / 380)
  const center: Node = {
    ...profile,
    x: w / 2,
    y: h / 2 - 7,
    kind: 'root',
    radius: 33 * factor,
    showLabel: true,
  }
  const nodes: Node[] = [center]
  const total = people.length
  // Use an elliptical sunflower seed, then make room for photos and labels.
  // Every iteration is independent of wall time, so screenshots and zoom are stable.
  for (let i = 0; i < total; i++) {
    const p = people[i]
    const a = i * 2.39996 - 2.68
    const reach = (0.2 + 0.78 * Math.sqrt((i + 1) / total)) * (0.96 + 0.055 * Math.sin(i * 68))
    const r = (i < 4 ? 22 : i < 10 ? 18 : i < 18 ? 16 : 13) + 1.7 * Math.sin(i * 8)
    nodes.push({
      ...p,
      radius: r * factor,
      showLabel: i < (small ? 0 : w < 710 ? 3 : 6),
      x: w / 2 + Math.cos(a) * (w * 0.5 - 21) * reach,
      y: center.y + Math.sin(a) * (h * 0.5 - 13) * reach,
    })
  }
  // Push overlapping nodes and labels apart while keeping the root fixed.
  for (let step = 0; step < 28; step++) {
    for (let i = 1; i < nodes.length; i++) {
      const p = nodes[i]
      for (const q of nodes) {
        if (q === p) continue
        const dx = p.x - q.x,
          dy = p.y - q.y
        const d = Math.hypot(dx, dy) || 1
        const ideal = p.radius + q.radius + (q === center ? (small ? 34 : 51) : 26) * factor
        if (d < ideal) {
          p.x += (dx / d) * (ideal - d) * 0.28
          p.y += (dy / d) * (ideal - d) * 0.28
        }
        if (
          q.showLabel &&
          Math.abs(dx) <
            (q === center ? Math.min(130, q.login.length * 3.6 + 12) : 58 * factor) + p.radius &&
          dy > 0 &&
          dy < q.radius + p.radius + 34
        ) {
          p.y += 0.24 * (q.radius + p.radius + 34 - dy)
        }
      }
      const edge = p.radius + 13
      const safeWidth = p.showLabel ? Math.max(edge, p.login.length * 3.6 + 12) : edge
      p.x = Math.max(safeWidth, Math.min(w - safeWidth, p.x))
      p.y = Math.max(edge, Math.min(h - edge - (p.showLabel ? 24 : 0), p.y))
    }
  }
  return nodes
}
function Canvas({ data, focus, select, hover, people }: { people: Contact[] } & GraphProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ width: 800, height: 420 })
  const [pan, move] = useState(origin),
    [zoom, setZoom] = useState(1)
  const [positions, place] = useState<Record<string, Point>>({})
  const [unavailable, fail] = useState(new Set<number>())
  const [tip, setTip] = useState('')
  const drag = useRef<{ start: Point; base: Point; name?: string; moved: boolean; id: number } | null>(
    null,
  )
  useEffect(() => {
    const observer = new ResizeObserver(([r]) => {
      resize({ width: r.contentRect.width, height: r.contentRect.height })
      place({})
      move(origin)
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const { width: w, height: h } = size
  const nodes = useMemo(() => layout(data.profile, people, w, h), [people, data, w, h])
  const points = new Map(nodes.map((n) => [n.login, { ...n, ...positions[n.login] }]))
  const active = new Set(focus)
  const edgeList = new Map<string, [Node, Node]>()
  for (const [a, b] of data.links) {
    const p = points.get(a),
      q = points.get(b)
    if (!p || !q) continue
    if (!edgeList.has(b + '|' + a)) edgeList.set(a + '|' + b, [p, q])
    if (focus.length === 1) {
      if (focus[0] === a) active.add(b)
      if (focus[0] === b) active.add(a)
    }
  }
  function start(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || drag.current) return
    const name = (e.target as Element).closest('[data-person]')?.getAttribute('data-person') ?? undefined
    drag.current = {
      start: { x: e.clientX, y: e.clientY },
      base: name ? points.get(name)! : pan,
      name,
      moved: false,
      id: e.pointerId,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function motion(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    const dx = e.clientX - d.start.x,
      dy = e.clientY - d.start.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    d.moved = true
    if (d.name)
      place((prev) => ({ ...prev, [d.name!]: { x: d.base.x + dx / zoom, y: d.base.y + dy / zoom } }))
    else move({ x: d.base.x + dx, y: d.base.y + dy })
  }
  function end(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!d.moved && d.name) select(d.name)
    highlight('')
  }
  function highlight(login: string) {
    if (!drag.current) {
      hover(login)
      setTip(login)
    }
  }
  const change = (step: number) => setZoom((z) => Math.min(2.5, Math.max(0.6, z + step)))
  const reset = () => {
    move(origin)
    setZoom(1)
    place({})
  }
  return (
    <div className="canvas" ref={ref}>
      <svg
        width="100%"
        height="100%"
        aria-label="Interactive map of GitHub follows"
        onPointerDown={start}
        onPointerMove={motion}
        onPointerUp={end}
        onPointerCancel={() => {
          drag.current = null
          highlight('')
        }}
        onPointerLeave={() => highlight('')}
      >
        <defs>
          <clipPath id={'circle-' + Math.round(w)} clipPathUnits="objectBoundingBox">
            <circle cx=".5" cy=".5" r=".5" />
          </clipPath>
        </defs>
        <g
          transform={`translate(${w / 2 + pan.x},${h / 2 + pan.y}) scale(${zoom}) translate(${-w / 2},${-h / 2})`}
        >
          {[...edgeList.values()].map(([p, q]) => {
            const c = (p.kind === 'root' ? q : p).kind
            const d =
              focus.length === 1
                ? !focus.includes(p.login) && !focus.includes(q.login)
                : !active.has(p.login) || !active.has(q.login)
            const dim = focus.length > 0 && d
            const bend = ((p.id % 3) - 1) * 0.09
            return (
              <path
                key={p.login + '|' + q.login}
                stroke={`var(--${c})`}
                fill="none"
                strokeWidth={focus.length && !dim ? 2 : 1.35}
                opacity={
                  dim ? 0.05 : focus.length ? 0.68 : p.kind === 'root' || q.kind === 'root' ? 0.46 : 0.22
                }
                d={`M${p.x} ${p.y} Q ${(p.x + q.x) / 2 + (p.y - q.y) * bend} ${(p.y + q.y) / 2 + (q.x - p.x) * bend} ${q.x} ${q.y}`}
              />
            )
          })}
          {[...points.values()]
            .reverse()
            .sort((p, q) => Number(p.login === tip) - Number(q.login === tip))
            .map((p) => {
              const root = p.kind === 'root',
                hot = focus.includes(p.login),
                r = p.radius,
                tag = p.login === tip || hot || p.showLabel || zoom > 1.65
              const color = 'var(--' + p.kind + ')'
              const textSize = w < 520 ? 10 : 11.5
              const length = Math.min(w - 12, p.login.length * (textSize * 0.6) + 16)
              const x = Math.max(length / 2 + 2 - p.x, Math.min(0, w - length / 2 - p.x - 2))
              const y = p.y + r + 32 > h ? -r - 18 : r + 17
              return (
                <g
                  key={p.login}
                  transform={`translate(${p.x} ${p.y})`}
                  data-person={p.login}
                  role="button"
                  tabIndex={0}
                  className="vertex"
                  aria-label={'View @' + p.login}
                  opacity={focus.length && !active.has(p.login) ? 0.25 : 1}
                  onFocus={() => highlight(p.login)}
                  onBlur={() => highlight('')}
                  onPointerEnter={(e) => {
                    if (e.pointerType !== 'touch') highlight(p.login)
                  }}
                  onPointerLeave={() => highlight('')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      select(p.login)
                    }
                  }}
                >
                  {(hot || root) && <circle r={r + 12} fill={color} opacity=".13" />}
                  <circle
                    r={r + 2.6}
                    fill="var(--panel)"
                    stroke={color}
                    strokeWidth={root || hot ? 3.5 : 2.2}
                  />
                  <circle r={r} fill={color} opacity=".12" />
                  {unavailable.has(p.id) ? (
                    <text fill={color} textAnchor="middle" y="4" fontWeight="700">
                      {p.login[0].toUpperCase()}
                    </text>
                  ) : (
                    <image
                      href={avatar(p)}
                      clipPath={`url(#circle-${Math.round(w)})`}
                      x={-r}
                      y={-r}
                      height={r * 2}
                      width={r * 2}
                      onError={() => fail((prev) => new Set(prev).add(p.id))}
                    />
                  )}
                  {tag && (
                    <g pointerEvents="none" transform={`translate(${x} ${y})`}>
                      <rect
                        x={-length / 2}
                        y="-10.5"
                        width={length}
                        height="21"
                        rx="6"
                        stroke={root || hot ? color : 'var(--line)'}
                        fill={root || hot ? color : 'var(--panel)'}
                      />
                      <text
                        fill={root || hot ? 'white' : 'var(--ink)'}
                        textAnchor="middle"
                        y="4"
                        fontSize={textSize}
                        fontWeight="600"
                      >
                        {p.login}
                      </text>
                    </g>
                  )}
                </g>
              )
            })}
        </g>
      </svg>
      <div className="zoom">
        <button
          className="icon"
          aria-label="Zoom in"
          disabled={zoom >= 2.5}
          onClick={() => change(0.25)}
        >
          <Plus />
        </button>
        <button
          className="icon"
          aria-label="Zoom out"
          disabled={zoom <= 0.6}
          onClick={() => change(-0.25)}
        >
          <Minus />
        </button>
        <button className="icon" aria-label="Reset map" onClick={reset}>
          <Scan />
        </button>
      </div>
      <span className="hint">
        <Move size={13} />
        Drag to move · Select to inspect
      </span>
    </div>
  )
}

export function NetworkMap(props: GraphProps) {
  const { data, select } = props
  const [filter, setFilter] = useState<Kind | null>(null)
  const [list, showList] = useState(false),
    [expanded, expand] = useState(false)
  const people = useMemo(() => data.people.filter((p) => !filter || p.kind === filter), [data, filter])
  const content = (
    <>
      {list ? (
        <div className="peopleList">
          {people.map((p) => (
            <button key={p.login} onClick={() => select(p.login)}>
              <Avatar person={p} />
              <strong>{p.login}</strong>
              <span>
                <i style={{ background: 'var(--' + p.kind + ')' }} />
                {label[p.kind]}
              </span>
              <small>{p.inbound} inbound</small>
            </button>
          ))}
          {!people.length && <p>No connections to display.</p>}
        </div>
      ) : (
        <Canvas key={filter ?? 'all'} {...props} people={people} />
      )}
      <div className="legend">
        {filters.map((type) => (
          <button
            key={type}
            aria-pressed={type === filter}
            disabled={!data.people.some((p) => p.kind === type)}
            onClick={() => setFilter(filter === type ? null : type)}
          >
            <i style={{ background: 'var(--' + type + ')' }} />
            {label[type]}
            {type === 'following' ? '' : 's'} <b>{data.people.filter((p) => p.kind === type).length}</b>
          </button>
        ))}
        <span className="linkcount">
          <GitFork size={15} />
          {
            data.links.filter(([a, b]) =>
              [a, b].every((s) => s === data.profile.login || people.some((p) => p.login === s)),
            ).length
          }{' '}
          follows
        </span>
      </div>
    </>
  )
  return (
    <section className="panel map">
      <div className="row panelHead">
        <h2>
          <Network />
          Network map
        </h2>
        <div className="row tools">
          <div className="switch">
            <button aria-label="Map view" aria-pressed={!list} onClick={() => showList(false)}>
              <Network size={16} />
              Map
            </button>
            <button aria-label="List view" aria-pressed={list} onClick={() => showList(true)}>
              <List size={17} />
              List
            </button>
          </div>
          <button aria-label="Expand network" className="icon" onClick={() => expand(true)}>
            <Maximize2 size={17} />
          </button>
        </div>
      </div>
      {expanded ? (
        <Modal wide heading="Network map" close={() => expand(false)}>
          {content}
        </Modal>
      ) : (
        content
      )}
    </section>
  )
}
