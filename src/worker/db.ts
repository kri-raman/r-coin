import type {
  AppState,
  Chore,
  ChoreRun,
  ChoreTimer,
  Completion,
  Kid,
  LedgerEntry,
  Rate,
  Recurrence,
  Redemption,
  Reward,
  Status,
} from '../shared/types'

export const RECURRENCES: Recurrence[] = [
  'anytime',
  'once',
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'annually',
]

const DAY = 86_400_000

const schema = [
  `CREATE TABLE IF NOT EXISTS kids (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kids_owner ON kids(owner_sub, created_at)`,
  `CREATE TABLE IF NOT EXISTS chores (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    kid_id TEXT,
    title TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    coins INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    recurrence TEXT NOT NULL DEFAULT 'anytime',
    minutes INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS chores_owner ON chores(owner_sub, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS completions (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    chore_id TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    title TEXT NOT NULL,
    coins INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS completions_owner ON completions(owner_sub, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS rewards (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    title TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '',
    cost INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rewards_owner ON rewards(owner_sub, cost)`,
  `CREATE TABLE IF NOT EXISTS redemptions (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    reward_id TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    title TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '',
    cost INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS redemptions_owner ON redemptions(owner_sub, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ledger (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    kind TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ledger_owner ON ledger(owner_sub, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS ledger_kid ON ledger(owner_sub, kid_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS rates (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    label TEXT NOT NULL,
    currency TEXT NOT NULL DEFAULT '$',
    multiplier REAL NOT NULL,
    active INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rates_owner ON rates(owner_sub, created_at)`,
  `CREATE TABLE IF NOT EXISTS timers (
    owner_sub TEXT NOT NULL,
    chore_id TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    minutes INTEGER NOT NULL,
    PRIMARY KEY (owner_sub, chore_id, kid_id)
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    owner_sub TEXT PRIMARY KEY,
    seeded_at INTEGER NOT NULL
  )`,
  // A household is the data owner every board table above is keyed by.
  `CREATE TABLE IF NOT EXISTS households (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    pin_hash TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    household_id TEXT,
    role TEXT NOT NULL,
    login TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    kid_id TEXT,
    must_reset INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    last_login_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS accounts_household ON accounts(household_id, role)`,
  `CREATE INDEX IF NOT EXISTS accounts_kid ON accounts(kid_id)`,
  // Only the SHA-256 of a session token is stored, never the token itself.
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    account_id TEXT,
    household_id TEXT,
    role TEXT NOT NULL,
    kid_id TEXT,
    unlocked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    key TEXT PRIMARY KEY,
    failed INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
]

const ready = new WeakMap<D1Database, Promise<void>>()

/** Columns added after the first release; created on demand for old rows. */
async function ensureColumns(db: D1Database): Promise<void> {
  const info = await db.prepare('PRAGMA table_info(chores)').all()
  const columns = ((info.results ?? []) as { name: string }[]).map(
    (row) => row.name,
  )
  if (!columns.includes('recurrence'))
    await db
      .prepare(
        `ALTER TABLE chores ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'anytime'`,
      )
      .run()
  if (!columns.includes('minutes'))
    await db
      .prepare(
        `ALTER TABLE chores ADD COLUMN minutes INTEGER NOT NULL DEFAULT 0`,
      )
      .run()
}

export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = db
      .batch(schema.map((sql) => db.prepare(sql)))
      .then(() => ensureColumns(db))
      .catch((error) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, pending)
  }
  return pending
}

type KidRow = {
  id: string
  name: string
  color: string
  balance: number
  created_at: number
}
type ChoreRow = {
  id: string
  kid_id: string | null
  title: string
  note: string
  coins: number
  recurrence: string
  minutes: number
  created_at: number
}
type RewardRow = {
  id: string
  title: string
  emoji: string
  cost: number
  created_at: number
}
type CompletionRow = {
  id: string
  chore_id: string
  kid_id: string
  title: string
  coins: number
  status: string
  created_at: number
  decided_at: number | null
}
type RedemptionRow = {
  id: string
  reward_id: string
  kid_id: string
  title: string
  emoji: string
  cost: number
  status: string
  created_at: number
  decided_at: number | null
}
type LedgerRow = {
  id: string
  kid_id: string
  amount: number
  kind: string
  reason: string
  created_at: number
}
type RateRow = {
  id: string
  label: string
  currency: string
  multiplier: number
  active: number
  created_at: number
}
type RunRow = {
  chore_id: string
  kid_id: string
  last_at: number
}
type TimerRow = {
  chore_id: string
  kid_id: string
  started_at: number
  minutes: number
}

const asStatus = (value: string): Status =>
  value === 'approved' || value === 'rejected' ? value : 'pending'

const asRecurrence = (value: string): Recurrence =>
  RECURRENCES.includes(value as Recurrence) ? (value as Recurrence) : 'anytime'

const mapKid = (row: KidRow): Kid => ({
  id: row.id,
  name: row.name,
  color: row.color,
  balance: Number(row.balance) || 0,
  createdAt: row.created_at,
})
const mapChore = (row: ChoreRow): Chore => ({
  id: row.id,
  title: row.title,
  note: row.note,
  coins: row.coins,
  kidId: row.kid_id,
  recurrence: asRecurrence(row.recurrence),
  minutes: Number(row.minutes) || 0,
  createdAt: row.created_at,
})
const mapReward = (row: RewardRow): Reward => ({
  id: row.id,
  title: row.title,
  emoji: row.emoji,
  cost: row.cost,
  createdAt: row.created_at,
})
const mapCompletion = (row: CompletionRow): Completion => ({
  id: row.id,
  choreId: row.chore_id,
  kidId: row.kid_id,
  title: row.title,
  coins: row.coins,
  status: asStatus(row.status),
  createdAt: row.created_at,
  decidedAt: row.decided_at,
})
const mapRedemption = (row: RedemptionRow): Redemption => ({
  id: row.id,
  rewardId: row.reward_id,
  kidId: row.kid_id,
  title: row.title,
  emoji: row.emoji,
  cost: row.cost,
  status: asStatus(row.status),
  createdAt: row.created_at,
  decidedAt: row.decided_at,
})
const mapLedger = (row: LedgerRow): LedgerEntry => ({
  id: row.id,
  kidId: row.kid_id,
  amount: row.amount,
  kind: row.kind === 'spend' ? 'spend' : 'earn',
  reason: row.reason,
  createdAt: row.created_at,
})
const mapTimer = (row: TimerRow): ChoreTimer => ({
  choreId: row.chore_id,
  kidId: row.kid_id,
  startedAt: Number(row.started_at) || 0,
  minutes: Number(row.minutes) || 0,
})
const mapRate = (row: RateRow): Rate => ({
  id: row.id,
  label: row.label,
  currency: row.currency,
  multiplier: Number(row.multiplier) || 0,
  active: Boolean(row.active),
  createdAt: row.created_at,
})

function addMonths(from: number, months: number): number {
  const date = new Date(from)
  const target = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + months,
      1,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  )
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate()
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay))
  return target.getTime()
}

/** When an approved chore becomes available again. */
export function nextDueAt(
  lastAt: number,
  recurrence: Recurrence,
): number | null {
  switch (recurrence) {
    case 'daily':
      return lastAt + DAY
    case 'weekly':
      return lastAt + 7 * DAY
    case 'monthly':
      return addMonths(lastAt, 1)
    case 'quarterly':
      return addMonths(lastAt, 3)
    case 'annually':
      return addMonths(lastAt, 12)
    default:
      return null
  }
}

/**
 * One read for the whole dashboard: the families using this are small, so a
 * single round trip keeps the UI consistent after every change.
 */
export async function loadState(
  db: D1Database,
  owner: string,
): Promise<AppState> {
  const now = Date.now()
  const results = await db.batch([
    db
      .prepare(
        `SELECT k.id, k.name, k.color, k.created_at,
          COALESCE((SELECT SUM(l.amount) FROM ledger l
            WHERE l.owner_sub = k.owner_sub AND l.kid_id = k.id), 0) AS balance
        FROM kids k WHERE k.owner_sub = ?
        ORDER BY k.created_at ASC, k.id ASC LIMIT 24`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, kid_id, title, note, coins, recurrence, minutes, created_at FROM chores
        WHERE owner_sub = ? AND active = 1
        ORDER BY created_at DESC, id DESC LIMIT 200`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, title, emoji, cost, created_at FROM rewards
        WHERE owner_sub = ? ORDER BY cost ASC, created_at ASC LIMIT 200`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, chore_id, kid_id, title, coins, status, created_at, decided_at
        FROM completions WHERE owner_sub = ? AND status = 'pending'
        ORDER BY created_at DESC, id DESC LIMIT 60`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, reward_id, kid_id, title, emoji, cost, status, created_at, decided_at
        FROM redemptions WHERE owner_sub = ? AND status = 'pending'
        ORDER BY created_at DESC, id DESC LIMIT 60`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, kid_id, amount, kind, reason, created_at FROM ledger
        WHERE owner_sub = ? ORDER BY created_at DESC, id DESC LIMIT 80`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, label, currency, multiplier, active, created_at FROM rates
        WHERE owner_sub = ? ORDER BY created_at ASC, id ASC LIMIT 20`,
      )
      .bind(owner),
    // A repeating chore can only be blocked by an approval inside the current
    // (at most one year) period, so older rows are not needed.
    db
      .prepare(
        `SELECT chore_id, kid_id, MAX(decided_at) AS last_at FROM completions
        WHERE owner_sub = ? AND status = 'approved' AND decided_at IS NOT NULL
          AND decided_at > ?
        GROUP BY chore_id, kid_id
        ORDER BY last_at DESC LIMIT 400`,
      )
      .bind(owner, now - 400 * DAY),
    db
      .prepare(
        `SELECT c.chore_id, c.kid_id, MAX(c.decided_at) AS last_at
        FROM completions c
        JOIN chores ch ON ch.id = c.chore_id AND ch.owner_sub = c.owner_sub
        WHERE c.owner_sub = ? AND c.status = 'approved'
          AND ch.recurrence = 'once' AND c.decided_at IS NOT NULL
        GROUP BY c.chore_id, c.kid_id LIMIT 200`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT chore_id, kid_id, started_at, minutes FROM timers
        WHERE owner_sub = ? ORDER BY started_at DESC LIMIT 200`,
      )
      .bind(owner),
  ])
  const rows = <T,>(index: number): T[] =>
    (results[index]?.results ?? []) as T[]
  const chores = rows<ChoreRow>(1).map(mapChore)
  const byId = new Map(chores.map((chore) => [chore.id, chore] as const))
  const runs: ChoreRun[] = [...rows<RunRow>(7), ...rows<RunRow>(8)].flatMap(
    (row) => {
      const chore = byId.get(row.chore_id)
      if (!chore) return []
      const once = chore.recurrence === 'once'
      return [
        {
          choreId: row.chore_id,
          kidId: row.kid_id,
          lastAt: Number(row.last_at) || 0,
          nextAt: once ? null : nextDueAt(Number(row.last_at) || 0, chore.recurrence),
          done: once,
        },
      ]
    },
  )
  return {
    kids: rows<KidRow>(0).map(mapKid),
    chores,
    rewards: rows<RewardRow>(2).map(mapReward),
    completions: rows<CompletionRow>(3).map(mapCompletion),
    redemptions: rows<RedemptionRow>(4).map(mapRedemption),
    ledger: rows<LedgerRow>(5).map(mapLedger),
    rates: rows<RateRow>(6).map(mapRate),
    runs,
    timers: rows<TimerRow>(9).map(mapTimer),
  }
}

/** The starter board: every schedule the app supports, shown once. */
const STARTER_CHORES: {
  title: string
  note: string
  coins: number
  recurrence: Recurrence
  minutes?: number
}[] = [
  { title: 'Make your bed', note: 'Before breakfast', coins: 3, recurrence: 'daily' },
  { title: 'Brush your teeth', note: 'Morning and night', coins: 2, recurrence: 'daily' },
  {
    title: 'Practise an instrument',
    note: 'The timer runs while you play',
    coins: 3,
    recurrence: 'daily',
    minutes: 15,
  },
  { title: 'Tidy your room', note: 'Floors clear, toys away', coins: 5, recurrence: 'weekly' },
  { title: 'Bins out', note: 'The night before collection', coins: 4, recurrence: 'weekly' },
  { title: 'Water the plants', note: '', coins: 3, recurrence: 'weekly' },
  { title: 'Wash the car', note: '', coins: 20, recurrence: 'monthly' },
  { title: 'Clean the fridge shelves', note: 'Before the food shop', coins: 25, recurrence: 'monthly' },
  { title: 'Sort the garage', note: 'One corner at a time', coins: 60, recurrence: 'quarterly' },
  { title: 'Deep clean the play room', note: '', coins: 50, recurrence: 'quarterly' },
  { title: 'Spring clean your wardrobe', note: 'Outgrow, repair, keep', coins: 120, recurrence: 'annually' },
  { title: 'Help wash the windows', note: 'A one-off job', coins: 15, recurrence: 'once' },
]

/**
 * First visit for a parent: fill the board with the starter chores and an
 * everyday exchange rate. The settings row claims the work once, so deleting
 * a starter chore never brings it back.
 */
export async function bootstrap(db: D1Database, owner: string): Promise<void> {
  const seen = await db
    .prepare('SELECT seeded_at FROM settings WHERE owner_sub = ?')
    .bind(owner)
    .first()
  if (seen) return
  const now = Date.now()
  const claim = await db
    .prepare('INSERT OR IGNORE INTO settings (owner_sub, seeded_at) VALUES (?, ?)')
    .bind(owner, now)
    .run()
  if ((claim.meta?.changes ?? 0) === 0) return
  const statements: D1PreparedStatement[] = STARTER_CHORES.map((chore, index) =>
    db
      .prepare(
        `INSERT INTO chores (id, owner_sub, kid_id, title, note, coins, active, recurrence, minutes, created_at)
        VALUES (?, ?, NULL, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        owner,
        chore.title,
        chore.note,
        chore.coins,
        chore.recurrence,
        chore.minutes ?? 0,
        now - index * 1000,
      ),
  )
  statements.push(
    db
      .prepare(
        `INSERT INTO rates (id, owner_sub, label, currency, multiplier, active, created_at)
        VALUES (?, ?, 'Everyday', '$', 1, 1, ?)`,
      )
      .bind(crypto.randomUUID(), owner, now),
  )
  await db.batch(statements)
}

export async function balanceOf(
  db: D1Database,
  owner: string,
  kidId: string,
): Promise<number> {
  const row = await db
    .prepare(
      'SELECT COALESCE(SUM(amount), 0) AS balance FROM ledger WHERE owner_sub = ? AND kid_id = ?',
    )
    .bind(owner, kidId)
    .first<{ balance: number }>()
  return Number(row?.balance) || 0
}
