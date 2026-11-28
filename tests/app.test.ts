import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Miniflare } from 'miniflare'
import { createApp } from '../src/worker/app'
import { currentUser, type Env } from '../src/worker/auth'
import type { AppState } from '../src/shared/types'

// workerd (and its first-run compile) can be slow to boot on a cold machine.
setDefaultTimeout(120_000)

const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: 'test-db',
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
        env: { DB: { type: 'd1', name: 'rcoin-test' } },
      },
    },
  ],
  port: 0,
})
let env: Env
beforeAll(async () => {
  const db = await runtime.getD1Database('DB')
  env = {
    DB: db as unknown as D1Database,
    APP_ORIGIN: 'https://app.example.test',
    ASSETS: {
      fetch: async () => new Response('public page'),
    } as unknown as Fetcher,
  }
})
afterAll(() => runtime.dispose())

// This identity seam exists only in the app factory. The Worker entrypoint
// never reads these test headers and always calls the real auth SDK.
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

test('unauthenticated data routes refuse access and public assets remain public', async () => {
  for (const [path, method] of [
    ['/api/app/state', 'GET'],
    ['/api/app/kids', 'POST'],
    ['/api/app/chores', 'POST'],
    ['/api/app/chores/absent/complete', 'POST'],
    ['/api/app/rewards', 'POST'],
    ['/api/app/completions/absent/decide', 'POST'],
  ]) {
    const response = await call(path!, undefined, method)
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect(await (await call('/')).text()).toBe('public page')
  expect((await call('/api/health')).status).toBe(200)
})

test('chore coins are only paid after the parent approves the completion', async () => {
  const createdKid = await call('/api/app/kids', 'alice', 'POST', {
    name: '  Ada  ',
    color: 'teal',
  })
  expect(createdKid.status).toBe(200)
  const kid = ((await createdKid.json()) as { state: AppState }).state.kids[0]!
  expect(kid).toMatchObject({ name: 'Ada', color: 'teal', balance: 0 })

  const createdChore = await call('/api/app/chores', 'alice', 'POST', {
    title: 'Wash up',
    note: 'Before dinner',
    coins: 7,
    kidId: kid.id,
  })
  expect(createdChore.status).toBe(200)
  const chore = ((await createdChore.json()) as { state: AppState }).state
    .chores[0]!
  expect(chore).toMatchObject({
    title: 'Wash up',
    note: 'Before dinner',
    coins: 7,
    kidId: kid.id,
  })

  const done = await call(
    `/api/app/chores/${chore.id}/complete`,
    'alice',
    'POST',
    { kidId: kid.id },
  )
  expect(done.status).toBe(200)
  let snapshot = ((await done.json()) as { state: AppState }).state
  expect(snapshot.completions).toHaveLength(1)
  // Marking a chore done does not pay coins by itself.
  expect(snapshot.kids[0]!.balance).toBe(0)
  const completionId = snapshot.completions[0]!.id

  expect(
    (
      await call(`/api/app/chores/${chore.id}/complete`, 'alice', 'POST', {
        kidId: kid.id,
      })
    ).status,
  ).toBe(400)

  const approved = await call(
    `/api/app/completions/${completionId}/decide`,
    'alice',
    'POST',
    { approve: true },
  )
  expect(approved.status).toBe(200)
  snapshot = ((await approved.json()) as { state: AppState }).state
  expect(snapshot.completions).toHaveLength(0)
  expect(snapshot.kids[0]!.balance).toBe(7)
  expect(snapshot.ledger[0]).toMatchObject({
    kidId: kid.id,
    amount: 7,
    kind: 'earn',
    reason: 'Wash up',
  })

  // Approving twice must not mint extra coins.
  expect(
    (
      await call(`/api/app/completions/${completionId}/decide`, 'alice', 'POST', {
        approve: true,
      })
    ).status,
  ).toBe(404)
  expect((await state('alice')).kids[0]!.balance).toBe(7)
})

test('rewards spend r-coins and cannot be overdrawn', async () => {
  const createdKid = await call('/api/app/kids', 'alice', 'POST', {
    name: 'Bo',
    color: 'indigo',
  })
  const kid = ((await createdKid.json()) as { state: AppState }).state.kids.find(
    (each) => each.name === 'Bo',
  )!
  const chore = (
    (await (
      await call('/api/app/chores', 'alice', 'POST', {
        title: 'Sweep the porch',
        coins: 7,
        kidId: kid.id,
      })
    ).json()) as { state: AppState }
  ).state.chores[0]!
  const completion = (
    (await (
      await call(`/api/app/chores/${chore.id}/complete`, 'alice', 'POST', {
        kidId: kid.id,
      })
    ).json()) as { state: AppState }
  ).state.completions[0]!
  await call(`/api/app/completions/${completion.id}/decide`, 'alice', 'POST', {
    approve: true,
  })

  const createdReward = await call('/api/app/rewards', 'alice', 'POST', {
    title: 'Ice cream',
    emoji: '🍦',
    cost: 5,
  })
  expect(createdReward.status).toBe(200)
  const reward = ((await createdReward.json()) as { state: AppState }).state
    .rewards[0]!

  const redeem = await call(
    `/api/app/rewards/${reward.id}/redeem`,
    'alice',
    'POST',
    { kidId: kid.id },
  )
  expect(redeem.status).toBe(200)
  let snapshot = ((await redeem.json()) as { state: AppState }).state
  expect(snapshot.redemptions).toHaveLength(1)
  expect(snapshot.kids.find((each) => each.id === kid.id)!.balance).toBe(7)

  const handover = await call(
    `/api/app/redemptions/${snapshot.redemptions[0]!.id}/decide`,
    'alice',
    'POST',
    { approve: true },
  )
  snapshot = ((await handover.json()) as { state: AppState }).state
  expect(snapshot.kids.find((each) => each.id === kid.id)!.balance).toBe(2)
  expect(snapshot.ledger[0]).toMatchObject({ amount: -5, kind: 'spend' })

  expect(
    (
      await call(`/api/app/rewards/${reward.id}/redeem`, 'alice', 'POST', {
        kidId: kid.id,
      })
    ).status,
  ).toBe(400)
})

test('families are isolated and cross-family ids are rejected', async () => {
  const alice = await state('alice')
  const bob = await state('bob')
  expect(alice.kids.length).toBeGreaterThan(0)
  expect(bob.kids).toHaveLength(0)
  // Bob gets his own starter board, never Alice's chores.
  const aliceChores = new Set(alice.chores.map((chore) => chore.id))
  expect(bob.chores.every((chore) => !aliceChores.has(chore.id))).toBe(true)
  expect(bob.ledger).toHaveLength(0)

  const kid = alice.kids[0]!
  expect(
    (
      await call(`/api/app/kids/${kid.id}`, 'bob', 'PATCH', {
        name: 'Mine now',
      })
    ).status,
  ).toBe(404)
  expect(
    (
      await call('/api/app/chores', 'bob', 'POST', {
        title: 'Borrow her kid',
        coins: 3,
        kidId: kid.id,
      })
    ).status,
  ).toBe(400)

  // Bob's board never sees Alice's payout.
  expect((await state('alice')).ledger.length).toBeGreaterThan(0)
  expect((await state('bob')).ledger).toHaveLength(0)
})

test('a new board starts loaded with the starter chores and an everyday rate', async () => {
  const first = await state('frank')
  expect(first.kids).toHaveLength(0)
  expect(first.rates).toHaveLength(1)
  expect(first.rates[0]).toMatchObject({
    label: 'Everyday',
    currency: '$',
    multiplier: 1,
    active: true,
  })
  const schedules = new Set(first.chores.map((chore) => chore.recurrence))
  for (const kind of [
    'daily',
    'weekly',
    'monthly',
    'quarterly',
    'annually',
    'once',
  ] as const)
    expect(schedules.has(kind)).toBe(true)
  // Reopening the board never duplicates the starter set.
  expect((await state('frank')).chores).toHaveLength(first.chores.length)
})

test('a scheduled chore pays once per period; a one-time chore stays finished', async () => {
  const kid = (
    (await (
      await call('/api/app/kids', 'dana', 'POST', { name: 'Cy', color: 'olive' })
    ).json()) as { state: AppState }
  ).state.kids[0]!

  const daily = (
    (await (
      await call('/api/app/chores', 'dana', 'POST', {
        title: 'Feed the cat',
        coins: 4,
        kidId: kid.id,
        recurrence: 'daily',
      })
    ).json()) as { state: AppState }
  ).state.chores.find((chore) => chore.title === 'Feed the cat')!
  expect(daily.recurrence).toBe('daily')

  const completion = (
    (await (
      await call(`/api/app/chores/${daily.id}/complete`, 'dana', 'POST', {
        kidId: kid.id,
      })
    ).json()) as { state: AppState }
  ).state.completions[0]!
  const approved = (
    (await (
      await call(`/api/app/completions/${completion.id}/decide`, 'dana', 'POST', {
        approve: true,
      })
    ).json()) as { state: AppState }
  ).state
  expect(approved.kids[0]!.balance).toBe(4)
  const run = approved.runs.find(
    (each) => each.choreId === daily.id && each.kidId === kid.id,
  )!
  expect(run.done).toBe(false)
  expect(run.nextAt).toBeGreaterThan(Date.now())

  const tooSoon = await call(
    `/api/app/chores/${daily.id}/complete`,
    'dana',
    'POST',
    { kidId: kid.id },
  )
  expect(tooSoon.status).toBe(400)
  expect(((await tooSoon.json()) as { error: string }).error).toContain(
    'done again',
  )

  const oneOff = (
    (await (
      await call('/api/app/chores', 'dana', 'POST', {
        title: 'Wash the dog',
        coins: 9,
        kidId: kid.id,
        recurrence: 'once',
      })
    ).json()) as { state: AppState }
  ).state.chores.find((chore) => chore.title === 'Wash the dog')!
  const oneOffPending = (
    (await (
      await call(`/api/app/chores/${oneOff.id}/complete`, 'dana', 'POST', {
        kidId: kid.id,
      })
    ).json()) as { state: AppState }
  ).state.completions[0]!
  const settled = (
    (await (
      await call(
        `/api/app/completions/${oneOffPending.id}/decide`,
        'dana',
        'POST',
        { approve: true },
      )
    ).json()) as { state: AppState }
  ).state
  expect(settled.runs.find((each) => each.choreId === oneOff.id)).toMatchObject({
    done: true,
    nextAt: null,
  })
  expect(
    (
      await call(`/api/app/chores/${oneOff.id}/complete`, 'dana', 'POST', {
        kidId: kid.id,
      })
    ).status,
  ).toBe(400)

  // A chore with no schedule still pays every time, as it always has.
  const anytime = (
    (await (
      await call('/api/app/chores', 'dana', 'POST', {
        title: 'Bring in the post',
        coins: 1,
        kidId: kid.id,
      })
    ).json()) as { state: AppState }
  ).state.chores.find((chore) => chore.title === 'Bring in the post')!
  expect(anytime.recurrence).toBe('anytime')
  const first = (
    (await (
      await call(`/api/app/chores/${anytime.id}/complete`, 'dana', 'POST', {
        kidId: kid.id,
      })
    ).json()) as { state: AppState }
  ).state.completions[0]!
  await call(`/api/app/completions/${first.id}/decide`, 'dana', 'POST', {
    approve: true,
  })
  expect(
    (
      await call(`/api/app/chores/${anytime.id}/complete`, 'dana', 'POST', {
        kidId: kid.id,
      })
    ).status,
  ).toBe(200)

  for (const recurrence of ['hourly', '', 5])
    expect(
      (
        await call('/api/app/chores', 'dana', 'POST', {
          title: 'Bad schedule',
          coins: 1,
          recurrence,
        })
      ).status,
    ).toBe(400)
})

test('exchange rates convert r-coins and only one is in use at a time', async () => {
  const base = await state('erin')
  expect(base.rates).toHaveLength(1)
  const everyday = base.rates[0]!

  const created = await call('/api/app/rates', 'erin', 'POST', {
    label: 'Vacation',
    multiplier: 1.4,
    currency: '$',
  })
  expect(created.status).toBe(200)
  let snapshot = ((await created.json()) as { state: AppState }).state
  const vacation = snapshot.rates.find((rate) => rate.label === 'Vacation')!
  expect(vacation).toMatchObject({ multiplier: 1.4, active: true })
  expect(snapshot.rates.filter((rate) => rate.active)).toHaveLength(1)
  expect(
    snapshot.rates.find((rate) => rate.id === everyday.id)!.active,
  ).toBe(false)

  const patched = await call(
    `/api/app/rates/${vacation.id}`,
    'erin',
    'PATCH',
    { multiplier: 1.25 },
  )
  snapshot = ((await patched.json()) as { state: AppState }).state
  expect(
    snapshot.rates.find((rate) => rate.id === vacation.id)!.multiplier,
  ).toBe(1.25)

  const switched = await call(
    `/api/app/rates/${everyday.id}/activate`,
    'erin',
    'POST',
  )
  snapshot = ((await switched.json()) as { state: AppState }).state
  expect(snapshot.rates.find((rate) => rate.id === everyday.id)!.active).toBe(
    true,
  )
  expect(snapshot.rates.find((rate) => rate.id === vacation.id)!.active).toBe(
    false,
  )

  // Removing the rate in use hands over to another saved rate.
  const removed = await call(`/api/app/rates/${everyday.id}`, 'erin', 'DELETE')
  snapshot = ((await removed.json()) as { state: AppState }).state
  expect(snapshot.rates).toHaveLength(1)
  expect(snapshot.rates[0]).toMatchObject({ label: 'Vacation', active: true })

  for (const body of [
    { label: '', multiplier: 1 },
    { label: 'Free', multiplier: 0 },
    { label: 'Too high', multiplier: 21 },
    { label: 'Too precise', multiplier: 1.234 },
    { label: 'No amount' },
    { label: 'Owner', multiplier: 1, owner_sub: 'frank' },
  ])
    expect((await call('/api/app/rates', 'erin', 'POST', body)).status).toBe(
      400,
    )

  // Another family never sees these rates.
  expect((await state('frank')).rates.map((rate) => rate.label)).not.toContain(
    'Vacation',
  )

  // Half a currency unit per r-coin is an ordinary rate.
  const half = await call('/api/app/rates', 'erin', 'POST', {
    label: 'Half',
    multiplier: 0.5,
    currency: '$',
  })
  expect(half.status).toBe(200)
  expect(
    ((await half.json()) as { state: AppState }).state.rates.find(
      (each) => each.label === 'Half',
    )!.multiplier,
  ).toBe(0.5)

  // A currency is a symbol: "$2" belongs in the amount, not the symbol box.
  for (const currency of ['$2', '1', 'US$1', '  '])
    expect(
      (
        await call('/api/app/rates', 'erin', 'POST', {
          label: 'Bad symbol',
          multiplier: 2,
          currency,
        })
      ).status,
    ).toBe(400)
})

test('a timed chore needs a timer that has actually run', async () => {
  const kid = (
    (await (
      await call('/api/app/kids', 'gina', 'POST', { name: 'Dee', color: 'sky' })
    ).json()) as { state: AppState }
  ).state.kids[0]!

  const created = await call('/api/app/chores', 'gina', 'POST', {
    title: 'Play piano for 15 mins',
    coins: 5,
    minutes: 15,
    kidId: kid.id,
  })
  expect(created.status).toBe(200)
  const chore = ((await created.json()) as { state: AppState }).state.chores.find(
    (each) => each.title === 'Play piano for 15 mins',
  )!
  expect(chore.minutes).toBe(15)

  // Marking it done without a timer is refused.
  const early = await call(
    `/api/app/chores/${chore.id}/complete`,
    'gina',
    'POST',
    { kidId: kid.id },
  )
  expect(early.status).toBe(400)
  expect(((await early.json()) as { error: string }).error).toContain(
    'Start the timer',
  )

  const started = await call(
    `/api/app/chores/${chore.id}/timer`,
    'gina',
    'POST',
    { kidId: kid.id },
  )
  expect(started.status).toBe(200)
  let snapshot = ((await started.json()) as { state: AppState }).state
  expect(snapshot.timers).toEqual([
    expect.objectContaining({ choreId: chore.id, kidId: kid.id, minutes: 15 }),
  ])

  // Still counting down: refused.
  const running = await call(
    `/api/app/chores/${chore.id}/complete`,
    'gina',
    'POST',
    { kidId: kid.id },
  )
  expect(running.status).toBe(400)
  expect(((await running.json()) as { error: string }).error).toContain('to go')

  // Pretend the timer has run its quarter of an hour.
  await (env.DB as D1Database)
    .prepare('UPDATE timers SET started_at = started_at - ? WHERE owner_sub = ? AND chore_id = ?')
    .bind(20 * 60_000, 'gina', chore.id)
    .run()

  const claimed = await call(
    `/api/app/chores/${chore.id}/complete`,
    'gina',
    'POST',
    { kidId: kid.id },
  )
  expect(claimed.status).toBe(200)
  snapshot = ((await claimed.json()) as { state: AppState }).state
  expect(snapshot.completions).toHaveLength(1)
  expect(snapshot.timers).toHaveLength(0)

  const approved = await call(
    `/api/app/completions/${snapshot.completions[0]!.id}/decide`,
    'gina',
    'POST',
    { approve: true },
  )
  expect(
    ((await approved.json()) as { state: AppState }).state.kids[0]!.balance,
  ).toBe(5)

  // A chore without minutes has no timer to start, and the field validates.
  const plain = ((await (
    await call('/api/app/chores', 'gina', 'POST', {
      title: 'Sweep the step',
      coins: 2,
      kidId: kid.id,
    })
  ).json()) as { state: AppState }).state.chores.find(
    (each) => each.title === 'Sweep the step',
  )!
  expect(plain.minutes).toBe(0)
  expect(
    (
      await call(`/api/app/chores/${plain.id}/timer`, 'gina', 'POST', {
        kidId: kid.id,
      })
    ).status,
  ).toBe(400)
  for (const minutes of [-1, 241, 1.5, 'fifteen']) {
    expect(
      (
        await call('/api/app/chores', 'gina', 'POST', {
          title: 'Bad timer',
          coins: 1,
          minutes,
        })
      ).status,
    ).toBe(400)
  }
})

test('rejects foreign origins, spoofed owners, malformed input and oversized bodies', async () => {
  expect(
    (
      await call(
        '/api/app/chores',
        'alice',
        'POST',
        { title: 'Bad', coins: 1 },
        'https://foreign.example',
      )
    ).status,
  ).toBe(403)
  expect(
    (
      await app.request(
        'https://app.example.test/api/app/kids',
        { method: 'POST', headers: { 'test-user': 'alice' } },
        env,
      )
    ).status,
  ).toBe(403)

  for (const body of [
    { title: '', coins: 5 },
    { title: 'Zero value', coins: 0 },
    { title: 'Too rich', coins: 501 },
    { title: 'Fractional', coins: 1.5 },
    { coins: 5 },
    { title: 'Owner', coins: 5, owner_sub: 'bob' },
    [],
    null,
  ]) {
    expect(
      (await call('/api/app/chores', 'alice', 'POST', body)).status,
    ).toBe(400)
  }
  for (const body of [
    { name: '' },
    { name: 'x'.repeat(41) },
    { name: 'Colour', color: 'neon' },
  ]) {
    expect((await call('/api/app/kids', 'alice', 'POST', body)).status).toBe(400)
  }
  for (const body of [
    { title: 'Free', cost: 0 },
    { title: 'Pricey', cost: 5001 },
  ]) {
    expect(
      (await call('/api/app/rewards', 'alice', 'POST', body)).status,
    ).toBe(400)
  }
  expect(
    (
      await call('/api/app/chores/absent/complete', 'alice', 'POST', {
        kidId: 'nobody',
      })
    ).status,
  ).toBe(404)
  const someChore = (await state('alice')).chores[0]!
  expect(
    (
      await call(`/api/app/chores/${someChore.id}/complete`, 'alice', 'POST', {
        kidId: 'nobody',
      })
    ).status,
  ).toBe(400)
  expect(
    (
      await call('/api/app/chores', 'alice', 'POST', {
        title: 'x'.repeat(20_000),
        coins: 1,
      })
    ).status,
  ).toBe(413)
  const malformed = await app.request(
    'https://app.example.test/api/app/kids',
    {
      method: 'POST',
      headers: {
        'test-user': 'alice',
        Origin: env.APP_ORIGIN ?? '',
        'Content-Type': 'application/json',
      },
      body: 'not JSON',
    },
    env,
  )
  expect(malformed.status).toBe(400)
})

test('missing database reports setup and local preview identity never activates on hosted origins', async () => {
  const noDb = await app.request(
    'https://app.example.test/api/app/state',
    { headers: { 'test-user': 'alice' } },
    { ...env, DB: undefined },
  )
  expect(noDb.status).toBe(503)
  expect(
    await currentUser(new Request('https://app.example.test/'), {} as Env),
  ).toBeNull()
  expect(
    await currentUser(new Request('http://localhost:5000/'), {
      APP_ORIGIN: 'https://app.example.test',
    } as Env),
  ).toBeNull()
  expect(
    await currentUser(new Request('http://localhost:5000/'), {} as Env),
  ).toMatchObject({ sub: 'local-preview' })
})
