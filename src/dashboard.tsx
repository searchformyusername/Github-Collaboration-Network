import { useState } from 'react'
import { ArrowRight, Check, Link2, AlertCircle, Info } from 'lucide-react'
import { Avatar, UserLink, Modal } from './ui.tsx'
import type { Report } from '../lib/graph.ts'
import { Insights, Explore } from './insights.tsx'
import { NetworkMap } from './map.tsx'

function PersonInfo({
  data,
  login,
  inspect,
  explore,
}: {
  data: Report
  login: string
  inspect: (name: string) => void
  explore: (name: string) => void
}) {
  const who = data.people.find((p) => p.login === login) ?? data.profile
  const adjacent = data.links.filter((l) => l.includes(login))
  const from = adjacent.filter((l) => l[1] === login).map((l) => l[0]),
    to = adjacent.filter((l) => l[0] === login).map((l) => l[1])
  return (
    <div className="guide">
      <div className="account">
        <Avatar key={who.login} person={who} size={48} />
        <UserLink login={who.login} />
      </div>
      <p>
        {from.length} incoming and {to.length} outgoing follows in this network.
      </p>
      {who.organization && <p>Organization · Open its GitHub profile to explore its projects.</p>}
      {login !== data.profile.login && !who.organization && (
        <button className="primary" onClick={() => explore(login)}>
          Explore this account <ArrowRight size={16} />
        </button>
      )}
      <h3>Connections in this network</h3>
      <div className="members">
        {[...new Set([...from, ...to])].map((name) => (
          <button key={name} onClick={() => inspect(name)}>
            <Avatar person={data.people.find((p) => p.login === name) ?? data.profile} size={32} />
            <strong>{name}</strong>
            <small>
              {from.includes(name)
                ? to.includes(name)
                  ? 'Mutual'
                  : 'Follows ' + login
                : 'Followed by ' + login}
            </small>
          </button>
        ))}
      </div>
    </div>
  )
}

export function Dashboard({
  data,
  example,
  explore,
  guide,
}: {
  data: Report
  example: boolean
  explore: (s: string) => void
  guide: () => void
}) {
  const [selected, inspect] = useState('')
  const [expanded, expand] = useState(false)
  const [focus, highlight] = useState<string[]>([])
  const [copied, copy] = useState(false)
  const [manual, setManual] = useState('')
  const { profile: p, coverage: c } = data
  const actions = { data, inspect, highlight }
  async function share() {
    try {
      await navigator.clipboard.writeText(location.href)
      copy(true)
      setTimeout(() => copy(false), 2000)
    } catch {
      setManual(location.href)
    }
  }
  return (
    <>
      <div className="profile row">
        <div className="account">
          <Avatar person={p} size={65} />
          <div>
            <div className="identity">
              <h1>{p.name}</h1>
              {example && <span className="example">Example</span>}
            </div>
            <UserLink login={p.login} />
          </div>
        </div>
        <div className="stats">
          {[
            [p.followers, 'Followers'],
            [p.following, 'Following'],
            [p.repos, 'Repositories'],
          ].map(([n, text]) => (
            <div key={text}>
              <strong>{n.toLocaleString('en-US')}</strong>
              {text}
            </div>
          ))}
        </div>
        <button
          className="secondary share"
          onClick={share}
          aria-label={copied ? 'Network link copied' : 'Share this network'}
        >
          {copied ? <Check /> : <Link2 />}
          <span>{copied ? 'Copied' : 'Share'}</span>
        </button>
      </div>
      {!data.people.length && (
        <div className="notice" role="status">
          <Info size={18} />
          GitHub returned no public connections. An account can have hidden activity or no follows.
        </div>
      )}
      {c.limited && (
        <div role="status" className="loading">
          <Info size={18} />
          Showing 500 unique connections from this larger network.
        </div>
      )}
      {c.stale && (
        <div role="status" className="loading">
          <Info size={18} />
          GitHub is rate limiting live searches. Showing the last successful result for @{p.login}.
        </div>
      )}
      {c.partial && (
        <div role="status" className="notice">
          <AlertCircle size={18} />
          <span>
            Partial results. {c.directIncomplete && 'Some direct connections were unavailable. '}
            {c.circlesLimited && 'The circle search reached its work limit. '}
            GitHub returned {c.outgoing} of {data.people.length} follow lists and {c.stars} of{' '}
            {data.people.length + 1} star lists.
          </span>
        </div>
      )}
      <div className="grid">
        <NetworkMap
          data={data}
          select={inspect}
          focus={focus}
          hover={(s) => highlight(s ? [s] : [])}
          expanded={expanded}
          expand={expand}
        />
        <Insights {...actions} guide={guide} />
      </div>
      <Explore {...actions} />
      {c.uncheckedPairs ? (
        <p className="coverage">
          This saved map includes all {data.people.length} direct connections. GitHub restricted access
          to one follower list, leaving {c.uncheckedPairs} possible follows unconfirmed.
        </p>
      ) : (
        c.incompleteFollows > 0 && (
          <p className="coverage">
            {c.incompleteFollows}{' '}
            {c.incompleteFollows === 1
              ? 'account has an incomplete follow list'
              : 'accounts have incomplete follow lists'}
            . GitGram checks up to 500 follows per connection and skips introductions for these accounts.
          </p>
        )
      )}
      <footer>
        <button className="inline" onClick={guide}>
          <Info size={15} />
          How this network works
        </button>
        <span>
          Public GitHub data ·{' '}
          {new Date(data.captured).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })}
        </span>
      </footer>
      {selected && (
        <Modal
          heading="Account details"
          close={() => {
            inspect('')
            highlight([])
          }}
        >
          <PersonInfo
            key={selected}
            data={data}
            login={selected}
            inspect={inspect}
            explore={(s) => {
              inspect('')
              expand(false)
              highlight([])
              explore(s)
            }}
          />
        </Modal>
      )}
      {manual && (
        <Modal heading="Share this network" close={() => setManual('')}>
          <input
            aria-label="Network URL"
            className="shareUrl"
            readOnly
            onFocus={(e) => e.target.select()}
            value={manual}
          />
        </Modal>
      )}
    </>
  )
}
