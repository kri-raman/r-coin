import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AppState, Session, SessionUser } from '../shared/types'
import { announce, stateSignature, type Note, type Viewer } from './live'
import {
  AdminView,
  KidMode,
  KidsView,
  ParentView,
  PinPrompt,
  SetPassword,
  SetupPanel,
  SignIn,
} from './views'
import { HistoryView } from './extras'
import { SharedBoard } from './panels'
import { showDeviceNote } from './notify'
import {
  askFlush,
  askQueueCount,
  claimFrom,
  flushHeld,
  holdClaim,
  looksOffline,
  onQueue,
  registerWorker,
} from './offline'
import type { Send } from './views'
import './theme.css'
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
  goals: state.goals ?? [],
  safe: state.safe ?? [],
  safeRate: state.safeRate ?? 1,
  cashOuts: state.cashOuts ?? [],
  timezone: state.timezone ?? 'UTC',
  weekStart: state.weekStart ?? 1,
  sharedDaily: state.sharedDaily ?? 0,
  photos: Boolean(state.photos),
  kids: (state.kids ?? []).map((kid) => ({
    ...kid,
    streak: kid.streak ?? 0,
    pausedUntil: kid.pausedUntil ?? 0,
  })),
  rewards: (state.rewards ?? []).map((reward) => ({
    ...reward,
    perMonth: reward.perMonth ?? 0,
  })),
  completions: (state.completions ?? []).map((completion) => ({
    ...completion,
    photoKey: completion.photoKey ?? null,
  })),
})

const post = (url: string, body: unknown = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

type Tab = 'parent' | 'kids' | 'history' | 'setup'
const TABS: { key: Tab; label: string }[] = [
  { key: 'parent', label: 'Parent' },
  { key: 'kids', label: 'Kids' },
  { key: 'history', label: 'History' },
  { key: 'setup', label: 'Setup' },
]

const BASE_TITLE = 'r-coin · chores & rewards'

/** How often an open board asks the worker for changes. */
const LIVE_EVERY_MS = 10_000

/** How long a note stays on screen before it fades away on its own. */
const NOTE_LIFETIME_MS = 9_000

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [state, setState] = useState<AppState | null>(null)
  const [tab, setTab] = useState<Tab>('parent')
  const [hashKid, setHashKid] = useState<string | null>(null)
  const [fridge, setFridge] = useState<string | null>(null)
  const [askingPin, setAskingPin] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [queued, setQueued] = useState(0)

  // The kid view and the fridge link each have their own address, so a tablet
  // can sit on one of them.
  useEffect(() => {
    const sync = () => {
      // The link made in Setup is a real address, /view/<token>, so it can be
      // pasted onto a fridge tablet; the hash form also works from a board tab.
      const onPath = /^\/view\/([A-Za-z0-9_-]{20,80})\/?$/.exec(
        window.location.pathname,
      )
      const onHash = /^#\/?view\/([A-Za-z0-9_-]{20,80})$/.exec(
        window.location.hash,
      )
      const token = onPath?.[1] ?? onHash?.[1]
      if (token) {
        setFridge(token)
        setHashKid(null)
        return
      }
      setFridge(null)
      const match = /^#kid\/([A-Za-z0-9-]+)$/.exec(window.location.hash)
      setHashKid(match ? match[1]! : null)
    }
    sync()
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  const load = useCallback(async () => {
    try {
      const current = await request<Session>('/api/session')
      setSession(current)
      const user = current.user
      if (
        user &&
        current.database &&
        user.role !== 'admin' &&
        !user.mustReset
      ) {
        const result = await request<{ state: AppState }>('/api/app/state')
        setState(normalize(result.state))
      } else {
        setState(null)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the app.')
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const send: Send = useCallback(async (path, method = 'POST', body) => {
    // A claim is the one action worth keeping when the network is gone: the kid
    // really did the job, so the device holds it and the worker replays it.
    const fields = (body ?? {}) as { kidId?: unknown; photo?: unknown }
    const claim =
      method === 'POST' && typeof fields.kidId === 'string'
        ? claimFrom(
            path,
            fields.kidId,
            typeof fields.photo === 'string' ? fields.photo : undefined,
          )
        : null
    const hold = () => {
      if (!claim || !holdClaim(claim)) return false
      setQueued((count) => count + 1)
      setNotes((list) =>
        [
          {
            id: `queued-${claim.id}`,
            tone: 'reward' as const,
            text: 'Saved on this device. It sends itself when the board is back online.',
          },
          ...list,
        ].slice(0, 3),
      )
      return true
    }
    setBusy(true)
    setError('')
    if (claim && !navigator.onLine && hold()) {
      setBusy(false)
      return true
    }
    try {
      const result = await request<{ state: AppState }>(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      setState(normalize(result.state))
      return true
    } catch (e) {
      if (claim && looksOffline(e) && hold()) return true
      setError(
        e instanceof Error ? e.message : 'That did not work. Please try again.',
      )
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const user = session?.user ?? null

  const [notes, setNotes] = useState<Note[]>([])
  const latest = useRef<AppState | null>(null)
  const working = useRef(false)
  const viewer = useRef<Viewer | null>(null)

  // The board on screen decides what is worth announcing.
  const liveViewer: Viewer | null =
    !user || user.role === 'admin'
      ? null
      : user.role === 'kid'
        ? user.kidId
          ? { role: 'kid', kidId: user.kidId }
          : { role: 'parent' }
        : hashKid
          ? { role: 'kid', kidId: hashKid }
          : { role: 'parent' }

  useEffect(() => {
    latest.current = state
  }, [state])

  useEffect(() => {
    working.current = busy
  }, [busy])

  useEffect(() => {
    viewer.current = liveViewer
  }, [liveViewer])

  const signedIn = Boolean(
    user && user.role !== 'admin' && !user.mustReset && session?.database,
  )

  // A second tablet or phone can change the board at any time: refresh quietly,
  // then say what happened — a kid finished a chore, a grown-up approved one.
  useEffect(() => {
    if (!signedIn) return
    let stopped = false
    let timer = 0

    const pull = async () => {
      if (working.current) return
      try {
        const result = await request<{ state: AppState }>('/api/app/state')
        if (stopped) return
        const next = normalize(result.state)
        const prev = latest.current
        if (prev && stateSignature(prev) === stateSignature(next)) return
        const who = viewer.current
        if (prev && who) {
          const fresh = announce(prev, next, who)
          if (fresh.length) {
            // A nudge on the lock screen, if this device ever allowed one. A
            // refused permission simply means no nudge: nothing throws.
            if (document.visibilityState === 'hidden')
              void showDeviceNote('r-coin', fresh[0]!.text)
            setNotes((current) => [...fresh, ...current].slice(0, 3))
            for (const note of fresh)
              window.setTimeout(() => {
                setNotes((list) => list.filter((each) => each.id !== note.id))
              }, NOTE_LIFETIME_MS)
          }
        }
        latest.current = next
        setState(next)
        // A parent who wandered to another tab still sees the count.
        if (who?.role === 'parent' && document.visibilityState === 'hidden') {
          const waiting =
            next.completions.length +
            next.redemptions.length +
            (next.cashOuts?.length ?? 0)
          document.title = waiting ? `(${waiting}) ${BASE_TITLE}` : BASE_TITLE
        }
      } catch {
        // A dropped poll is not something the family needs to see.
      }
    }

    const wake = () => {
      if (document.visibilityState !== 'visible') return
      document.title = BASE_TITLE
      void pull()
    }

    void pull()
    timer = window.setInterval(() => void pull(), LIVE_EVERY_MS)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('focus', wake)
      document.title = BASE_TITLE
    }
  }, [signedIn])

  // The installable app: the worker caches the shell and holds a claim made
  // with no network until it can be sent.
  useEffect(() => {
    void registerWorker()
    void flushHeld()
    const stop = onQueue((report) => {
      setQueued(report.count)
      if (report.error) setError(report.error)
      if (report.sent) void load()
    })
    const wake = () => {
      void flushHeld()
      askFlush()
      askQueueCount()
    }
    window.addEventListener('online', wake)
    window.addEventListener('focus', wake)
    return () => {
      stop()
      window.removeEventListener('online', wake)
      window.removeEventListener('focus', wake)
    }
  }, [load])

  const toasts = notes.length ? (
    <div className="toasts" aria-live="polite">
      {notes.map((note) => (
        <div key={note.id} className={`toast is-${note.tone}`}>
          <span>{note.text}</span>
          <button
            className="toast-close"
            aria-label="Dismiss"
            onClick={() =>
              setNotes((list) => list.filter((each) => each.id !== note.id))
            }
          >
            ×
          </button>
        </div>
      ))}
    </div>
  ) : null

  const adopt = (next: SessionUser) => {
    setSession((current) => (current ? { ...current, user: next } : current))
    void load()
  }

  async function signOut() {
    await post('/api/auth/logout').catch(() => undefined)
    if (session?.mode === 'freebuff') {
      const form = document.createElement('form')
      form.method = 'post'
      form.action = '/auth/freebuff/signout'
      document.body.append(form)
      form.submit()
      return
    }
    setState(null)
    await load()
  }

  async function backToKid() {
    const response = await post('/api/auth/lock').catch(() => null)
    if (!response?.ok) return
    const payload = (await response.json()) as { user?: SessionUser }
    if (payload.user) adopt(payload.user)
  }

  // The fridge link is public: no session, no board state, nothing to approve.
  // It is answered before the session is even read, so a grandparent's phone
  // never stops on a sign-in card on the way to the board.
  if (fridge) return <SharedBoard token={fridge} />

  if (!loaded)
    return (
      <div className="app">
        <main className="wrap">
          <p className="muted">Loading the board…</p>
        </main>
      </div>
    )

  if (!user) {
    if (!session?.database)
      return (
        <div className="app">
          <main className="wrap">
            <p className="notice">
              The r-coin database is still being set up. Please try again later.
            </p>
          </main>
        </div>
      )
    return (
      <div className="app">
        <main className="wrap">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <SignIn
            adminConfigured={Boolean(session.adminConfigured)}
            onSignIn={adopt}
          />
          {session.mode === 'freebuff' ? (
            <p className="tiny muted signin-alt">
              <a href="/auth/freebuff/signin?returnTo=%2F">
                Sign in with Freebuff instead
              </a>
            </p>
          ) : null}
        </main>
      </div>
    )
  }

  if (user.mustReset)
    return (
      <div className="app">
        <main className="wrap">
          <SetPassword user={user} forced onDone={adopt} />
        </main>
      </div>
    )

  if (user.role === 'admin')
    return (
      <div className="app">
        <header className="topbar">
          <div className="wrap topbar-inner">
            <span className="wordmark">
              <span className="wordmark-mark" aria-hidden="true">
                r
              </span>
              coin
            </span>
            <div className="account">
              <span className="account-name">App admin</span>
              <button className="link" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          </div>
        </header>
        <main className="wrap">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <AdminView user={user} onSignOut={() => void signOut()} />
        </main>
      </div>
    )

  const boardKid = user.role === 'kid' ? user.kidId : hashKid
  const kid = boardKid
    ? state?.kids.find((each) => each.id === boardKid)
    : undefined

  if (user.role === 'kid' && askingPin)
    return (
      <PinPrompt
        onUnlock={(next) => {
          setAskingPin(false)
          adopt(next)
        }}
        onCancel={() => setAskingPin(false)}
      />
    )

  if (kid && state)
    return (
      <>
        <KidMode
          state={state}
          kid={kid}
          send={send}
          busy={busy}
          photos={state.photos}
          queued={queued}
          exitLabel={user.role === 'kid' ? 'Grown-ups' : 'Done'}
          onExit={() => {
            if (user.role === 'kid') setAskingPin(true)
            else window.location.hash = ''
          }}
        />
        {toasts}
      </>
    )

  if (user.role === 'kid' && !state)
    return (
      <div className="app">
        <main className="wrap">
          <p className="muted">Loading your board…</p>
          <button className="link" onClick={() => void signOut()}>
            Sign out
          </button>
        </main>
      </div>
    )

  return (
    <div className="app">
      <header className="topbar">
        <div className="wrap topbar-inner">
          <a className="wordmark" href="#">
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
            <span className="account-name">{user.name}</span>
            {user.kidId ? (
              <button className="link" onClick={() => void backToKid()}>
                Back to kid
              </button>
            ) : null}
            <button className="link" onClick={() => void signOut()}>
              Sign out
            </button>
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
            This is a local preview. A published board uses your own login.
          </p>
        )}
        {!state && <p className="muted">Loading the board…</p>}
        {state && (
          <>
            {tab === 'parent' && (
              <ParentView state={state} send={send} busy={busy} />
            )}
            {tab === 'kids' && (
              <KidsView state={state} send={send} busy={busy} />
            )}
            {tab === 'history' && (
              <HistoryView state={state} send={send} busy={busy} />
            )}
            {tab === 'setup' && (
              <SetupPanel state={state} send={send} busy={busy} />
            )}
          </>
        )}
      </main>

      <footer className="wrap foot">
        <span className="tiny muted">
          Chores pay out only when a grown-up approves them.
        </span>
      </footer>

      {toasts}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
