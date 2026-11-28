import { useEffect, useState, type CSSProperties } from 'react'
import type {
  Chore,
  ChoreRun,
  ChoreTimer,
  Kid,
  LedgerEntry,
  Rate,
  Recurrence,
} from '../shared/types'

export const KID_COLORS = [
  'coral',
  'teal',
  'indigo',
  'plum',
  'olive',
  'sky',
  'sun',
  'berry',
]

export function Avatar({
  kid,
  size = 'md',
}: {
  kid: Kid
  size?: 'sm' | 'md' | 'lg'
}) {
  return (
    <span
      className={`avatar avatar-${size}`}
      style={{ '--kid': `var(--${kid.color})` } as CSSProperties}
      aria-hidden="true"
    >
      {kid.name.trim().slice(0, 1).toUpperCase() || '?'}
    </span>
  )
}

export function Coins({
  value,
  large = false,
}: {
  value: number
  large?: boolean
}) {
  return (
    <span
      className={large ? 'coins coins-lg' : 'coins'}
      title={`${value} r-coins`}
    >
      <span className="coin-glyph" aria-hidden="true">
        r
      </span>
      <span className="coins-value">{value}</span>
    </span>
  )
}

export const RECURRENCE_LABELS: Record<Recurrence, string> = {
  anytime: 'Anytime',
  once: 'One time',
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annually: 'Yearly',
}

function money(value: number): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

/** What a pile of r-coins is worth at the active exchange rate. */
export function Cash({
  coins,
  rate,
}: {
  coins: number
  rate?: Rate | null
}) {
  if (!rate) return null
  return (
    <span className="cash" title={`${rate.label} rate`}>
      ≈ {rate.currency}
      {money(coins * rate.multiplier)}
    </span>
  )
}

function whenPhrase(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `in ${minutes} min`
  const hours = Math.ceil(minutes / 60)
  if (hours < 24) return `in ${hours}h`
  const days = Math.ceil(hours / 24)
  if (days === 1) return 'tomorrow'
  if (days < 14) return `in ${days} days`
  return `in ${Math.round(days / 7)} weeks`
}

/** Whether this kid can earn the chore right now, and what to say if not. */
export function choreState(
  chore: Chore,
  runs: ChoreRun[],
  kidId: string,
  now = Date.now(),
): { blocked: boolean; label: string } {
  const run = (runs ?? []).find(
    (each) => each.choreId === chore.id && each.kidId === kidId,
  )
  if (!run) return { blocked: false, label: '' }
  if (run.done) return { blocked: true, label: 'Done ✓' }
  if (run.nextAt && run.nextAt > now)
    return { blocked: true, label: `Back ${whenPhrase(run.nextAt - now)}` }
  return { blocked: false, label: '' }
}

/** Re-renders once a second while a timer is running. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])
  return now
}

/** 4:05 — minutes and seconds left on a timer. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function timerOf(
  timers: ChoreTimer[] | undefined,
  choreId: string,
  kidId: string,
): ChoreTimer | undefined {
  return (timers ?? []).find(
    (each) => each.choreId === choreId && each.kidId === kidId,
  )
}

/** Time left on a running timer; 0 once it has run its minutes. */
export function timeLeft(
  timer: ChoreTimer | undefined,
  now: number,
): number {
  if (!timer) return 0
  return Math.max(0, timer.startedAt + timer.minutes * 60_000 - now)
}

export function Empty({
  title,
  children,
}: {
  title: string
  children?: React.ReactNode
}) {
  return (
    <div className="empty">
      <span className="empty-glyph" aria-hidden="true">
        r
      </span>
      <div>
        <strong>{title}</strong>
        {children ? <p>{children}</p> : null}
      </div>
    </div>
  )
}

export function LedgerList({ entries }: { entries: LedgerEntry[] }) {
  if (!entries.length)
    return <p className="muted tiny">No r-coins moved yet.</p>
  return (
    <ul className="ledger">
      {entries.map((entry) => (
        <li key={entry.id} className="ledger-row">
          <span className={`ledger-amount ${entry.amount > 0 ? 'plus' : 'minus'}`}>
            {entry.amount > 0 ? `+${entry.amount}` : entry.amount}
          </span>
          <span className="ledger-reason">{entry.reason}</span>
          <time className="tiny muted" dateTime={new Date(entry.createdAt).toISOString()}>
            {shortDate(entry.createdAt)}
          </time>
        </li>
      ))}
    </ul>
  )
}

export function shortDate(value: number): string {
  return new Date(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })
}

export function timeAgo(value: number): string {
  const minutes = Math.round((Date.now() - value) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days}d ago`
}
