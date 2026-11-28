import {
  browserSupportsWebAuthn,
  startRegistration,
} from '@simplewebauthn/browser'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  notificationPermission,
  requestNotifications,
  showDeviceNote,
  type Permission,
} from './notify'
import type {
  AppState,
  Goal,
  Kid,
  LedgerEntry,
  ParentSummary,
  PasskeySummary,
  Reward,
  SessionSummary,
} from '../shared/types'
import { Avatar, Coins, Empty, LedgerList, shortDate, timeAgo } from './ui'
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
  const reward = state.rewards.find((each) => each.id === goal.rewardId) ?? null
  // Already asked: the parent has the request on their board until they answer.
  const asked = state.redemptions.some(
    (ask) =>
      ask.kidId === kid.id &&
      ask.status === 'pending' &&
      (goal.rewardId ? ask.rewardId === goal.rewardId : ask.title === goal.title),
  )
  const askPath =
    reward && kid.balance >= goal.target
      ? `/api/app/rewards/${reward.id}/redeem`
      : null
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
          {asked
            ? 'Asked — waiting for a grown-up'
            : left > 0
              ? `${left} r-coins to go`
              : 'Target reached'}
        </span>
        <span className="spacer" />
        {askPath && !asked ? (
          <button
            className="btn btn-small btn-coin"
            disabled={busy}
            onClick={() => void send(askPath, 'POST', { kidId: kid.id })}
          >
            Ask for it
          </button>
        ) : null}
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
              rewardId: reward.id,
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

/* --------------------------------------------------------------------- safe */

/** A piggy bank with a coin going in: the mark the safe panel folds shut with. */
function SafeGlyph() {
  return (
    <svg
      className="safe-glyph"
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
    >
      {/* Coin dropping into the slot. */}
      <circle
        cx="20"
        cy="11.4"
        r="2.5"
        fill="var(--accent-soft)"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      {/* Body. */}
      <ellipse
        cx="23"
        cy="26.5"
        rx="14"
        ry="10"
        fill="var(--accent-soft)"
        stroke="currentColor"
        strokeWidth="2.4"
      />
      {/* Ear. */}
      <path
        d="M29.8 17.6 L32.5 13.8 L34.3 18.6 Z"
        fill="var(--accent-soft)"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      {/* Snout and nostrils. */}
      <ellipse
        cx="36.5"
        cy="27.5"
        rx="4"
        ry="3.2"
        fill="var(--card)"
        stroke="currentColor"
        strokeWidth="2.2"
      />
      <circle cx="35.4" cy="27.5" r="0.75" fill="currentColor" />
      <circle cx="37.8" cy="27.5" r="0.75" fill="currentColor" />
      {/* Eye, slot, legs, curly tail. */}
      <circle cx="30.5" cy="23" r="1.3" fill="currentColor" />
      <path d="M16.5 18.4h7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path
        d="M15 36.2v3.4M28 36.2v3.4"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M9.5 22.5c-2.6-0.6-3.6-3.4-1.4-4.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * What one kid has tucked away, and a way to put more in. It starts folded shut
 * so the board stays calm: the vault mark and the running total are the whole
 * panel until the kid peeks in.
 */
export function SafeTile({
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
  const [amount, setAmount] = useState('')
  const [open, setOpen] = useState(false)
  const held = state.safe.filter((deposit) => deposit.kidId === kid.id)
  const value = held.reduce((sum, deposit) => sum + deposit.value, 0)
  const worth = Math.round(value * 10) / 10

  return (
    <div className={`safe${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="safe-toggle"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <SafeGlyph />
        <span className="safe-tally">
          <span className="eyebrow">The safe</span>
          <strong>{worth.toFixed(1)} r-coins</strong>
        </span>
        <span className="tag tag-sched">{state.safeRate}% a day</span>
        <span className="safe-more tiny muted">{open ? 'Hide' : 'Peek in'}</span>
      </button>
      {open ? (
        <div className="safe-body">
          <p className="tiny muted">
            Coins in the safe grow every day they stay there. A grown-up opens it
            at vacation or birthday time.
          </p>
          {held.length ? (
            <ul className="safe-list">
              {held.map((deposit) => (
                <li key={deposit.id}>
                  {deposit.amount} put in {shortDate(deposit.createdAt)} now worth{' '}
                  <strong>{deposit.value.toFixed(1)}</strong>
                  <span className="tiny muted"> at {deposit.rate}% a day</span>
                </li>
              ))}
            </ul>
          ) : null}
          <form
            className="safe-form"
            onSubmit={async (event) => {
              event.preventDefault()
              const coins = Number(amount)
              if (!Number.isFinite(coins) || coins < 1) return
              const ok = await send('/api/app/safe/deposit', 'POST', {
                kidId: kid.id,
                amount: coins,
              })
              if (ok) setAmount('')
            }}
          >
            <label className="field">
              <span>Move into the safe ({kid.balance} in your wallet)</span>
              <input
                type="number"
                min={1}
                max={Math.max(1, kid.balance)}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="10"
                inputMode="numeric"
              />
            </label>
            <button
              className="btn btn-small"
              disabled={
                busy ||
                !amount ||
                Number(amount) < 1 ||
                Number(amount) > kid.balance
              }
            >
              Put it in
            </button>
          </form>
        </div>
      ) : null}
    </div>
  )
}

/** The parent's view: the daily rate, what each kid holds, and opening a safe. */
export function SafeAdmin({
  state,
  send,
  busy,
}: {
  state: AppState
  send: Send
  busy: boolean
}) {
  const [rate, setRate] = useState(String(state.safeRate))
  const [label, setLabel] = useState('Vacation')

  return (
    <div className="safe-admin">
      <div className="safe-head">
        <h3 className="foot-h">The safe</h3>
        <span className="spacer" />
        <form
          className="safe-rate"
          onSubmit={(event) => {
            event.preventDefault()
            void send('/api/app/safe/rate', 'PATCH', { rate: Number(rate) })
          }}
        >
          <label className="field">
            <span>Growth a day (%)</span>
            <input
              type="number"
              min={0}
              max={10}
              step={0.1}
              value={rate}
              onChange={(event) => setRate(event.target.value)}
            />
          </label>
          <button className="btn btn-small btn-ghost" disabled={busy}>
            Save rate
          </button>
        </form>
      </div>
      <p className="tiny muted">
        New deposits earn this rate; coins already in keep the rate they went in
        at. Opening the safe returns the coins and their growth to the wallet.
      </p>
      <label className="field safe-label">
        <span>Open it for</span>
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          maxLength={40}
          placeholder="Vacation"
        />
      </label>
      <ul className="safe-list">
        {state.kids.map((kid) => {
          const held = state.safe.filter((deposit) => deposit.kidId === kid.id)
          const worth =
            Math.round(held.reduce((sum, deposit) => sum + deposit.value, 0) * 10) /
            10
          return (
            <li className="safe-row" key={kid.id}>
              <Avatar kid={kid} size="sm" />
              <strong>{kid.name}</strong>
              <span className="tiny muted">{worth.toFixed(1)} r-coins</span>
              <span className="spacer" />
              {held.length ? (
                <button
                  className="btn btn-small"
                  disabled={busy || worth < 1}
                  onClick={() =>
                    void send('/api/app/safe/release', 'POST', {
                      kidId: kid.id,
                      label: label.trim() || 'A present',
                    })
                  }
                >
                  Open for {label.trim() || 'a present'}
                </button>
              ) : (
                <span className="tag tag-quiet">Empty</span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Turning r-coins into money: the rate lives behind this button. */
export function CashRedeem({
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
  const rate = state.rates.find((each) => each.active) ?? null
  if (!rate) return null
  const waiting = state.cashOuts.find((ask) => ask.kidId === kid.id) ?? null
  const worth = Math.round(kid.balance * rate.multiplier * 100) / 100

  return (
    <div className="cash-redeem">
      <button
        className="btn btn-small btn-ghost"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        Redeem for money
      </button>
      {open ? (
        <div className="cash-panel">
          <p className="tiny muted">
            {rate.label} rate set by a grown-up: 1 r-coin = {rate.currency}
            {rate.multiplier.toFixed(2)}
          </p>
          <p>
            <strong>
              {kid.balance} r-coin{kid.balance === 1 ? '' : 's'} ≈ {rate.currency}
              {worth.toFixed(2)}
            </strong>
          </p>
          {waiting ? (
            <span className="tag">
              Asked for {waiting.currency}
              {waiting.amount.toFixed(2)} — waiting for a grown-up
            </span>
          ) : (
            <button
              className="btn btn-small btn-coin"
              disabled={busy || kid.balance < 1 || !kid.balance}
              onClick={() =>
                void send('/api/app/cash-outs', 'POST', { kidId: kid.id })
              }
            >
              Ask for the money
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

/* ----------------------------------------------------------------- passkeys */

/**
 * The words a browser throws away on purpose. A cancelled prompt is normal, so
 * it reads as a plain note rather than a failure.
 */
export function passkeyMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError')
    return 'The passkey prompt was dismissed or timed out. Nothing changed.'
  if (name === 'InvalidStateError')
    return 'That device already has a passkey for this account.'
  if (name === 'SecurityError' || name === 'NotSupportedError')
    return 'This address cannot use passkeys. They need the app’s own HTTPS address.'
  return 'This device could not finish the passkey. Try again, or keep using your password.'
}

export function PasskeyPanel() {
  const [passkeys, setPasskeys] = useState<PasskeySummary[] | null>(null)
  const [label, setLabel] = useState('')
  const [password, setPassword] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)
  const [removePassword, setRemovePassword] = useState('')
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const supported = browserSupportsWebAuthn()

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const response = await fetch('/api/auth/passkeys')
        const payload = (await response.json().catch(() => ({}))) as {
          passkeys?: PasskeySummary[]
        }
        if (live) setPasskeys(response.ok ? (payload.passkeys ?? []) : [])
      } catch {
        if (live) setPasskeys([])
      }
    })()
    return () => {
      live = false
    }
  }, [])

  async function enroll(event: FormEvent) {
    event.preventDefault()
    setProblem('')
    setNote('')
    setBusy(true)
    try {
      const start = await fetch('/api/auth/passkey/register/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      const offered = (await start.json().catch(() => ({}))) as {
        options?: unknown
        error?: string
      }
      if (!start.ok || !offered.options) {
        setProblem(offered.error ?? 'That did not work. Please try again.')
        return
      }
      const response = await startRegistration({
        optionsJSON: offered.options as never,
      })
      const finish = await fetch('/api/auth/passkey/register/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response, label: label.trim() || 'Passkey' }),
      })
      const saved = (await finish.json().catch(() => ({}))) as {
        passkeys?: PasskeySummary[]
        error?: string
      }
      if (!finish.ok) {
        setProblem(saved.error ?? 'That did not work. Please try again.')
        return
      }
      setPasskeys(saved.passkeys ?? [])
      setLabel('')
      setPassword('')
      setNote('Passkey added. You can use it on that device to sign in.')
    } catch (error) {
      setProblem(passkeyMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setProblem('')
    setNote('')
    setBusy(true)
    try {
      const response = await fetch(`/api/auth/passkeys/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: removePassword }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        passkeys?: PasskeySummary[]
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'That passkey could not be removed.')
        return
      }
      setPasskeys(payload.passkeys ?? [])
      setRemoving(null)
      setRemovePassword('')
      setNote('Passkey removed.')
    } catch {
      setProblem('Could not reach the app. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="passkeys">
      <p className="muted tiny">
        A passkey signs you in with this device’s face, finger or screen lock
        instead of typing a password. Your password keeps working, so it is
        always the way back in.
      </p>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      {note ? <p className="notice">{note}</p> : null}

      {passkeys && passkeys.length > 0 ? (
        <ul className="passkey-list">
          {passkeys.map((passkey) => (
            <li className="passkey-row" key={passkey.id}>
              <div className="passkey-what">
                <strong>{passkey.label}</strong>
                <span className="tiny muted">
                  added {shortDate(passkey.createdAt)}
                  {passkey.lastUsedAt
                    ? ` · last used ${timeAgo(passkey.lastUsedAt)}`
                    : ' · not used yet'}
                  {passkey.backedUp ? ' · synced' : ''}
                </span>
              </div>
              {removing === passkey.id ? (
                <form
                  className="passkey-confirm"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void remove(passkey.id)
                  }}
                >
                  <input
                    type="password"
                    value={removePassword}
                    onChange={(event) => setRemovePassword(event.target.value)}
                    placeholder="Your password"
                    aria-label="Password to remove this passkey"
                    autoComplete="current-password"
                    required
                    autoFocus
                  />
                  <button
                    className="btn btn-small"
                    disabled={busy || !removePassword}
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setRemoving(null)
                      setRemovePassword('')
                    }}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    setRemoving(passkey.id)
                    setRemovePassword('')
                  }}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : passkeys ? (
        <p className="muted tiny">No passkeys on this account yet.</p>
      ) : null}

      {supported ? (
        <form className="passkey-add" onSubmit={enroll}>
          <label className="field">
            <span>Name this device</span>
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              maxLength={40}
              placeholder="Priya’s iPad"
            />
          </label>
          <label className="field">
            <span>Your password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          <button className="btn btn-small" disabled={busy || !password}>
            {busy ? 'Waiting for your device…' : 'Add a passkey'}
          </button>
        </form>
      ) : (
        <p className="muted tiny">
          Passkeys need the app’s https address in a browser that supports them.
          Open that address on this device, or keep using your password.
        </p>
      )}

      <p className="muted tiny">
        Recovery: sign in with your password and remove a lost passkey here. If
        you cannot sign in at all, the app admin can reset your password — that
        keeps your passkeys — or disable the account, which removes them.
      </p>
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
  const [parents, setParents] = useState<ParentSummary[] | null>(null)
  const [me, setMe] = useState<string | null>(null)
  const [ticket, setTicket] = useState<{ login: string; password: string } | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/app/parents')
      const payload = (await response.json().catch(() => ({}))) as {
        parents?: ParentSummary[]
        me?: string | null
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'Could not load the grown-ups.')
        return
      }
      setParents(payload.parents ?? [])
      setMe(payload.me ?? null)
    } catch {
      setProblem('Could not reach the app. Please try again.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /** Every call answers with the whole list, so the panel never drifts. */
  async function call(
    path: string,
    method: string,
    body?: unknown,
  ): Promise<boolean> {
    setWorking(true)
    setProblem('')
    setNote('')
    try {
      const response = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        parents?: ParentSummary[]
        invite?: { login: string; password: string }
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'That did not work. Please try again.')
        return false
      }
      if (payload.parents) setParents(payload.parents)
      if (payload.invite) setTicket(payload.invite)
      return true
    } catch {
      setProblem('Could not reach the app. Please try again.')
      return false
    } finally {
      setWorking(false)
    }
  }

  async function invite(event: FormEvent) {
    event.preventDefault()
    const ok = await call('/api/app/parents', 'POST', { name, login })
    if (!ok) return
    setName('')
    setLogin('')
    setNote('Invited. Hand over the one-time password below.')
  }

  return (
    <div className="settings-block">
      <p className="muted">
        Give the other grown-up their own login on this same board. They choose
        a password the first time they sign in, and either parent can hand out a
        new one, lock the other out or remove them here.
      </p>
      {parents?.length ? (
        <ul className="co-parents">
          {parents.map((parent) => {
            const self = parent.id === me
            return (
              <li className="co-parent" key={parent.id}>
                <div>
                  <strong>{parent.name}</strong>
                  <span className="tiny muted"> {parent.login}</span>
                  {self ? <span className="tag">you</span> : null}
                  {parent.mustReset ? (
                    <span className="tag-sched">one-time password</span>
                  ) : null}
                  {parent.disabled ? (
                    <span className="tag-time">locked out</span>
                  ) : null}
                </div>
                {self ? (
                  <span className="tiny muted">
                    Change your own password under Access.
                  </span>
                ) : confirmId === parent.id ? (
                  <div className="access-actions">
                    <span className="tiny">Remove {parent.name} for good?</span>
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={working}
                      onClick={() => {
                        void (async () => {
                          const ok = await call(
                            `/api/app/parents/${parent.id}`,
                            'DELETE',
                          )
                          setConfirmId(null)
                          if (ok)
                            setNote(`${parent.name} can no longer sign in.`)
                        })()
                      }}
                    >
                      Yes, remove
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-ghost"
                      disabled={working}
                      onClick={() => setConfirmId(null)}
                    >
                      Keep
                    </button>
                  </div>
                ) : (
                  <div className="access-actions">
                    <button
                      type="button"
                      className="btn btn-small btn-ghost"
                      disabled={working}
                      onClick={() => {
                        void (async () => {
                          const ok = await call(
                            `/api/app/parents/${parent.id}/reset`,
                            'POST',
                            {},
                          )
                          if (ok)
                            setNote('Hand over the new one-time password below.')
                        })()
                      }}
                    >
                      New one-time password
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-ghost"
                      disabled={working}
                      onClick={() =>
                        void call(
                          `/api/app/parents/${parent.id}/access`,
                          'POST',
                          { disabled: !parent.disabled },
                        )
                      }
                    >
                      {parent.disabled ? 'Allow sign-in' : 'Lock out'}
                    </button>
                    <button
                      type="button"
                      className="link"
                      disabled={working}
                      onClick={() => setConfirmId(parent.id)}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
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
      {note ? <p className="notice tiny">{note}</p> : null}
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

/* --------------------------------------------------------- device nudges */

/**
 * Notifications are opt-in and every answer is fine. A parent who blocks them
 * keeps the in-page toasts and sees nothing broken: no error, no repeated
 * prompt, just a line saying the board still works.
 */
export function NotificationPanel() {
  const [permission, setPermission] = useState<Permission>(() =>
    notificationPermission(),
  )
  const [note, setNote] = useState('')
  const [asking, setAsking] = useState(false)

  async function ask() {
    setAsking(true)
    const result = await requestNotifications()
    setPermission(result)
    setAsking(false)
    if (result === 'granted') setNote('This device can nudge you now.')
    else if (result === 'denied')
      setNote(
        'Blocked in this browser’s settings. Nothing else changes — the board still shows every change while it is open.',
      )
    else if (result === 'unsupported')
      setNote('This browser does not offer notifications. The board still works.')
    else setNote('No answer chosen yet. The board works either way.')
  }

  async function test() {
    const shown = await showDeviceNote(
      'r-coin',
      'A job is waiting for a grown-up.',
      'rcoin-test',
    )
    setNote(
      shown
        ? 'That is what a nudge looks like.'
        : 'This device would not show a note. Nothing is broken — the board still works.',
    )
  }

  return (
    <div className="notice-panel">
      <p className="tiny muted">
        A nudge on this device when a job is waiting, or when a grown-up has
        approved one. Allowing it is optional.
      </p>
      {permission === 'granted' ? (
        <div className="notice-actions">
          <span className="tag tag-sched">On for this device</span>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => void test()}
          >
            Send a test
          </button>
        </div>
      ) : permission === 'denied' ? (
        <p className="muted tiny">
          Blocked for r-coin in this browser. You will still see every change
          while the board is open — nothing else is affected.
        </p>
      ) : permission === 'unsupported' ? (
        <p className="muted tiny">
          This browser does not offer notifications. The board still works.
        </p>
      ) : (
        <button
          type="button"
          className="btn btn-small"
          disabled={asking}
          onClick={() => void ask()}
        >
          {asking ? 'Asking…' : 'Turn on nudges'}
        </button>
      )}
      {note ? <p className="tiny muted">{note}</p> : null}
    </div>
  )
}

/* ------------------------------------------------------------- sessions */

/** Every device signed in to this account, with a way to end one. */
export function SessionsPanel() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/auth/sessions')
      const payload = (await response.json().catch(() => ({}))) as {
        sessions?: SessionSummary[]
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'Could not list your devices.')
        return
      }
      setProblem('')
      setSessions(payload.sessions ?? [])
    } catch {
      setProblem('Could not reach the app.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function end(id: string) {
    setBusy(true)
    setProblem('')
    try {
      const response = await fetch(`/api/auth/sessions/${id}`, {
        method: 'DELETE',
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string
        }
        setProblem(payload.error ?? 'That device could not be signed out.')
        return
      }
      await load()
    } catch {
      setProblem('Could not reach the app.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="notice-panel">
      <p className="tiny muted">
        Changing your password signs the others out already. This is the list in
        case a tablet was left signed in somewhere.
      </p>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      {sessions === null ? (
        <p className="muted tiny">Looking up your devices…</p>
      ) : sessions.length === 0 ? (
        <p className="muted tiny">No devices listed.</p>
      ) : (
        <ul className="session-list">
          {sessions.map((session) => (
            <li key={session.id} className="session-row">
              <div>
                <strong>
                  {session.current ? 'This device' : 'Another device'}
                </strong>
                <span className="tiny muted">
                  {' '}
                  · signed in {shortDate(session.createdAt)}
                </span>
              </div>
              {session.current ? (
                <span className="tag tag-quiet">You</span>
              ) : (
                <button
                  className="link is-danger"
                  disabled={busy}
                  onClick={() => void end(session.id)}
                >
                  Sign it out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

