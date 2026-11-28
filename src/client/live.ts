import type { AppState } from '../shared/types'

export type NoteTone = 'coin' | 'chore' | 'reward'

/** One in-app notification, shown briefly over the board. */
export type Note = { id: string; tone: NoteTone; text: string }

/** Whose board is on screen right now. */
export type Viewer = { role: 'parent' } | { role: 'kid'; kidId: string }

const coins = (amount: number) =>
  `${amount} r-coin${Math.abs(amount) === 1 ? '' : 's'}`

const quote = (text: string) => `“${text}”`

const kidName = (state: AppState, kidId: string) =>
  state.kids.find((kid) => kid.id === kidId)?.name ?? 'Someone'

/**
 * A cheap fingerprint of everything a board shows. Two snapshots with the same
 * signature mean nothing changed, so the poller can leave the view alone.
 */
export function stateSignature(state: AppState): string {
  return [
    state.kids.map((kid) => `${kid.id}:${kid.name}:${kid.balance}`).join(','),
    state.chores
      .map(
        (chore) =>
          `${chore.id}:${chore.title}:${chore.coins}:${chore.kidId}:${chore.minutes}:${chore.recurrence}`,
      )
      .join(','),
    state.rewards
      .map((reward) => `${reward.id}:${reward.title}:${reward.emoji}:${reward.cost}`)
      .join(','),
    state.completions.map((done) => `${done.id}:${done.status}`).join(','),
    state.redemptions.map((ask) => `${ask.id}:${ask.status}`).join(','),
    state.cashOuts.map((ask) => `${ask.id}:${ask.amount}`).join(','),
    (state.safe ?? [])
      .map((deposit) => `${deposit.id}:${deposit.value}`)
      .join(','),
    state.ledger.length,
    state.rates
      .map((rate) => `${rate.id}:${rate.active}:${rate.currency}:${rate.multiplier}`)
      .join(','),
    (state.timers ?? [])
      .map((timer) => `${timer.choreId}:${timer.kidId}:${timer.startedAt}`)
      .join(','),
  ].join('|')
}

/** What changed between two snapshots, told the way this viewer needs it. */
export function announce(
  prev: AppState | null,
  next: AppState,
  viewer: Viewer,
): Note[] {
  if (!prev) return []
  return viewer.role === 'parent'
    ? forParent(prev, next)
    : forKid(prev, next, viewer.kidId)
}

function forParent(prev: AppState, next: AppState): Note[] {
  const notes: Note[] = []
  const seenCompletions = new Set(prev.completions.map((done) => done.id))
  for (const done of next.completions) {
    if (seenCompletions.has(done.id) || done.status !== 'pending') continue
    notes.push({
      id: `done-${done.id}`,
      tone: 'coin',
      text: `${kidName(next, done.kidId)} finished ${quote(done.title)} — ${coins(done.coins)} to approve.`,
    })
  }

  const seenRedemptions = new Set(prev.redemptions.map((ask) => ask.id))
  for (const ask of next.redemptions) {
    if (seenRedemptions.has(ask.id) || ask.status !== 'pending') continue
    notes.push({
      id: `ask-${ask.id}`,
      tone: 'reward',
      text: `${kidName(next, ask.kidId)} asks for ${ask.emoji} ${ask.title} — ${coins(ask.cost)}.`,
    })
  }

  const seenCashOuts = new Set((prev.cashOuts ?? []).map((ask) => ask.id))
  for (const ask of next.cashOuts ?? []) {
    if (seenCashOuts.has(ask.id)) continue
    notes.push({
      id: `cash-${ask.id}`,
      tone: 'reward',
      text: `${kidName(next, ask.kidId)} asks for ${ask.currency}${ask.amount.toFixed(2)} — ${coins(ask.coins)} at the ${ask.label} rate.`,
    })
  }

  const seenRewards = new Set(prev.rewards.map((reward) => reward.id))
  for (const reward of next.rewards) {
    if (seenRewards.has(reward.id)) continue
    notes.push({
      id: `reward-${reward.id}`,
      tone: 'reward',
      text: `New reward in the shop: ${reward.emoji} ${reward.title} · ${coins(reward.cost)}.`,
    })
  }

  return notes
}

function forKid(prev: AppState, next: AppState, kidId: string): Note[] {
  const notes: Note[] = []

  const beforeCompletions = new Map(prev.completions.map((done) => [done.id, done]))
  for (const done of next.completions) {
    if (done.kidId !== kidId) continue
    const was = beforeCompletions.get(done.id)
    if (!was || was.status === done.status) continue
    if (done.status === 'approved')
      notes.push({
        id: `ok-${done.id}`,
        tone: 'coin',
        text: `A grown-up approved ${quote(done.title)}. +${coins(done.coins)}.`,
      })
    if (done.status === 'rejected')
      notes.push({
        id: `back-${done.id}`,
        tone: 'chore',
        text: `A grown-up sent ${quote(done.title)} back. Ask what to fix.`,
      })
  }

  const beforeRedemptions = new Map(prev.redemptions.map((ask) => [ask.id, ask]))
  for (const ask of next.redemptions) {
    if (ask.kidId !== kidId) continue
    const was = beforeRedemptions.get(ask.id)
    if (!was || was.status === ask.status) continue
    if (ask.status === 'approved')
      notes.push({
        id: `ready-${ask.id}`,
        tone: 'reward',
        text: `Your reward is ready: ${ask.emoji} ${ask.title}.`,
      })
    if (ask.status === 'rejected')
      notes.push({
        id: `later-${ask.id}`,
        tone: 'reward',
        text: `Not this time for ${ask.emoji} ${ask.title} — a grown-up said no.`,
      })
  }

  const seenRewards = new Set(prev.rewards.map((reward) => reward.id))
  for (const reward of next.rewards) {
    if (seenRewards.has(reward.id)) continue
    notes.push({
      id: `reward-${reward.id}`,
      tone: 'reward',
      text: `New reward: ${reward.emoji} ${reward.title} · ${coins(reward.cost)}.`,
    })
  }

  const beforeChores = new Map(prev.chores.map((chore) => [chore.id, chore]))
  for (const chore of next.chores) {
    if (chore.kidId !== null && chore.kidId !== kidId) continue
    const was = beforeChores.get(chore.id)
    if (!was) {
      notes.push({
        id: `new-${chore.id}`,
        tone: 'chore',
        text: `New chore for you: ${quote(chore.title)} · ${coins(chore.coins)}.`,
      })
      continue
    }
    if (was.title !== chore.title || was.coins !== chore.coins)
      notes.push({
        id: `edit-${chore.id}-${chore.title}-${chore.coins}`,
        tone: 'chore',
        text:
          was.title === chore.title
            ? `${quote(chore.title)} now pays ${coins(chore.coins)}.`
            : `${quote(was.title)} is now ${quote(chore.title)} · ${coins(chore.coins)}.`,
      })
  }

  return notes
}
