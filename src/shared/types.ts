export type Status = 'pending' | 'approved' | 'rejected'

/** How often a chore can pay out again after it is approved. */
export type Recurrence =
  | 'anytime'
  | 'once'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'annually'

export type Kid = {
  id: string
  name: string
  color: string
  balance: number
  /** Days in a row with at least one approved chore, counted in house time. */
  streak: number
  /** Chores rest until this time; 0 means nothing is paused. */
  pausedUntil: number
  createdAt: number
}

export type Chore = {
  id: string
  title: string
  note: string
  coins: number
  /** null means any kid in the house can do it. */
  kidId: string | null
  recurrence: Recurrence
  /** Minutes the kid must run the timer for; 0 means no timer. */
  minutes: number
  createdAt: number
}

/** A timer a kid has started for a timed chore. */
export type ChoreTimer = {
  choreId: string
  kidId: string
  startedAt: number
  minutes: number
}

/** When one kid last earned a chore and when they can earn it again. */
export type ChoreRun = {
  choreId: string
  kidId: string
  lastAt: number
  /** null while the chore can be done any time (or is finished for good). */
  nextAt: number | null
  /** A one-time chore this kid has already been paid for. */
  done: boolean
}

export type Completion = {
  id: string
  choreId: string
  kidId: string
  title: string
  coins: number
  status: Status
  /** Set when the kid sent a photo with the claim. */
  photoKey: string | null
  createdAt: number
  decidedAt: number | null
}

export type Reward = {
  id: string
  title: string
  emoji: string
  cost: number
  /** How many times one kid may claim it in a month; 0 means no limit. */
  perMonth: number
  createdAt: number
}

export type Redemption = {
  id: string
  rewardId: string
  kidId: string
  title: string
  emoji: string
  cost: number
  status: Status
  createdAt: number
  decidedAt: number | null
}

/**
 * One deposit in a kid's safe. Growth is per deposit, at the daily rate that was
 * in force when the coins went in, so changing the rate never rewrites history.
 */
export type SafeDeposit = {
  id: string
  kidId: string
  amount: number
  /** Percent per day this deposit grows at. */
  rate: number
  createdAt: number
  /** Principal plus growth so far, to one decimal place. */
  value: number
}

/** A kid's request to turn r-coins into money at the parent's exchange rate. */
export type CashOut = {
  id: string
  kidId: string
  /** r-coins that will be spent when the parent hands the money over. */
  coins: number
  /** Money owed, rounded to cents. */
  amount: number
  currency: string
  /** The rate the request was made at: currency units per r-coin. */
  rate: number
  /** The rate's name, such as "Vacation". */
  label: string
  createdAt: number
}

/** A thing a kid is saving up for, shown as a progress bar on their board. */
export type Goal = {
  id: string
  kidId: string
  /** The shelf reward this goal stands for, so the kid can ask in one tap. */
  rewardId: string | null
  title: string
  target: number
  createdAt: number
  doneAt: number | null
}

export type LedgerEntry = {
  id: string
  kidId: string
  amount: number
  /** `adjust` entries reverse an approval that was given by mistake. */
  kind: 'earn' | 'spend' | 'adjust'
  reason: string
  createdAt: number
}

/** A named r-coin → money rate, e.g. "Vacation" at 1.20 per r-coin. */
export type Rate = {
  id: string
  label: string
  currency: string
  /** Currency units per r-coin. */
  multiplier: number
  active: boolean
  createdAt: number
}

export type AppState = {
  kids: Kid[]
  chores: Chore[]
  rewards: Reward[]
  completions: Completion[]
  redemptions: Redemption[]
  goals: Goal[]
  /** Unreleased deposits in the kids' safes. */
  safe: SafeDeposit[]
  /** Percent per day new deposits earn; a parent sets it. */
  safeRate: number
  /** Requests waiting for a parent to hand over money. */
  cashOuts: CashOut[]
  ledger: LedgerEntry[]
  runs: ChoreRun[]
  rates: Rate[]
  timers: ChoreTimer[]
  /** IANA name the household's days and weeks are counted in. */
  timezone: string
  /** 0 (Sunday) to 6 (Saturday): the day a repeating week starts on. */
  weekStart: number
  /** How many "anyone" jobs one kid may take per day; 0 means no limit. */
  sharedDaily: number
  /** Whether this worker can store the photos kids send with a claim. */
  photos: boolean
}

/** An app admin (from environment variables), a parent, or a kid. */
export type Role = 'admin' | 'parent' | 'kid'

export type SessionUser = {
  /** The household the board belongs to; "admin" for the app admin. */
  sub: string
  name: string
  role: Role
  /** Set for a kid's own session. */
  kidId: string | null
  login: string | null
  /** A temporary password the account holder must replace before anything else. */
  mustReset: boolean
  /** A kid session that unlocked parent view with the parent PIN. */
  unlocked: boolean
}

export type Session = {
  user: SessionUser | null
  mode: 'local' | 'freebuff' | 'accounts'
  database: boolean
  /** Whether the app admin credentials are configured in the environment. */
  adminConfigured: boolean
  /** Whether photo proof can be stored on this worker. */
  photos: boolean
}

/** A kid's login handle, as shown to their parent. */
export type KidLogin = { kidId: string; login: string }

/** One passkey a parent has registered, as listed in Setup → Access. */
export type PasskeySummary = {
  id: string
  label: string
  createdAt: number
  lastUsedAt: number | null
  /** True when the authenticator syncs (iCloud, Google, a password manager). */
  backedUp: boolean
}

/** One grown-up of this household, for the co-parent invite list. */
export type ParentSummary = {
  id: string
  name: string
  login: string
  mustReset: boolean
  disabled: boolean
  lastLoginAt: number | null
}

/** One device signed in to this account, for Setup → Access. */
export type SessionSummary = {
  id: string
  createdAt: number
  expiresAt: number
  /** True for the session making the request. */
  current: boolean
}

/** What a read-only fridge link shows: first names and totals, no logins. */
export type ViewBoard = {
  label: string
  sharedAt: number
  kids: { name: string; balance: number; streak: number; paused: boolean }[]
  chores: { title: string; coins: number; recurrence: Recurrence }[]
  waiting: number
}

/** One invited parent, as the app admin sees them. */
export type HouseholdSummary = {
  id: string
  name: string
  createdAt: number
  kids: number
  parents: ParentSummary[]
}
