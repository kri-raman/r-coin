import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AppState, Session } from '../shared/types'
import { KidMode, KidsView, ParentView } from './views'
import type { Send } from './views'
import './style.css'

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const body = (await response.json().catch(() => {
    throw new Error('Could not reach the app. Please try again.')
  })) as T & { error?: string }
  if (!response.ok)
    throw new Error(body.error || 'The request failed. Please try again.')
  return body
}

/** Older cached responses may miss newer collections; never crash the view. */
const normalize = (state: AppState): AppState => ({
  ...state,
  runs: state.runs ?? [],
  rates: state.rates ?? [],
  timers: state.timers ?? [],
})

type Tab = 'parent' | 'kids'
const TABS: { key: Tab; label: string }[] = [
  { key: 'parent', label: 'Parent' },
  { key: 'kids', label: 'Kids' },
]

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [state, setState] = useState<AppState | null>(null)
  const [tab, setTab] = useState<Tab>('parent')
  const [kidId, setKidId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // The kid view has its own address so a tablet can sit on it.
  useEffect(() => {
    const sync = () => {
      const match = /^#kid\/([A-Za-z0-9-]+)$/.exec(window.location.hash)
      setKidId(match ? match[1]! : null)
    }
    sync()
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const current = await request<Session>('/api/session')
        if (!live) return
        setSession(current)
        if (current.user && current.database) {
          const result = await request<{ state: AppState }>('/api/app/state')
          if (live) setState(normalize(result.state))
        }
      } catch (e) {
        if (live)
          setError(e instanceof Error ? e.message : 'Could not load the app.')
      } finally {
        if (live) setLoaded(true)
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const send: Send = useCallback(async (path, method = 'POST', body) => {
    setBusy(true)
    setError('')
    try {
      const result = await request<{ state: AppState }>(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      setState(normalize(result.state))
      return true
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'That did not work. Please try again.',
      )
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const enabled = Boolean(state && session?.user && session.database)
  const inKidMode = kidId
    ? state?.kids.find((kid) => kid.id === kidId)
    : undefined

  if (inKidMode && state)
    return (
      <KidMode
        state={state}
        kid={inKidMode}
        send={send}
        busy={busy}
        onExit={() => {
          window.location.hash = ''
        }}
      />
    )

  return (
    <div className="app">
      <header className="topbar">
        <div className="wrap topbar-inner">
          <a className="wordmark" href="#" onClick={() => setTab('parent')}>
            <span className="wordmark-mark" aria-hidden="true">
              r
            </span>
            coin
          </a>
          <nav className="nav" aria-label="Sections">
            {TABS.map((item) => (
              <button
                key={item.key}
                className={tab === item.key ? 'is-on' : ''}
                aria-current={tab === item.key ? 'page' : undefined}
                onClick={() => setTab(item.key)}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className="account">
            {session?.mode === 'local' ? (
              <span className="badge">Local preview</span>
            ) : session?.user ? (
              <>
                <span className="account-name">
                  {session.user.name || session.user.email || 'Signed in'}
                </span>
                <form method="post" action="/auth/freebuff/signout">
                  <button className="link">Sign out</button>
                </form>
              </>
            ) : session?.mode === 'freebuff' ? (
              <a
                className="btn btn-small"
                href="/auth/freebuff/signin?returnTo=%2F"
              >
                Sign in with Freebuff
              </a>
            ) : null}
          </div>
        </div>
      </header>

      <main className="wrap">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {session?.mode === 'local' && (
          <p className="notice">
            This is a local preview. A published board uses your Freebuff
            account.
          </p>
        )}
        {session && !enabled && (
          <p className="notice">
            {session.mode === 'setup' || !session.database
              ? 'The r-coin database is still being set up. Please try again later.'
              : 'Sign in with Freebuff to open your family board.'}
          </p>
        )}
        {!loaded && <p className="muted">Loading the board…</p>}
        {enabled && state && (
          <>
            {tab === 'parent' && (
              <ParentView state={state} send={send} busy={busy} />
            )}
            {tab === 'kids' && (
              <KidsView state={state} send={send} busy={busy} />
            )}
          </>
        )}
      </main>

      <footer className="wrap foot">
        <span className="tiny muted">
          Chores pay out only when a grown-up approves them.
        </span>
      </footer>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
