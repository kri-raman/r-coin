import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Miniflare } from 'miniflare'
import { createApp } from '../src/worker/app'
import type { Env } from '../src/worker/auth'
import { tzOffsetMinutes } from '../src/worker/db'
import type { AppState } from '../src/shared/types'

setDefaultTimeout(120_000)

const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: 'test-features',
        compatibilityDate: '2026-11-11',
        manifest: {
          mainModule: 'index.js',
          modules: {
            'index.js': {
              type: 'esm',
              contents:
                'export default { fetch() { return new Response("test") } }',
            },
          },
        },
        env: { DB: { type: 'd1', name: 'rcoin-features' } },
      },
    },
  ],
  port: 0,
})

/** A stand-in for the R2 bucket photo proof writes to. */
const photos = new Map<string, Uint8Array>()
const files = {
  put: async (
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ) => {
    photos.set(key, value)
    photos.set(`${key}:type`, new TextEncoder().encode(
      options?.httpMetadata?.contentType ?? 'image/jpeg',
    ))
  },
  get: async (key: string) => {
    const body = photos.get(key)
    if (!body) return null
    const type = new TextDecoder().decode(photos.get(`${key}:type`))
    return { body, httpMetadata: { contentType: type } }
  },
}

let env: Env
beforeAll(async () => {
  const db = await runtime.getD1Database('DB')
  env = {
    DB: db as unknown as D1Database,
    APP_ORIGIN: 'https://app.example.test',
    FILES: files as unknown as R2Bucket,
    ASSETS: { fetch: async () => new Response('public page') } as unknown as Fetcher,
  }
})
afterAll(() => runtime.dispose())

const app = createApp(async (request) => {
  const sub = request.headers.get('test-user')
  return sub ? { sub } : null
})

const call = (
  path: string,
  user?: string,
  method = 'GET',
  body?: unknown,
  origin = env.APP_ORIGIN ?? '',
) =>
  app.request(
    `https://app.example.test${path}`,
    {
      method,
      headers: {
        ...(user ? { 'test-user': user } : {}),
        Origin: origin,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )

const state = async (user: string): Promise<AppState> =>
  ((await (await call('/api/app/state', user)).json()) as { state: AppState })
    .state

async function newKid(user: string, name = 'Ada') {
  const body = (await (
    await call('/api/app/kids', user, 'POST', { name, color: 'teal' })
  ).json()) as { state: AppState }
  return body.state.kids[0]!
}

async function newChore(
  user: string,
  kidId: string,
  extra: Record<string, unknown> = {},
) {
  const body = (await (
    await call('/api/app/chores', user, 'POST', {
      title: 'Make your bed',
      coins: 5,
      kidId,
      recurrence: 'daily',
      ...extra,
    })
  ).json()) as { state: AppState }
  return body.state.chores[0]!
}

async function earn(user: string, kidId: string, choreId: string) {
  await call(`/api/app/chores/${choreId}/complete`, user, 'POST', { kidId })
  const pending = (await state(user)).completions.find(
    (completion) => completion.choreId === choreId,
  )!
  await call(`/api/app/completions/${pending.id}/decide`, user, 'POST', {
    approve: true,
  })
  return pending
}

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/* ------------------------------------------------------------ house clock */

test('a daily chore comes back at midnight in the house timezone', async () => {
  const user = 'house-clock'
  const saved = await call('/api/app/settings', user, 'PATCH', {
    timezone: 'Europe/London',
    weekStart: 1,
  })
  expect(saved.status).toBe(200)
  const kid = await newKid(user)
  const chore = await newChore(user, kid.id)
  await earn(user, kid.id, chore.id)

  const after = await state(user)
  expect(after.timezone).toBe('Europe/London')
  const run = after.runs.find((each) => each.choreId === chore.id)!
  const offset = tzOffsetMinutes('Europe/London', run.nextAt!) * 60_000
  // Midnight in the house's calendar, not "24 hours after the approval".
  expect((run.nextAt! + offset) % 86_400_000).toBe(0)
  expect(run.nextAt!).toBeGreaterThan(Date.now())
  expect(run.nextAt!).toBeLessThan(Date.now() + 2 * 86_400_000)
})

test('a weekly chore returns on the first day of the house week', async () => {
  const user = 'week-start'
  await call('/api/app/settings', user, 'PATCH', { timezone: 'UTC', weekStart: 1 })
  const kid = await newKid(user)
  const chore = await newChore(user, kid.id, { recurrence: 'weekly' })
  await earn(user, kid.id, chore.id)
  const run = (await state(user)).runs.find((each) => each.choreId === chore.id)!
  expect(new Date(run.nextAt!).getUTCDay()).toBe(1)
  expect(new Date(run.nextAt!).getUTCHours()).toBe(0)
})

/* ----------------------------------------------------------- goals + break */

test('one goal per kid, and a break rests the chores', async () => {
  const user = 'goals'
  const kid = await newKid(user, 'Nia')
  const goal = await call('/api/app/goals', user, 'POST', {
    kidId: kid.id,
    title: 'Skateboard',
    target: 120,
  })
  expect(goal.status).toBe(200)
  expect((await state(user)).goals).toHaveLength(1)

  await call('/api/app/goals', user, 'POST', {
    kidId: kid.id,
    title: 'Bike light',
    target: 30,
  })
  const goals = (await state(user)).goals
  expect(goals).toHaveLength(1)
  expect(goals[0]!.title).toBe('Bike light')

  const chore = await newChore(user, kid.id)
  await call(`/api/app/kids/${kid.id}`, user, 'PATCH', {
    pausedUntil: Date.now() + 86_400_000,
  })
  const blocked = await call(`/api/app/chores/${chore.id}/complete`, user, 'POST', {
    kidId: kid.id,
  })
  expect(blocked.status).toBe(400)
  expect(((await blocked.json()) as { error: string }).error).toContain('break')

  await call(`/api/app/kids/${kid.id}`, user, 'PATCH', { pausedUntil: null })
  const allowed = await call(
    `/api/app/chores/${chore.id}/complete`,
    user,
    'POST',
    { kidId: kid.id },
  )
  expect(allowed.status).toBe(200)

  const cleared = await call(`/api/app/goals/${goals[0]!.id}`, user, 'DELETE')
  expect(cleared.status).toBe(200)
  expect((await state(user)).goals).toHaveLength(0)
})

test('a goal pinned to a reward is asked for, then handed over once', async () => {
  const user = 'goal-reward'
  const kid = await newKid(user, 'Ola')
  const chore = await newChore(user, kid.id, { coins: 30, recurrence: 'anytime' })
  const shelf = (await (
    await call('/api/app/rewards', user, 'POST', {
      title: 'Cinema',
      emoji: '🍿',
      cost: 20,
    })
  ).json()) as { state: AppState }
  const reward = shelf.state.rewards[0]!

  const pinned = await call('/api/app/goals', user, 'POST', {
    kidId: kid.id,
    rewardId: reward.id,
  })
  expect(pinned.status).toBe(200)
  const goal = (await state(user)).goals[0]!
  expect(goal.rewardId).toBe(reward.id)
  // The goal takes the shelf's own name and price, never the client's copy.
  expect(goal.title).toBe('Cinema')
  expect(goal.target).toBe(20)

  const early = await call(`/api/app/rewards/${reward.id}/redeem`, user, 'POST', {
    kidId: kid.id,
  })
  expect(early.status).toBe(400)

  await earn(user, kid.id, chore.id)
  const ask = await call(`/api/app/rewards/${reward.id}/redeem`, user, 'POST', {
    kidId: kid.id,
  })
  expect(ask.status).toBe(200)
  const waiting = (await state(user)).redemptions[0]!
  expect(waiting.status).toBe('pending')
  expect(waiting.rewardId).toBe(reward.id)

  // A second tap on the same goal does not queue a second reward.
  expect(
    (
      await call(`/api/app/rewards/${reward.id}/redeem`, user, 'POST', {
        kidId: kid.id,
      })
    ).status,
  ).toBe(400)

  const handed = await call(
    `/api/app/redemptions/${waiting.id}/decide`,
    user,
    'POST',
    { approve: true },
  )
  expect(handed.status).toBe(200)
  const after = await state(user)
  // Answered requests leave the waiting queue, and the coins move exactly once.
  expect(after.redemptions).toHaveLength(0)
  expect(after.kids[0]!.balance).toBe(10)
  expect(after.ledger.filter((entry) => entry.kind === 'spend')).toHaveLength(1)
  expect(after.goals[0]!.rewardId).toBe(reward.id)
})

/* ------------------------------------------------------ undo + history */

test('an approval can be undone by an entry, and the history exports', async () => {
  const user = 'undo'
  const kid = await newKid(user, 'Ravi')
  const chore = await newChore(user, kid.id, { recurrence: 'anytime' })
  const completion = await earn(user, kid.id, chore.id)
  expect((await state(user)).kids[0]!.balance).toBe(5)

  const undone = await call(
    `/api/app/completions/${completion.id}/undo`,
    user,
    'POST',
  )
  expect(undone.status).toBe(200)
  const after = await state(user)
  expect(after.kids[0]!.balance).toBe(0)
  const adjustment = after.ledger.find((entry) => entry.kind === 'adjust')
  expect(adjustment?.amount).toBe(-5)
  // Undoing twice is refused rather than paying twice.
  expect(
    (
      await call(`/api/app/completions/${completion.id}/undo`, user, 'POST')
    ).status,
  ).toBe(404)

  const history = (await (await call('/api/app/history', user)).json()) as {
    entries: { id: string; amount: number }[]
  }
  expect(history.entries.length).toBeGreaterThanOrEqual(2)

  const csv = await call('/api/app/history.csv', user)
  expect(csv.headers.get('Content-Type')).toContain('text/csv')
  const text = await csv.text()
  expect(text.split('\r\n')[0]).toBe('date,kid,r-coins,kind,reason')
  expect(text).toContain('Ravi')
})

/* ------------------------------------------------------- reward limits */

test('a reward can be limited to a number of times a month', async () => {
  const user = 'limits'
  const kid = await newKid(user, 'Milo')
  await call('/api/app/chores', user, 'POST', {
    title: 'Hoover',
    coins: 40,
    kidId: kid.id,
    recurrence: 'anytime',
  })
  const choreId = (await state(user)).chores[0]!.id
  await earn(user, kid.id, choreId)

  const created = (await (
    await call('/api/app/rewards', user, 'POST', {
      title: 'Film night',
      emoji: '🎬',
      cost: 10,
      perMonth: 1,
    })
  ).json()) as { state: AppState }
  const reward = created.state.rewards[0]!
  expect(reward.perMonth).toBe(1)

  expect(
    (await call(`/api/app/rewards/${reward.id}/redeem`, user, 'POST', { kidId: kid.id }))
      .status,
  ).toBe(200)
  const waiting = (await state(user)).redemptions[0]!
  await call(`/api/app/redemptions/${waiting.id}/decide`, user, 'POST', {
    approve: true,
  })

  const again = await call(`/api/app/rewards/${reward.id}/redeem`, user, 'POST', {
    kidId: kid.id,
  })
  expect(again.status).toBe(400)
  expect(((await again.json()) as { error: string }).error).toContain('limited')
})

/* --------------------------------------------------------------- the safe */

test('the safe holds coins, grows daily, and a grown-up opens it', async () => {
  const user = 'safe'
  const kid = await newKid(user, 'Mia')
  const chore = await newChore(user, kid.id, { coins: 40, recurrence: 'anytime' })
  await earn(user, kid.id, chore.id)

  expect(
    (await call('/api/app/safe/rate', user, 'PATCH', { rate: 2 })).status,
  ).toBe(200)
  const deposit = await call('/api/app/safe/deposit', user, 'POST', {
    kidId: kid.id,
    amount: 30,
  })
  expect(deposit.status).toBe(200)
  let snapshot = await state(user)
  expect(snapshot.kids[0]!.balance).toBe(10)
  expect(snapshot.safe).toHaveLength(1)
  expect(snapshot.safe[0]!.rate).toBe(2)

  // More than the wallet holds is refused rather than going negative.
  expect(
    (
      await call('/api/app/safe/deposit', user, 'POST', {
        kidId: kid.id,
        amount: 11,
      })
    ).status,
  ).toBe(400)

  // Age the deposit ten days: 30 r-coins at 2% a day compounds to ~36.6.
  await env.DB!.prepare(
    'UPDATE safe_deposits SET created_at = ? WHERE owner_sub = ?',
  )
    .bind(Date.now() - 10 * 86_400_000, user)
    .run()
  snapshot = await state(user)
  expect(snapshot.safe[0]!.value).toBeGreaterThan(36.5)
  expect(snapshot.safe[0]!.value).toBeLessThan(36.7)

  const opened = await call('/api/app/safe/release', user, 'POST', {
    kidId: kid.id,
    label: 'Birthday',
  })
  expect(opened.status).toBe(200)
  snapshot = await state(user)
  expect(snapshot.safe).toHaveLength(0)
  // The coins come back with their growth, rounded down to whole r-coins.
  expect(snapshot.kids[0]!.balance).toBe(46)
  expect(snapshot.ledger.find((entry) => entry.reason === 'Safe: Birthday')?.amount).toBe(36)

  // Nothing left to open a second time.
  expect(
    (
      await call('/api/app/safe/release', user, 'POST', { kidId: kid.id })
    ).status,
  ).toBe(400)
})

test('a kid asks for money at the parent’s current rate', async () => {
  const user = 'cash-out'
  const kid = await newKid(user, 'Theo')
  const chore = await newChore(user, kid.id, { coins: 20, recurrence: 'anytime' })
  await earn(user, kid.id, chore.id)

  const created = (await (
    await call('/api/app/rates', user, 'POST', {
      label: 'Vacation',
      currency: '$',
      multiplier: 1.2,
    })
  ).json()) as { state: AppState }
  expect(created.state.rates.find((rate) => rate.active)?.label).toBe('Vacation')

  const ask = await call('/api/app/cash-outs', user, 'POST', { kidId: kid.id })
  expect(ask.status).toBe(200)
  const pending = (await state(user)).cashOuts[0]!
  expect(pending.coins).toBe(20)
  expect(pending.amount).toBe(24)
  expect(pending.label).toBe('Vacation')

  // One request at a time per kid.
  expect(
    (await call('/api/app/cash-outs', user, 'POST', { kidId: kid.id })).status,
  ).toBe(400)

  const handed = await call(
    `/api/app/cash-outs/${pending.id}/decide`,
    user,
    'POST',
    { approve: true },
  )
  expect(handed.status).toBe(200)
  const after = await state(user)
  expect(after.kids[0]!.balance).toBe(0)
  expect(after.cashOuts).toHaveLength(0)
  expect(
    after.ledger.filter(
      (entry) => entry.kind === 'spend' && entry.reason.startsWith('Money:'),
    ),
  ).toHaveLength(1)
})

/* ------------------------------------------------------------ offline queue */

test('a claim replayed from an offline queue is recorded once', async () => {
  const user = 'replay'
  const kid = await newKid(user, 'Ivy')
  const chore = await newChore(user, kid.id, { coins: 6, recurrence: 'anytime' })
  const claim = { kidId: kid.id, clientId: 'offline-claim-1' }

  const first = await call(`/api/app/chores/${chore.id}/complete`, user, 'POST', claim)
  expect(first.status).toBe(200)
  // The same queued claim arrives again: a retry, or the worker's replay.
  const again = await call(`/api/app/chores/${chore.id}/complete`, user, 'POST', claim)
  expect(again.status).toBe(200)
  expect((await state(user)).completions).toHaveLength(1)

  // A different claim for the same job is refused while one is waiting.
  const other = await call(`/api/app/chores/${chore.id}/complete`, user, 'POST', {
    kidId: kid.id,
    clientId: 'offline-claim-2',
  })
  expect(other.status).toBe(400)
})

/* ---------------------------------------------------------- photo proof */

test('a claim photo is stored once and readable only by that household', async () => {
  const user = 'photo-house'
  const kid = await newKid(user, 'Iris')
  const chore = await newChore(user, kid.id, { recurrence: 'anytime' })
  const done = await call(`/api/app/chores/${chore.id}/complete`, user, 'POST', {
    kidId: kid.id,
    photo: PNG,
  })
  expect(done.status).toBe(200)
  const completion = (await state(user)).completions[0]!
  expect(completion.photoKey).toContain(user)

  const photo = await call(`/api/app/photos/${completion.id}`, user)
  expect(photo.status).toBe(200)
  expect(photo.headers.get('Content-Type')).toBe('image/png')

  const stranger = await call(`/api/app/photos/${completion.id}`, 'other-house')
  expect(stranger.status).toBe(404)

  const huge = await call(`/api/app/chores/${chore.id}/complete`, user, 'POST', {
    kidId: kid.id,
    photo: `data:image/jpeg;base64,${'A'.repeat(MAX_PHOTO)}`,
  })
  expect(huge.status).toBe(413)
})

const MAX_PHOTO = 1_200_000

/* ------------------------------------------------------------ co-parents */

test('a parent can invite a second grown-up to the same board', async () => {
  const user = 'co-parent'
  await newKid(user, 'Sole')
  const invited = (await (
    await call('/api/app/parents', user, 'POST', {
      name: 'Sam',
      login: 'sam-co',
    })
  ).json()) as { parent: { login: string }; tempPassword: string }
  expect(invited.parent.login).toBe('sam-co')
  expect(invited.tempPassword.length).toBeGreaterThan(6)

  const signIn = await app.request(
    'https://app.example.test/api/auth/login',
    {
      method: 'POST',
      headers: { Origin: env.APP_ORIGIN ?? '', 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'sam-co', password: invited.tempPassword }),
    },
    env,
  )
  expect(signIn.status).toBe(200)
  const body = (await signIn.json()) as {
    user: { sub: string; role: string; mustReset: boolean }
  }
  // Same household, and forced to choose a password before the board opens.
  expect(body.user.sub).toBe(user)
  expect(body.user.role).toBe('parent')
  expect(body.user.mustReset).toBe(true)
})

test('a parent can manage the other grown-up they invited', async () => {
  const user = 'co-manage'
  await newKid(user, 'Ada')
  const invited = (await (
    await call('/api/app/parents', user, 'POST', {
      name: 'Sam',
      login: 'sam-manage',
    })
  ).json()) as { parent: { id: string }; tempPassword: string }
  const id = invited.parent.id

  // The list holds this board's grown-ups, with the one fresh invitation.
  const listed = (await (await call('/api/app/parents', user)).json()) as {
    parents: { login: string; mustReset: boolean }[]
  }
  expect(listed.parents.map((parent) => parent.login)).toEqual(['sam-manage'])
  expect(listed.parents[0]?.mustReset).toBe(true)

  // A fresh one-time password replaces the old one and signs them out.
  const reset = (await (
    await call(`/api/app/parents/${id}/reset`, user, 'POST', {})
  ).json()) as { invite: { password: string }; parents: { mustReset: boolean }[] }
  expect(reset.invite.password).not.toBe(invited.tempPassword)
  expect(reset.parents[0]?.mustReset).toBe(true)

  // Lock out, then let them back in.
  const locked = (await (
    await call(`/api/app/parents/${id}/access`, user, 'POST', { disabled: true })
  ).json()) as { parents: { disabled: boolean }[] }
  expect(locked.parents[0]?.disabled).toBe(true)
  const allowed = (await (
    await call(`/api/app/parents/${id}/access`, user, 'POST', { disabled: false })
  ).json()) as { parents: { disabled: boolean }[] }
  expect(allowed.parents[0]?.disabled).toBe(false)

  // Another board's grown-up is not this parent's to touch.
  expect(
    (
      await call(`/api/app/parents/${id}/access`, 'another-board', 'POST', {
        disabled: true,
      })
    ).status,
  ).toBe(404)

  // Removing takes the login away for good.
  expect((await call(`/api/app/parents/${id}`, user, 'DELETE')).status).toBe(200)
  const after = (await (await call('/api/app/parents', user)).json()) as {
    parents: unknown[]
  }
  expect(after.parents).toEqual([])
  const signIn = await app.request(
    'https://app.example.test/api/auth/login',
    {
      method: 'POST',
      headers: { Origin: env.APP_ORIGIN ?? '', 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'sam-manage', password: reset.invite.password }),
    },
    env,
  )
  expect(signIn.status).toBe(401)
})

/* ------------------------------------------------------- coin corrections */

test('a parent can add or take coins, with a reason on the ledger', async () => {
  const user = 'adjust'
  const kid = await newKid(user, 'Ada')

  const plus = await call('/api/app/adjust', user, 'POST', {
    kidId: kid.id,
    amount: 7,
    reason: 'Bonus for the car wash',
  })
  expect(plus.status).toBe(200)
  const minus = await call('/api/app/adjust', user, 'POST', {
    kidId: kid.id,
    amount: -2,
    reason: 'Put back a mistake',
  })
  expect(minus.status).toBe(200)

  const after = await state(user)
  expect(after.kids[0]!.balance).toBe(5)
  const reasons = after.ledger.map(
    (entry) => (entry as { reason?: string }).reason ?? '',
  )
  expect(reasons).toContain('Bonus for the car wash')

  const tooMuch = await call('/api/app/adjust', user, 'POST', {
    kidId: kid.id,
    amount: -50,
    reason: 'Nope',
  })
  expect(tooMuch.status).toBe(400)
  expect((await state(user)).kids[0]!.balance).toBe(5)

  const nothing = await call('/api/app/adjust', user, 'POST', {
    kidId: kid.id,
    amount: 0,
    reason: 'Nothing',
  })
  expect(nothing.status).toBe(400)
})

/* ------------------------------------------------------- backup / restore */

test('a backup file restores a lost board, but needs a confirmation', async () => {
  const user = 'backup'
  const kid = await newKid(user, 'Ada')
  await newChore(user, kid.id)
  await call('/api/app/adjust', user, 'POST', {
    kidId: kid.id,
    amount: 4,
    reason: 'Start',
  })

  const before = await state(user)
  const file = await call('/api/app/backup', user)
  expect(file.status).toBe(200)
  expect(file.headers.get('content-disposition')).toContain('attachment')
  const saved = (await file.json()) as { tables: Record<string, unknown[]> }

  await call(`/api/app/kids/${kid.id}`, user, 'DELETE')
  expect((await state(user)).kids).toHaveLength(0)

  const refused = await call('/api/app/restore', user, 'POST', { backup: saved })
  expect(refused.status).toBe(400)

  const restored = await call('/api/app/restore', user, 'POST', {
    backup: saved,
    confirm: true,
  })
  expect(restored.status).toBe(200)
  const after = await state(user)
  expect(after.kids[0]!.name).toBe('Ada')
  expect(after.kids[0]!.balance).toBe(4)
  // The seeded starter chores come back too, not only the one made here.
  expect(after.chores.length).toBe(before.chores.length)
})

/* ------------------------------------------------------------ fridge link */

test('a fridge link reads the board and dies when switched off', async () => {
  const user = 'share'
  const kid = await newKid(user, 'Ada')
  await newChore(user, kid.id)

  const made = await call('/api/app/share', user, 'POST')
  expect(made.status).toBe(200)
  const { url } = (await made.json()) as { url: string }
  expect(url.startsWith('/view/')).toBe(true)
  const token = url.slice('/view/'.length)

  // No session, no cookie: the link itself is the whole permission.
  const view = await call(`/api/view/${token}`)
  expect(view.status).toBe(200)
  const { board } = (await view.json()) as {
    board: {
      kids: { name: string; balance: number }[]
      chores: { title: string }[]
      waiting: number
    }
  }
  expect(board.kids[0]!.name).toBe('Ada')
  expect(board.chores.length).toBe((await state(user)).chores.length)
  expect(board.chores.some((chore) => chore.title === 'Make your bed')).toBe(
    true,
  )
  expect(board.waiting).toBe(0)
  // Nothing that identifies the family beyond a first name.
  expect(JSON.stringify(board)).not.toContain(kid.id)

  expect((await call('/api/view/not-a-real-token-at-all-xx')).status).toBe(404)

  expect((await call('/api/app/share', user, 'DELETE')).status).toBe(200)
  expect((await call(`/api/view/${token}`)).status).toBe(404)
})

/* -------------------------------------------------------- shared job cap */

test('an “anyone” job is capped per kid each day', async () => {
  const user = 'shared-cap'
  const kid = await newKid(user, 'Ada')
  for (const title of ['Sweep the porch', 'Dust the shelves'])
    await call('/api/app/chores', user, 'POST', {
      title,
      coins: 3,
      kidId: null,
      recurrence: 'anytime',
    })
  await call('/api/app/settings', user, 'PATCH', { sharedDaily: 1 })

  const chores = (await state(user)).chores
  const first = await call(`/api/app/chores/${chores[0]!.id}/complete`, user, 'POST', {
    kidId: kid.id,
  })
  expect(first.status).toBe(200)
  const second = await call(
    `/api/app/chores/${chores[1]!.id}/complete`,
    user,
    'POST',
    { kidId: kid.id },
  )
  expect(second.status).toBe(400)
  expect((await state(user)).completions).toHaveLength(1)

  // Lifting the cap lets the second job through.
  await call('/api/app/settings', user, 'PATCH', { sharedDaily: 0 })
  const again = await call(
    `/api/app/chores/${chores[1]!.id}/complete`,
    user,
    'POST',
    { kidId: kid.id },
  )
  expect(again.status).toBe(200)
})
