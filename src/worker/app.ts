import { isSameOriginRequest } from '@freebuff/auth'
import type { FreebuffUser } from '@freebuff/auth'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { appOrigin, currentUser, isLocalPreview, type Env } from './auth'
import {
  balanceOf,
  bootstrap,
  ensureSchema,
  loadState,
  nextDueAt,
  RECURRENCES,
} from './db'
import type { Recurrence } from '../shared/types'

type AppContext = {
  Bindings: Env
  Variables: { user: FreebuffUser; db: D1Database }
}
type Authenticate = (request: Request, env: Env) => Promise<FreebuffUser | null>

const KID_COLORS = [
  'coral',
  'teal',
  'indigo',
  'plum',
  'olive',
  'sky',
  'sun',
  'berry',
]
const MAX_KIDS = 12
const MAX_COINS = 500
const MAX_COST = 5000
const MAX_RATES = 20
const MAX_MINUTES = 240

type Body = Record<string, unknown>

function readBody(value: unknown): Body | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Body)
    : null
}
function readText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text && text.length <= max ? text : null
}
function readNote(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' && value.trim().length <= max
    ? value.trim()
    : null
}
function readId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value)
    ? value
    : null
}
function readInt(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : null
}
/** Missing schedule means "any time, no limit" — the historical behaviour. */
function readRecurrence(value: unknown): Recurrence | null {
  if (value === undefined || value === null) return 'anytime'
  return typeof value === 'string' && RECURRENCES.includes(value as Recurrence)
    ? (value as Recurrence)
    : null
}
/** A symbol, not a number: "$", "€", "kr". Digits belong in the amount. */
function readCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const symbol = value.trim()
  return /^[^\d\s]{1,3}$/.test(symbol) ? symbol : null
}
function readMultiplier(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const rounded = Math.round(value * 100) / 100
  return rounded >= 0.01 && rounded <= 20 && Math.abs(rounded - value) < 1e-6
    ? rounded
    : null
}
/** "in 5 days" — used when a scheduled chore is not due yet. */
function whenPhrase(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.ceil(minutes / 60)
  if (hours < 24) return `in ${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.ceil(hours / 24)
  return `in ${days} day${days === 1 ? '' : 's'}`
}
/** A missing/null kid id means "any kid can do this chore". */
function readOptionalKidId(body: Body, key: string): string | null | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  if (value === null) return null
  return readId(value) ?? undefined
}
function onlyKeys(body: Body, keys: string[]): boolean {
  return Object.keys(body).every((key) => keys.includes(key))
}

/** Tests inject identities; production always uses the Freebuff SDK. */
export function createApp(authenticate: Authenticate = currentUser) {
  const app = new Hono<AppContext>()
  app.get('/api/health', (c) => c.json({ ok: true }))
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: (c) => c.json({ error: 'Request is too large.' }, 413),
    }),
  )
  app.get('/api/session', async (c) =>
    c.json({
      user: await authenticate(c.req.raw, c.env),
      mode: isLocalPreview(c.req.raw, c.env)
        ? 'local'
        : c.env.FREEBUFF_CLIENT_ID && c.env.APP_ORIGIN
          ? 'freebuff'
          : 'setup',
      database: Boolean(c.env.DB),
    }),
  )

  app.use('/api/app/*', async (c, next) => {
    const user = await authenticate(c.req.raw, c.env)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (!['GET', 'HEAD'].includes(c.req.method)) {
      const origin = appOrigin(c.req.raw, c.env)
      if (!origin || !isSameOriginRequest(c.req.raw, origin))
        return c.json({ error: 'Cross-origin request refused.' }, 403)
    }
    if (!c.env.DB)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await ensureSchema(c.env.DB)
    // A brand new board is loaded with the starter chores and an everyday rate.
    await bootstrap(c.env.DB, user.sub)
    c.set('user', user)
    c.set('db', c.env.DB)
    await next()
  })

  /** Every mutation answers with the whole family state. */
  const fresh = async (c: Context<AppContext>) =>
    c.json({
      state: await loadState(c.get('db'), c.get('user').sub),
    })

  const ownsKid = async (
    db: D1Database,
    owner: string,
    kidId: string,
  ): Promise<boolean> =>
    Boolean(
      await db
        .prepare('SELECT id FROM kids WHERE id = ? AND owner_sub = ?')
        .bind(kidId, owner)
        .first(),
    )

  const bad = (c: Context<AppContext>, message: string) =>
    c.json({ error: message }, 400)

  app.get('/api/app/state', (c) => fresh(c))

  // ---------------------------------------------------------------- kids

  app.post('/api/app/kids', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['name', 'color']))
      return bad(c, 'Send a name and colour for the kid.')
    const name = readText(body.name, 40)
    if (!name) return bad(c, 'A kid name needs 1 to 40 characters.')
    const color =
      body.color === undefined || body.color === null
        ? KID_COLORS[0]
        : typeof body.color === 'string' && KID_COLORS.includes(body.color)
          ? body.color
          : null
    if (!color) return bad(c, 'Pick one of the kid colours.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const count = await db
      .prepare('SELECT COUNT(*) AS total FROM kids WHERE owner_sub = ?')
      .bind(owner)
      .first<{ total: number }>()
    if ((count?.total ?? 0) >= MAX_KIDS)
      return bad(c, `You can track up to ${MAX_KIDS} kids.`)
    await db
      .prepare(
        'INSERT INTO kids (id, owner_sub, name, color, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(crypto.randomUUID(), owner, name, color, Date.now())
      .run()
    return fresh(c)
  })

  app.patch('/api/app/kids/:id', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['name', 'color']))
      return bad(c, 'Only a name and colour can be changed.')
    const name = body.name === undefined ? undefined : readText(body.name, 40)
    if (name === null) return bad(c, 'A kid name needs 1 to 40 characters.')
    const color =
      body.color === undefined
        ? undefined
        : typeof body.color === 'string' && KID_COLORS.includes(body.color)
          ? body.color
          : null
    if (color === null) return bad(c, 'Pick one of the kid colours.')
    if (name === undefined && color === undefined)
      return bad(c, 'Nothing to change.')
    const updated = await c
      .get('db')
      .prepare(
        `UPDATE kids SET name = COALESCE(?, name), color = COALESCE(?, color)
        WHERE id = ? AND owner_sub = ? RETURNING id`,
      )
      .bind(name ?? null, color ?? null, c.req.param('id'), c.get('user').sub)
      .first()
    return updated ? fresh(c) : c.json({ error: 'Kid not found.' }, 404)
  })

  app.delete('/api/app/kids/:id', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const found = await ownsKid(db, owner, id)
    if (!found) return c.json({ error: 'Kid not found.' }, 404)
    await db.batch([
      db
        .prepare('DELETE FROM completions WHERE owner_sub = ? AND kid_id = ?')
        .bind(owner, id),
      db
        .prepare('DELETE FROM redemptions WHERE owner_sub = ? AND kid_id = ?')
        .bind(owner, id),
      db.prepare('DELETE FROM ledger WHERE owner_sub = ? AND kid_id = ?').bind(
        owner,
        id,
      ),
      db
        .prepare('DELETE FROM timers WHERE owner_sub = ? AND kid_id = ?')
        .bind(owner, id),
      db
        .prepare('UPDATE chores SET kid_id = NULL WHERE owner_sub = ? AND kid_id = ?')
        .bind(owner, id),
      db.prepare('DELETE FROM kids WHERE owner_sub = ? AND id = ?').bind(owner, id),
    ])
    return fresh(c)
  })

  // --------------------------------------------------------------- chores

  app.post('/api/app/chores', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (
      !body ||
      !onlyKeys(body, ['title', 'note', 'coins', 'kidId', 'recurrence', 'minutes'])
    )
      return bad(c, 'Send a title, r-coin value and who does it.')
    const title = readText(body.title, 60)
    if (!title) return bad(c, 'A chore name needs 1 to 60 characters.')
    const note = readNote(body.note, 160)
    if (note === null) return bad(c, 'Keep the chore note under 160 characters.')
    const coins = readInt(body.coins, 1, MAX_COINS)
    if (coins === null)
      return bad(c, `Set the chore value between 1 and ${MAX_COINS} r-coins.`)
    const recurrence = readRecurrence(body.recurrence)
    if (!recurrence) return bad(c, 'Pick one of the repeat schedules.')
    const minutes =
      body.minutes === undefined || body.minutes === null
        ? 0
        : readInt(body.minutes, 0, MAX_MINUTES)
    if (minutes === null)
      return bad(c, `A chore timer can be 1 to ${MAX_MINUTES} minutes, or 0 for none.`)
    const kidId = readOptionalKidId(body, 'kidId')
    if (kidId === undefined) return bad(c, 'That kid could not be found.')
    const db = c.get('db')
    const owner = c.get('user').sub
    if (kidId && !(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    await db
      .prepare(
        `INSERT INTO chores (id, owner_sub, kid_id, title, note, coins, active, recurrence, minutes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        owner,
        kidId ?? null,
        title,
        note,
        coins,
        recurrence,
        minutes,
        Date.now(),
      )
      .run()
    return fresh(c)
  })

  app.patch('/api/app/chores/:id', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (
      !body ||
      !onlyKeys(body, ['title', 'note', 'coins', 'kidId', 'recurrence', 'minutes'])
    )
      return bad(
        c,
        'Only the name, note, value, kid, repeat and timer can be changed.',
      )
    const title = body.title === undefined ? undefined : readText(body.title, 60)
    if (title === null) return bad(c, 'A chore name needs 1 to 60 characters.')
    const note = body.note === undefined ? undefined : readNote(body.note, 160)
    if (note === null) return bad(c, 'Keep the chore note under 160 characters.')
    const coins =
      body.coins === undefined ? undefined : readInt(body.coins, 1, MAX_COINS)
    if (coins === null)
      return bad(c, `Set the chore value between 1 and ${MAX_COINS} r-coins.`)
    const recurrence =
      body.recurrence === undefined
        ? undefined
        : readRecurrence(body.recurrence)
    if (recurrence === null) return bad(c, 'Pick one of the repeat schedules.')
    const minutes =
      body.minutes === undefined ? undefined : readInt(body.minutes, 0, MAX_MINUTES)
    if (minutes === null)
      return bad(c, `A chore timer can be 1 to ${MAX_MINUTES} minutes, or 0 for none.`)
    const kidId = readOptionalKidId(body, 'kidId')
    if (kidId === undefined && body.kidId !== undefined)
      return bad(c, 'That kid could not be found.')
    if (
      title === undefined &&
      note === undefined &&
      coins === undefined &&
      recurrence === undefined &&
      minutes === undefined &&
      body.kidId === undefined
    )
      return bad(c, 'Nothing to change.')
    const db = c.get('db')
    const owner = c.get('user').sub
    if (body.kidId !== undefined && kidId && !(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const updated = await db
      .prepare(
        `UPDATE chores SET title = COALESCE(?, title), note = COALESCE(?, note),
          coins = COALESCE(?, coins), recurrence = COALESCE(?, recurrence),
          minutes = COALESCE(?, minutes), kid_id = ?
        WHERE id = ? AND owner_sub = ? RETURNING id`,
      )
      .bind(
        title ?? null,
        note ?? null,
        coins ?? null,
        recurrence ?? null,
        minutes ?? null,
        body.kidId === undefined ? await currentKidId(db, owner, c.req.param('id')) : kidId,
        c.req.param('id'),
        owner,
      )
      .first()
    return updated ? fresh(c) : c.json({ error: 'Chore not found.' }, 404)
  })

  app.delete('/api/app/chores/:id', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const removed = await db
      .prepare('DELETE FROM chores WHERE id = ? AND owner_sub = ? RETURNING id')
      .bind(id, owner)
      .first()
    if (!removed) return c.json({ error: 'Chore not found.' }, 404)
    await db.batch([
      db
        .prepare(
          `DELETE FROM completions WHERE owner_sub = ? AND chore_id = ? AND status = 'pending'`,
        )
        .bind(owner, id),
      db
        .prepare('DELETE FROM timers WHERE owner_sub = ? AND chore_id = ?')
        .bind(owner, id),
    ])
    return fresh(c)
  })

  /** A kid (or a parent) says the job is done. Coins are only paid on approval. */
  app.post('/api/app/chores/:id/complete', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId']))
      return bad(c, 'Say which kid did the chore.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say which kid did the chore.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const chore = await db
      .prepare(
        'SELECT id, kid_id, title, coins, recurrence, minutes FROM chores WHERE id = ? AND owner_sub = ? AND active = 1',
      )
      .bind(c.req.param('id'), owner)
      .first<{
        id: string
        kid_id: string | null
        title: string
        coins: number
        recurrence: string
        minutes: number
      }>()
    if (!chore) return c.json({ error: 'Chore not found.' }, 404)
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    if (chore.kid_id && chore.kid_id !== kidId)
      return bad(c, 'That chore belongs to someone else.')
    // A scheduled chore pays once per period, agreed when it was set up.
    const recurrence = chore.recurrence as Recurrence
    if (recurrence !== 'anytime') {
      const paid = await db
        .prepare(
          `SELECT MAX(decided_at) AS last_at FROM completions
          WHERE owner_sub = ? AND chore_id = ? AND kid_id = ? AND status = 'approved'`,
        )
        .bind(owner, chore.id, kidId)
        .first<{ last_at: number | null }>()
      const lastAt = paid?.last_at ? Number(paid.last_at) : null
      if (lastAt && recurrence === 'once')
        return bad(c, 'That chore is already finished.')
      const nextAt = lastAt ? nextDueAt(lastAt, recurrence) : null
      if (nextAt && nextAt > Date.now())
        return bad(c, `That chore is done again ${whenPhrase(nextAt - Date.now())}.`)
    }
    const waiting = await db
      .prepare(
        `SELECT id FROM completions
        WHERE owner_sub = ? AND chore_id = ? AND kid_id = ? AND status = 'pending'`,
      )
      .bind(owner, chore.id, kidId)
      .first()
    if (waiting)
      return bad(c, 'That chore is already waiting for a parent to approve it.')
    // A timed chore must be timed: the kid starts the timer, and only a timer
    // that has actually run its minutes unlocks the claim.
    if (chore.minutes > 0) {
      const timer = await db
        .prepare(
          'SELECT started_at FROM timers WHERE owner_sub = ? AND chore_id = ? AND kid_id = ?',
        )
        .bind(owner, chore.id, kidId)
        .first<{ started_at: number }>()
      if (!timer)
        return bad(c, 'Start the timer before marking this chore done.')
      const left = chore.minutes * 60_000 - (Date.now() - Number(timer.started_at))
      if (left > 0)
        return bad(
          c,
          left > 60_000
            ? `The timer still has ${Math.ceil(left / 60_000)} minutes to go.`
            : 'The timer still has less than a minute to go.',
        )
    }
    const statements = [
      db
        .prepare(
          `INSERT INTO completions (id, owner_sub, chore_id, kid_id, title, coins, status, created_at, decided_at)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
        )
        .bind(
          crypto.randomUUID(),
          owner,
          chore.id,
          kidId,
          chore.title,
          chore.coins,
          Date.now(),
        ),
      db
        .prepare(
          'DELETE FROM timers WHERE owner_sub = ? AND chore_id = ? AND kid_id = ?',
        )
        .bind(owner, chore.id, kidId),
    ]
    await db.batch(statements)
    return fresh(c)
  })

  /** Start (or restart) the timer a timed chore needs before it can be claimed. */
  app.post('/api/app/chores/:id/timer', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId']))
      return bad(c, 'Say which kid is doing the chore.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say which kid is doing the chore.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const chore = await db
      .prepare(
        'SELECT id, kid_id, minutes FROM chores WHERE id = ? AND owner_sub = ? AND active = 1',
      )
      .bind(c.req.param('id'), owner)
      .first<{ id: string; kid_id: string | null; minutes: number }>()
    if (!chore) return c.json({ error: 'Chore not found.' }, 404)
    if (!chore.minutes) return bad(c, 'That chore has no timer to run.')
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    if (chore.kid_id && chore.kid_id !== kidId)
      return bad(c, 'That chore belongs to someone else.')
    const waiting = await db
      .prepare(
        `SELECT id FROM completions
        WHERE owner_sub = ? AND chore_id = ? AND kid_id = ? AND status = 'pending'`,
      )
      .bind(owner, chore.id, kidId)
      .first()
    if (waiting)
      return bad(c, 'That chore is already waiting for a parent to approve it.')
    await db
      .prepare(
        `INSERT INTO timers (owner_sub, chore_id, kid_id, started_at, minutes)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(owner_sub, chore_id, kid_id)
        DO UPDATE SET started_at = excluded.started_at, minutes = excluded.minutes`,
      )
      .bind(owner, chore.id, kidId, Date.now(), chore.minutes)
      .run()
    return fresh(c)
  })

  app.post('/api/app/completions/:id/decide', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['approve']) || typeof body.approve !== 'boolean')
      return bad(c, 'Approve or decline the chore.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const row = await db
      .prepare(
        `SELECT id, kid_id, title, coins FROM completions
        WHERE id = ? AND owner_sub = ? AND status = 'pending'`,
      )
      .bind(c.req.param('id'), owner)
      .first<{ id: string; kid_id: string; title: string; coins: number }>()
    if (!row)
      return c.json(
        { error: 'That chore is no longer waiting for approval.' },
        404,
      )
    const now = Date.now()
    const statements = [
      db
        .prepare(
          `UPDATE completions SET status = ?, decided_at = ? WHERE id = ? AND owner_sub = ?`,
        )
        .bind(body.approve ? 'approved' : 'rejected', now, row.id, owner),
    ]
    if (body.approve)
      statements.push(
        db
          .prepare(
            `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
            VALUES (?, ?, ?, ?, 'earn', ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            owner,
            row.kid_id,
            row.coins,
            row.title,
            now,
          ),
      )
    await db.batch(statements)
    return fresh(c)
  })

  // -------------------------------------------------------------- rewards

  app.post('/api/app/rewards', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['title', 'emoji', 'cost']))
      return bad(c, 'Send a reward name and its r-coin cost.')
    const title = readText(body.title, 60)
    if (!title) return bad(c, 'A reward name needs 1 to 60 characters.')
    const emoji = readNote(body.emoji, 8)
    if (emoji === null) return bad(c, 'Pick a short emoji for the reward.')
    const cost = readInt(body.cost, 1, MAX_COST)
    if (cost === null)
      return bad(c, `Set the reward cost between 1 and ${MAX_COST} r-coins.`)
    await c
      .get('db')
      .prepare(
        `INSERT INTO rewards (id, owner_sub, title, emoji, cost, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        c.get('user').sub,
        title,
        emoji,
        cost,
        Date.now(),
      )
      .run()
    return fresh(c)
  })

  app.patch('/api/app/rewards/:id', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['title', 'emoji', 'cost']))
      return bad(c, 'Only the name, emoji and cost can be changed.')
    const title = body.title === undefined ? undefined : readText(body.title, 60)
    if (title === null) return bad(c, 'A reward name needs 1 to 60 characters.')
    const emoji = body.emoji === undefined ? undefined : readNote(body.emoji, 8)
    if (emoji === null) return bad(c, 'Pick a short emoji for the reward.')
    const cost = body.cost === undefined ? undefined : readInt(body.cost, 1, MAX_COST)
    if (cost === null)
      return bad(c, `Set the reward cost between 1 and ${MAX_COST} r-coins.`)
    if (title === undefined && emoji === undefined && cost === undefined)
      return bad(c, 'Nothing to change.')
    const updated = await c
      .get('db')
      .prepare(
        `UPDATE rewards SET title = COALESCE(?, title), emoji = COALESCE(?, emoji),
          cost = COALESCE(?, cost)
        WHERE id = ? AND owner_sub = ? RETURNING id`,
      )
      .bind(
        title ?? null,
        emoji ?? null,
        cost ?? null,
        c.req.param('id'),
        c.get('user').sub,
      )
      .first()
    return updated ? fresh(c) : c.json({ error: 'Reward not found.' }, 404)
  })

  app.delete('/api/app/rewards/:id', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const removed = await db
      .prepare('DELETE FROM rewards WHERE id = ? AND owner_sub = ? RETURNING id')
      .bind(id, owner)
      .first()
    if (!removed) return c.json({ error: 'Reward not found.' }, 404)
    await db
      .prepare(
        `DELETE FROM redemptions WHERE owner_sub = ? AND reward_id = ? AND status = 'pending'`,
      )
      .bind(owner, id)
      .run()
    return fresh(c)
  })

  /** A kid asks for a reward; the parent hands it over from the approvals list. */
  app.post('/api/app/rewards/:id/redeem', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId']))
      return bad(c, 'Say which kid wants the reward.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say which kid wants the reward.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const reward = await db
      .prepare(
        'SELECT id, title, emoji, cost FROM rewards WHERE id = ? AND owner_sub = ?',
      )
      .bind(c.req.param('id'), owner)
      .first<{ id: string; title: string; emoji: string; cost: number }>()
    if (!reward) return c.json({ error: 'Reward not found.' }, 404)
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const balance = await balanceOf(db, owner, kidId)
    if (balance < reward.cost)
      return bad(
        c,
        `That reward costs ${reward.cost} r-coins but this kid has ${balance}.`,
      )
    const waiting = await db
      .prepare(
        `SELECT id FROM redemptions
        WHERE owner_sub = ? AND reward_id = ? AND kid_id = ? AND status = 'pending'`,
      )
      .bind(owner, reward.id, kidId)
      .first()
    if (waiting) return bad(c, 'That reward is already waiting for a parent.')
    await db
      .prepare(
        `INSERT INTO redemptions (id, owner_sub, reward_id, kid_id, title, emoji, cost, status, created_at, decided_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      )
      .bind(
        crypto.randomUUID(),
        owner,
        reward.id,
        kidId,
        reward.title,
        reward.emoji,
        reward.cost,
        Date.now(),
      )
      .run()
    return fresh(c)
  })

  app.post('/api/app/redemptions/:id/decide', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['approve']) || typeof body.approve !== 'boolean')
      return bad(c, 'Approve or decline the reward.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const row = await db
      .prepare(
        `SELECT id, kid_id, title, cost FROM redemptions
        WHERE id = ? AND owner_sub = ? AND status = 'pending'`,
      )
      .bind(c.req.param('id'), owner)
      .first<{ id: string; kid_id: string; title: string; cost: number }>()
    if (!row)
      return c.json({ error: 'That reward is no longer waiting.' }, 404)
    if (body.approve) {
      const balance = await balanceOf(db, owner, row.kid_id)
      if (balance < row.cost)
        return bad(
          c,
          `Not enough r-coins any more — this kid has ${balance} of ${row.cost}.`,
        )
    }
    const now = Date.now()
    const statements = [
      db
        .prepare(
          `UPDATE redemptions SET status = ?, decided_at = ? WHERE id = ? AND owner_sub = ?`,
        )
        .bind(body.approve ? 'approved' : 'rejected', now, row.id, owner),
    ]
    if (body.approve)
      statements.push(
        db
          .prepare(
            `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
            VALUES (?, ?, ?, ?, 'spend', ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            owner,
            row.kid_id,
            -row.cost,
            row.title,
            now,
          ),
      )
    await db.batch(statements)
    return fresh(c)
  })

  // ---------------------------------------------------------------- rates

  app.post('/api/app/rates', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['label', 'currency', 'multiplier']))
      return bad(c, 'Send a name, a currency and a rate per r-coin.')
    const label = readText(body.label, 40)
    if (!label) return bad(c, 'Give the rate a name, like Vacation.')
    const currency =
      body.currency === undefined || body.currency === null
        ? '$'
        : readCurrency(body.currency)
    if (currency === null)
      return bad(c, 'Use a currency symbol like $ or € (up to 3 characters, no numbers).')
    const multiplier = readMultiplier(body.multiplier)
    if (multiplier === null)
      return bad(
        c,
        'Set the rate between 0.01 and 20 per r-coin, with up to two decimals.',
      )
    const db = c.get('db')
    const owner = c.get('user').sub
    const count = await db
      .prepare('SELECT COUNT(*) AS total FROM rates WHERE owner_sub = ?')
      .bind(owner)
      .first<{ total: number }>()
    if ((count?.total ?? 0) >= MAX_RATES)
      return bad(c, `You can keep up to ${MAX_RATES} rates.`)
    // A new rate is the one you want next, so it becomes the active rate.
    await db.batch([
      db.prepare('UPDATE rates SET active = 0 WHERE owner_sub = ?').bind(owner),
      db
        .prepare(
          `INSERT INTO rates (id, owner_sub, label, currency, multiplier, active, created_at)
          VALUES (?, ?, ?, ?, ?, 1, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          owner,
          label,
          currency,
          multiplier,
          Date.now(),
        ),
    ])
    return fresh(c)
  })

  app.patch('/api/app/rates/:id', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['label', 'currency', 'multiplier']))
      return bad(c, 'Only the name, symbol and rate can be changed.')
    const label = body.label === undefined ? undefined : readText(body.label, 40)
    if (label === null) return bad(c, 'Give the rate a name of up to 40 characters.')
    const currency =
      body.currency === undefined ? undefined : readCurrency(body.currency)
    if (currency === null)
      return bad(c, 'Use a currency symbol like $ or € (up to 3 characters, no numbers).')
    const multiplier =
      body.multiplier === undefined ? undefined : readMultiplier(body.multiplier)
    if (multiplier === null)
      return bad(
        c,
        'Set the rate between 0.01 and 20 per r-coin, with up to two decimals.',
      )
    if (label === undefined && currency === undefined && multiplier === undefined)
      return bad(c, 'Nothing to change.')
    const updated = await c
      .get('db')
      .prepare(
        `UPDATE rates SET label = COALESCE(?, label),
          currency = COALESCE(?, currency), multiplier = COALESCE(?, multiplier)
        WHERE id = ? AND owner_sub = ? RETURNING id`,
      )
      .bind(
        label ?? null,
        currency ?? null,
        multiplier ?? null,
        c.req.param('id'),
        c.get('user').sub,
      )
      .first()
    return updated ? fresh(c) : c.json({ error: 'Rate not found.' }, 404)
  })

  /** One active rate at a time: holidays or gifts switch with one tap. */
  app.post('/api/app/rates/:id/activate', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const found = await db
      .prepare('SELECT id FROM rates WHERE id = ? AND owner_sub = ?')
      .bind(id, owner)
      .first()
    if (!found) return c.json({ error: 'Rate not found.' }, 404)
    await db
      .prepare(
        'UPDATE rates SET active = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE owner_sub = ?',
      )
      .bind(id, owner)
      .run()
    return fresh(c)
  })

  app.delete('/api/app/rates/:id', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const found = await db
      .prepare('SELECT id FROM rates WHERE id = ? AND owner_sub = ?')
      .bind(id, owner)
      .first()
    if (!found) return c.json({ error: 'Rate not found.' }, 404)
    await db.batch([
      db.prepare('DELETE FROM rates WHERE id = ? AND owner_sub = ?').bind(id, owner),
      // Never leave the wallets without a rate when another one is on file.
      db
        .prepare(
          `UPDATE rates SET active = 1 WHERE id = (
            SELECT id FROM rates WHERE owner_sub = ?
            ORDER BY created_at DESC, id DESC LIMIT 1
          ) AND NOT EXISTS (
            SELECT 1 FROM rates WHERE owner_sub = ? AND active = 1
          )`,
        )
        .bind(owner, owner),
    ])
    return fresh(c)
  })

  app.notFound((c) =>
    c.req.path === '/api' || c.req.path.startsWith('/api/')
      ? c.json({ error: 'Endpoint not found.' }, 404)
      : c.env.ASSETS.fetch(c.req.raw),
  )
  app.onError((_error, c) =>
    c.json({ error: 'Something went wrong. Please try again.' }, 500),
  )
  return app
}

async function currentKidId(
  db: D1Database,
  owner: string,
  choreId: string,
): Promise<string | null> {
  const row = await db
    .prepare('SELECT kid_id FROM chores WHERE id = ? AND owner_sub = ?')
    .bind(choreId, owner)
    .first<{ kid_id: string | null }>()
  return row?.kid_id ?? null
}
