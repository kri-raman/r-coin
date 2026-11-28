import { expect, test } from 'bun:test'
import { announce, stateSignature } from '../src/client/live'
import type {
  AppState,
  Completion,
  Kid,
  Redemption,
  Reward,
} from '../src/shared/types'

const kid: Kid = {
  id: 'k1',
  name: 'Krono',
  color: '#5b62c9',
  balance: 10,
  streak: 0,
  pausedUntil: 0,
  createdAt: 1,
}

const empty = (): AppState => ({
  kids: [kid],
  chores: [],
  rewards: [],
  completions: [],
  redemptions: [],
  goals: [],
  safe: [],
  safeRate: 1,
  cashOuts: [],
  ledger: [],
  runs: [],
  rates: [],
  timers: [],
  timezone: 'UTC',
  weekStart: 1,
  sharedDaily: 0,
  photos: false,
})

const completion = (status: Completion['status']): Completion => ({
  id: 'c1',
  choreId: 'ch1',
  kidId: 'k1',
  title: 'Make your bed',
  coins: 5,
  status,
  photoKey: null,
  createdAt: 2,
  decidedAt: null,
})

const reward: Reward = {
  id: 'w1',
  title: 'Ice cream',
  emoji: '🍦',
  cost: 20,
  perMonth: 0,
  createdAt: 3,
}

const redemption = (status: Redemption['status']): Redemption => ({
  id: 'rd1',
  rewardId: 'w1',
  kidId: 'k1',
  title: 'Ice cream',
  emoji: '🍦',
  cost: 20,
  status,
  createdAt: 4,
  decidedAt: null,
})

test('a parent is told when a kid finishes a chore', () => {
  const before = empty()
  const after = { ...empty(), completions: [completion('pending')] }
  const notes = announce(before, after, { role: 'parent' })
  expect(notes).toHaveLength(1)
  expect(notes[0]!.text).toBe('Krono finished “Make your bed” — 5 r-coins to approve.')
})

test('a parent is told about a reward request and a new reward', () => {
  const before = empty()
  const after = {
    ...empty(),
    rewards: [reward],
    redemptions: [redemption('pending')],
  }
  const notes = announce(before, after, { role: 'parent' })
  expect(notes.map((note) => note.tone)).toEqual(['reward', 'reward'])
  expect(notes[0]!.text).toBe('Krono asks for 🍦 Ice cream — 20 r-coins.')
  expect(notes[1]!.text).toBe('New reward in the shop: 🍦 Ice cream · 20 r-coins.')
})

test('a kid hears about an approval, a new reward and a changed value', () => {
  const chore = {
    id: 'ch1',
    title: 'Make your bed',
    note: '',
    coins: 5,
    kidId: 'k1',
    recurrence: 'daily' as const,
    minutes: 0,
    createdAt: 1,
  }
  const before = {
    ...empty(),
    chores: [chore],
    completions: [completion('pending')],
  }
  const after = {
    ...empty(),
    chores: [{ ...chore, coins: 7 }],
    rewards: [reward],
    completions: [completion('approved')],
  }
  const notes = announce(before, after, { role: 'kid', kidId: 'k1' })
  expect(notes.map((note) => note.text)).toEqual([
    'A grown-up approved “Make your bed”. +5 r-coins.',
    'New reward: 🍦 Ice cream · 20 r-coins.',
    '“Make your bed” now pays 7 r-coins.',
  ])
})

test('a kid is told when a chore comes back', () => {
  const before = { ...empty(), completions: [completion('pending')] }
  const after = { ...empty(), completions: [completion('rejected')] }
  const notes = announce(before, after, { role: 'kid', kidId: 'k1' })
  expect(notes).toHaveLength(1)
  expect(notes[0]!.text).toContain('sent “Make your bed” back')
})

test('another kid’s chores and requests stay quiet', () => {
  const other = { ...completion('pending'), kidId: 'k2' }
  const after = { ...empty(), completions: [other] }
  expect(announce(empty(), after, { role: 'kid', kidId: 'k1' })).toHaveLength(0)
})

test('the signature ignores nothing and changes with a coin value', () => {
  const first = empty()
  const same = empty()
  expect(stateSignature(first)).toBe(stateSignature(same))
  const changed = {
    ...empty(),
    kids: [{ ...kid, balance: 11 }],
  }
  expect(stateSignature(changed)).not.toBe(stateSignature(first))
})
