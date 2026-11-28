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
  createdAt: number
  decidedAt: number | null
}

export type Reward = {
  id: string
  title: string
  emoji: string
  cost: number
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

export type LedgerEntry = {
  id: string
  kidId: string
  amount: number
  kind: 'earn' | 'spend'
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
  ledger: LedgerEntry[]
  runs: ChoreRun[]
  rates: Rate[]
  timers: ChoreTimer[]
}

export type Session = {
  user: { sub: string; name?: string; email?: string } | null
  mode: 'local' | 'freebuff' | 'setup'
  database: boolean
}
