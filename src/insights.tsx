import { useState } from 'react'
import {
  ArrowRight,
  Link2,
  ArrowUpRight,
  ChartNoAxesColumn,
  ChevronRight,
  Star,
  BookMarked,
  UserRoundPlus,
  Info,
  ChevronDown,
} from 'lucide-react'
import { Avatar, UserLink, Modal, Empty } from './ui.tsx'
import type { Report, Pair } from '../lib/graph.ts'

const github = 'https://github.com/'
type Actions = { data: Report; inspect: (login: string) => void; highlight: (members: string[]) => void }
function Faces({ names, data }: { names: string[]; data: Report }) {
  return (
    <span className="faces" title={names.join(', ')}>
      {names.slice(0, 5).map((name) => (
        <Avatar
          key={name}
          person={data.people.find((p) => p.login === name) ?? data.profile}
          size={29}
        />
      ))}
      {names.length > 5 && <b>+{names.length - 5}</b>}
    </span>
  )
}
export function Insights({ data, inspect, highlight, guide }: Actions & { guide: () => void }) {
  const [tab, change] = useState('Top people')
  const [group, open] = useState<string[] | null>(null)
  const [pair, details] = useState<Pair | null>(null)
  const top = data.people.filter((p) => p.inbound > 0).slice(0, 5)
  return (
    <section className="panel insights">
      <div className="row panelHead">
        <h2>
          <ChartNoAxesColumn />
          Network insights
        </h2>
        <button className="icon" aria-label="About these insights" onClick={guide}>
          <Info size={17} />
        </button>
      </div>
      <div className="tabs">
        {['Top people', 'Circles', 'Similar'].map((t) => (
          <button
            key={t}
            aria-pressed={t === tab}
            onClick={() => {
              change(t)
              highlight([])
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === 'Top people' ? (
        <>
          <p className="caption">Most followed by people in this network</p>
          <div className="ranks">
            {top.map((p, i) => (
              <button
                key={p.login}
                className="rank"
                onMouseEnter={() => highlight([p.login])}
                onMouseLeave={() => highlight([])}
                onFocus={() => highlight([p.login])}
                onBlur={() => highlight([])}
                onClick={() => inspect(p.login)}
              >
                <small>{i + 1}</small>
                <Avatar person={p} size={38} />
                <span className="rankInfo">
                  <strong>{p.login}</strong>
                  <span className="meter">
                    <i style={{ width: (p.inbound / top[0].inbound) * 100 + '%' }} />
                  </span>
                </span>
                <span className="number">{p.inbound}</span>
              </button>
            ))}
            {!top.length && <Empty>No incoming follows observed for neighbors in this sample.</Empty>}
          </div>
          <button
            className="bottomLink"
            onClick={() => open(data.people.map((p) => p.login))}
            disabled={!data.people.length}
          >
            View all {data.people.length} connections <ArrowRight size={16} />
          </button>
        </>
      ) : tab === 'Circles' ? (
        <>
          <p className="caption">Groups where everyone follows each other</p>
          <div className="ranks">
            {data.circles.map((members) => (
              <button
                key={members.join(',')}
                className="group"
                onMouseEnter={() => highlight(members)}
                onMouseLeave={() => highlight([])}
                onClick={() => open(members)}
              >
                <Faces names={members} data={data} />
                <strong>{members.length} people</strong>
                <ChevronRight size={15} />
              </button>
            ))}
            {!data.circles.length && <Empty>No complete circles of three or more in this sample.</Empty>}
          </div>
        </>
      ) : (
        <>
          <p className="caption">Highest overlap in public starred repositories</p>
          <div className="ranks similar">
            {data.matches.slice(0, 5).map((p) => (
              <button
                className="group"
                key={p.a + '|' + p.b}
                onClick={() => details(p)}
                onMouseEnter={() => highlight([p.a, p.b])}
                onMouseLeave={() => highlight([])}
              >
                <Faces names={[p.a, p.b]} data={data} />
                <span className="pair">
                  {p.a}
                  <br />
                  {p.b}
                </span>
                <strong>{(p.score * 100).toFixed(1)}%</strong>
              </button>
            ))}
            {!data.matches.length && <Empty>No shared stars found in this sample.</Empty>}
          </div>
        </>
      )}
      {group && (
        <Modal
          heading={group.length === data.people.length ? 'All connections' : 'Mutual circle'}
          close={() => open(null)}
        >
          <div className="members">
            {group.map((name) => (
              <button
                key={name}
                onClick={() => {
                  open(null)
                  inspect(name)
                }}
              >
                <Avatar person={data.people.find((p) => p.login === name) ?? data.profile} />
                <strong>{name}</strong>
                <ChevronRight size={16} />
              </button>
            ))}
          </div>
        </Modal>
      )}
      {pair && (
        <Modal heading="Shared interests" close={() => details(null)}>
          <div className="guide">
            <p>
              <UserLink login={pair.a} /> and <UserLink login={pair.b} /> both starred{' '}
              {pair.shared.length} public {pair.shared.length === 1 ? 'repository' : 'repositories'} in
              this sample.
            </p>
            {pair.shared.map((name) => (
              <a
                className="projectLink"
                key={name}
                href={github + name}
                target="_blank"
                rel="noreferrer"
              >
                {name}
                <ArrowUpRight size={16} />
              </a>
            ))}
          </div>
        </Modal>
      )}
    </section>
  )
}
export function Explore({ data, highlight, inspect }: Actions) {
  const [evidence, explain] = useState<Pair | null>(null)
  const [more, setMore] = useState(false)
  const [mode, setMode] = useState('Shared projects')
  const projects = mode === 'Shared projects'
  const items = projects ? data.projects : data.introductions
  return (
    <section className="discover">
      <div className="row">
        <div className="discoverTabs">
          {['Shared projects', 'Introductions'].map((s, i) => (
            <button
              key={s}
              aria-pressed={s === mode}
              onClick={() => {
                setMore(false)
                setMode(s)
              }}
            >
              {i ? <UserRoundPlus /> : <BookMarked />}
              {s}
            </button>
          ))}
        </div>
        {items.length > 3 && (
          <button className="inline toggleMore" onClick={() => setMore(!more)}>
            {more ? 'Show less' : 'View all ' + items.length}
            <ChevronDown size={15} style={{ rotate: more ? '180deg' : '0deg' }} />
          </button>
        )}
      </div>
      <div className="recommendations">
        {items.slice(0, more ? 10 : 3).map((item) =>
          'fans' in item ? (
            <a
              className="panel project"
              href={github + item.name}
              target="_blank"
              rel="noreferrer"
              onMouseEnter={() => highlight(item.fans)}
              onMouseLeave={() => highlight([])}
              key={item.name}
            >
              <div className="row">
                <span>
                  <BookMarked size={18} />
                  {item.name}
                </span>
                <ArrowUpRight size={16} />
              </div>
              <div className="row">
                <Faces data={data} names={item.fans} />
                <small>
                  <Star size={14} />
                  {item.fans.length} shared stars
                </small>
                {item.language && <small className="language">{item.language}</small>}
              </div>
            </a>
          ) : (
            <div
              key={item.a + '|' + item.b}
              className="panel project intro"
              onMouseEnter={() => highlight([item.a, item.b])}
              onMouseLeave={() => highlight([])}
            >
              <div className="row">
                <button onClick={() => inspect(item.a)}>{item.a}</button>
                <Link2 size={16} />
                <button onClick={() => inspect(item.b)}>{item.b}</button>
              </div>
              <button className="evidence" onClick={() => explain(item)}>
                <Faces names={item.shared} data={data} />
                <small>
                  {item.shared.length} shared {item.shared.length === 1 ? 'follower' : 'followers'}
                </small>
                <ChevronRight size={15} />
              </button>
            </div>
          ),
        )}
      </div>
      {evidence && (
        <Modal heading="Why this introduction?" close={() => explain(null)}>
          <div className="guide">
            <p>
              These accounts follow both <UserLink login={evidence.a} /> and{' '}
              <UserLink login={evidence.b} />. Neither account appeared in the other’s sampled follow
              list.
            </p>
            <div className="members">
              {evidence.shared.map((login) => (
                <button
                  key={login}
                  onClick={() => {
                    explain(null)
                    inspect(login)
                  }}
                >
                  <Avatar person={data.people.find((p) => p.login === login) ?? data.profile} />
                  <strong>{login}</strong>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          </div>
        </Modal>
      )}
      {!items.length && (
        <Empty>
          {projects
            ? 'No public projects were starred by two or more accounts in this sample.'
            : 'No unconnected pairs with shared followers were found.'}
        </Empty>
      )}
    </section>
  )
}
