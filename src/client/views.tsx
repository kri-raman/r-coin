import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser'
import { useEffect, useState, type FormEvent } from 'react'
import type {
  AppState,
  Chore,
  HouseholdSummary,
  Kid,
  KidLogin,
  Rate,
  Recurrence,
  Reward,
  SessionUser,
} from '../shared/types'
import {
  Avatar,
  choreState,
  Coins,
  Empty,
  formatClock,
  KID_COLORS,
  LedgerList,
  RECURRENCE_LABELS,
  timeAgo,
  timeLeft,
  timerOf,
  useNow,
} from './ui'
import {
  BreakButton,
  CashRedeem,
  CoParentPanel,
  goalOf,
  GoalForm,
  GoalTile,
  HouseClockTab,
  LedgerTile,
  PasskeyPanel,
  RecentPayouts,
  SafeAdmin,
  NotificationPanel,
  passkeyMessage,
  SafeTile,
  SessionsPanel,
  shrinkPhoto,
  StreakChip,
  ThemePicker,
} from './extras'
import {
  AdjustCoins,
  BackupPanel,
  SharePanel,
  SharedJobLimit,
  StarterChores,
} from './panels'

export type Send = (
  path: string,
  method?: string,
  body?: unknown,
) => Promise<boolean>

type ViewProps = { state: AppState; send: Send; busy: boolean }

/* ------------------------------------------------------------------ board */

/* ----------------------------------------------------------------- parent */

export function ParentView({ state, send, busy }: ViewProps) {
  return (
    <div className="bento">
      <HouseholdPanel state={state} />
      <WaitingPanel state={state} send={send} busy={busy} />
      <GoalsOverview state={state} send={send} busy={busy} />
      <LedgerTile state={state} />
      <RecentPayouts state={state} send={send} busy={busy} />
    </div>
  )
}

/* ------------------------------------------------------------------- goals */

function GoalsOverview({ state, send, busy }: ViewProps) {
  if (!state.kids.length) return null
  return (
    <section className="tile tile-goals">
      <div className="tile-head">
        <h2>Saving up</h2>
        <span className="count">{state.goals.length}</span>
      </div>
      <div className="goal-list">
        {state.kids.map((kid) => (
          <div className="goal-row" key={kid.id}>
            <div className="goal-row-head">
              <Avatar kid={kid} size="sm" />
              <strong>{kid.name}</strong>
              <span className="spacer" />
              <GoalForm
                kid={kid}
                goal={goalOf(state, kid.id)}
                send={send}
                busy={busy}
              />
            </div>
            <GoalTile state={state} kid={kid} send={send} busy={busy} />
          </div>
        ))}
      </div>
      <SafeAdmin state={state} send={send} busy={busy} />
    </section>
  )
}

/* --------------------------------------------------------------- household */

function HouseholdPanel({ state }: { state: AppState }) {
  const wallet = state.kids.reduce((total, kid) => total + kid.balance, 0)
  const waiting =
    state.completions.length +
    state.redemptions.length +
    (state.cashOuts?.length ?? 0)
  return (
    <section className="tile tile-hero">
      <div className="hero">
        <div className="hero-copy">
          <span className="eyebrow">My household</span>
          <h1>
            Chores done.
            <br />
            r-coins earned.
          </h1>
          <p>
            Set what every job is worth, give the thumbs up when it is really
            finished, and let the coins do the celebrating.
          </p>
        </div>
        <div className="hero-stats">
          <div className="stat">
            <span>{wallet}</span>
            <small>r-coins in wallets</small>
          </div>
          <div className="stat">
            <span>{waiting}</span>
            <small>waiting on you</small>
          </div>
          <div className="stat">
            <span>{state.chores.length}</span>
            <small>jobs on the board</small>
          </div>
        </div>
      </div>

      <div className="kid-strip" aria-label="Kids">
        {state.kids.map((kid) => (
          <a className="kid-card" key={kid.id} href={`#kid/${kid.id}`}>
            <Avatar kid={kid} />
            <span className="kid-card-text">
              <strong>{kid.name}</strong>
              <Coins value={kid.balance} />
            </span>
            <span className="kid-card-go" aria-hidden="true">
              →
            </span>
          </a>
        ))}
        {!state.kids.length && (
          <p className="muted">
            Start in <strong>Kids</strong> and add your first kid to open the
            board.
          </p>
        )}
      </div>
    </section>
  )
}

/* --------------------------------------------------------------- approvals */

function WaitingPanel({ state, send, busy }: ViewProps) {
  const kidById = new Map(state.kids.map((kid) => [kid.id, kid] as const))
  const waiting =
    state.completions.length +
    state.redemptions.length +
    (state.cashOuts?.length ?? 0)

  return (
    <section className="tile tile-waiting">
      <div className="tile-head">
        <h2>Waiting for your eyes</h2>
        <span className="count">{waiting}</span>
      </div>
        {!waiting ? (
          <p className="muted">
            Nothing is waiting. Every job is settled and every wallet is up to
            date.
          </p>
        ) : (
          <ul className="pending">
            {state.completions.map((completion) => {
              const kid = kidById.get(completion.kidId)
              return (
                <li className="pending-item" key={completion.id}>
                  {kid ? <Avatar kid={kid} size="sm" /> : null}
                  <div className="pending-what">
                    <strong>{kid?.name ?? 'Someone'}</strong> finished{' '}
                    <em>{completion.title}</em>
                    <span className="tiny muted"> · {timeAgo(completion.createdAt)}</span>
                    {completion.photoKey ? (
                      <a
                        className="claim-photo-link"
                        href={`/api/app/photos/${completion.id}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        photo
                      </a>
                    ) : null}
                  </div>
                  <Coins value={completion.coins} />
                  <div className="pending-actions">
                    <button
                      className="btn btn-small"
                      disabled={busy}
                      onClick={() =>
                        void send(
                          `/api/app/completions/${completion.id}/decide`,
                          'POST',
                          { approve: true },
                        )
                      }
                    >
                      Give {completion.coins}
                    </button>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void send(
                          `/api/app/completions/${completion.id}/decide`,
                          'POST',
                          { approve: false },
                        )
                      }
                    >
                      Not yet
                    </button>
                  </div>
                </li>
              )
            })}
            {state.redemptions.map((redemption) => {
              const kid = kidById.get(redemption.kidId)
              return (
                <li className="pending-item is-reward" key={redemption.id}>
                  {kid ? <Avatar kid={kid} size="sm" /> : null}
                  <div className="pending-what">
                    <strong>{kid?.name ?? 'Someone'}</strong> asks for{' '}
                    <em>
                      {redemption.emoji} {redemption.title}
                    </em>
                    <span className="tiny muted"> · {timeAgo(redemption.createdAt)}</span>
                  </div>
                  <Coins value={redemption.cost} />
                  <div className="pending-actions">
                    <button
                      className="btn btn-small"
                      disabled={busy}
                      onClick={() =>
                        void send(
                          `/api/app/redemptions/${redemption.id}/decide`,
                          'POST',
                          { approve: true },
                        )
                      }
                    >
                      Hand it over
                    </button>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void send(
                          `/api/app/redemptions/${redemption.id}/decide`,
                          'POST',
                          { approve: false },
                        )
                      }
                    >
                      Not yet
                    </button>
                  </div>
                </li>
              )
            })}
            {(state.cashOuts ?? []).map((ask) => {
              const kid = kidById.get(ask.kidId)
              return (
                <li className="pending-item is-reward" key={ask.id}>
                  {kid ? <Avatar kid={kid} size="sm" /> : null}
                  <div className="pending-what">
                    <strong>{kid?.name ?? 'Someone'}</strong> asks for{' '}
                    <em>
                      {ask.currency}
                      {ask.amount.toFixed(2)}
                    </em>{' '}
                    in money
                    <span className="tiny muted">
                      {' '}· {ask.coins} r-coin{ask.coins === 1 ? '' : 's'} at the{' '}
                      {ask.label} rate ·{' '}
                      {timeAgo(ask.createdAt)}
                    </span>
                  </div>
                  <Coins value={ask.coins} />
                  <div className="pending-actions">
                    <button
                      className="btn btn-small"
                      disabled={busy}
                      onClick={() =>
                        void send(`/api/app/cash-outs/${ask.id}/decide`, 'POST', {
                          approve: true,
                        })
                      }
                    >
                      Give {ask.currency}
                      {ask.amount.toFixed(2)}
                    </button>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void send(`/api/app/cash-outs/${ask.id}/decide`, 'POST', {
                          approve: false,
                        })
                      }
                    >
                      Not yet
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

  )
}

/* ------------------------------------------------------------------- setup */

type SetupTab = 'chores' | 'rewards' | 'exchange' | 'access' | 'house'

export function SetupPanel({ state, send, busy }: ViewProps) {
  const [tab, setTab] = useState<SetupTab>('chores')

  const tabs: { key: SetupTab; label: string; hint: string }[] = [
    { key: 'chores', label: 'Chores', hint: 'What the board offers' },
    { key: 'rewards', label: 'Rewards', hint: 'What r-coins buy' },
    { key: 'exchange', label: 'Exchange', hint: 'What an r-coin is worth' },
    { key: 'access', label: 'Access', hint: 'Logins and PIN' },
    { key: 'house', label: 'House', hint: 'Clock and grown-ups' },
  ]

  return (
    <section className="section setup">
      <div className="tile-head">
        <h2>House rules</h2>
        <span className="count">Everything in one place</span>
      </div>

      <div className="tabs" role="tablist" aria-label="Setup">
        {tabs.map((item) => (
          <button
            key={item.key}
            role="tab"
            aria-selected={tab === item.key}
            className={tab === item.key ? 'tab is-on' : 'tab'}
            onClick={() => setTab(item.key)}
          >
            <strong>{item.label}</strong>
            <span className="tiny muted">{item.hint}</span>
          </button>
        ))}
      </div>

      {tab === 'chores' && (
        <>
          <StarterChores state={state} send={send} busy={busy} />
          <ChoresTab state={state} send={send} busy={busy} />
        </>
      )}
      {tab === 'rewards' && (
        <RewardsView state={state} send={send} busy={busy} />
      )}
      {tab === 'exchange' && (
        <RatePanel rates={state.rates} send={send} busy={busy} />
      )}
      {tab === 'access' && (
        <>
          <AccessTab state={state} />
          <h3 className="foot-h">Nudges on this device</h3>
          <NotificationPanel />
          <SessionsPanel />
        </>
      )}
      {tab === 'house' && (
        <div className="settings">
          <h3 className="foot-h">Look</h3>
          <ThemePicker />
          <h3 className="foot-h">House clock</h3>
          <HouseClockTab state={state} send={send} busy={busy} />
          <h3 className="foot-h">Other grown-ups</h3>
          <CoParentPanel busy={busy} />
          <h3 className="foot-h">Anyone jobs</h3>
          <SharedJobLimit state={state} send={send} busy={busy} />
          <h3 className="foot-h">Fridge link</h3>
          <SharePanel />
          <h3 className="foot-h">Backup</h3>
          <BackupPanel send={send} busy={busy} />
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------ setup/chores */

function ChoresTab({ state, send, busy }: ViewProps) {
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [filter, setFilter] = useState('all')

  const kidById = new Map(state.kids.map((kid) => [kid.id, kid] as const))
  const editing = state.chores.find((chore) => chore.id === editingId) ?? null
  const visible = state.chores.filter((chore) =>
    filter === 'all' ? true : chore.kidId === null || chore.kidId === filter,
  )
  const now = useNow(Boolean(state.timers?.length))

  const markDone = (chore: Chore, kidId: string) => {
    void send(`/api/app/chores/${chore.id}/complete`, 'POST', { kidId })
  }
  const startTimer = (chore: Chore, kidId: string) => {
    void send(`/api/app/chores/${chore.id}/timer`, 'POST', { kidId })
  }
  /** Timed chores start a timer; claiming unlocks once it has really run. */
  const action = (chore: Chore, kidId: string) => {
    if (chore.minutes <= 0) return { kind: 'done' as const, label: 'Mark done' }
    const timer = timerOf(state.timers, chore.id, kidId)
    if (!timer)
      return { kind: 'start' as const, label: `Start ${chore.minutes} min timer` }
    const left = timeLeft(timer, now)
    if (left > 0) return { kind: 'wait' as const, label: formatClock(left) }
    return { kind: 'done' as const, label: 'Mark done' }
  }

  return (
    <>
      <div className="section-head">
        <h3>Chores on the board</h3>
        <div className="section-actions">
          <button
            className="btn btn-small"
            disabled={!state.kids.length}
            onClick={() => {
              setEditingId(null)
              setAdding(true)
            }}
          >
            + New chore
          </button>
        </div>
      </div>

        {state.kids.length > 1 && (
          <div className="chips">
            <button
              className={filter === 'all' ? 'chip is-on' : 'chip'}
              onClick={() => setFilter('all')}
            >
              Everyone
            </button>
            {state.kids.map((kid) => (
              <button
                key={kid.id}
                className={filter === kid.id ? 'chip is-on' : 'chip'}
                onClick={() => setFilter(kid.id)}
              >
                {kid.name}
              </button>
            ))}
          </div>
        )}

        {(adding || editing) && (
          <ChoreForm
            kids={state.kids}
            chore={editing ?? undefined}
            send={send}
            onClose={() => {
              setAdding(false)
              setEditingId(null)
            }}
          />
        )}

        {!state.chores.length ? (
          <Empty title="No chores yet">
            Add the first job and choose what it is worth in r-coins.
          </Empty>
        ) : (
          <ul className="grid chores">
            {visible.map((chore) => {
              const kid = chore.kidId ? kidById.get(chore.kidId) : undefined
              const pendingHere = state.completions.some(
                (completion) => completion.choreId === chore.id,
              )
              const readyFor = kid
                ? choreState(chore, state.runs, kid.id)
                : null
              const next = kid ? action(chore, kid.id) : null
              return (
                <li className="card chore" key={chore.id}>
                  <div className="chore-top">
                    <h3>{chore.title}</h3>
                    <Coins value={chore.coins} />
                  </div>
                  {chore.note && <p className="chore-note">{chore.note}</p>}
                  <div className="chore-tags">
                    {chore.recurrence !== 'anytime' && (
                      <span className="tag tag-sched">
                        {RECURRENCE_LABELS[chore.recurrence]}
                      </span>
                    )}
                    {chore.minutes > 0 && (
                      <span className="tag tag-sched">⏱ {chore.minutes} min</span>
                    )}
                  </div>
                  <div className="chore-foot">
                    {kid ? (
                      <span className="who">
                        <Avatar kid={kid} size="sm" /> {kid.name}
                      </span>
                    ) : (
                      <span className="who muted">Anyone</span>
                    )}
                    <span className="spacer" />
                    {pendingHere ? (
                      <span className="tag">Waiting for you</span>
                    ) : kid ? (
                      readyFor?.blocked ? (
                        <span className="tag tag-quiet">{readyFor.label}</span>
                      ) : next?.kind === 'wait' ? (
                        <span className="tag tag-time">⏱ {next.label}</span>
                      ) : (
                        <button
                          className="btn btn-small btn-coin"
                          disabled={busy}
                          onClick={() =>
                            next?.kind === 'start'
                              ? startTimer(chore, kid.id)
                              : markDone(chore, kid.id)
                          }
                        >
                          {next?.label ?? 'Mark done'}
                        </button>
                      )
                    ) : (
                      <span className="done-by">
                        <span className="tiny muted">Done by</span>
                        {state.kids.map((each) => {
                          const ready = choreState(chore, state.runs, each.id)
                          const step = action(chore, each.id)
                          return (
                            <button
                              key={each.id}
                              className="avatar-btn"
                              title={
                                ready.blocked
                                  ? `${each.name} · ${ready.label}`
                                  : step.kind === 'start'
                                    ? `${each.name}: ${step.label}`
                                    : step.kind === 'wait'
                                      ? `${each.name} · ${step.label} left`
                                      : `${each.name} did this`
                              }
                              disabled={
                                busy || ready.blocked || step.kind === 'wait'
                              }
                              onClick={() =>
                                step.kind === 'start'
                                  ? startTimer(chore, each.id)
                                  : markDone(chore, each.id)
                              }
                            >
                              <Avatar kid={each} size="sm" />
                            </button>
                          )
                        })}
                      </span>
                    )}
                  </div>
                  <div className="chore-tools">
                    <button
                      className="link"
                      onClick={() => {
                        setAdding(false)
                        setEditingId(chore.id)
                      }}
                    >
                      Edit
                    </button>
                    <button
                      className="link is-danger"
                      disabled={busy}
                      onClick={() =>
                        void send(`/api/app/chores/${chore.id}`, 'DELETE')
                      }
                    >
                      Remove
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
    </>
  )
}

function ChoreForm({
  kids,
  chore,
  send,
  onClose,
}: {
  kids: Kid[]
  chore?: Chore
  send: Send
  onClose: () => void
}) {
  const [title, setTitle] = useState(chore?.title ?? '')
  const [note, setNote] = useState(chore?.note ?? '')
  const [coins, setCoins] = useState(String(chore?.coins ?? 5))
  const [kidId, setKidId] = useState(chore?.kidId ?? '')
  const [recurrence, setRecurrence] = useState<Recurrence>(
    chore?.recurrence ?? 'anytime',
  )
  const [minutes, setMinutes] = useState(String(chore?.minutes ?? 0))
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim()) return
    setSaving(true)
    const ok = await send(
      chore ? `/api/app/chores/${chore.id}` : '/api/app/chores',
      chore ? 'PATCH' : 'POST',
      {
        title,
        note,
        coins: Number(coins),
        kidId: kidId || null,
        recurrence,
        minutes: Number(minutes) || 0,
      },
    )
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <form className="panel form" onSubmit={submit}>
      <div className="form-row">
        <label className="field field-grow">
          <span>Chore</span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={60}
            placeholder="Tidy the play room"
            required
            autoFocus
          />
        </label>
        <label className="field field-coins">
          <span>r-coins</span>
          <input
            type="number"
            min={1}
            max={500}
            value={coins}
            onChange={(event) => setCoins(event.target.value)}
            required
          />
        </label>
      </div>
      <div className="form-row">
        <label className="field field-grow">
          <span>Who does it</span>
          <select
            value={kidId}
            onChange={(event) => setKidId(event.target.value)}
          >
            <option value="">Anyone can pick it up</option>
            {kids.map((kid) => (
              <option key={kid.id} value={kid.id}>
                {kid.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field field-grow">
          <span>Note (optional)</span>
          <input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={160}
            placeholder="Before dinner"
          />
        </label>
      </div>
      <div className="form-row">
        <label className="field field-grow">
          <span>Repeats</span>
          <select
            value={recurrence}
            onChange={(event) =>
              setRecurrence(event.target.value as Recurrence)
            }
          >
            <option value="anytime">Any time — no limit</option>
            <option value="once">One time only</option>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="monthly">Every month</option>
            <option value="quarterly">Every 3 months</option>
            <option value="annually">Every year</option>
          </select>
        </label>
        <label className="field field-coins">
          <span>Timer (min)</span>
          <input
            type="number"
            min={0}
            max={240}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
            placeholder="0"
            aria-label="Timer minutes"
          />
        </label>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn" disabled={saving || !title.trim()}>
          {saving ? 'Saving…' : chore ? 'Save chore' : 'Add chore'}
        </button>
      </div>
    </form>
  )
}

/* ---------------------------------------------------------------- rewards */

export function RewardsView({ state, send, busy }: ViewProps) {
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [redeeming, setRedeeming] = useState<string | null>(null)
  const editing = state.rewards.find((reward) => reward.id === editingId) ?? null

  return (
    <>
      <div className="section-head">
        <h3>The reward shelf</h3>
        <div className="section-actions">
          <button
            className="btn btn-small"
            onClick={() => {
              setEditingId(null)
              setAdding(true)
            }}
          >
            + New reward
          </button>
        </div>
      </div>
      <p className="lede">
        Whatever you put here is what the r-coins are for. Kids can ask for a
        reward once they can afford it — you decide when to hand it over.
      </p>

      {(adding || editing) && (
        <RewardForm
          reward={editing ?? undefined}
          send={send}
          onClose={() => {
            setAdding(false)
            setEditingId(null)
          }}
        />
      )}

      {!state.rewards.length ? (
        <Empty title="The shelf is empty">
          Add a treat — a film night, an ice cream, a later bedtime — and give it
          a price in r-coins.
        </Empty>
      ) : (
        <ul className="grid rewards">
          {state.rewards.map((reward) => (
            <li className="card reward" key={reward.id}>
              <div className="reward-top">
                <span className="reward-emoji" aria-hidden="true">
                  {reward.emoji || '🎁'}
                </span>
                <Coins value={reward.cost} />
              </div>
              <h3>{reward.title}</h3>
              {reward.perMonth > 0 ? (
                <span className="tag">
                  {reward.perMonth} a month, each kid
                </span>
              ) : null}
              {state.kids.length > 0 &&
                (redeeming === reward.id ? (
                  <div className="redeem-picker">
                    <span className="tiny muted">Ask for it as</span>
                    <div className="avatar-row">
                      {state.kids.map((kid) => (
                        <button
                          key={kid.id}
                          className={
                            kid.balance >= reward.cost
                              ? 'avatar-btn is-ready'
                              : 'avatar-btn'
                          }
                          title={
                            kid.balance >= reward.cost
                              ? `${kid.name} has ${kid.balance} r-coins`
                              : `${kid.name} needs ${reward.cost - kid.balance} more`
                          }
                          disabled={busy || kid.balance < reward.cost}
                          onClick={() => {
                            setRedeeming(null)
                            void send(
                              `/api/app/rewards/${reward.id}/redeem`,
                              'POST',
                              { kidId: kid.id },
                            )
                          }}
                        >
                          <Avatar kid={kid} size="sm" />
                        </button>
                      ))}
                    </div>
                    <button className="link" onClick={() => setRedeeming(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    className="btn btn-small btn-coin"
                    disabled={busy || !state.kids.length}
                    onClick={() => setRedeeming(reward.id)}
                  >
                    Ask for it
                  </button>
                ))}
              <div className="chore-tools">
                <button
                  className="link"
                  onClick={() => {
                    setAdding(false)
                    setEditingId(reward.id)
                  }}
                >
                  Edit
                </button>
                <button
                  className="link is-danger"
                  disabled={busy}
                  onClick={() =>
                    void send(`/api/app/rewards/${reward.id}`, 'DELETE')
                  }
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function RewardForm({
  reward,
  send,
  onClose,
}: {
  reward?: Reward
  send: Send
  onClose: () => void
}) {
  const [title, setTitle] = useState(reward?.title ?? '')
  const [emoji, setEmoji] = useState(reward?.emoji ?? '🎁')
  const [cost, setCost] = useState(String(reward?.cost ?? 20))
  const [perMonth, setPerMonth] = useState(String(reward?.perMonth ?? 0))
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim()) return
    setSaving(true)
    const ok = await send(
      reward ? `/api/app/rewards/${reward.id}` : '/api/app/rewards',
      reward ? 'PATCH' : 'POST',
      { title, emoji, cost: Number(cost), perMonth: Number(perMonth) || 0 },
    )
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <form className="panel form" onSubmit={submit}>
      <div className="form-row">
        <label className="field field-emoji">
          <span>Look</span>
          <input
            value={emoji}
            onChange={(event) => setEmoji(event.target.value)}
            maxLength={8}
            aria-label="Reward emoji"
          />
        </label>
        <label className="field field-grow">
          <span>Reward</span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={60}
            placeholder="Film night with popcorn"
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
            value={cost}
            onChange={(event) => setCost(event.target.value)}
            required
          />
        </label>
        <label className="field field-coins">
          <span>A month</span>
          <input
            type="number"
            min={0}
            max={31}
            value={perMonth}
            onChange={(event) => setPerMonth(event.target.value)}
            aria-label="How many times a month, 0 for no limit"
          />
        </label>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn" disabled={saving || !title.trim()}>
          {saving ? 'Saving…' : reward ? 'Save reward' : 'Add reward'}
        </button>
      </div>
    </form>
  )
}

/* ------------------------------------------------------------------- kids */

export function KidsView({ state, send, busy }: ViewProps) {
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  return (
    <section className="section">
      <div className="section-head">
        <h2>Kids &amp; wallets</h2>
        <div className="section-actions">
          <button
            className="btn btn-small"
            onClick={() => {
              setEditingId(null)
              setAdding(true)
            }}
          >
            + Add kid
          </button>
        </div>
      </div>

      {adding && (
        <KidForm
          send={send}
          onClose={() => setAdding(false)}
        />
      )}

      {!state.kids.length ? (
        <Empty title="No kids yet">Add a kid to start the r-coin economy.</Empty>
      ) : (
        <ul className="grid kids">
          {state.kids.map((kid) => {
            const entries = state.ledger
              .filter((entry) => entry.kidId === kid.id)
              .slice(0, 5)
            const waiting = state.completions.filter(
              (completion) => completion.kidId === kid.id,
            ).length
            return (
              <li className="card kid-detail" key={kid.id}>
                <div className="kid-detail-head">
                  <Avatar kid={kid} size="lg" />
                  <div>
                    <h3>{kid.name}</h3>
                    <Coins value={kid.balance} large />
                  </div>
                  <span className="spacer" />
                  <a className="btn btn-small btn-ghost" href={`#kid/${kid.id}`}>
                    Kid view
                  </a>
                </div>
                <div className="kid-tags">
                  <StreakChip kid={kid} />
                  <BreakButton kid={kid} send={send} busy={busy} />
                </div>
                <GoalTile state={state} kid={kid} send={send} busy={busy} />
                {waiting > 0 && (
                  <p className="tag">{waiting} chore waiting for approval</p>
                )}
                {editingId === kid.id ? (
                  <KidForm
                    kid={kid}
                    send={send}
                    onClose={() => setEditingId(null)}
                  />
                ) : (
                  <>
                    <LedgerList entries={entries} />
                    <div className="chore-tools">
                      <AdjustCoins kid={kid} send={send} busy={busy} />
                      <button className="link" onClick={() => setEditingId(kid.id)}>
                        Edit
                      </button>
                      {confirmId === kid.id ? (
                        <>
                          <button
                            className="link is-danger"
                            disabled={busy}
                            onClick={() => {
                              setConfirmId(null)
                              void send(`/api/app/kids/${kid.id}`, 'DELETE')
                            }}
                          >
                            Really remove {kid.name}?
                          </button>
                          <button className="link" onClick={() => setConfirmId(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <button
                          className="link is-danger"
                          onClick={() => setConfirmId(kid.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function KidForm({
  kid,
  send,
  onClose,
}: {
  kid?: Kid
  send: Send
  onClose: () => void
}) {
  const [name, setName] = useState(kid?.name ?? '')
  const [color, setColor] = useState(kid?.color ?? KID_COLORS[0])
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    setSaving(true)
    const ok = await send(
      kid ? `/api/app/kids/${kid.id}` : '/api/app/kids',
      kid ? 'PATCH' : 'POST',
      { name, color },
    )
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <form className={kid ? 'kid-form' : 'panel form'} onSubmit={submit}>
      <div className="form-row">
        <label className="field field-grow">
          <span>Name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={40}
            placeholder="Ada"
            required
            autoFocus
          />
        </label>
        <div className="field">
          <span>Colour</span>
          <div className="swatches">
            {KID_COLORS.map((option) => (
              <button
                key={option}
                type="button"
                className={option === color ? 'swatch is-on' : 'swatch'}
                style={{ '--kid': `var(--${option})` } as React.CSSProperties}
                aria-label={option}
                onClick={() => setColor(option)}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn" disabled={saving || !name.trim()}>
          {saving ? 'Saving…' : kid ? 'Save' : 'Add kid'}
        </button>
      </div>
    </form>
  )
}

/* ---------------------------------------------------------- setup/access */

type AccessInfo = { logins: KidLogin[]; hasPin: boolean }

function AccessTab({ state }: { state: AppState }) {
  const [info, setInfo] = useState<AccessInfo | null>(null)
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const response = await fetch('/api/app/access')
        const payload = (await response.json()) as AccessInfo
        if (live && response.ok) setInfo(payload)
      } catch {
        if (live) setProblem('Could not load the access settings.')
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const loginOf = (kidId: string) =>
    info?.logins.find((each) => each.kidId === kidId)?.login ?? ''

  async function call(
    path: string,
    method: string,
    body: unknown,
    done: string,
  ): Promise<void> {
    setBusy(true)
    setProblem('')
    setNote('')
    try {
      const response = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        logins?: KidLogin[]
        hasPin?: boolean
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'That did not work. Please try again.')
        return
      }
      setInfo((before) => ({
        logins: payload.logins ?? before?.logins ?? [],
        hasPin: payload.hasPin ?? before?.hasPin ?? false,
      }))
      setNote(done)
    } catch {
      setProblem('Could not reach the app. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="access">
      <p className="muted">
        Give each kid a login and a short password (letters or numbers) so they
        can sign in on their own device. Keep the grown-up PIN private: it is
        what turns a kid's screen back into parent view.
      </p>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      {note ? <p className="notice">{note}</p> : null}

      <h3 className="foot-h">Kid logins</h3>
      {!state.kids.length ? (
        <p className="muted">Add a kid first, then give them a login.</p>
      ) : (
        <div className="access-list">
          {state.kids.map((kid) => (
            <KidLoginRow
              key={kid.id}
              kid={kid}
              login={loginOf(kid.id)}
              busy={busy}
              onSave={(login, password) =>
                call(
                  `/api/app/kids/${kid.id}/login`,
                  'POST',
                  { login, password },
                  `${kid.name} can sign in as ${login}.`,
                )
              }
              onRemove={() =>
                call(
                  `/api/app/kids/${kid.id}/login`,
                  'DELETE',
                  undefined,
                  `${kid.name}'s login was removed.`,
                )
              }
            />
          ))}
        </div>
      )}

      <h3 className="foot-h">Parent PIN</h3>
      <p className="muted tiny">
        {info?.hasPin
          ? 'A PIN is set. Changing it needs the current one.'
          : 'No PIN yet. Set one so a kid cannot wander into parent view.'}
      </p>
      <PinForm
        hasPin={Boolean(info?.hasPin)}
        busy={busy}
        onSave={(pin, current) =>
          call('/api/app/pin', 'POST', { pin, current }, 'The parent PIN is saved.')
        }
      />

      <h3 className="foot-h">Your password</h3>
      <PasswordForm />

      <h3 className="foot-h">Passkeys</h3>
      <PasskeyPanel />
    </div>
  )
}

/** A grown-up changes their own password without waiting for a reset. */
function PasswordForm() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  return (
    <form
      className="password-form"
      onSubmit={async (event) => {
        event.preventDefault()
        setProblem('')
        setNote('')
        if (next !== again) {
          setProblem('The two new passwords do not match.')
          return
        }
        setBusy(true)
        try {
          const response = await fetch('/api/auth/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ current, next }),
          })
          const payload = (await response.json().catch(() => ({}))) as {
            error?: string
          }
          if (!response.ok) {
            setProblem(payload.error ?? 'That did not work. Please try again.')
            return
          }
          setCurrent('')
          setNext('')
          setAgain('')
          setNote('Your password is saved. Your other devices are signed out.')
        } catch {
          setProblem('Could not reach the app. Please try again.')
        } finally {
          setBusy(false)
        }
      }}
    >
      <p className="muted tiny">
        Change the password you sign in with. Your passkeys keep working, and any
        other device signed in to this account is signed out.
      </p>
      <div className="form-row">
        <label className="field field-grow">
          <span>Current password</span>
          <input
            type="password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        <label className="field field-grow">
          <span>New password</span>
          <input
            type="password"
            value={next}
            onChange={(event) => setNext(event.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
        <label className="field field-grow">
          <span>New password again</span>
          <input
            type="password"
            value={again}
            onChange={(event) => setAgain(event.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
      </div>
      {problem ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : null}
      {note ? <p className="notice">{note}</p> : null}
      <div className="form-actions">
        <button
          className="btn btn-small"
          disabled={busy || !current || !next || !again}
        >
          {busy ? 'Saving…' : 'Change my password'}
        </button>
      </div>
    </form>
  )
}

function KidLoginRow({
  kid,
  login,
  busy,
  onSave,
  onRemove,
}: {
  kid: Kid
  login: string
  busy: boolean
  onSave: (login: string, password: string) => Promise<void>
  onRemove: () => Promise<void>
}) {
  const [handle, setHandle] = useState(
    login || kid.name.toLowerCase().replace(/[^a-z0-9]/g, ''),
  )
  const [password, setPassword] = useState('')

  return (
    <form
      className="access-row"
      onSubmit={async (event) => {
        event.preventDefault()
        await onSave(handle, password)
        setPassword('')
      }}
    >
      <div className="access-kid">
        <Avatar kid={kid} />
        <strong>{kid.name}</strong>
        <span className="tiny muted">
          {login ? `signs in as ${login}` : 'no login yet'}
        </span>
      </div>
      <label className="field">
        <span>Login</span>
        <input
          value={handle}
          onChange={(event) => setHandle(event.target.value)}
          maxLength={40}
          autoComplete="off"
        />
      </label>
      <label className="field">
        <span>{login ? 'New password' : 'Password'}</span>
        <input
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="1234 or piano7"
          maxLength={32}
          autoComplete="new-password"
          required
        />
      </label>
      <div className="access-actions">
        <button className="btn btn-small" disabled={busy || !handle || !password}>
          {login ? 'Change' : 'Save'}
        </button>
        {login ? (
          <button type="button" className="link" onClick={() => void onRemove()}>
            Remove login
          </button>
        ) : null}
      </div>
    </form>
  )
}

function PinForm({
  hasPin,
  busy,
  onSave,
}: {
  hasPin: boolean
  busy: boolean
  onSave: (pin: string, current: string) => Promise<void>
}) {
  const [pin, setPin] = useState('')
  const [current, setCurrent] = useState('')

  return (
    <form
      className="form-row"
      onSubmit={async (event) => {
        event.preventDefault()
        await onSave(pin, current)
        setPin('')
        setCurrent('')
      }}
    >
      {hasPin ? (
        <label className="field field-grow">
          <span>Current PIN</span>
          <input
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            inputMode="numeric"
            maxLength={8}
            type="password"
            autoComplete="off"
            required
          />
        </label>
      ) : null}
      <label className="field field-grow">
        <span>{hasPin ? 'New PIN' : 'Parent PIN'}</span>
        <input
          value={pin}
          onChange={(event) => setPin(event.target.value)}
          placeholder="4 to 8 digits"
          inputMode="numeric"
          maxLength={8}
          type="password"
          autoComplete="off"
          required
        />
      </label>
      <button className="btn btn-small" disabled={busy || !pin}>
        {hasPin ? 'Change PIN' : 'Save PIN'}
      </button>
    </form>
  )
}

/* --------------------------------------------------------------- sign in */

export function SignIn({
  adminConfigured,
  onSignIn,
}: {
  adminConfigured: boolean
  onSignIn: (user: SessionUser) => void
}) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [passkeyBusy, setPasskeyBusy] = useState(false)
  const canPasskey = browserSupportsWebAuthn()

  /** Password stays the fallback: this only adds a faster second way in. */
  async function usePasskey() {
    setProblem('')
    setPasskeyBusy(true)
    try {
      const start = await fetch('/api/auth/passkey/login/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      const offered = (await start.json().catch(() => ({}))) as {
        options?: unknown
        error?: string
      }
      if (!start.ok || !offered.options) {
        setProblem(offered.error ?? 'Passkey sign-in is not available here.')
        return
      }
      const response = await startAuthentication({
        optionsJSON: offered.options as never,
      })
      const finish = await fetch('/api/auth/passkey/login/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response }),
      })
      const payload = (await finish.json().catch(() => ({}))) as {
        user?: SessionUser
        error?: string
      }
      if (!finish.ok || !payload.user) {
        setProblem(
          payload.error ??
            'That passkey could not be used. Sign in with your password instead.',
        )
        return
      }
      onSignIn(payload.user)
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      setProblem(
        name === 'NotAllowedError'
          ? 'No passkey was used. Try again, or sign in with your password.'
          : 'This device could not use a passkey. Sign in with your password.',
      )
    } finally {
      setPasskeyBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setProblem('')
    setBusy(true)
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        user?: SessionUser
        error?: string
      }
      if (!response.ok || !payload.user) {
        setProblem(payload.error ?? 'That login and password do not match.')
        return
      }
      onSignIn(payload.user)
    } catch {
      setProblem('Could not reach the app. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <span className="eyebrow">r-coin</span>
        <h1>Sign in</h1>
        <p className="muted tiny">
          Parents use the login the app admin gave them. Kids use the login and
          password saved under Setup → Access.
        </p>
        <label className="field">
          <span>Login</span>
          <input
            value={login}
            onChange={(event) => setLogin(event.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            required
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {problem ? (
          <p role="alert" className="error">
            {problem}
          </p>
        ) : null}
        <button className="btn" disabled={busy || !login || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {canPasskey ? (
          <>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy || passkeyBusy}
              onClick={() => void usePasskey()}
            >
              {passkeyBusy ? 'Waiting for your device…' : 'Use a passkey'}
            </button>
            <p className="tiny muted">
              A passkey skips the password. Your password still works.
            </p>
          </>
        ) : null}
        {adminConfigured ? (
          <p className="tiny muted">The app admin signs in here too.</p>
        ) : null}
      </form>
    </div>
  )
}

export function SetPassword({
  user,
  forced,
  onDone,
}: {
  user: SessionUser
  forced: boolean
  onDone: (user: SessionUser) => void
}) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  // The first sign-in has a second beat: the new password is already the way
  // back in, so offer a passkey for this device before the board opens.
  const [step, setStep] = useState<'password' | 'passkey'>('password')
  const [saved, setSaved] = useState<SessionUser | null>(null)
  const [added, setAdded] = useState(false)
  const [passkeyNote, setPasskeyNote] = useState('')
  const [passkeyBusy, setPasskeyBusy] = useState(false)
  const offerPasskey =
    forced && user.role === 'parent' && browserSupportsWebAuthn()

  async function addPasskey() {
    setProblem('')
    setPasskeyNote('')
    setPasskeyBusy(true)
    try {
      // The password saved a moment ago is the one being confirmed here.
      const start = await fetch('/api/auth/passkey/register/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: next }),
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
        body: JSON.stringify({ response, label: 'This device' }),
      })
      const result = (await finish.json().catch(() => ({}))) as {
        error?: string
      }
      if (!finish.ok) {
        setProblem(result.error ?? 'That did not work. Please try again.')
        return
      }
      setAdded(true)
      setPasskeyNote(
        'Passkey added. This device can sign you in with your face, finger or screen lock.',
      )
    } catch (error) {
      // A dismissed prompt, a device that cannot do it, a refused origin: all
      // ordinary answers. The password is already saved either way.
      setProblem(passkeyMessage(error))
    } finally {
      setPasskeyBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setProblem('')
    if (next !== again) {
      setProblem('The two new passwords do not match.')
      return
    }
    setBusy(true)
    try {
      const response = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current, next }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        user?: SessionUser
        error?: string
      }
      if (!response.ok || !payload.user) {
        setProblem(payload.error ?? 'That did not work. Please try again.')
        return
      }
      if (offerPasskey) {
        setSaved(payload.user)
        setStep('passkey')
        return
      }
      onDone(payload.user)
    } catch {
      setProblem('Could not reach the app. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (step === 'passkey' && saved)
    return (
      <div className="signin">
        <div className="signin-card">
          <span className="eyebrow">r-coin</span>
          <h1>{added ? 'Passkey ready' : 'Sign in faster next time'}</h1>
          <p className="muted tiny">
            Your new password is saved and stays the backup way in — it still
            works on any device, with or without a passkey.
          </p>
          {added ? (
            <>
              <p className="notice">{passkeyNote}</p>
              <button className="btn" onClick={() => onDone(saved)}>
                Open the board
              </button>
            </>
          ) : (
            <>
              <p className="tiny muted">
                A passkey lets this device sign you in with your face, finger or
                screen lock instead of typing a password. It takes one tap, and
                you can add more later under House rules → Access.
              </p>
              {problem ? (
                <p role="alert" className="error">
                  {problem}
                </p>
              ) : null}
              <div className="form-actions">
                <button
                  className="btn"
                  disabled={passkeyBusy}
                  onClick={() => void addPasskey()}
                >
                  {passkeyBusy ? 'Waiting for the device…' : 'Add a passkey'}
                </button>
                <button
                  className="btn btn-ghost"
                  disabled={passkeyBusy}
                  onClick={() => onDone(saved)}
                >
                  Not now
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    )

  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <span className="eyebrow">r-coin</span>
        <h1>{forced ? 'Choose your password' : 'Change password'}</h1>
        {forced ? (
          <p className="muted tiny">
            This is a temporary password. Pick one only you know before the
            board opens.
          </p>
        ) : null}
        <label className="field">
          <span>{forced ? 'Temporary password' : 'Current password'}</span>
          <input
            type="password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            autoComplete="current-password"
            autoFocus
            required
          />
        </label>
        <label className="field">
          <span>New password</span>
          <input
            type="password"
            value={next}
            onChange={(event) => setNext(event.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
        <label className="field">
          <span>New password again</span>
          <input
            type="password"
            value={again}
            onChange={(event) => setAgain(event.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
        <p className="tiny muted">
          {user.role === 'kid'
            ? '4 to 32 letters or numbers, with no spaces.'
            : 'At least 10 characters. Length beats symbols.'}
        </p>
        {problem ? (
          <p role="alert" className="error">
            {problem}
          </p>
        ) : null}
        <button className="btn" disabled={busy || !current || !next}>
          {busy ? 'Saving…' : 'Save password'}
        </button>
      </form>
    </div>
  )
}

/** The gate between a kid's screen and parent view. */
export function PinPrompt({
  onUnlock,
  onCancel,
}: {
  onUnlock: (user: SessionUser) => void
  onCancel: () => void
}) {
  const [pin, setPin] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setProblem('')
    setBusy(true)
    try {
      const response = await fetch('/api/auth/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        user?: SessionUser
        error?: string
      }
      if (!response.ok || !payload.user) {
        setProblem(payload.error ?? 'That PIN is not right.')
        setPin('')
        return
      }
      onUnlock(payload.user)
    } catch {
      setProblem('Could not reach the app. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="signin">
      <form className="signin-card" onSubmit={submit}>
        <span className="eyebrow">Grown-ups only</span>
        <h1>Parent PIN</h1>
        <p className="muted tiny">
          Enter the PIN to open parent view on this device.
        </p>
        <label className="field">
          <span>PIN</span>
          <input
            value={pin}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
            inputMode="numeric"
            maxLength={8}
            type="password"
            autoComplete="off"
            autoFocus
            required
          />
        </label>
        {problem ? (
          <p role="alert" className="error">
            {problem}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Back to the board
          </button>
          <button className="btn" disabled={busy || pin.length < 4}>
            {busy ? 'Checking…' : 'Unlock'}
          </button>
        </div>
      </form>
    </div>
  )
}

/* ----------------------------------------------------------------- admin */

export function AdminView({
  user,
  onSignOut,
}: {
  user: SessionUser
  onSignOut: () => void
}) {
  const [list, setList] = useState<HouseholdSummary[]>([])
  const [invite, setInvite] = useState<{
    login: string
    password: string
    household: string
  } | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({
    household: '',
    name: '',
    login: '',
    password: '',
  })

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const response = await fetch('/api/admin/parents')
        const payload = (await response.json().catch(() => ({}))) as {
          households?: HouseholdSummary[]
          error?: string
        }
        if (!live) return
        if (!response.ok) setProblem(payload.error ?? 'Could not load households.')
        else setList(payload.households ?? [])
      } catch {
        if (live) setProblem('Could not reach the app. Please try again.')
      }
    })()
    return () => {
      live = false
    }
  }, [])

  async function call(path: string, method: string, body?: unknown) {
    setBusy(true)
    setProblem('')
    try {
      const response = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        households?: HouseholdSummary[]
        invite?: { login: string; password: string; household: string }
        error?: string
      }
      if (!response.ok) {
        setProblem(payload.error ?? 'That did not work. Please try again.')
        return false
      }
      if (payload.households) setList(payload.households)
      if (payload.invite) setInvite(payload.invite)
      return true
    } catch {
      setProblem('Could not reach the app. Please try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <section className="section">
        <div className="section-head">
          <h2>App admin</h2>
          <span className="count">{user.login ?? 'admin'}</span>
        </div>
        <p className="muted">
          Invite a parent, and hand them the one-time password shown after you
          save. They choose their own password when they first sign in.
        </p>
        {problem ? (
          <p role="alert" className="error">
            {problem}
          </p>
        ) : null}

        <form
          className="invite-form"
          onSubmit={async (event) => {
            event.preventDefault()
            const ok = await call('/api/admin/parents', 'POST', {
              household: form.household,
              name: form.name,
              login: form.login,
              ...(form.password ? { password: form.password } : {}),
            })
            if (ok) setForm({ household: '', name: '', login: '', password: '' })
          }}
        >
          <div className="form-row">
            <label className="field field-grow">
              <span>Household</span>
              <input
                value={form.household}
                onChange={(event) =>
                  setForm({ ...form, household: event.target.value })
                }
                placeholder="The Ramans"
                maxLength={60}
                required
              />
            </label>
            <label className="field field-grow">
              <span>Parent name</span>
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Priya"
                maxLength={40}
                required
              />
            </label>
            <label className="field field-grow">
              <span>Login</span>
              <input
                value={form.login}
                onChange={(event) =>
                  setForm({ ...form, login: event.target.value })
                }
                placeholder="priya"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={40}
                required
              />
            </label>
          </div>
          <label className="field">
            <span>One-time password (leave blank to generate)</span>
            <input
              value={form.password}
              onChange={(event) =>
                setForm({ ...form, password: event.target.value })
              }
              autoComplete="off"
            />
          </label>
          <div className="form-actions">
            <button
              className="btn"
              disabled={
                busy || !form.household || !form.name || !form.login
              }
            >
              {busy ? 'Saving…' : 'Invite parent'}
            </button>
          </div>
        </form>

        {invite ? (
          <div className="invite-ticket" role="status">
            <strong>Hand this over now — it is shown once.</strong>
            <p>
              {invite.household}: login <code>{invite.login}</code>, one-time
              password <code>{invite.password}</code>
            </p>
            <p className="tiny muted">
              They set their own password the first time they sign in.
            </p>
            <button className="link" onClick={() => setInvite(null)}>
              Done
            </button>
          </div>
        ) : null}
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Households</h2>
          <span className="count">{list.length}</span>
        </div>
        {!list.length ? (
          <p className="muted">No parents have been invited yet.</p>
        ) : (
          <div className="admin-list">
            {list.map((household) => (
              <article key={household.id} className="admin-card">
                <div className="admin-card-head">
                  <strong>{household.name}</strong>
                  <span className="tiny muted">
                    {household.kids} kid{household.kids === 1 ? '' : 's'}
                  </span>
                </div>
                {household.parents.map((parent) => (
                  <div key={parent.id} className="admin-parent">
                    <div>
                      <strong>{parent.name}</strong>
                      <span className="tiny muted"> {parent.login}</span>
                      {parent.mustReset ? (
                        <span className="tag-sched">one-time password</span>
                      ) : null}
                      {parent.disabled ? (
                        <span className="tag-time">locked out</span>
                      ) : null}
                    </div>
                    <div className="access-actions">
                      <button
                        className="btn btn-small btn-ghost"
                        disabled={busy}
                        onClick={() =>
                          void call(
                            `/api/admin/parents/${parent.id}/reset`,
                            'POST',
                          )
                        }
                      >
                        New one-time password
                      </button>
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() =>
                          void call(
                            `/api/admin/parents/${parent.id}/access`,
                            'POST',
                            { disabled: !parent.disabled },
                          )
                        }
                      >
                        {parent.disabled ? 'Allow sign-in' : 'Lock out'}
                      </button>
                    </div>
                  </div>
                ))}
              </article>
            ))}
          </div>
        )}
      </section>

      <p className="tiny muted">
        The admin password is set in the environment, not here.{' '}
        <button className="link" onClick={onSignOut}>
          Sign out
        </button>
      </p>
    </>
  )
}

/* --------------------------------------------------------------- kid view */

export function KidMode({
  state,
  kid,
  send,
  busy,
  photos = false,
  queued = 0,
  exitLabel = 'Done',
  onExit,
}: {
  state: AppState
  kid: Kid
  send: Send
  busy: boolean
  photos?: boolean
  /** Claims saved on this device, waiting for the network to come back. */
  queued?: number
  exitLabel?: string
  onExit: () => void
}) {
  const [photo, setPhoto] = useState<string | null>(null)
  const chores = state.chores.filter((chore) => chore.kidId === kid.id)
  // Nobody owns these, so whoever gets there first earns them.
  const extra = state.chores.filter((chore) => chore.kidId === null)
  const now = useNow(Boolean(state.timers?.length))
  const waiting = new Set(
    state.completions
      .filter((completion) => completion.kidId === kid.id)
      .map((completion) => completion.choreId),
  )
  const ledger = state.ledger.filter((entry) => entry.kidId === kid.id).slice(0, 8)
  // Only an unanswered ask keeps the "waiting" tag; handed-over rewards can be
  // asked for again once the wallet covers them.
  const requested = new Set(
    state.redemptions
      .filter(
        (redemption) =>
          redemption.kidId === kid.id && redemption.status === 'pending',
      )
      .map((redemption) => redemption.rewardId),
  )

  return (
    <div className="kidmode">
      <header className="kidmode-head">
        <Avatar kid={kid} size="lg" />
        <div>
          <span className="eyebrow">Hello</span>
          <h1>{kid.name}</h1>
        </div>
        <div className="kidmode-balance">
          <Coins value={kid.balance} large />
          <small>r-coins to spend</small>
        </div>
        <button className="btn btn-small btn-ghost" onClick={onExit}>
          {exitLabel}
        </button>
      </header>

      {queued ? (
        <p className="offline-note" role="status">
          {queued === 1 ? '1 job is' : `${queued} jobs are`} saved on this
          device. {queued === 1 ? 'It sends' : 'They send'} itself when the board
          is back online.
        </p>
      ) : null}

      <div className="kidmode-top">
        <section className="section kidmode-goal">
          <div className="tile-head">
            <h2>Saving up</h2>
            <StreakChip kid={kid} />
          </div>
          <GoalTile state={state} kid={kid} send={send} busy={busy} />
        </section>

        <section className="section kidmode-safe">
          <SafeTile state={state} kid={kid} send={send} busy={busy} />
        </section>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>Jobs for you</h2>
          <span className="count">{chores.length}</span>
        </div>
        {!chores.length ? (
          <p className="muted">No jobs right now. Enjoy the free time.</p>
        ) : (
          <ul className="grid kidmode-jobs">
            {chores.map((chore) => {
              const ready = choreState(chore, state.runs, kid.id)
              const timer = timerOf(state.timers, chore.id, kid.id)
              const left = timeLeft(timer, now)
              return (
                <li className="card chore" key={chore.id}>
                  <div className="chore-top">
                    <h3>{chore.title}</h3>
                    <Coins value={chore.coins} />
                  </div>
                  {chore.note && <p className="chore-note">{chore.note}</p>}
                  <div className="chore-tags">
                    {chore.recurrence !== 'anytime' && (
                      <span className="tag tag-sched">
                        {RECURRENCE_LABELS[chore.recurrence]}
                      </span>
                    )}
                    {chore.minutes > 0 && (
                      <span className="tag tag-sched">
                        ⏱ {chore.minutes} min
                      </span>
                    )}
                  </div>
                  {waiting.has(chore.id) ? (
                    <span className="tag">Waiting for a grown-up ✓</span>
                  ) : ready.blocked ? (
                    <span className="tag tag-quiet">{ready.label}</span>
                  ) : chore.minutes > 0 && left > 0 ? (
                    <div className="timer">
                      <span className="timer-clock">{formatClock(left)}</span>
                      <span className="tiny muted">
                        Keep going — “I did it!” unlocks at zero.
                      </span>
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() =>
                          void send(
                            `/api/app/chores/${chore.id}/timer`,
                            'POST',
                            { kidId: kid.id },
                          )
                        }
                      >
                        Start again
                      </button>
                    </div>
                  ) : chore.minutes > 0 && !timer ? (
                    <button
                      className="btn btn-coin btn-big"
                      disabled={busy}
                      onClick={() =>
                        void send(`/api/app/chores/${chore.id}/timer`, 'POST', {
                          kidId: kid.id,
                        })
                      }
                    >
                      Start {chore.minutes} min timer
                    </button>
                  ) : (
                    <>
                      {chore.minutes > 0 && (
                        <span className="tag">Timer done ✓</span>
                      )}
                      {photos ? (
                        <label className="photo-pick">
                          <span>Photo (optional)</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            onChange={async (event) => {
                              const file = event.target.files?.[0]
                              setPhoto(file ? await shrinkPhoto(file) : null)
                            }}
                          />
                        </label>
                      ) : null}
                      {photo ? (
                        <img
                          className="claim-photo"
                          src={photo}
                          alt="Your photo, ready to send"
                        />
                      ) : null}
                      <button
                        className="btn btn-coin btn-big"
                        disabled={busy}
                        onClick={() => {
                          void send(
                            `/api/app/chores/${chore.id}/complete`,
                            'POST',
                            photo ? { kidId: kid.id, photo } : { kidId: kid.id },
                          ).then((ok) => {
                            if (ok) setPhoto(null)
                          })
                        }}
                      >
                        I did it!
                      </button>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {extra.length ? (
        <section className="section">
          <div className="section-head">
            <h2>Anyone can take these</h2>
            <span className="count">{extra.length}</span>
          </div>
          <ul className="grid kidmode-jobs">
            {extra.map((chore) => {
              const ready = choreState(chore, state.runs, kid.id)
              return (
                <li className="card chore is-extra" key={chore.id}>
                  <div className="chore-top">
                    <h3>{chore.title}</h3>
                    <Coins value={chore.coins} />
                  </div>
                  {chore.note && <p className="chore-note">{chore.note}</p>}
                  {waiting.has(chore.id) ? (
                    <span className="tag">Waiting for a grown-up ✓</span>
                  ) : ready.blocked ? (
                    <span className="tag tag-quiet">{ready.label}</span>
                  ) : (
                    <button
                      className="btn btn-coin btn-big"
                      disabled={busy}
                      onClick={() =>
                        void send(`/api/app/chores/${chore.id}/complete`, 'POST', {
                          kidId: kid.id,
                        })
                      }
                    >
                      I did it!
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2>Reward shelf</h2>
          <span className="count">{state.rewards.length}</span>
        </div>
        {!state.rewards.length ? (
          <p className="muted">Nothing on the shelf yet.</p>
        ) : (
          <ul className="grid rewards">
            {state.rewards.map((reward) => {
              const short = reward.cost - kid.balance
              return (
                <li className="card reward" key={reward.id}>
                  <div className="reward-top">
                    <span className="reward-emoji" aria-hidden="true">
                      {reward.emoji || '🎁'}
                    </span>
                    <Coins value={reward.cost} />
                  </div>
                  <h3>{reward.title}</h3>
                  {requested.has(reward.id) ? (
                    <span className="tag">Asked — waiting for a grown-up</span>
                  ) : short > 0 ? (
                    <span className="tiny muted">Need {short} more r-coins</span>
                  ) : (
                    <button
                      className="btn btn-small btn-coin"
                      disabled={busy}
                      onClick={() =>
                        void send(`/api/app/rewards/${reward.id}/redeem`, 'POST', {
                          kidId: kid.id,
                        })
                      }
                    >
                      Ask for it
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {state.rates.some((each) => each.active) ? (
        <section className="section">
          <div className="section-head">
            <h2>Money</h2>
          </div>
          <CashRedeem state={state} kid={kid} send={send} busy={busy} />
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2>Your r-coins</h2>
        </div>
        <LedgerList entries={ledger} />
      </section>
    </div>
  )
}

/* ------------------------------------------------------------------ rates */

function RatePanel({
  rates,
  send,
  busy,
}: {
  rates: Rate[]
  send: Send
  busy: boolean
}) {
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const active = rates.find((rate) => rate.active) ?? null
  const editing = rates.find((rate) => rate.id === editingId) ?? null

  return (
    <div className="panel rates">
      <div className="rate-head">
        <div>
          <span className="eyebrow">Exchange rate</span>
          <p className="lede">
            What an r-coin is worth in money. Keep an everyday rate, a holiday
            rate, a gift rate — switch between them whenever you like.
          </p>
        </div>
        <button
          className="btn btn-small"
          onClick={() => {
            setEditingId(null)
            setAdding(true)
          }}
        >
          + New rate
        </button>
      </div>

      {active ? (
        <p className="rate-now">
          1 r-coin = {active.currency}
          {active.multiplier.toFixed(2)}{' '}
          <span className="tiny muted">· {active.label}</span>
        </p>
      ) : (
        <p className="tiny muted rate-now">
          No rate in use — wallets show r-coins on their own.
        </p>
      )}

      {(adding || editing) && (
        <RateForm
          rate={editing ?? undefined}
          send={send}
          onClose={() => {
            setAdding(false)
            setEditingId(null)
          }}
        />
      )}

      <ul className="rate-list">
        {rates.map((rate) => (
          <li
            key={rate.id}
            className={rate.active ? 'rate-item is-on' : 'rate-item'}
          >
            <button
              className="rate-pick"
              disabled={busy || rate.active}
              title={rate.active ? 'In use now' : `Use the ${rate.label} rate`}
              onClick={() =>
                void send(`/api/app/rates/${rate.id}/activate`, 'POST')
              }
            >
              <strong>{rate.label}</strong>
              <span className="tiny muted">
                {rate.currency}
                {rate.multiplier.toFixed(2)} per r-coin
              </span>
            </button>
            {rate.active && <span className="tag">In use</span>}
            <button
              className="link"
              onClick={() => {
                setAdding(false)
                setEditingId(rate.id)
              }}
            >
              Edit
            </button>
            <button
              className="link is-danger"
              disabled={busy}
              onClick={() => void send(`/api/app/rates/${rate.id}`, 'DELETE')}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function RateForm({
  rate,
  send,
  onClose,
}: {
  rate?: Rate
  send: Send
  onClose: () => void
}) {
  const [label, setLabel] = useState(rate?.label ?? '')
  const [currency, setCurrency] = useState(rate?.currency ?? '$')
  const [amount, setAmount] = useState(String(rate?.multiplier ?? 1))
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')

  const value = Number(amount.replace(',', '.'))
  const valid = Number.isFinite(value) && value >= 0.01 && value <= 20
  const symbol = currency.trim() || '$'
  const cash = (coins: number) =>
    valid ? `${symbol}${(coins * value).toFixed(2)}` : '—'

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!label.trim()) return
    if (!valid) {
      setProblem('Enter what one r-coin is worth in money, for example 0.50 or 2.')
      return
    }
    if (!/^[^\d\s]{1,3}$/.test(symbol)) {
      setProblem('The currency is a symbol like $ or € — the amount goes in the next box.')
      return
    }
    setProblem('')
    setSaving(true)
    const ok = await send(
      rate ? `/api/app/rates/${rate.id}` : '/api/app/rates',
      rate ? 'PATCH' : 'POST',
      { label, currency: symbol, multiplier: value },
    )
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <form className="rate-form" onSubmit={submit}>
      <div className="form-row">
        <label className="field field-grow">
          <span>Name</span>
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={40}
            placeholder="Vacation"
            required
            autoFocus
          />
        </label>
        <div className="field">
          <span>1 r-coin =</span>
          <div className="rate-input">
            <input
              className="rate-symbol"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              maxLength={3}
              aria-label="Currency symbol"
              placeholder="$"
            />
            <input
              className="rate-amount"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              inputMode="decimal"
              aria-label="Money one r-coin is worth"
              placeholder="0.50"
              required
            />
          </div>
        </div>
      </div>
      <p className="tiny muted rate-preview">
        1 r-coin = {cash(1)} · 10 r-coins = {cash(10)} · 100 r-coins ={' '}
        {cash(100)}
      </p>
      {problem ? <p className="tiny rate-problem">{problem}</p> : null}
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn" disabled={saving || !label.trim()}>
          {saving ? 'Saving…' : rate ? 'Save rate' : 'Add rate'}
        </button>
      </div>
    </form>
  )
}
