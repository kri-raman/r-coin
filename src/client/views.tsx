import { useState, type FormEvent } from 'react'
import type { AppState, Chore, Kid, Rate, Recurrence, Reward } from '../shared/types'
import {
  Avatar,
  Cash,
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
    <>
      <HouseholdPanel state={state} />
      <WaitingPanel state={state} send={send} busy={busy} />
      <SetupPanel state={state} send={send} busy={busy} />
    </>
  )
}

/* --------------------------------------------------------------- household */

function HouseholdPanel({ state }: { state: AppState }) {
  const wallet = state.kids.reduce((total, kid) => total + kid.balance, 0)
  const waiting = state.completions.length + state.redemptions.length
  const rate = state.rates.find((each) => each.active) ?? null

  return (
    <>
      <section className="hero">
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
            <Cash coins={wallet} rate={rate} />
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
      </section>

      <section className="kid-strip" aria-label="Kids">
        {state.kids.map((kid) => (
          <a className="kid-card" key={kid.id} href={`#kid/${kid.id}`}>
            <Avatar kid={kid} />
            <span className="kid-card-text">
              <strong>{kid.name}</strong>
              <Coins value={kid.balance} />
              <Cash coins={kid.balance} rate={rate} />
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
      </section>

    </>
  )
}

/* --------------------------------------------------------------- approvals */

function WaitingPanel({ state, send, busy }: ViewProps) {
  const kidById = new Map(state.kids.map((kid) => [kid.id, kid] as const))
  const waiting = state.completions.length + state.redemptions.length

  return (
    <section className="section">
      <div className="section-head">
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
          </ul>
        )}
      </section>

  )
}

/* ------------------------------------------------------------------- setup */

type SetupTab = 'chores' | 'rewards' | 'exchange'

function SetupPanel({ state, send, busy }: ViewProps) {
  const [tab, setTab] = useState<SetupTab>('chores')

  const tabs: { key: SetupTab; label: string; hint: string }[] = [
    { key: 'chores', label: 'Chores', hint: 'What the board offers' },
    { key: 'rewards', label: 'Rewards', hint: 'What r-coins buy' },
    { key: 'exchange', label: 'Exchange', hint: 'What an r-coin is worth' },
  ]

  return (
    <section className="section setup">
      <div className="section-head">
        <h2>Setup panel</h2>
        <span className="count">House rules</span>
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

      {tab === 'chores' && <ChoresTab state={state} send={send} busy={busy} />}
      {tab === 'rewards' && (
        <RewardsView state={state} send={send} busy={busy} />
      )}
      {tab === 'exchange' && (
        <RatePanel rates={state.rates} send={send} busy={busy} />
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
  const rate = state.rates.find((each) => each.active) ?? null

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
              <Cash coins={reward.cost} rate={rate} />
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
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim()) return
    setSaving(true)
    const ok = await send(
      reward ? `/api/app/rewards/${reward.id}` : '/api/app/rewards',
      reward ? 'PATCH' : 'POST',
      { title, emoji, cost: Number(cost) },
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
  const rate = state.rates.find((each) => each.active) ?? null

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
                    <Cash coins={kid.balance} rate={rate} />
                  </div>
                  <span className="spacer" />
                  <a className="btn btn-small btn-ghost" href={`#kid/${kid.id}`}>
                    Kid view
                  </a>
                </div>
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

/* --------------------------------------------------------------- kid view */

export function KidMode({
  state,
  kid,
  send,
  busy,
  onExit,
}: {
  state: AppState
  kid: Kid
  send: Send
  busy: boolean
  onExit: () => void
}) {
  const chores = state.chores.filter(
    (chore) => chore.kidId === kid.id || chore.kidId === null,
  )
  const rate = state.rates.find((each) => each.active) ?? null
  const now = useNow(Boolean(state.timers?.length))
  const waiting = new Set(
    state.completions
      .filter((completion) => completion.kidId === kid.id)
      .map((completion) => completion.choreId),
  )
  const ledger = state.ledger.filter((entry) => entry.kidId === kid.id).slice(0, 8)
  const requested = new Set(
    state.redemptions
      .filter((redemption) => redemption.kidId === kid.id)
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
          <Cash coins={kid.balance} rate={rate} />
          <small>r-coins to spend</small>
        </div>
        <button className="btn btn-small btn-ghost" onClick={onExit}>
          Done
        </button>
      </header>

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
                      <button
                        className="btn btn-coin btn-big"
                        disabled={busy}
                        onClick={() =>
                          void send(
                            `/api/app/chores/${chore.id}/complete`,
                            'POST',
                            { kidId: kid.id },
                          )
                        }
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
