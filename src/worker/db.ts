import type {
  AppState,
  CashOut,
  Chore,
  ChoreRun,
  ChoreTimer,
  Completion,
  Goal,
  SafeDeposit,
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

const MINUTE = 60_000
const DAY = 86_400_000

/**
 * Version 1 of the schema. It is the board tables as they were before
 * migrations had versions, and it stays idempotent so a database created by an
 * older build simply records that it is already at version 1.
 */
const baseline = [
  `CREATE TABLE IF NOT EXISTS kids (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    paused_until INTEGER NOT NULL DEFAULT 0,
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
    photo_key TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS completions_owner ON completions(owner_sub, status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS completions_kid ON completions(owner_sub, kid_id, decided_at DESC)`,
  `CREATE TABLE IF NOT EXISTS rewards (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    title TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '',
    cost INTEGER NOT NULL,
    per_month INTEGER NOT NULL DEFAULT 0,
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
  `CREATE INDEX IF NOT EXISTS redemptions_reward ON redemptions(owner_sub, reward_id, kid_id, created_at DESC)`,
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
  `CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    reward_id TEXT,
    title TEXT NOT NULL,
    target INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    done_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS goals_owner ON goals(owner_sub, kid_id, created_at DESC)`,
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
  // The house clock: which day a chore resets on, and when the week starts.
  `CREATE TABLE IF NOT EXISTS settings (
    owner_sub TEXT PRIMARY KEY,
    seeded_at INTEGER NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    week_start INTEGER NOT NULL DEFAULT 1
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
async function addColumn(
  db: D1Database,
  table: string,
  column: string,
  ddl: string,
): Promise<void> {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all()
  const columns = ((info.results ?? []) as { name: string }[]).map(
    (row) => row.name,
  )
  if (!columns.includes(column))
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`).run()
}

async function ensureColumns(db: D1Database): Promise<void> {
  await addColumn(db, 'chores', 'recurrence', "TEXT NOT NULL DEFAULT 'anytime'")
  await addColumn(db, 'chores', 'minutes', 'INTEGER NOT NULL DEFAULT 0')
  await addColumn(db, 'kids', 'paused_until', 'INTEGER NOT NULL DEFAULT 0')
  await addColumn(db, 'rewards', 'per_month', 'INTEGER NOT NULL DEFAULT 0')
  await addColumn(db, 'completions', 'photo_key', 'TEXT')
  await addColumn(db, 'settings', 'timezone', "TEXT NOT NULL DEFAULT 'UTC'")
  await addColumn(db, 'settings', 'week_start', 'INTEGER NOT NULL DEFAULT 1')
  await addColumn(db, 'goals', 'reward_id', 'TEXT')
}

/** Version 3: the kids' safe, and requests to turn coins into money. */
const safeTables = [
  `CREATE TABLE IF NOT EXISTS safe_deposits (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    rate REAL NOT NULL,
    created_at INTEGER NOT NULL,
    released_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS safe_deposits_owner
    ON safe_deposits(owner_sub, kid_id, released_at, created_at)`,
  `CREATE TABLE IF NOT EXISTS cash_outs (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    kid_id TEXT NOT NULL,
    coins INTEGER NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    rate REAL NOT NULL,
    label TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS cash_outs_owner ON cash_outs(owner_sub, status, created_at DESC)`,
]

/** Version 2: passkey credentials and the challenges they are proved against. */
const passkeyTables = [
  `CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    credential_id TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL,
    device_type TEXT,
    backed_up INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys(account_id)`,
  // A challenge is a nonce with a purpose: it can be spent once, then never.
  `CREATE TABLE IF NOT EXISTS webauthn_challenges (
    challenge TEXT PRIMARY KEY,
    account_id TEXT,
    kind TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS webauthn_challenges_expiry ON webauthn_challenges(expires_at)`,
]

/** Version 5: shared-job limits, and the read-only fridge link. */
const shareTables = [
  `CREATE TABLE IF NOT EXISTS share_links (
    owner_sub TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT 'Our board',
    created_at INTEGER NOT NULL
  )`,
]

/** Version 4: a claim queued offline carries the browser's own id, so a replay
 * can never record (or pay) the same job twice. */
const claimKey = [
  `CREATE UNIQUE INDEX IF NOT EXISTS completions_client
    ON completions(owner_sub, client_id) WHERE client_id IS NOT NULL`,
]

/**
 * Ordered schema versions. Each `up` must be safe to run twice, because a
 * database may already contain the tables from a build before versioning.
 */
export const MIGRATIONS: {
  version: number
  name: string
  up: (db: D1Database) => Promise<void>
}[] = [
  {
    version: 1,
    name: 'board tables',
    up: async (db) => {
      await db.batch(baseline.map((sql) => db.prepare(sql)))
      await ensureColumns(db)
    },
  },
  {
    version: 2,
    name: 'passkeys and webauthn challenges',
    up: async (db) => {
      await db.batch(passkeyTables.map((sql) => db.prepare(sql)))
    },
  },
  {
    version: 3,
    name: 'safe deposits and cash outs',
    up: async (db) => {
      await addColumn(db, 'settings', 'safe_rate', 'REAL NOT NULL DEFAULT 1')
      await db.batch(safeTables.map((sql) => db.prepare(sql)))
    },
  },
  {
    version: 4,
    name: 'claim keys for offline replays',
    up: async (db) => {
      await addColumn(db, 'completions', 'client_id', 'TEXT')
      await db.batch(claimKey.map((sql) => db.prepare(sql)))
    },
  },
  {
    version: 5,
    name: 'shared job limits and fridge links',
    up: async (db) => {
      await addColumn(db, 'settings', 'shared_daily', 'INTEGER NOT NULL DEFAULT 0')
      await db.batch(shareTables.map((sql) => db.prepare(sql)))
    },
  },
]

/**
 * Apply every migration this database has not recorded yet. The versions table
 * is the source of truth, so startup does not depend on guessing what exists.
 */
export async function migrate(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      )`,
    )
    .run()
  const applied = await db
    .prepare('SELECT version FROM migrations')
    .all<{ version: number }>()
  const done = new Set((applied.results ?? []).map((row) => Number(row.version)))
  for (const migration of MIGRATIONS) {
    if (done.has(migration.version)) continue
    await migration.up(db)
    await db
      .prepare(
        'INSERT OR IGNORE INTO migrations (version, name, applied_at) VALUES (?, ?, ?)',
      )
      .bind(migration.version, migration.name, Date.now())
      .run()
  }
}

export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = migrate(db).catch((error) => {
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
  paused_until: number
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
  per_month: number
  created_at: number
}
type CompletionRow = {
  id: string
  chore_id: string
  kid_id: string
  title: string
  coins: number
  status: string
  photo_key: string | null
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
type GoalRow = {
  id: string
  kid_id: string
  reward_id: string | null
  title: string
  target: number
  created_at: number
  done_at: number | null
}
type SafeRow = {
  id: string
  kid_id: string
  amount: number
  rate: number
  created_at: number
}
type CashOutRow = {
  id: string
  kid_id: string
  coins: number
  amount: number
  currency: string
  rate: number
  label: string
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
type StreakRow = { kid_id: string; day: string }

const asStatus = (value: string): Status =>
  value === 'approved' || value === 'rejected' ? value : 'pending'

const asRecurrence = (value: string): Recurrence =>
  RECURRENCES.includes(value as Recurrence) ? (value as Recurrence) : 'anytime'

const mapKid = (row: KidRow, streak: number): Kid => ({
  id: row.id,
  name: row.name,
  color: row.color,
  balance: Number(row.balance) || 0,
  streak,
  pausedUntil: Number(row.paused_until) || 0,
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
  perMonth: Number(row.per_month) || 0,
  createdAt: row.created_at,
})
const mapCompletion = (row: CompletionRow): Completion => ({
  id: row.id,
  choreId: row.chore_id,
  kidId: row.kid_id,
  title: row.title,
  coins: row.coins,
  status: asStatus(row.status),
  photoKey: row.photo_key ?? null,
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
const mapGoal = (row: GoalRow): Goal => ({
  id: row.id,
  kidId: row.kid_id,
  rewardId: row.reward_id ?? null,
  title: row.title,
  target: Number(row.target) || 0,
  createdAt: row.created_at,
  doneAt: row.done_at,
})
/**
 * What a deposit is worth now: its principal, compounded once a day at the rate
 * it was made at. Growth is shown to one decimal so small pots still move.
 */
export function safeValue(
  amount: number,
  rate: number,
  createdAt: number,
  now = Date.now(),
): number {
  const days = Math.max(0, (now - createdAt) / DAY)
  return Math.round(amount * Math.pow(1 + rate / 100, days) * 10) / 10
}

const mapSafe = (row: SafeRow, now: number): SafeDeposit => ({
  id: row.id,
  kidId: row.kid_id,
  amount: Number(row.amount) || 0,
  rate: Number(row.rate) || 0,
  createdAt: Number(row.created_at) || 0,
  value: safeValue(
    Number(row.amount) || 0,
    Number(row.rate) || 0,
    Number(row.created_at) || 0,
    now,
  ),
})

const mapCashOut = (row: CashOutRow): CashOut => ({
  id: row.id,
  kidId: row.kid_id,
  coins: Number(row.coins) || 0,
  amount: Number(row.amount) || 0,
  currency: row.currency,
  rate: Number(row.rate) || 0,
  label: row.label,
  createdAt: Number(row.created_at) || 0,
})

const mapLedger = (row: LedgerRow): LedgerEntry => ({
  id: row.id,
  kidId: row.kid_id,
  amount: row.amount,
  kind:
    row.kind === 'spend' ? 'spend' : row.kind === 'adjust' ? 'adjust' : 'earn',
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

/**
 * How far the house clock is from UTC at a given moment, in minutes. DST means
 * this is read for the moment being converted, not once per board.
 */
export function tzOffsetMinutes(timeZone: string, at: number): number {
  if (!timeZone || timeZone === 'UTC') return 0
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(at))
    const pick = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value)
    const asUtc = Date.UTC(
      pick('year'),
      pick('month') - 1,
      pick('day'),
      pick('hour') % 24,
      pick('minute'),
      pick('second'),
    )
    if (!Number.isFinite(asUtc)) return 0
    return Math.round((asUtc - Math.floor(at / 1000) * 1000) / MINUTE)
  } catch {
    return 0
  }
}

/** The calendar date (YYYY-MM-DD) this moment falls on in the house clock. */
export function localDay(at: number, offsetMinutes = 0): string {
  return new Date(at + offsetMinutes * MINUTE).toISOString().slice(0, 10)
}

/** Midnight starting the house's month, as a timestamp. */
export function monthStart(at: number, offsetMinutes = 0): number {
  const local = new Date(at + offsetMinutes * MINUTE)
  return (
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) -
    offsetMinutes * MINUTE
  )
}

/**
 * When an approved chore becomes available again.
 *
 * Days and weeks are the house's calendar, not a rolling 24 hours: a chore
 * approved at 9pm on Monday is back on Tuesday morning, and a weekly chore
 * returns on the week's first day. An empty `lastAt` means nothing is set yet.
 */
export function nextDueAt(
  lastAt: number,
  recurrence: Recurrence,
  options: { offsetMinutes?: number; weekStart?: number } = {},
): number | null {
  if (!lastAt) return null
  const offset = (options.offsetMinutes ?? 0) * MINUTE
  const weekStart = options.weekStart ?? 1
  if (recurrence === 'anytime' || recurrence === 'once') return null
  const local = lastAt + offset
  // Midnight after the approval, in house-local milliseconds.
  const midnight = Math.floor(local / DAY) * DAY + DAY
  switch (recurrence) {
    case 'daily':
      return midnight - offset
    case 'weekly': {
      let at = midnight
      while (new Date(at).getUTCDay() !== weekStart) at += DAY
      return at - offset
    }
    case 'monthly': {
      const date = new Date(local)
      return (
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) -
        offset
      )
    }
    case 'quarterly': {
      const date = new Date(local)
      const quarter = Math.floor(date.getUTCMonth() / 3) * 3
      return Date.UTC(date.getUTCFullYear(), quarter + 3, 1) - offset
    }
    case 'annually': {
      const date = new Date(local)
      return Date.UTC(date.getUTCFullYear() + 1, 0, 1) - offset
    }
    default:
      return null
  }
}

/** Consecutive house-days with an approval, ending today or yesterday. */
function streakOf(days: Set<string> | undefined, now: number, offset: number): number {
  if (!days || !days.size) return 0
  const today = localDay(now, offset)
  const yesterday = localDay(now - DAY, offset)
  const anchor = days.has(today) ? today : days.has(yesterday) ? yesterday : ''
  if (!anchor) return 0
  let cursor = Date.parse(`${anchor}T00:00:00Z`)
  let count = 0
  while (days.has(localDay(cursor, 0))) {
    count += 1
    cursor -= DAY
  }
  return count
}

/**
 * One read for the whole dashboard: the families using this are small, so a
 * single round trip keeps the UI consistent after every change.
 */
export async function loadState(
  db: D1Database,
  owner: string,
  options: { photos?: boolean } = {},
): Promise<AppState> {
  const now = Date.now()
  const setting = await db
    .prepare(
      'SELECT timezone, week_start, safe_rate, shared_daily FROM settings WHERE owner_sub = ?',
    )
    .bind(owner)
    .first<{
      timezone: string | null
      week_start: number | null
      safe_rate: number | null
      shared_daily: number | null
    }>()
  const timezone = setting?.timezone || 'UTC'
  const weekStart = Number(setting?.week_start ?? 1)
  const safeRate = Number(setting?.safe_rate ?? 1)
  const sharedDaily = Number(setting?.shared_daily ?? 0)
  const offset = tzOffsetMinutes(timezone, now)
  const results = await db.batch([
    db
      .prepare(
        `SELECT k.id, k.name, k.color, k.paused_until, k.created_at,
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
        `SELECT id, title, emoji, cost, per_month, created_at FROM rewards
        WHERE owner_sub = ? ORDER BY cost ASC, created_at ASC LIMIT 200`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, chore_id, kid_id, title, coins, status, photo_key, created_at, decided_at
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
    db
      .prepare(
        `SELECT id, kid_id, reward_id, title, target, created_at, done_at FROM goals
        WHERE owner_sub = ? ORDER BY created_at DESC LIMIT 24`,
      )
      .bind(owner),
    // One row per kid per house-day they earned something, recent enough to
    // count a streak.
    db
      .prepare(
        `SELECT kid_id, date((decided_at / 1000) + ?, 'unixepoch') AS day
        FROM completions
        WHERE owner_sub = ? AND status = 'approved' AND decided_at IS NOT NULL
          AND decided_at > ?
        GROUP BY kid_id, day ORDER BY day DESC LIMIT 800`,
      )
      .bind(offset * 60, owner, now - 120 * DAY),
    db
      .prepare(
        `SELECT id, kid_id, amount, rate, created_at FROM safe_deposits
        WHERE owner_sub = ? AND released_at IS NULL
        ORDER BY created_at ASC, id ASC LIMIT 200`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT id, kid_id, coins, amount, currency, rate, label, created_at
        FROM cash_outs WHERE owner_sub = ? AND status = 'pending'
        ORDER BY created_at DESC, id DESC LIMIT 60`,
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
          nextAt: once
            ? null
            : nextDueAt(Number(row.last_at) || 0, chore.recurrence, {
                offsetMinutes: offset,
                weekStart,
              }),
          done: once,
        },
      ]
    },
  )
  const earnedDays = new Map<string, Set<string>>()
  for (const row of rows<StreakRow>(11)) {
    const set = earnedDays.get(row.kid_id) ?? new Set<string>()
    set.add(row.day)
    earnedDays.set(row.kid_id, set)
  }
  return {
    kids: rows<KidRow>(0).map((row) =>
      mapKid(row, streakOf(earnedDays.get(row.id), now, offset)),
    ),
    chores,
    rewards: rows<RewardRow>(2).map(mapReward),
    completions: rows<CompletionRow>(3).map(mapCompletion),
    redemptions: rows<RedemptionRow>(4).map(mapRedemption),
    goals: rows<GoalRow>(10).map(mapGoal),
    safe: rows<SafeRow>(12).map((row) => mapSafe(row, now)),
    safeRate,
    cashOuts: rows<CashOutRow>(13).map(mapCashOut),
    ledger: rows<LedgerRow>(5).map(mapLedger),
    rates: rows<RateRow>(6).map(mapRate),
    runs,
    timers: rows<TimerRow>(9).map(mapTimer),
    timezone,
    weekStart,
    sharedDaily,
    photos: Boolean(options.photos),
  }
}

/**
 * A backup is every row this household owns, plus its settings. It never
 * contains accounts, sessions or passkeys: restoring a board must not move a
 * login or a credential to another household.
 */
export const BACKUP_TABLES: { table: string; columns: string[] }[] = [
  {
    table: 'kids',
    columns: ['id', 'name', 'color', 'paused_until', 'created_at'],
  },
  {
    table: 'chores',
    columns: [
      'id',
      'kid_id',
      'title',
      'note',
      'coins',
      'active',
      'recurrence',
      'minutes',
      'created_at',
    ],
  },
  {
    table: 'completions',
    columns: [
      'id',
      'chore_id',
      'kid_id',
      'title',
      'coins',
      'status',
      'photo_key',
      'created_at',
      'decided_at',
    ],
  },
  {
    table: 'rewards',
    columns: ['id', 'title', 'emoji', 'cost', 'per_month', 'created_at'],
  },
  {
    table: 'redemptions',
    columns: [
      'id',
      'reward_id',
      'kid_id',
      'title',
      'emoji',
      'cost',
      'status',
      'created_at',
      'decided_at',
    ],
  },
  {
    table: 'ledger',
    columns: ['id', 'kid_id', 'amount', 'kind', 'reason', 'created_at'],
  },
  {
    table: 'goals',
    columns: ['id', 'kid_id', 'reward_id', 'title', 'target', 'created_at', 'done_at'],
  },
  {
    table: 'rates',
    columns: ['id', 'label', 'currency', 'multiplier', 'active', 'created_at'],
  },
  {
    table: 'timers',
    columns: ['chore_id', 'kid_id', 'started_at', 'minutes'],
  },
  {
    table: 'safe_deposits',
    columns: ['id', 'kid_id', 'amount', 'rate', 'created_at', 'released_at'],
  },
  {
    table: 'cash_outs',
    columns: [
      'id',
      'kid_id',
      'coins',
      'amount',
      'currency',
      'rate',
      'label',
      'status',
      'created_at',
      'decided_at',
    ],
  },
]

const BACKUP_SETTINGS = ['timezone', 'week_start', 'safe_rate', 'shared_daily']

/** Every row this household owns, ready to be written to a JSON file. */
export async function backupHousehold(
  db: D1Database,
  owner: string,
): Promise<{
  version: number
  exportedAt: number
  settings: Record<string, unknown> | null
  tables: Record<string, Record<string, unknown>[]>
}> {
  const tables: Record<string, Record<string, unknown>[]> = {}
  for (const { table } of BACKUP_TABLES) {
    const rows = await db
      .prepare(`SELECT * FROM ${table} WHERE owner_sub = ?`)
      .bind(owner)
      .all<Record<string, unknown>>()
    tables[table] = (rows.results ?? []).map((row) => {
      const copy: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(row))
        if (key !== 'owner_sub' && key !== 'client_id') copy[key] = value
      return copy
    })
  }
  const settings = await db
    .prepare(
      `SELECT ${BACKUP_SETTINGS.join(', ')} FROM settings WHERE owner_sub = ?`,
    )
    .bind(owner)
    .first<Record<string, unknown>>()
  return {
    version: 1,
    exportedAt: Date.now(),
    settings: settings ?? null,
    tables,
  }
}

/** A value that can go into a SQLite column without surprising it. */
function cellValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string') return value.slice(0, 500)
  return null
}

/**
 * Replace this household's board with a backup. Accounts, sessions and
 * passkeys are untouched, and every row is re-keyed to the household doing the
 * restoring, so a board can move between deployments.
 */
export async function restoreHousehold(
  db: D1Database,
  owner: string,
  backup: { settings?: unknown; tables?: unknown },
): Promise<{ restored: Record<string, number>; settings: boolean }> {
  const restored: Record<string, number> = {}
  const tables =
    backup.tables && typeof backup.tables === 'object'
      ? (backup.tables as Record<string, unknown>)
      : {}
  for (const { table, columns } of BACKUP_TABLES) {
    const rows = Array.isArray(tables[table]) ? (tables[table] as unknown[]) : []
    await db.prepare(`DELETE FROM ${table} WHERE owner_sub = ?`).bind(owner).run()
    const keep = rows.slice(0, 20_000)
    const placeholders = columns.map(() => '?').join(', ')
    const statement = db.prepare(
      `INSERT OR REPLACE INTO ${table} (owner_sub, ${columns.join(', ')})
      VALUES (?, ${placeholders})`,
    )
    let written = 0
    // D1 takes a batch per call; chunk so a big ledger still restores.
    for (let start = 0; start < keep.length; start += 50) {
      const chunk = keep.slice(start, start + 50)
      const writes = chunk
        .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
        .map((row) => statement.bind(owner, ...columns.map((column) => cellValue(row[column]))))
      if (!writes.length) continue
      try {
        await db.batch(writes)
        written += writes.length
      } catch {
        // A malformed row is skipped rather than failing the whole restore.
      }
    }
    restored[table] = written
  }
  const settings =
    backup.settings && typeof backup.settings === 'object'
      ? (backup.settings as Record<string, unknown>)
      : null
  let wroteSettings = false
  if (settings) {
    await db
      .prepare('INSERT OR IGNORE INTO settings (owner_sub, seeded_at) VALUES (?, ?)')
      .bind(owner, Date.now())
      .run()
    await db
      .prepare(
        `UPDATE settings SET timezone = COALESCE(?, timezone),
          week_start = COALESCE(?, week_start),
          safe_rate = COALESCE(?, safe_rate),
          shared_daily = COALESCE(?, shared_daily) WHERE owner_sub = ?`,
      )
      .bind(
        cellValue(settings.timezone),
        cellValue(settings.week_start),
        cellValue(settings.safe_rate),
        cellValue(settings.shared_daily),
        owner,
      )
      .run()
    wroteSettings = true
  }
  return { restored, settings: wroteSettings }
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
  { title: 'Sweep the porch', note: 'Anyone can take this one', coins: 8, recurrence: 'once' },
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
