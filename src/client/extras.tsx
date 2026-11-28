import { useState, type FormEvent } from 'react'
import type {
  AppState,
  Goal,
  Kid,
  LedgerEntry,
  Reward,
} from '../shared/types'
import { Avatar, Cash, Coins, Empty, LedgerList, shortDate, timeAgo } from './ui'
import type { Send } from './views'

/* ------------------------------------------------------------------ helpers */

const DAY = 86_400_000

/** The undo route for a payout row, or null for entries that are history. */
export function undoPathOf(entry: LedgerEntry): string | null {
  if (entry.id.startsWith('earn-'))
    return `/api/app/completions/${entry.id.slice(5)}/undo`
  if (entry.id.startsWith('spend-'))
    return `/api/app/redemptions/${entry.id.slice(6)}/undo`
  return null
}

export function goalOf(state: AppState, kidId: string): Goal | undefined {
  return state.goals.find((goal) => goal.kidId === kidId)
}

/** A photo shrunk in the browser, so a claim stays a few hundred kilobytes. */
export async function shrinkPhoto(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close?.()
    return canvas.toDataURL('image/jpeg', 0.72)
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------- streak */

export function StreakChip({ kid }: { kid: Kid }) {
  if (kid.pausedUntil > Date.now())
    return <span className="tag tag-quiet">On a break</span>
  if (kid.streak <= 0) return <span className="tag tag-quiet">No streak yet</span>
  return (
    <span className="tag tag-streak" title="Days in a row with a chore approved">
      <span aria-hidden="true">▲</span> {kid.streak} day
      {kid.streak === 1 ? '' : 's'} in a row
    </span>
  )
}

/* --------------------------------------------------------------------- goal */

export function GoalTile({
  state,
  kid,
  send,
  busy,
  compact = false,
}: {
  state: AppState
  kid: Kid
  send: Send
  busy: boolean
  compact?: boolean
}) {
  const goal = goalOf(state, kid.id)
  const rate = state.rates.find((each) => each.active) ?? null
  if (!goal) {
    if (compact) return null
    return (
      <div className="tile-body">
        <p className="muted tiny">
          Nothing saved for yet. Pick a reward and it becomes the target on{' '}
          {kid.name}&apos;s board.
        </p>
        <GoalPicker state={state} kid={kid} send={send} busy={busy} />
      </div>
    )
  }
  const saved = Math.max(0, Math.min(kid.balance, goal.target))
  const percent = Math.min(100, Math.round((saved / goal.target) * 100))
  const left = Math.max(0, goal.target - kid.balance)
  return (
    <div className="goal">
      <div className="goal-head">
        <strong>{goal.title}</strong>
        <span className="tiny muted">
          {saved} of {goal.target} r-coins
        </span>
      </div>
      <div
        className="goal-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={goal.target}
        aria-valuenow={saved}
        aria-label={`${goal.title}: ${saved} of ${goal.target} r-coins`}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="goal-foot">
        <span className="tiny muted">
          {left > 0 ? `${left} r-coins to go` : 'Target reached — ask for it!'}
        </span>
        <Cash coins={goal.target} rate={rate} />
        <span className="spacer" />
        <button
          className="link"
          disabled={busy}
          onClick={() => void send(`/api/app/goals/${goal.id}`, 'DELETE')}
        >
          Clear
        </button>
      </div>
    </div>
  )
}

function GoalPicker({
  state,
  kid,
  send,
  busy,
}: {
  state: AppState
  kid: Kid
  send: Send
  busy: boolean
}) {
  const [open, setOpen] = useState(false)
  if (!state.rewards.length) return null
  if (!open)
    return (
      <button className="btn btn-small btn-ghost" onClick={() => setOpen(true)}>
        Save for something
      </button>
    )
  return (
    <div className="goal-picker">
      {state.rewards.map((reward: Reward) => (
        <button
          key={reward.id}
          className="chip"
          disabled={busy}
          onClick={() =>
            void send('/api/app/goals', 'POST', {
              kidId: kid.id,
              title: reward.title,
              target: reward.cost,
            })
          }
        >
          <span aria-hidden="true">{reward.emoji || '🎁'}</span> {reward.title}
          <span className="tiny muted"> {reward.cost}</span>
        </button>
      ))}
      <button className="link" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  )
}

/** The parent's version: type any goal, not only a reward on the shelf. */
export function GoalForm({
  kid,
  goal,
  send,
  busy,
}: {
  kid: Kid
  goal?: Goal
  send: Send
  busy: boolean
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(goal?.title ?? '')
  const [target, setTarget] = useState(String(goal?.target ?? 50))

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim()) return
    const ok = await send('/api/app/goals', 'POST', {
      kidId: kid.id,
      title,
      target: Number(target),
    })
    if (ok) setOpen(false)
  }

  if (!open)
    return (
      <button className="link" onClick={() => setOpen(true)}>
        {goal ? 'Change goal' : 'Set a goal'}
      </button>
    )
  return (
    <form className="goal-form" onSubmit={submit}>
      <label className="field">
        <span>Saving for</span>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={60}
          placeholder="Skateboard"
          required
          autoFocus
        />
      </label>
      <label className="field field-coins">
        <span>r-coins</span>
        <input
          type="number"
          min={1}
          max={5000}
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          required
        />
      </label>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="btn btn-small" disabled={busy || !title.trim()}>
          Save
        </button>
      </div>
    </form>
  )
}

/* -------------------------------------------------------------------- break */

/** A board-wide break for one kid: chores rest, streaks survive the holiday. */
export function BreakButton({
  kid,
  send,
  busy,
}: {
  kid: Kid
  send: Send
  busy: boolean
}) {
  const paused = kid.pausedUntil > Date.now()
  return (
    <button
      className="link"
      disabled={busy}
      onClick={() =>
        void send(`/api/app/kids/${kid.id}`, 'PATCH', {
          pausedUntil: paused ? null : Date.now() + 7 * DAY,
        })
      }
    >
      {paused ? 'End the break' : 'Pause 7 days'}
    </button>
  )
}

/* ------------------------------------------------------------------ history */

const KINDS = [
  { key: '', label: 'Everything' },
  { key: 'earn', label: 'Earned' },
  { key: 'spend', label: 'Spent' },
  { key: 'adjust', label: 'Undone' },
]

export function HistoryView({
  state,
  send,
  busy,
}: {
  state: AppState
  send: Send
  busy: boolean
}) {
  const [kidId, setKidId] = useState('')
  const [kind, setKind] = useState('')
  const [days, setDays] = useState('30')
  const [rows, setRows] = useState<LedgerEntry[] | null>(null)
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(false)

  const query = new URLSearchParams()
  if (kidId) query.set('kid', kidId)
  if (kind) query.set('kind', kind)
  const from = days === 'all' ? 0 : Date.now() - Number(days) * DAY
  if (from) query.set('from', String(from))
  const params = query.toString()

  async function load() {
    setLoading(true)
    setProblem('')
    try {
      const response = await fetch(`/api/app/history?${params}`)
      const payload = (await response.json().catch(() => ({}))) as {
        entries?: LedgerEntry[]
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'Could not load the history.')
        return
      }
      setRows(payload.entries ?? [])
    } catch {
      setProblem('Could not reach the app. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const kidById = new Map(state.kids.map((kid) => [kid.id, kid] as const))
  const entries = rows ?? state.ledger

  return (
    <div className="bento">
      <section className="tile tile-wide">
        <div className="tile-head">
          <h2>What moved</h2>
          <span className="count">{entries.length}</span>
        </div>
        <div className="filters">
          <label className="field field-inline">
            <span>Kid</span>
            <select value={kidId} onChange={(event) => setKidId(event.target.value)}>
              <option value="">Everyone</option>
              {state.kids.map((kid) => (
                <option key={kid.id} value={kid.id}>
                  {kid.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field field-inline">
            <span>Kind</span>
            <select value={kind} onChange={(event) => setKind(event.target.value)}>
              {KINDS.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field field-inline">
            <span>When</span>
            <select value={days} onChange={(event) => setDays(event.target.value)}>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="all">All of it</option>
            </select>
          </label>
          <button className="btn btn-small" disabled={loading} onClick={() => void load()}>
            {loading ? 'Reading…' : 'Show'}
          </button>
          <a className="btn btn-small btn-ghost" href={`/api/app/history.csv?${params}`} download>
            Download CSV
          </a>
        </div>
        {problem ? (
          <p role="alert" className="error">
            {problem}
          </p>
        ) : null}
        {!entries.length ? (
          <Empty title="Nothing here yet">
            Approve a chore and the r-coins show up in this list.
          </Empty>
        ) : (
          <ul className="ledger history">
            {entries.map((entry) => {
              const kid = kidById.get(entry.kidId)
              const undo = undoPathOf(entry)
              return (
                <li key={entry.id} className="ledger-row">
                  {kid ? <Avatar kid={kid} size="sm" /> : null}
                  <span className={`ledger-amount ${entry.amount > 0 ? 'plus' : 'minus'}`}>
                    {entry.amount > 0 ? `+${entry.amount}` : entry.amount}
                  </span>
                  <span className="ledger-reason">
                    {entry.reason}
                    {kid ? <span className="tiny muted"> · {kid.name}</span> : null}
                  </span>
                  <time className="tiny muted" dateTime={new Date(entry.createdAt).toISOString()}>
                    {shortDate(entry.createdAt)}
                  </time>
                  {undo ? (
                    <button
                      className="link"
                      disabled={busy}
                      onClick={() => {
                        void send(undo, 'POST').then(() => setRows(null))
                      }}
                    >
                      Undo
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <RecapTile state={state} />
    </div>
  )
}

/* ------------------------------------------------------------------- recap */

function weekOf(state: AppState): LedgerEntry[] {
  const since = Date.now() - 7 * DAY
  return state.ledger.filter((entry) => entry.createdAt >= since)
}

/** The fridge page: what this week cost, what it taught, what it bought. */
export function RecapTile({ state }: { state: AppState }) {
  const entries = state.ledger.filter((entry) => entry.createdAt >= Date.now() - 7 * DAY)
  const rate = state.rates.find((each) => each.active) ?? null
  const rows = state.kids.map((kid) => {
    const mine = entries.filter((entry) => entry.kidId === kid.id)
    return {
      kid,
      earned: mine.filter((entry) => entry.amount > 0).reduce((sum, entry) => sum + entry.amount, 0),
      spent: -mine.filter((entry) => entry.amount < 0).reduce((sum, entry) => sum + entry.amount, 0),
      jobs: mine.filter((entry) => entry.id.startsWith('earn-')).length,
    }
  })
  return (
    <section className="tile tile-recap">
      <div className="tile-head">
        <h2>This week</h2>
        <button className="btn btn-small btn-ghost no-print" onClick={() => window.print()}>
          Print
        </button>
      </div>
      {!rows.length ? (
        <p className="muted tiny">Add a kid and the weekly page fills in.</p>
      ) : (
        <table className="recap">
          <caption className="tiny muted">
            r-coins from approvals in the last seven days
          </caption>
          <thead>
            <tr>
              <th scope="col">Kid</th>
              <th scope="col">Jobs</th>
              <th scope="col">Earned</th>
              <th scope="col">Spent</th>
              <th scope="col">In the wallet</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.kid.id}>
                <th scope="row">{row.kid.name}</th>
                <td>{row.jobs}</td>
                <td className="plus">+{row.earned}</td>
                <td className="minus">{row.spent ? `-${row.spent}` : '0'}</td>
                <td>
                  <Coins value={row.kid.balance} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rate ? (
        <p className="tiny muted">
          At the {rate.label} rate the wallets are worth <Cash coins={state.kids.reduce((sum, kid) => sum + kid.balance, 0)} rate={rate} />.
        </p>
      ) : null}
    </section>
  )
}

/* ------------------------------------------------------------------- themes */

/** One entry per theme block in theme.css. */
export const THEMES = [
  {
    id: 'golden-hour',
    label: 'Golden hour',
    hint: 'Amber, old gold and mauve',
    paper: '#EEEDC9',
  },
  {
    id: 'daylight',
    label: 'Daylight',
    hint: 'Warm sand and ochre',
    paper: '#FAF5EA',
  },
]

function readTheme(): string {
  return document.documentElement.dataset.theme || THEMES[0]!.id
}

export function ThemePicker() {
  const [current, setCurrent] = useState(readTheme)

  const choose = (id: string, paper: string) => {
    document.documentElement.dataset.theme = id
    try {
      localStorage.setItem('rcoin-theme', id)
    } catch {
      // A private window without storage still gets the look for this visit.
    }
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', paper)
    setCurrent(id)
  }

  return (
    <div className="theme-picker" role="group" aria-label="Theme">
      {THEMES.map((theme) => (
        <button
          key={theme.id}
          className={current === theme.id ? 'theme-chip is-on' : 'theme-chip'}
          aria-pressed={current === theme.id}
          onClick={() => choose(theme.id, theme.paper)}
        >
          <span className={`theme-dot theme-${theme.id}`} aria-hidden="true" />
          <strong>{theme.label}</strong>
          <span className="tiny muted">{theme.hint}</span>
        </button>
      ))}
    </div>
  )
}

/* ----------------------------------------------------------------- settings */

const FALLBACK_ZONES = [
  'UTC',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Lisbon',
  'Europe/Warsaw',
  'Europe/Stockholm',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Australia/Perth',
  'Pacific/Auckland',
]

function zones(): string[] {
  try {
    const all = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
      .supportedValuesOf?.('timeZone')
    // UTC is a valid setting but is not in the browser's list of city zones.
    if (all && all.length)
      return all.includes('UTC') ? all : ['UTC', ...all]
  } catch {
    // Older browsers: the short list still covers most families.
  }
  return FALLBACK_ZONES
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function HouseClockTab({
  state,
  send,
  busy,
}: {
  state: AppState
  send: Send
  busy: boolean
}) {
  const [timezone, setTimezone] = useState(state.timezone)
  const [weekStart, setWeekStart] = useState(String(state.weekStart))
  const [saved, setSaved] = useState('')

  async function save(event: FormEvent) {
    event.preventDefault()
    const ok = await send('/api/app/settings', 'PATCH', {
      timezone,
      weekStart: Number(weekStart),
    })
    if (ok) setSaved('Saved. Chores now reset on this calendar.')
  }

  return (
    <div className="settings-block">
      <p className="muted">
        Daily chores come back at midnight in this timezone, weekly ones on the
        day the week starts. Change it when the family moves or travels.
      </p>
      <form className="form-row" onSubmit={save}>
        <label className="field field-grow">
          <span>House timezone</span>
          <select value={timezone} onChange={(event) => setTimezone(event.target.value)}>
            {zones().map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </label>
        <label className="field field-grow">
          <span>Week starts on</span>
          <select value={weekStart} onChange={(event) => setWeekStart(event.target.value)}>
            {WEEKDAYS.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-small" disabled={busy}>
          Save clock
        </button>
      </form>
      {saved ? (
        <p role="status" className="notice tiny">
          {saved}
        </p>
      ) : null}
    </div>
  )
}

export function CoParentPanel({ busy }: { busy: boolean }) {
  const [name, setName] = useState('')
  const [login, setLogin] = useState('')
  const [ticket, setTicket] = useState<{ login: string; password: string } | null>(null)
  const [problem, setProblem] = useState('')

  async function invite(event: FormEvent) {
    event.preventDefault()
    setProblem('')
    try {
      const response = await fetch('/api/app/parents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, login }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        parent?: { login: string }
        tempPassword?: string
        error?: string
      }
      if (!response.ok || !payload.tempPassword) {
        setProblem(payload.error ?? 'That did not work. Please try again.')
        return
      }
      setTicket({ login: payload.parent?.login ?? login, password: payload.tempPassword })
      setName('')
      setLogin('')
    } catch {
      setProblem('Could not reach the app. Please try again.')
    }
  }

  return (
    <div className="settings-block">
      <p className="muted">
        Give the other grown-up their own login on this same board. They choose
        a password the first time they sign in.
      </p>
      <form className="form-row" onSubmit={invite}>
        <label className="field field-grow">
          <span>Their name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            placeholder="Sam"
            required
          />
        </label>
        <label className="field field-grow">
          <span>Their login</span>
          <input
            value={login}
            onChange={(event) => setLogin(event.target.value)}
            maxLength={40}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="sam"
            required
          />
        </label>
        <button className="btn btn-small" disabled={busy || !name || !login}>
          Invite
        </button>
      </form>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      {ticket ? (
        <div className="invite-ticket" role="status">
          <strong>Hand this over now — it is shown once.</strong>
          <p>
            login <code>{ticket.login}</code>, one-time password{' '}
            <code>{ticket.password}</code>
          </p>
          <button className="link" onClick={() => setTicket(null)}>
            Done
          </button>
        </div>
      ) : null}
    </div>
  )
}

/** Recent approvals, with the one-tap way back if a thumb slipped. */
export function RecentPayouts({
  state,
  send,
  busy,
}: {
  state: AppState
  send: Send
  busy: boolean
}) {
  const kidById = new Map(state.kids.map((kid) => [kid.id, kid] as const))
  const recent = state.ledger.filter((entry) => undoPathOf(entry)).slice(0, 4)
  if (!recent.length) return null
  return (
    <section className="tile tile-recent">
      <div className="tile-head">
        <h2>Just paid</h2>
        <span className="count">undo</span>
      </div>
      <ul className="ledger">
        {recent.map((entry) => {
          const kid = kidById.get(entry.kidId)
          const path = undoPathOf(entry)
          return (
            <li key={entry.id} className="ledger-row">
              {kid ? <Avatar kid={kid} size="sm" /> : null}
              <span className={`ledger-amount ${entry.amount > 0 ? 'plus' : 'minus'}`}>
                {entry.amount > 0 ? `+${entry.amount}` : entry.amount}
              </span>
              <span className="ledger-reason">
                {entry.reason}
                <span className="tiny muted"> · {timeAgo(entry.createdAt)}</span>
              </span>
              {path ? (
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => void send(path, 'POST')}
                >
                  Undo
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Kept for the ledger view on the parent board. */
export function LedgerTile({ state }: { state: AppState }) {
  return (
    <section className="tile tile-ledger">
      <div className="tile-head">
        <h2>Latest r-coins</h2>
      </div>
      <LedgerList entries={state.ledger.slice(0, 8)} />
    </section>
  )
}

export { weekOf }
