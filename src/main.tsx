import { createRoot } from 'react-dom/client'
import { useRef, useState, useEffect } from 'react'
import type { FormEvent } from 'react'
import {
  BookOpen,
  ArrowRight,
  Search,
  Moon,
  Sun,
  ArrowUpRight,
  LoaderCircle,
  AlertCircle,
  X,
} from 'lucide-react'
import { source, Github, Modal, Empty } from './ui.tsx'
import { parseLogin } from '../lib/graph.ts'
import type { Report } from '../lib/graph.ts'
import { Dashboard } from './dashboard.tsx'
import '@fontsource-variable/inter/index.css'
import './style.css'

function Guide() {
  return (
    <div className="guide">
      <p>
        Enter a public GitHub username to explore that account’s network. Select any portrait to see its
        connections. Drag to move the map or use the list for keyboard navigation.
      </p>
      <h3>Where the data comes from</h3>
      <p>
        GitGram reads public followers and following, removes duplicates and maps up to 500 connections.
        On larger networks it takes turns picking mutuals, accounts followed and followers.
      </p>
      <p>
        Live searches use up to 500 follows per connection and 50 recent public stars per account. Large
        networks can take a few minutes. GitHub can hide data or limit requests, so a missing link does
        not prove two people are unconnected. Results are cached for up to 10 minutes.
      </p>
      <h3>What the results mean</h3>
      <ul>
        <li>
          <strong>Top connections</strong> rank accounts by incoming follows from other accounts on this
          map. The center account is excluded from the ranking.
        </li>
        <li>
          <strong>Circles</strong> are groups of three or more where every pair follows each other. The
          five largest maximal groups can overlap.
        </li>
        <li>
          <strong>Similar interests</strong> uses the number of shared starred projects divided by the
          total distinct projects starred by either account.
        </li>
        <li>
          <strong>Introductions</strong> are pairs followed by the same people with no observed direct
          follow in either direction.
        </li>
        <li>
          <strong>Shared projects</strong> are public repositories starred by at least two accounts here.
          Stars and follows indicate interest, not proof of collaboration.
        </li>
      </ul>
      <a className="inline" href={source} target="_blank" rel="noreferrer">
        Read the source <ArrowUpRight size={15} />
      </a>
    </div>
  )
}

function readTheme() {
  try {
    return localStorage.getItem('gitgram-theme') === 'dark'
  } catch {
    return false
  }
}
function App() {
  const [dark, setDark] = useState(readTheme)
  const [guide, showGuide] = useState(false),
    [input, setInput] = useState('')
  const [data, show] = useState<Report | null>(null),
    [isExample, example] = useState(true)
  const [loading, start] = useState(''),
    [error, fail] = useState('')
  const request = useRef<AbortController | null>(null),
    field = useRef<HTMLInputElement>(null)
  const route = () => new URL(location.href).searchParams.get('user')
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    try {
      localStorage.setItem('gitgram-theme', dark ? 'dark' : 'light')
    } catch {
      /* storage is optional */
    }
  }, [dark])
  useEffect(() => {
    const back = () => {
      show(null)
      const name = route()
      setInput(name ?? '')
      void load(name, false)
    }
    const key = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !document.querySelector('dialog[open]') &&
        document.activeElement !== field.current
      ) {
        e.preventDefault()
        field.current?.focus()
      }
    }
    back()
    window.addEventListener('popstate', back)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('popstate', back)
      window.removeEventListener('keydown', key)
      request.current?.abort()
    }
  }, [])
  async function load(value: string | null, push = true) {
    request.current?.abort()
    fail('')
    start('')
    const name = value === null ? '' : parseLogin(value)
    if (name === null) {
      fail('Enter a GitHub username using letters, numbers and single hyphens.')
      field.current?.focus()
      return
    }
    const controller = new AbortController()
    request.current = controller
    start(name || 'example network')
    const url = name ? '/?user=' + name : '/'
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(260000)])
      // Landing and shared example links open instantly. Explicit searches still request fresh data.
      let saved = !name || (!push && name === __EXAMPLE_LOGIN__)
      let res = await fetch(saved ? '/example.json' : '/api/network?user=' + name, { signal })
      let result = await res.json()
      if (!saved && name === __EXAMPLE_LOGIN__ && (res.status === 429 || result.coverage?.partial)) {
        res = await fetch('/example.json', { signal })
        result = await res.json()
        saved = true
      }
      if (controller.signal.aborted) return
      if (!res.ok || !result.profile) {
        const wait = Number(res.headers.get('Retry-After'))
        const message = result.error || 'This network is currently unavailable.'
        const delay = wait < 60 ? wait + ' s.' : Math.ceil(wait / 60) + ' min.'
        fail(wait > 0 ? message + ' Retry in ' + delay : message)
        return
      }
      if (push && location.pathname + location.search !== url) history.pushState({}, '', url)
      show(result)
      example(saved)
      setInput(name)
      document.title = result.profile.name + ' · GitGram'
    } catch {
      if (!controller.signal.aborted) fail('Could not load this network. Please try again.')
    } finally {
      if (!controller.signal.aborted) start('')
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    void load(input)
  }
  return (
    <>
      <header>
        <div className="wrap nav">
          <a
            className="brand"
            href="/"
            onClick={(e) => {
              e.preventDefault()
              void load(null)
            }}
          >
            <img src="/mark.svg" width="37" height="37" alt="" />
            GitGram
          </a>
          <form onSubmit={submit}>
            <div className="field">
              <Search size={18} />
              <input
                value={input}
                ref={field}
                aria-label="GitHub username"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Enter a GitHub username"
              />
              {input ? (
                <button
                  type="button"
                  aria-label="Clear username"
                  className="icon"
                  onClick={() => {
                    setInput('')
                    field.current?.focus()
                  }}
                >
                  <X size={15} />
                </button>
              ) : (
                <kbd>/</kbd>
              )}
            </div>
            <button className="primary" disabled={!!loading} type="submit">
              Analyze {loading ? <LoaderCircle className="spin" /> : <ArrowRight />}
            </button>
          </form>
          <nav>
            <button className="help" onClick={() => showGuide(true)} aria-label="How it works">
              <BookOpen size={17} />
              <span>How it works</span>
            </button>
            <span className="rule" />
            <a
              className="icon"
              href={source}
              target="_blank"
              rel="noreferrer"
              aria-label="GitGram on GitHub"
            >
              <Github />
            </a>
            <button
              className="icon"
              onClick={() => setDark(!dark)}
              aria-label={dark ? 'Light mode' : 'Dark mode'}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </nav>
        </div>
      </header>
      <main className="wrap">
        {error && (
          <div className="notice" role="alert">
            <AlertCircle size={19} />
            <span>{error}</span>
            <button onClick={() => load(null)}>Open example</button>
            <button className="icon" aria-label="Dismiss error" onClick={() => fail('')}>
              <X />
            </button>
          </div>
        )}
        {loading && (
          <div className="loading" role="status">
            <LoaderCircle className="spin" />
            <span>
              Mapping {loading === 'example network' ? loading : '@' + loading}…
              {loading !== 'example network' && ' Large networks can take a few minutes.'}
            </span>
            <button
              onClick={() => {
                request.current?.abort()
                start('')
              }}
            >
              Cancel
            </button>
          </div>
        )}
        {data ? (
          <Dashboard
            key={data.profile.login + data.captured + String(isExample)}
            data={data}
            example={isExample}
            guide={() => showGuide(true)}
            explore={(s) => {
              setInput(s)
              void load(s)
            }}
          />
        ) : (
          !loading && (
            <Empty>
              <p>Try another GitHub username or explore a saved network.</p>
              <button className="primary" onClick={() => load(null)}>
                Open example
              </button>
            </Empty>
          )
        )}
      </main>
      {guide && (
        <Modal close={() => showGuide(false)} heading="How GitGram works">
          <Guide />
        </Modal>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
