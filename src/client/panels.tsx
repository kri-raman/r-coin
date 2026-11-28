import { useCallback, useEffect, useState } from 'react'
import type { AppState, Kid, Recurrence } from '../shared/types'
import { Coins, RECURRENCE_LABELS, shortDate } from './ui'

/**
 * The smaller grown-up panels: a backup file, a fridge link, a limit on shared
 * jobs, a starter chore list and coin corrections. Every one of them keeps its
 * own errors, so a failed call never takes the board down with it.
 */

type Send = (path: string, method?: string, body?: unknown) => Promise<boolean>

/* --------------------------------------------------------------- backup */

/** A JSON file the parent keeps, and can put back if a board is lost. */
export function BackupPanel({ send, busy }: { send: Send; busy: boolean }) {
  const [file, setFile] = useState<File | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')

  async function restore() {
    if (!file) return
    setProblem('')
    setNote('')
    setWorking(true)
    try {
      const text = await file.text()
      let parsed: unknown = null
      try {
        parsed = JSON.parse(text)
      } catch {
        setProblem('That file is not JSON. Pick the backup file r-coin made.')
        return
      }
      const ok = await send('/api/app/restore', 'POST', {
        backup: parsed,
        confirm: true,
      })
      if (ok) {
        setNote('Board restored from that file.')
        setFile(null)
        setConfirming(false)
      }
    } catch {
      setProblem('That file could not be read.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="notice-panel">
      <p className="tiny muted">
        A backup holds every kid, chore, coin and reward. Logins and passkeys are
        never in it.
      </p>
      <div className="notice-actions">
        <a
          className="btn btn-small"
          href="/api/app/backup"
          download="r-coin-backup.json"
        >
          Download a backup
        </a>
      </div>
      <label className="field">
        <span>Restore from a backup file</span>
        <input
          type="file"
          accept="application/json,.json"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setConfirming(false)
            setProblem('')
            setNote('')
          }}
        />
      </label>
      {file ? (
        confirming ? (
          <div className="notice-actions">
            <span className="tag tag-warn">This replaces the whole board</span>
            <button
              type="button"
              className="btn btn-small is-danger"
              disabled={busy || working}
              onClick={() => void restore()}
            >
              {working ? 'Restoring…' : 'Replace the board'}
            </button>
            <button
              type="button"
              className="link"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => setConfirming(true)}
          >
            Restore {file.name}
          </button>
        )
      ) : null}
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      {note ? <p className="notice">{note}</p> : null}
    </div>
  )
}

/* ------------------------------------------------------------ fridge link */

/** A read-only link for the fridge or a grandparent's phone. */
export function SharePanel() {
  const [active, setActive] = useState<boolean | null>(null)
  const [url, setUrl] = useState('')
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/app/share')
      const payload = (await response.json().catch(() => ({}))) as {
        active?: boolean
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'Could not check the link.')
        return
      }
      setProblem('')
      setActive(Boolean(payload.active))
    } catch {
      setProblem('Could not reach the app.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function make() {
    setBusy(true)
    setProblem('')
    setNote('')
    try {
      const response = await fetch('/api/app/share', { method: 'POST' })
      const payload = (await response.json().catch(() => ({}))) as {
        url?: string
        error?: string
      }
      if (!response.ok || !payload.url) {
        setProblem(payload.error ?? 'That link could not be made.')
        return
      }
      setUrl(new URL(payload.url, window.location.origin).toString())
      setActive(true)
      setNote('A new link was made. Only this text holds it — copy it now.')
    } catch {
      setProblem('Could not reach the app.')
    } finally {
      setBusy(false)
    }
  }

  async function stop() {
    setBusy(true)
    setProblem('')
    try {
      const response = await fetch('/api/app/share', { method: 'DELETE' })
      if (!response.ok) {
        setProblem('That link could not be switched off.')
        return
      }
      setActive(false)
      setUrl('')
      setNote('The link is switched off.')
    } catch {
      setProblem('Could not reach the app.')
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setNote('Link copied.')
    } catch {
      setNote('Copy it from the box below.')
    }
  }

  return (
    <div className="notice-panel">
      <p className="tiny muted">
        A fridge link shows first names, wallets and the jobs on the board. It
        cannot approve, claim or spend anything, and switching it off kills it.
      </p>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      <div className="notice-actions">
        <button
          type="button"
          className="btn btn-small"
          disabled={busy}
          onClick={() => void make()}
        >
          {active ? 'Make a new link' : 'Make a fridge link'}
        </button>
        {active ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            disabled={busy}
            onClick={() => void stop()}
          >
            Switch it off
          </button>
        ) : null}
      </div>
      {url ? (
        <div className="share-link">
          <input readOnly value={url} aria-label="Fridge link" />
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => void copy()}
          >
            Copy
          </button>
          <a className="link" href={url} target="_blank" rel="noreferrer">
            Open it
          </a>
        </div>
      ) : active ? (
        <p className="muted tiny">
          A link is on. The address itself is not kept, so make a new one if it
          gets lost.
        </p>
      ) : null}
      {note ? <p className="notice">{note}</p> : null}
    </div>
  )
}

/* ------------------------------------------------------- shared job limit */

export function SharedJobLimit({
  state,
  send,
  busy,
}: {
  state: AppState
  send: Send
  busy: boolean
}) {
  const [limit, setLimit] = useState(String(state.sharedDaily))
  return (
    <form
      className="inline-form"
      onSubmit={(event) => {
        event.preventDefault()
        void send('/api/app/settings', 'PATCH', { sharedDaily: Number(limit) })
      }}
    >
      <label className="field">
        <span>“Anyone” jobs one kid may take a day (0 = no limit)</span>
        <input
          type="number"
          min={0}
          max={20}
          value={limit}
          onChange={(event) => setLimit(event.target.value)}
        />
      </label>
      <button className="btn btn-small" disabled={busy}>
        Save
      </button>
    </form>
  )
}

/* ------------------------------------------------------------ starters */

const CHORE_IDEAS: {
  title: string
  note: string
  coins: number
  recurrence: Recurrence
  minutes?: number
}[] = [
  { title: 'Make your bed', note: 'Before breakfast', coins: 3, recurrence: 'daily' },
  { title: 'Tidy your room', note: 'Floors clear, toys away', coins: 5, recurrence: 'weekly' },
  { title: 'Lay the table', note: '', coins: 2, recurrence: 'daily' },
  { title: 'Feed the pet', note: '', coins: 3, recurrence: 'daily' },
  { title: 'Practise reading', note: 'The timer runs while you read', coins: 4, recurrence: 'daily', minutes: 20 },
  { title: 'Put the washing away', note: '', coins: 4, recurrence: 'weekly' },
  { title: 'Bins out', note: 'The night before collection', coins: 4, recurrence: 'weekly' },
  { title: 'Wash the car', note: '', coins: 20, recurrence: 'monthly' },
  { title: 'Help with the shopping', note: 'A one-off job', coins: 10, recurrence: 'once' },
]

/** Ready-made chores a parent can drop on the board in one tap. */
export function StarterChores({
  state,
  send,
  busy,
}: {
  state: AppState
  send: Send
  busy: boolean
}) {
  const [kidId, setKidId] = useState('')
  const [added, setAdded] = useState<string[]>([])

  async function add(idea: (typeof CHORE_IDEAS)[number]) {
    const ok = await send('/api/app/chores', 'POST', {
      title: idea.title,
      note: idea.note,
      coins: idea.coins,
      kidId: kidId || null,
      recurrence: idea.recurrence,
      minutes: idea.minutes ?? 0,
    })
    if (ok) setAdded((list) => [...list, idea.title])
  }

  return (
    <div className="starters">
      <div className="section-head">
        <h3>A starter list</h3>
        <label className="field field-inline">
          <span>For</span>
          <select value={kidId} onChange={(event) => setKidId(event.target.value)}>
            <option value="">Anyone</option>
            {state.kids.map((kid) => (
              <option key={kid.id} value={kid.id}>
                {kid.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ul className="starter-list">
        {CHORE_IDEAS.map((idea) => {
          const done = added.includes(idea.title)
          return (
            <li key={idea.title} className={done ? 'starter is-done' : 'starter'}>
              <div>
                <strong>{idea.title}</strong>
                <span className="tiny muted">
                  {' · '}
                  <Coins value={idea.coins} />
                  {` · ${RECURRENCE_LABELS[idea.recurrence]}`}
                  {idea.note ? ` · ${idea.note}` : ''}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-small btn-ghost"
                disabled={busy || done}
                onClick={() => void add(idea)}
              >
                {done ? 'Added' : 'Add'}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/* ---------------------------------------------------- coin corrections */

/** A correction that is not a chore: a bonus, or putting back a mistake. */
export function AdjustCoins({
  kid,
  send,
  busy,
}: {
  kid: Kid
  send: Send
  busy: boolean
}) {
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)

  if (!open)
    return (
      <button className="link" onClick={() => setOpen(true)}>
        Adjust coins
      </button>
    )

  return (
    <form
      className="inline-form adjust"
      onSubmit={async (event) => {
        event.preventDefault()
        const value = Number(amount)
        if (!Number.isInteger(value) || value === 0) {
          setProblem('A whole number, positive or negative.')
          return
        }
        setProblem('')
        setSaving(true)
        const ok = await send('/api/app/adjust', 'POST', {
          kidId: kid.id,
          amount: value,
          reason: reason.trim() || 'Correction',
        })
        setSaving(false)
        if (ok) {
          setAmount('')
          setReason('')
          setOpen(false)
        }
      }}
    >
      <label className="field field-coins">
        <span>r-coins</span>
        <input
          type="number"
          step={1}
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="10"
          aria-label="Coins to add or take"
        />
      </label>
      <label className="field field-grow">
        <span>Why</span>
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={60}
          placeholder="Bonus for the car wash"
        />
      </label>
      <button className="btn btn-small" disabled={busy || saving || !amount}>
        {saving ? 'Saving…' : 'Save'}
      </button>
      <button type="button" className="link" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
    </form>
  )
}

/* ------------------------------------------------------------ fridge page */

/** The public, read-only board behind a fridge link. */
export function SharedBoard({ token }: { token: string }) {
  const [board, setBoard] = useState<ViewBoardShape | null>(null)
  const [problem, setProblem] = useState('')

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const response = await fetch(`/api/view/${encodeURIComponent(token)}`)
        const payload = (await response.json().catch(() => ({}))) as {
          board?: ViewBoardShape
          error?: string
        }
        if (!live) return
        if (!response.ok || !payload.board) {
          setProblem(payload.error ?? 'That link is not valid.')
          return
        }
        setBoard(payload.board)
      } catch {
        if (live) setProblem('Could not reach the board.')
      }
    })()
    return () => {
      live = false
    }
  }, [token])

  if (problem)
    return (
      <div className="app">
        <main className="wrap fridge">
          <h1>r-coin</h1>
          <p role="alert" className="error">
            {problem}
          </p>
          <p className="muted tiny">
            A fridge link can be switched off by a grown-up at any time.
          </p>
        </main>
      </div>
    )

  if (!board)
    return (
      <div className="app">
        <main className="wrap fridge">
          <p className="muted">Loading the board…</p>
        </main>
      </div>
    )

  return (
    <div className="app">
      <main className="wrap fridge">
        <header className="fridge-head">
          <span className="wordmark">
            <span className="wordmark-mark" aria-hidden="true">
              r
            </span>
            coin
          </span>
          <span className="tiny muted">
            {board.label} · read-only · updated {shortDate(board.sharedAt)}
          </span>
        </header>

        <ul className="fridge-kids">
          {board.kids.map((kid) => (
            <li className="card fridge-kid" key={kid.name}>
              <strong>{kid.name}</strong>
              <span className="fridge-balance">
                <Coins value={kid.balance} large />
              </span>
              <span className="tiny muted">
                {kid.paused
                  ? 'On a break'
                  : kid.streak > 0
                    ? `${kid.streak} day${kid.streak === 1 ? '' : 's'} in a row`
                    : 'No streak yet'}
              </span>
            </li>
          ))}
        </ul>

        {board.waiting > 0 ? (
          <p className="notice">
            {board.waiting} thing{board.waiting === 1 ? '' : 's'} waiting for a
            grown-up.
          </p>
        ) : null}

        <section className="section">
          <div className="section-head">
            <h2>Jobs on the board</h2>
            <span className="count">{board.chores.length}</span>
          </div>
          <ul className="fridge-jobs">
            {board.chores.map((chore, index) => (
              <li key={`${chore.title}-${index}`}>
                <span>{chore.title}</span>
                <span className="tiny muted">
                  {RECURRENCE_LABELS[chore.recurrence]}
                </span>
                <Coins value={chore.coins} />
              </li>
            ))}
          </ul>
        </section>

        <p className="tiny muted">
          This page only reads. Claiming and approving happen on the family’s own
          board.
        </p>
      </main>
    </div>
  )
}

type ViewBoardShape = import('../shared/types').ViewBoard
