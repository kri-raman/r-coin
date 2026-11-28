import { isSameOriginRequest } from '@freebuff/auth'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  ADMIN_SESSION_MS,
  accountByKid,
  accountByLogin,
  clearFailures,
  clearSessionCookie,
  createSession,
  deleteOtherSessions,
  deleteSession,
  deleteSessionsForAccount,
  ensureHousehold,
  hashSecret,
  hashToken,
  householdPin,
  kidLogins,
  kidPasswordProblem,
  lockedUntil,
  normalizeLogin,
  noteFailure,
  passwordProblem,
  pinProblem,
  resolve,
  sessionCookie,
  sessionTokenFrom,
  setSessionUnlocked,
  temporaryPassword,
  verifySecret,
  type AccountRow,
  type Resolved,
} from './accounts'
import {
  adminConfigured,
  adminLoginName,
  allowedOrigins,
  currentUser,
  isLocalPreview,
  secureCookies,
  type Authenticate,
  type Env,
} from './auth'
import {
  CHALLENGE_MS,
  PASSKEY_LIMIT,
  RP_NAME,
  challengeFromClientData,
  consumeChallenge,
  credentialTaken,
  deletePasskey,
  deletePasskeysForAccount,
  fromBase64Url,
  listPasskeys,
  passkeyByCredential,
  passkeyRows,
  relyingParty,
  saveChallenge,
  savePasskey,
  transportsOf,
  utf8,
} from './passkeys'
import {
  backupHousehold,
  balanceOf,
  bootstrap,
  ensureSchema,
  loadState,
  monthStart,
  nextDueAt,
  RECURRENCES,
  restoreHousehold,
  safeValue,
  tzOffsetMinutes,
} from './db'
import { allowedFor, canTouchKid, NOT_YOURS } from './policy'
import type { HouseholdSummary, Recurrence } from '../shared/types'

type AppContext = {
  Bindings: Env
  Variables: { user: Resolved; db: D1Database }
}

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
const MAX_GROWN_UPS = 4
/** A claim photo, already shrunk by the browser before it is sent. */
const MAX_PHOTO_BYTES = 700_000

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
/** A data URL the browser already resized; anything else is refused. */
function readPhoto(
  value: unknown,
): { bytes: Uint8Array; type: string } | null {
  if (typeof value !== 'string') return null
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
    value,
  )
  if (!match) return null
  try {
    const binary = atob(match[2]!)
    if (!binary.length || binary.length > MAX_PHOTO_BYTES) return null
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1)
      bytes[index] = binary.charCodeAt(index)
    return { bytes, type: match[1]! }
  } catch {
    return null
  }
}
function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function readLimit(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return 0
  const limit = readInt(value, 0, 31)
  return limit === null ? null : limit
}

/** Tests inject identities; production resolves a session or a sign-in. */
export function createApp(authenticate: Authenticate = currentUser) {
  const app = new Hono<AppContext>()

  const who = async (c: Context<AppContext>): Promise<Resolved | null> => {
    const identity = await authenticate(c.req.raw, c.env)
    return identity ? resolve(identity) : null
  }
  const sameOrigin = (c: Context<AppContext>): boolean =>
    allowedOrigins(c.req.raw, c.env).some((origin) =>
      isSameOriginRequest(c.req.raw, origin),
    )
  const secure = (c: Context<AppContext>) => secureCookies(c.req.raw, c.env)
  const tooMany = (c: Context<AppContext>, until: number) =>
    c.json(
      {
        error: `Too many tries. Try again in ${Math.max(
          1,
          Math.ceil((until - Date.now()) / 60_000),
        )} minutes.`,
      },
      429,
    )
  const notAllowed = { error: 'A grown-up has to do that.' }

  app.get('/api/health', (c) => c.json({ ok: true }))
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  // Only a photo claim may post more than a form's worth of text.
  const tooBig = (c: Context<AppContext>) =>
    c.json({ error: 'Request is too large.' }, 413)
  app.use(
    '/api/app/chores/:id/complete',
    bodyLimit({ maxSize: MAX_PHOTO_BYTES + 200_000, onError: tooBig }),
  )
  // A restore carries a whole board, so it gets its own, larger ceiling.
  app.use(
    '/api/app/restore',
    bodyLimit({ maxSize: 6_000_000, onError: tooBig }),
  )
  app.use('/api/*', async (c, next) => {
    if (/^\/api\/app\/chores\/[^/]+\/complete$/.test(c.req.path))
      return next()
    if (c.req.path === '/api/app/restore') return next()
    return bodyLimit({ maxSize: 16 * 1024, onError: tooBig })(c, next)
  })
  app.get('/api/session', async (c) =>
    c.json({
      user: await who(c),
      mode: isLocalPreview(c.req.raw, c.env)
        ? 'local'
        : c.env.FREEBUFF_CLIENT_ID && c.env.APP_ORIGIN
          ? 'freebuff'
          : 'accounts',
      database: Boolean(c.env.DB),
      adminConfigured: adminConfigured(c.env),
      photos: Boolean(c.env.FILES),
    }),
  )

  // --------------------------------------------------------------- sign in

  const loginProblem = { error: 'That login and password do not match.' }

  app.post('/api/auth/login', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await ensureSchema(db)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['login', 'password']))
      return bad(c, 'Send a login and a password.')
    const login = normalizeLogin(body.login)
    const password = typeof body.password === 'string' ? body.password : ''
    if (!login || !password) return bad(c, 'Send a login and a password.')
    if (password.length > 200) return bad(c, 'That password is too long.')

    const gate = `login:${login}`
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)

    // The app admin comes from the environment, never from a stored account.
    if (adminConfigured(c.env) && login === adminLoginName(c.env)) {
      const ok = await verifySecret(password, c.env.ADMIN_PASSWORD_HASH)
      if (!ok) {
        await noteFailure(db, gate)
        return c.json(loginProblem, 401)
      }
      await clearFailures(db, gate)
      const token = await createSession(db, {
        accountId: null,
        householdId: null,
        role: 'admin',
        ttlMs: ADMIN_SESSION_MS,
      })
      c.header('Set-Cookie', sessionCookie(token, secure(c), ADMIN_SESSION_MS))
      return c.json({
        user: resolve({
          sub: 'admin',
          name: 'App admin',
          role: 'admin',
          login,
          sessionId: await hashToken(token),
        }),
      })
    }

    const account = await accountByLogin(db, login)
    // The comparison runs even without an account, so misses cost the same.
    const ok = await verifySecret(password, account?.password_hash)
    if (!account || account.disabled || !ok) {
      await noteFailure(db, gate)
      return c.json(loginProblem, 401)
    }
    await clearFailures(db, gate)
    await db
      .prepare('UPDATE accounts SET last_login_at = ? WHERE id = ?')
      .bind(Date.now(), account.id)
      .run()
    const token = await createSession(db, {
      accountId: account.id,
      householdId: account.household_id,
      role: account.role,
      kidId: account.kid_id,
    })
    c.header('Set-Cookie', sessionCookie(token, secure(c)))
    return c.json({
      user: resolve({
        sub: account.household_id ?? account.id,
        name: account.name,
        role: account.role,
        kidId: account.kid_id,
        login: account.login,
        mustReset: Boolean(account.must_reset),
        accountId: account.id,
        sessionId: await hashToken(token),
      }),
    })
  })

  app.post('/api/auth/logout', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const token = sessionTokenFrom(c.req.raw)
    if (token && c.env.DB) await deleteSession(c.env.DB, token)
    c.header('Set-Cookie', clearSessionCookie(secure(c)))
    return c.json({ ok: true })
  })

  /** A first sign-in with a temporary password lands here before anything else. */
  app.post('/api/auth/password', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role === 'admin')
      return bad(c, 'The app admin password lives in the environment, not here.')
    if (!user.accountId) return bad(c, 'This account cannot set a password here.')
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['current', 'next']))
      return bad(c, 'Send the current and the new password.')
    const current = typeof body.current === 'string' ? body.current : ''
    const next = typeof body.next === 'string' ? body.next : ''
    const account = await db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(user.accountId)
      .first<AccountRow>()
    if (!account) return c.json({ error: 'Sign in required.' }, 401)
    const gate = `password:${account.id}`
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)
    if (!(await verifySecret(current, account.password_hash))) {
      await noteFailure(db, gate)
      return c.json({ error: 'The current password does not match.' }, 401)
    }
    const problem =
      account.role === 'kid'
        ? kidPasswordProblem(next)
        : passwordProblem(next, account.login)
    if (problem) return bad(c, problem)
    if (next === current)
      return bad(c, 'Choose a password you have not used here before.')
    await clearFailures(db, gate)
    await db
      .prepare('UPDATE accounts SET password_hash = ?, must_reset = 0 WHERE id = ?')
      .bind(await hashSecret(next), account.id)
      .run()
    // A new password signs every other device out.
    await deleteOtherSessions(db, account.id, user.sessionId)
    return c.json({ user: { ...user, mustReset: false } })
  })

  /** A kid on a shared tablet needs the grown-up PIN to reach parent view. */
  app.post('/api/auth/unlock', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role === 'parent' || user.role === 'admin')
      return c.json({ user })
    if (!user.sessionId) return c.json(notAllowed, 403)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['pin'])) return bad(c, 'Enter the grown-up PIN.')
    const pin = typeof body.pin === 'string' ? body.pin.trim() : ''
    if (!/^\d{4,8}$/.test(pin)) return bad(c, 'The PIN is 4 to 8 digits.')
    const hash = await householdPin(db, user.sub)
    if (!hash)
      return bad(
        c,
        'No grown-up PIN is set yet. Ask a parent to add one in Setup → Access.',
      )
    const gate = `pin:${user.sub}`
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)
    if (!(await verifySecret(pin, hash))) {
      await noteFailure(db, gate)
      return c.json({ error: 'That PIN is not right.' }, 401)
    }
    await clearFailures(db, gate)
    await setSessionUnlocked(db, user.sessionId, true)
    return c.json({ user: { ...user, role: 'parent', unlocked: true } })
  })

  /** Back to the kid who is signed in on this device. */
  app.post('/api/auth/lock', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const user = await who(c)
    if (!user?.sessionId) return c.json({ error: 'Sign in required.' }, 401)
    if (!user.kidId)
      return bad(c, 'This session has no kid board to return to.')
    if (!c.env.DB)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await setSessionUnlocked(c.env.DB, user.sessionId, false)
    return c.json({ user: { ...user, role: 'kid', unlocked: false } })
  })

  // -------------------------------------------------------------- passkeys

  const noDatabase = { error: 'This app is still being set up. Please try again later.' }
  const passkeyRefused = {
    error:
      'That passkey could not be used. Try again, or sign in with your password.',
  }
  /** Trusted origin and RP ID from configuration, or null when unconfigured. */
  const rp = (c: Context<AppContext>) => relyingParty(c.req.raw, c.env)
  const rpProblem = {
    error:
      'Passkeys need the app’s https address. Open that address on this device, or keep using your password.',
  }
  const ipGate = (c: Context<AppContext>) =>
    `passkey-ip:${c.req.header('cf-connecting-ip') ?? 'local'}`
  /** The credential a client claims, before any cryptography is checked. */
  const readCredential = (
    value: unknown,
  ): { id: string; clientDataJSON: string } | null => {
    if (!value || typeof value !== 'object') return null
    const candidate = value as {
      id?: unknown
      response?: { clientDataJSON?: unknown }
    }
    if (typeof candidate.id !== 'string' || !candidate.id) return null
    if (typeof candidate.response?.clientDataJSON !== 'string') return null
    return { id: candidate.id, clientDataJSON: candidate.response.clientDataJSON }
  }

  /** A signed-in parent's passkeys. */
  app.get('/api/auth/passkeys', async (c) => {
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'parent' || !user.accountId)
      return c.json(notAllowed, 403)
    return c.json({
      passkeys: await listPasskeys(db, user.accountId),
      relyingParty: rp(c),
    })
  })

  /**
   * Enrolling a passkey starts with the password: a passkey is a second way in
   * to the same account, so only someone who can already sign in may add one.
   */
  app.post('/api/auth/passkey/register/start', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'parent' || !user.accountId)
      return c.json(notAllowed, 403)
    const relying = rp(c)
    if (!relying) return c.json(rpProblem, 503)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['password']))
      return bad(c, 'Confirm your password to add a passkey.')
    const password = typeof body.password === 'string' ? body.password : ''
    if (!password) return bad(c, 'Confirm your password to add a passkey.')
    const gate = `passkey:${user.accountId}`
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)
    const account = await db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(user.accountId)
      .first<AccountRow>()
    if (!account || account.disabled)
      return c.json({ error: 'Sign in required.' }, 401)
    if (!(await verifySecret(password, account.password_hash))) {
      await noteFailure(db, gate)
      return c.json({ error: 'That password does not match.' }, 401)
    }
    await clearFailures(db, gate)
    await ensureSchema(db)
    const existing = await passkeyRows(db, account.id)
    if (existing.length >= PASSKEY_LIMIT)
      return bad(
        c,
        `An account can hold ${PASSKEY_LIMIT} passkeys. Remove one first.`,
      )
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: relying.rpID,
      userID: utf8(account.id),
      userName: account.login,
      userDisplayName: account.name,
      timeout: CHALLENGE_MS,
      attestationType: 'none',
      excludeCredentials: existing.map((row) => ({
        id: row.credential_id,
        transports: transportsOf(row.transports),
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
    })
    await saveChallenge(db, {
      challenge: options.challenge,
      accountId: account.id,
      kind: 'register',
    })
    return c.json({ options })
  })

  app.post('/api/auth/passkey/register/finish', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'parent' || !user.accountId)
      return c.json(notAllowed, 403)
    const relying = rp(c)
    if (!relying) return c.json(rpProblem, 503)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['response', 'label']))
      return bad(c, 'Send the passkey the device made.')
    const credential = readCredential(body.response)
    if (!credential) return bad(c, 'Send the passkey the device made.')
    const label = readText(body.label, 40) || 'Passkey'
    const challenge = challengeFromClientData(credential.clientDataJSON)
    // Spend the challenge before verifying, so a replay cannot be verified twice.
    if (
      !challenge ||
      !(await consumeChallenge(db, {
        challenge,
        accountId: user.accountId,
        kind: 'register',
      }))
    )
      return c.json(
        { error: 'That passkey attempt expired. Start again.' },
        400,
      )
    let verification
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: relying.origin,
        expectedRPID: relying.rpID,
        requireUserVerification: true,
      })
    } catch {
      return c.json(passkeyRefused, 400)
    }
    if (!verification.verified || !verification.registrationInfo)
      return c.json(passkeyRefused, 400)
    const { credential: stored, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo
    if (await credentialTaken(db, stored.id))
      return bad(c, 'That passkey is already registered here.')
    await savePasskey(db, {
      accountId: user.accountId,
      credential: stored,
      label,
      deviceType: credentialDeviceType,
      backedUp: Boolean(credentialBackedUp),
    })
    return c.json({ passkeys: await listPasskeys(db, user.accountId) })
  })

  /** Sign-in discovery needs no account: the authenticator names the credential. */
  app.post('/api/auth/passkey/login/start', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const relying = rp(c)
    if (!relying) return c.json(rpProblem, 503)
    const gate = ipGate(c)
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)
    await ensureSchema(db)
    const options = await generateAuthenticationOptions({
      rpID: relying.rpID,
      timeout: CHALLENGE_MS,
      userVerification: 'required',
    })
    await saveChallenge(db, {
      challenge: options.challenge,
      accountId: null,
      kind: 'login',
    })
    return c.json({ options })
  })

  app.post('/api/auth/passkey/login/finish', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const relying = rp(c)
    if (!relying) return c.json(rpProblem, 503)
    const gate = ipGate(c)
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['response']))
      return c.json(passkeyRefused, 400)
    const claimed = readCredential(body.response)
    if (!claimed) {
      await noteFailure(db, gate)
      return c.json(passkeyRefused, 400)
    }
    const row = await passkeyByCredential(db, claimed.id)
    const challenge = challengeFromClientData(claimed.clientDataJSON)
    // An unknown credential and a bad challenge look the same from outside.
    if (
      !row ||
      !challenge ||
      !(await consumeChallenge(db, {
        challenge,
        // Sign-in challenges are issued before the account is known; the
        // credential lookup above is what binds this request to an account.
        accountId: null,
        kind: 'login',
      }))
    ) {
      await noteFailure(db, gate)
      return c.json(passkeyRefused, 400)
    }
    const account = await db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(row.account_id)
      .first<AccountRow>()
    if (!account || account.disabled) {
      await noteFailure(db, gate)
      return c.json(passkeyRefused, 400)
    }
    const publicKey = fromBase64Url(row.public_key)
    if (!publicKey) return c.json(passkeyRefused, 400)
    let verification
    try {
      verification = await verifyAuthenticationResponse({
        response: body.response as AuthenticationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: relying.origin,
        expectedRPID: relying.rpID,
        requireUserVerification: true,
        credential: {
          id: row.credential_id,
          publicKey,
          counter: Number(row.counter) || 0,
          transports: transportsOf(row.transports),
        },
      })
    } catch {
      await noteFailure(db, gate)
      return c.json(passkeyRefused, 400)
    }
    if (!verification.verified) {
      await noteFailure(db, gate)
      return c.json(passkeyRefused, 400)
    }
    await clearFailures(db, gate)
    const now = Date.now()
    await db.batch([
      db
        .prepare(
          'UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?',
        )
        .bind(
          verification.authenticationInfo.newCounter,
          now,
          row.id,
        ),
      db
        .prepare('UPDATE accounts SET last_login_at = ? WHERE id = ?')
        .bind(now, account.id),
    ])
    const token = await createSession(db, {
      accountId: account.id,
      householdId: account.household_id,
      role: account.role,
      kidId: account.kid_id,
    })
    c.header('Set-Cookie', sessionCookie(token, secure(c)))
    return c.json({
      user: resolve({
        sub: account.household_id ?? account.id,
        name: account.name,
        role: account.role,
        kidId: account.kid_id,
        login: account.login,
        mustReset: Boolean(account.must_reset),
        accountId: account.id,
        sessionId: await hashToken(token),
      }),
    })
  })

  /** Removing a passkey needs the password, so a borrowed device cannot drop one. */
  app.delete('/api/auth/passkeys/:id', async (c) => {
    if (!sameOrigin(c)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'parent' || !user.accountId)
      return c.json(notAllowed, 403)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['password']))
      return bad(c, 'Confirm your password to remove a passkey.')
    const password = typeof body.password === 'string' ? body.password : ''
    const gate = `passkey:${user.accountId}`
    const until = await lockedUntil(db, gate)
    if (until > Date.now()) return tooMany(c, until)
    const account = await db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .bind(user.accountId)
      .first<AccountRow>()
    if (!account) return c.json({ error: 'Sign in required.' }, 401)
    if (!(await verifySecret(password, account.password_hash))) {
      await noteFailure(db, gate)
      return c.json({ error: 'That password does not match.' }, 401)
    }
    if (!(await deletePasskey(db, account.id, c.req.param('id'))))
      return c.json({ error: 'That passkey is already gone.' }, 404)
    await clearFailures(db, gate)
    return c.json({ passkeys: await listPasskeys(db, account.id) })
  })

  app.use('/api/app/*', async (c, next) => {
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.mustReset)
      return c.json({ error: 'Choose a new password before using the board.' }, 403)
    if (!['GET', 'HEAD'].includes(c.req.method) && !sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    if (user.role === 'admin')
      return c.json(
        { error: 'The app admin does not keep a board. Sign in as a parent.' },
        403,
      )
    const db = c.env.DB
    if (!db)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    // Who may call a route is declared once, in policy.ts. Anything else is
    // closed to everyone, so a new handler has to state its audience.
    const allowed = allowedFor(c.req.method, c.req.path)
    if (!allowed) return c.json({ error: 'Endpoint not found.' }, 404)
    if (allowed === 'parent' && user.role !== 'parent')
      return c.json(notAllowed, 403)
    await ensureSchema(db)
    // A brand new board is loaded with the starter chores and an everyday rate.
    await bootstrap(db, user.sub)
    c.set('user', user)
    c.set('db', db)
    await next()
  })

  // ------------------------------------------------------- parent access

  /** Kid logins and whether a grown-up PIN exists. Parents only. */
  app.get('/api/app/access', async (c) => {
    const user = c.get('user')
    const db = c.get('db')
    return c.json({
      logins: await kidLogins(db, user.sub),
      hasPin: Boolean(await householdPin(db, user.sub)),
    })
  })

  /** The PIN a kid needs to reach parent view on a shared device. */
  app.post('/api/app/pin', async (c) => {
    const user = c.get('user')
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['pin', 'current']))
      return bad(c, 'Send a PIN of 4 to 8 digits.')
    const pin = typeof body.pin === 'string' ? body.pin.trim() : ''
    const problem = pinProblem(pin)
    if (problem) return bad(c, problem)
    const db = c.get('db')
    const existing = await householdPin(db, user.sub)
    if (existing) {
      const current = typeof body.current === 'string' ? body.current.trim() : ''
      const gate = `pin:${user.sub}`
      const until = await lockedUntil(db, gate)
      if (until > Date.now()) return tooMany(c, until)
      if (!(await verifySecret(current, existing))) {
        await noteFailure(db, gate)
        return c.json({ error: 'The current PIN is not right.' }, 401)
      }
      await clearFailures(db, gate)
    }
    await ensureHousehold(db, user.sub, user.name)
    await db
      .prepare('UPDATE households SET pin_hash = ? WHERE id = ?')
      .bind(await hashSecret(pin), user.sub)
      .run()
    return c.json({ hasPin: true })
  })

  /** A parent sets the login and password a kid uses on their own device. */
  app.post('/api/app/kids/:id/login', async (c) => {
    const user = c.get('user')
    const db = c.get('db')
    const kid = await db
      .prepare('SELECT id, name FROM kids WHERE id = ? AND owner_sub = ?')
      .bind(c.req.param('id'), user.sub)
      .first<{ id: string; name: string }>()
    if (!kid) return c.json({ error: 'Kid not found.' }, 404)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['login', 'password']))
      return bad(c, 'Send a login and a password for the kid.')
    const login = normalizeLogin(body.login)
    if (!login)
      return bad(c, 'A login needs 3 to 40 letters, numbers, dots or dashes.')
    if (login === adminLoginName(c.env))
      return bad(c, 'That login belongs to the app admin.')
    const password = typeof body.password === 'string' ? body.password : ''
    const problem = kidPasswordProblem(password)
    if (problem) return bad(c, problem)
    const existing = await accountByKid(db, user.sub, kid.id)
    const clash = await accountByLogin(db, login)
    if (clash && clash.id !== existing?.id)
      return bad(c, 'That login is already used by someone else.')
    const hash = await hashSecret(password)
    if (existing) {
      await db
        .prepare(
          'UPDATE accounts SET login = ?, name = ?, password_hash = ?, must_reset = 0 WHERE id = ?',
        )
        .bind(login, kid.name, hash, existing.id)
        .run()
      // A new password signs the kid out wherever they were already signed in.
      await deleteSessionsForAccount(db, existing.id)
    } else {
      await ensureHousehold(db, user.sub, user.name)
      await db
        .prepare(
          `INSERT INTO accounts (id, household_id, role, login, name, password_hash, kid_id, must_reset, disabled, last_login_at, created_at)
          VALUES (?, ?, 'kid', ?, ?, ?, ?, 0, 0, NULL, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          user.sub,
          login,
          kid.name,
          hash,
          kid.id,
          Date.now(),
        )
        .run()
    }
    return c.json({ logins: await kidLogins(db, user.sub) })
  })

  app.delete('/api/app/kids/:id/login', async (c) => {
    const user = c.get('user')
    const db = c.get('db')
    const existing = await accountByKid(db, user.sub, c.req.param('id'))
    if (existing) {
      await deleteSessionsForAccount(db, existing.id)
      await db.prepare('DELETE FROM accounts WHERE id = ?').bind(existing.id).run()
    }
    return c.json({ logins: await kidLogins(db, user.sub) })
  })

  // -------------------------------------------------------------- admin

  const adminWho = async (
    c: Context<AppContext>,
  ): Promise<Resolved | Response> => {
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'admin')
      return c.json({ error: 'The app admin signs in here.' }, 403)
    if (c.req.method !== 'GET' && !sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    if (!c.env.DB)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await ensureSchema(c.env.DB)
    return user
  }

  type ParentRow = {
    id: string
    name: string
    login: string
    must_reset: number
    disabled: number
    last_login_at: number | null
    household_id: string | null
    household_name: string | null
    household_created: number | null
    kids: number
  }

  const households = async (db: D1Database): Promise<HouseholdSummary[]> => {
    const rows = await db
      .prepare(
        `SELECT a.id, a.name, a.login, a.must_reset, a.disabled, a.last_login_at,
          a.household_id, h.name AS household_name, h.created_at AS household_created,
          (SELECT COUNT(*) FROM kids k WHERE k.owner_sub = a.household_id) AS kids
        FROM accounts a LEFT JOIN households h ON h.id = a.household_id
        WHERE a.role = 'parent'
        ORDER BY a.created_at DESC`,
      )
      .all<ParentRow>()
    const byHousehold = new Map<string, HouseholdSummary>()
    for (const row of rows.results ?? []) {
      const id = row.household_id ?? row.id
      const found = byHousehold.get(id) ?? {
        id,
        name: row.household_name ?? 'Household',
        createdAt: Number(row.household_created) || 0,
        kids: Number(row.kids) || 0,
        parents: [],
      }
      found.parents.push({
        id: row.id,
        name: row.name,
        login: row.login,
        mustReset: Boolean(row.must_reset),
        disabled: Boolean(row.disabled),
        lastLoginAt: row.last_login_at ? Number(row.last_login_at) : null,
      })
      byHousehold.set(id, found)
    }
    return [...byHousehold.values()]
  }

  app.get('/api/admin/parents', async (c) => {
    const user = await adminWho(c)
    if (user instanceof Response) return user
    return c.json({ households: await households(c.env.DB as D1Database) })
  })

  /** Invite a parent: they get a one-time password and set their own on first sign-in. */
  app.post('/api/admin/parents', async (c) => {
    const user = await adminWho(c)
    if (user instanceof Response) return user
    const db = c.env.DB as D1Database
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['household', 'name', 'login', 'password']))
      return bad(c, 'Send a household name, a parent name and a login.')
    const householdName = readText(body.household, 60)
    if (!householdName)
      return bad(c, 'A household name needs 1 to 60 characters.')
    const name = readText(body.name, 40)
    if (!name) return bad(c, 'A parent name needs 1 to 40 characters.')
    const login = normalizeLogin(body.login)
    if (!login)
      return bad(c, 'A login needs 3 to 40 letters, numbers, dots or dashes.')
    if (login === adminLoginName(c.env))
      return bad(c, 'That login belongs to the app admin.')
    if (await accountByLogin(db, login))
      return bad(c, 'That login is already taken.')
    const supplied =
      typeof body.password === 'string' && body.password ? body.password : null
    const password = supplied ?? temporaryPassword()
    const problem = passwordProblem(password, login)
    if (problem) return bad(c, problem)
    const householdId = crypto.randomUUID()
    const now = Date.now()
    await db.batch([
      db
        .prepare(
          'INSERT INTO households (id, name, pin_hash, created_at) VALUES (?, ?, NULL, ?)',
        )
        .bind(householdId, householdName, now),
      db
        .prepare(
          `INSERT INTO accounts (id, household_id, role, login, name, password_hash, kid_id, must_reset, disabled, last_login_at, created_at)
          VALUES (?, ?, 'parent', ?, ?, ?, NULL, 1, 0, NULL, ?)`,
        )
        .bind(crypto.randomUUID(), householdId, login, name, await hashSecret(password), now),
    ])
    return c.json({
      households: await households(db),
      invite: { login, password, household: householdName },
    })
  })

  app.post('/api/admin/parents/:id/reset', async (c) => {
    const user = await adminWho(c)
    if (user instanceof Response) return user
    const db = c.env.DB as D1Database
    const account = await db
      .prepare("SELECT * FROM accounts WHERE id = ? AND role = 'parent'")
      .bind(c.req.param('id'))
      .first<AccountRow>()
    if (!account) return c.json({ error: 'Parent not found.' }, 404)
    const password = temporaryPassword()
    await db
      .prepare(
        'UPDATE accounts SET password_hash = ?, must_reset = 1, disabled = 0 WHERE id = ?',
      )
      .bind(await hashSecret(password), account.id)
      .run()
    await deleteSessionsForAccount(db, account.id)
    return c.json({
      households: await households(db),
      invite: { login: account.login, password, household: account.name },
    })
  })

  app.post('/api/admin/parents/:id/access', async (c) => {
    const user = await adminWho(c)
    if (user instanceof Response) return user
    const db = c.env.DB as D1Database
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['disabled']) || typeof body.disabled !== 'boolean')
      return bad(c, 'Say whether the parent is locked out.')
    const account = await db
      .prepare("SELECT * FROM accounts WHERE id = ? AND role = 'parent'")
      .bind(c.req.param('id'))
      .first<AccountRow>()
    if (!account) return c.json({ error: 'Parent not found.' }, 404)
    await db
      .prepare('UPDATE accounts SET disabled = ? WHERE id = ?')
      .bind(body.disabled ? 1 : 0, account.id)
      .run()
    if (body.disabled) {
      // Recovery policy: disabling an account is a lockout, so it drops sessions
      // and passkeys. A reset keeps passkeys and only revokes sessions, because
      // a forgotten password should not cost the parent their enrolled device.
      await deletePasskeysForAccount(db, account.id)
      await deleteSessionsForAccount(db, account.id)
    }
    return c.json({ households: await households(db) })
  })

  /** Every mutation answers with the whole family state. */
  const fresh = async (c: Context<AppContext>) =>
    c.json({
      state: await loadState(c.get('db'), c.get('user').sub, {
        photos: Boolean(c.env.FILES),
      }),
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
    if (!body || !onlyKeys(body, ['name', 'color', 'pausedUntil']))
      return bad(c, 'Only a name, colour and break can be changed.')
    const name = body.name === undefined ? undefined : readText(body.name, 40)
    if (name === null) return bad(c, 'A kid name needs 1 to 40 characters.')
    const color =
      body.color === undefined
        ? undefined
        : typeof body.color === 'string' && KID_COLORS.includes(body.color)
          ? body.color
          : null
    if (color === null) return bad(c, 'Pick one of the kid colours.')
    // A break is a timestamp the house clock reads; null ends it now.
    const pausedUntil =
      body.pausedUntil === undefined
        ? undefined
        : body.pausedUntil === null
          ? 0
          : typeof body.pausedUntil === 'number' &&
              Number.isFinite(body.pausedUntil) &&
              body.pausedUntil > 0 &&
              body.pausedUntil <= Date.now() + 90 * 86_400_000
            ? Math.floor(body.pausedUntil)
            : null
    if (pausedUntil === null)
      return bad(c, 'Pick a break that ends within 90 days.')
    if (name === undefined && color === undefined && pausedUntil === undefined)
      return bad(c, 'Nothing to change.')
    const updated = await c
      .get('db')
      .prepare(
        `UPDATE kids SET name = COALESCE(?, name), color = COALESCE(?, color),
          paused_until = COALESCE(?, paused_until)
        WHERE id = ? AND owner_sub = ? RETURNING id`,
      )
      .bind(
        name ?? null,
        color ?? null,
        pausedUntil ?? null,
        c.req.param('id'),
        c.get('user').sub,
      )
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
      // A deleted kid loses their login and every device still holding it.
      db
        .prepare(
          'DELETE FROM sessions WHERE account_id IN (SELECT id FROM accounts WHERE household_id = ? AND kid_id = ?)',
        )
        .bind(owner, id),
      db
        .prepare('DELETE FROM accounts WHERE household_id = ? AND kid_id = ?')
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
    if (!body || !onlyKeys(body, ['kidId', 'photo', 'clientId']))
      return bad(c, 'Say which kid did the chore.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say which kid did the chore.')
    // A signed-in kid can only ever claim their own chores.
    if (!canTouchKid(c.get('user'), kidId)) return c.json(NOT_YOURS, 403)
    const db = c.get('db')
    const owner = c.get('user').sub
    // A claim queued on a device that was offline may be sent twice: once when
    // the network returns and once by a retry. The browser's own id makes the
    // second arrival a no-op, so nothing is recorded or paid twice.
    const clientId =
      body.clientId === undefined || body.clientId === null
        ? null
        : readId(body.clientId)
    if (body.clientId !== undefined && body.clientId !== null && !clientId)
      return bad(c, 'That job could not be read. Try again.')
    const sameClaim = clientId
      ? await db
          .prepare(
            'SELECT id FROM completions WHERE owner_sub = ? AND client_id = ?',
          )
          .bind(owner, clientId)
          .first()
      : null
    if (sameClaim) return fresh(c)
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
    // A break rests the whole board for one kid, so nothing piles up while
    // the family is away.
    const kidRow = await db
      .prepare('SELECT paused_until FROM kids WHERE id = ? AND owner_sub = ?')
      .bind(kidId, owner)
      .first<{ paused_until: number }>()
    if (Number(kidRow?.paused_until ?? 0) > Date.now())
      return bad(c, 'The chores are on a break. A grown-up can start them again.')
    // Days and weeks follow the house clock, not a rolling 24 hours.
    const setting = await db
      .prepare(
        'SELECT timezone, week_start, shared_daily FROM settings WHERE owner_sub = ?',
      )
      .bind(owner)
      .first<{
        timezone: string | null
        week_start: number | null
        shared_daily: number | null
      }>()
    const offset = tzOffsetMinutes(setting?.timezone || 'UTC', Date.now())
    const weekStart = Number(setting?.week_start ?? 1)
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
      const nextAt = lastAt
        ? nextDueAt(lastAt, recurrence, {
            offsetMinutes: offset,
            weekStart,
          })
        : null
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
    // A shared job is first-come, so one kid could sweep the whole board. The
    // house can cap how many "anyone" jobs each kid takes in a day.
    const sharedDaily = Number(setting?.shared_daily ?? 0)
    if (!chore.kid_id && sharedDaily > 0) {
      const dayStart =
        Math.floor((Date.now() + offset * 60_000) / 86_400_000) * 86_400_000 -
        offset * 60_000
      const taken = await db
        .prepare(
          `SELECT COUNT(*) AS total FROM completions c
          JOIN chores ch ON ch.id = c.chore_id
          WHERE c.owner_sub = ? AND c.kid_id = ? AND ch.kid_id IS NULL
            AND c.created_at >= ?`,
        )
        .bind(owner, kidId, dayStart)
        .first<{ total: number }>()
      if (Number(taken?.total ?? 0) >= sharedDaily)
        return bad(
          c,
          `That is ${sharedDaily} shared job${sharedDaily === 1 ? '' : 's'} today. Someone else can take this one.`,
        )
    }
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
    const photo = readPhoto(body.photo)
    if (body.photo !== undefined && body.photo !== null && !photo)
      return bad(c, 'Send a photo under 700 KB as a JPEG, PNG or WebP.')
    const completionId = crypto.randomUUID()
    let photoKey: string | null = null
    if (photo) {
      if (!c.env.FILES)
        return bad(c, 'Photos are not set up on this board yet.')
      photoKey = `p/${owner}/${completionId}`
      await c.env.FILES.put(photoKey, photo.bytes, {
        httpMetadata: { contentType: photo.type },
      })
    }
    const statements = [
      db
        .prepare(
          `INSERT INTO completions (id, owner_sub, chore_id, kid_id, title, coins, status, photo_key, client_id, created_at, decided_at)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL)`,
        )
        .bind(
          completionId,
          owner,
          chore.id,
          kidId,
          chore.title,
          chore.coins,
          photoKey,
          clientId,
          Date.now(),
        ),
      db
        .prepare(
          'DELETE FROM timers WHERE owner_sub = ? AND chore_id = ? AND kid_id = ?',
        )
        .bind(owner, chore.id, kidId),
    ]
    try {
      await db.batch(statements)
    } catch (error) {
      // The same queued claim can arrive twice at once. The unique index lets
      // one insert win; the loser answers with the board that already changed.
      const raced = clientId
        ? await db
            .prepare(
              'SELECT id FROM completions WHERE owner_sub = ? AND client_id = ?',
            )
            .bind(owner, clientId)
            .first()
        : null
      if (!raced) throw error
    }
    return fresh(c)
  })

  /** Start (or restart) the timer a timed chore needs before it can be claimed. */
  app.post('/api/app/chores/:id/timer', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId']))
      return bad(c, 'Say which kid is doing the chore.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say which kid is doing the chore.')
    if (!canTouchKid(c.get('user'), kidId)) return c.json(NOT_YOURS, 403)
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
      // Only the request that actually flips the row may pay for it.
      db
        .prepare(
          `UPDATE completions SET status = ?, decided_at = ?
          WHERE id = ? AND owner_sub = ? AND status = 'pending'`,
        )
        .bind(body.approve ? 'approved' : 'rejected', now, row.id, owner),
    ]
    if (body.approve)
      statements.push(
        // The ledger id comes from the completion, so two grown-ups tapping
        // approve at once still pay once: the second insert is ignored.
        db
          .prepare(
            `INSERT OR IGNORE INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
            SELECT 'earn-' || id, owner_sub, kid_id, coins, 'earn', title, ?
            FROM completions
            WHERE id = ? AND owner_sub = ? AND status = 'approved'`,
          )
          .bind(now, row.id, owner),
      )
    await db.batch(statements)
    return fresh(c)
  })

  // -------------------------------------------------------------- rewards

  app.post('/api/app/rewards', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['title', 'emoji', 'cost', 'perMonth']))
      return bad(c, 'Send a reward name and its r-coin cost.')
    const title = readText(body.title, 60)
    if (!title) return bad(c, 'A reward name needs 1 to 60 characters.')
    const emoji = readNote(body.emoji, 8)
    if (emoji === null) return bad(c, 'Pick a short emoji for the reward.')
    const cost = readInt(body.cost, 1, MAX_COST)
    if (cost === null)
      return bad(c, `Set the reward cost between 1 and ${MAX_COST} r-coins.`)
    const perMonth = readLimit(body.perMonth)
    if (perMonth === null)
      return bad(c, 'A monthly limit is 0 (no limit) to 31 a month.')
    await c
      .get('db')
      .prepare(
        `INSERT INTO rewards (id, owner_sub, title, emoji, cost, per_month, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        c.get('user').sub,
        title,
        emoji,
        cost,
        perMonth ?? 0,
        Date.now(),
      )
      .run()
    return fresh(c)
  })

  app.patch('/api/app/rewards/:id', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['title', 'emoji', 'cost', 'perMonth']))
      return bad(c, 'Only the name, emoji, cost and limit can be changed.')
    const title = body.title === undefined ? undefined : readText(body.title, 60)
    if (title === null) return bad(c, 'A reward name needs 1 to 60 characters.')
    const emoji = body.emoji === undefined ? undefined : readNote(body.emoji, 8)
    if (emoji === null) return bad(c, 'Pick a short emoji for the reward.')
    const cost = body.cost === undefined ? undefined : readInt(body.cost, 1, MAX_COST)
    if (cost === null)
      return bad(c, `Set the reward cost between 1 and ${MAX_COST} r-coins.`)
    const perMonth = readLimit(body.perMonth)
    if (perMonth === null)
      return bad(c, 'A monthly limit is 0 (no limit) to 31 a month.')
    if (
      title === undefined &&
      emoji === undefined &&
      cost === undefined &&
      perMonth === undefined
    )
      return bad(c, 'Nothing to change.')
    const updated = await c
      .get('db')
      .prepare(
        `UPDATE rewards SET title = COALESCE(?, title), emoji = COALESCE(?, emoji),
          cost = COALESCE(?, cost), per_month = COALESCE(?, per_month)
        WHERE id = ? AND owner_sub = ? RETURNING id`,
      )
      .bind(
        title ?? null,
        emoji ?? null,
        cost ?? null,
        perMonth ?? null,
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
    if (!canTouchKid(c.get('user'), kidId)) return c.json(NOT_YOURS, 403)
    const db = c.get('db')
    const owner = c.get('user').sub
    const reward = await db
      .prepare(
        'SELECT id, title, emoji, cost, per_month FROM rewards WHERE id = ? AND owner_sub = ?',
      )
      .bind(c.req.param('id'), owner)
      .first<{
        id: string
        title: string
        emoji: string
        cost: number
        per_month: number
      }>()
    if (!reward) return c.json({ error: 'Reward not found.' }, 404)
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const balance = await balanceOf(db, owner, kidId)
    if (balance < reward.cost)
      return bad(
        c,
        `That reward costs ${reward.cost} r-coins but this kid has ${balance}.`,
      )
    // A monthly allowance stops "one more film night" from becoming five.
    if (reward.per_month > 0) {
      const setting = await db
        .prepare('SELECT timezone FROM settings WHERE owner_sub = ?')
        .bind(owner)
        .first<{ timezone: string | null }>()
      const offset = tzOffsetMinutes(setting?.timezone || 'UTC', Date.now())
      const used = await db
        .prepare(
          `SELECT COUNT(*) AS total FROM redemptions
          WHERE owner_sub = ? AND reward_id = ? AND kid_id = ?
            AND status IN ('pending', 'approved') AND created_at >= ?`,
        )
        .bind(owner, reward.id, kidId, monthStart(Date.now(), offset))
        .first<{ total: number }>()
      if ((used?.total ?? 0) >= reward.per_month)
        return bad(
          c,
          `That reward is limited to ${reward.per_month} a month, and this one is used up.`,
        )
    }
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
      // Only the request that actually flips the row may spend for it.
      db
        .prepare(
          `UPDATE redemptions SET status = ?, decided_at = ?
          WHERE id = ? AND owner_sub = ? AND status = 'pending'`,
        )
        .bind(body.approve ? 'approved' : 'rejected', now, row.id, owner),
    ]
    if (body.approve)
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
            SELECT 'spend-' || id, owner_sub, kid_id, -cost, 'spend', title, ?
            FROM redemptions
            WHERE id = ? AND owner_sub = ? AND status = 'approved'`,
          )
          .bind(now, row.id, owner),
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

  // ----------------------------------------------------------- house clock

  /** The calendar the board counts days and weeks in. */
  app.patch('/api/app/settings', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['timezone', 'weekStart', 'sharedDaily']))
      return bad(c, 'Send a timezone and the first day of the week.')
    const timezone =
      body.timezone === undefined ? undefined : readText(body.timezone, 60)
    if (timezone === null) return bad(c, 'Pick a timezone like Europe/London.')
    if (timezone !== undefined) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(
          new Date(),
        )
      } catch {
        return bad(c, 'Pick a timezone like Europe/London.')
      }
    }
    const weekStart =
      body.weekStart === undefined ? undefined : readInt(body.weekStart, 0, 6)
    if (weekStart === null)
      return bad(c, 'Pick the day of the week that starts the week.')
    const sharedDaily =
      body.sharedDaily === undefined
        ? undefined
        : readInt(body.sharedDaily, 0, 20)
    if (sharedDaily === null)
      return bad(c, 'A shared-job limit is a whole number from 0 to 20.')
    if (
      timezone === undefined &&
      weekStart === undefined &&
      sharedDaily === undefined
    )
      return bad(c, 'Nothing to change.')
    const db = c.get('db')
    const owner = c.get('user').sub
    await db
      .prepare('INSERT OR IGNORE INTO settings (owner_sub, seeded_at) VALUES (?, ?)')
      .bind(owner, Date.now())
      .run()
    await db
      .prepare(
        `UPDATE settings SET timezone = COALESCE(?, timezone),
          week_start = COALESCE(?, week_start),
          shared_daily = COALESCE(?, shared_daily) WHERE owner_sub = ?`,
      )
      .bind(timezone ?? null, weekStart ?? null, sharedDaily ?? null, owner)
      .run()
    return fresh(c)
  })

  /** A second grown-up on the same board, invited by a parent. */
  app.post('/api/app/parents', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['name', 'login']))
      return bad(c, 'Send a name and a login for the other grown-up.')
    const name = readText(body.name, 40)
    if (!name) return bad(c, 'A name needs 1 to 40 characters.')
    const login = normalizeLogin(body.login)
    if (!login)
      return bad(c, 'A login needs 3 to 40 letters, numbers, dots or dashes.')
    if (login === adminLoginName(c.env))
      return bad(c, 'That login belongs to the app admin.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const clash = await accountByLogin(db, login)
    if (clash) return bad(c, 'That login is already used by someone else.')
    const count = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM accounts WHERE household_id = ? AND role = 'parent'`,
      )
      .bind(owner)
      .first<{ total: number }>()
    if ((count?.total ?? 0) >= MAX_GROWN_UPS)
      return bad(c, `A board can have up to ${MAX_GROWN_UPS} grown-ups.`)
    await ensureHousehold(db, owner, c.get('user').name)
    const password = temporaryPassword()
    const id = crypto.randomUUID()
    await db
      .prepare(
        `INSERT INTO accounts (id, household_id, role, login, name, password_hash, kid_id, must_reset, disabled, last_login_at, created_at)
        VALUES (?, ?, 'parent', ?, ?, ?, NULL, 1, 0, NULL, ?)`,
      )
      .bind(id, owner, login, name, await hashSecret(password), Date.now())
      .run()
    return c.json({
      parent: { id, name, login },
      tempPassword: password,
      parents: await parentList(db, owner),
      invite: { login, password },
    })
  })

  /** The grown-ups of one board, and nothing from any other board. */
  const parentList = async (db: D1Database, householdId: string) =>
    (
      await db
        .prepare(
          `SELECT id, name, login, must_reset, disabled, last_login_at
          FROM accounts WHERE household_id = ? AND role = 'parent'
          ORDER BY created_at ASC`,
        )
        .bind(householdId)
        .all<{
          id: string
          name: string
          login: string
          must_reset: number
          disabled: number
          last_login_at: number | null
        }>()
    ).results?.map((row) => ({
      id: row.id,
      name: row.name,
      login: row.login,
      mustReset: Boolean(row.must_reset),
      disabled: Boolean(row.disabled),
      lastLoginAt: row.last_login_at === null ? null : Number(row.last_login_at),
    })) ?? []

  /** A grown-up of this household, or null: another board's id stays invisible. */
  const parentOf = async (
    db: D1Database,
    householdId: string,
    id: string,
  ): Promise<AccountRow | null> =>
    db
      .prepare(
        `SELECT * FROM accounts
        WHERE id = ? AND household_id = ? AND role = 'parent'`,
      )
      .bind(id, householdId)
      .first<AccountRow>()

  /** Every grown-up on this board, so one parent can manage the others. */
  app.get('/api/app/parents', async (c) => {
    const user = c.get('user')
    return c.json({
      parents: await parentList(c.get('db'), user.sub),
      me: user.accountId ?? null,
    })
  })

  /**
   * A fresh one-time password for the other grown-up. Their passkeys stay, so a
   * forgotten password does not cost them the device they signed in on.
   */
  app.post('/api/app/parents/:id/reset', async (c) => {
    const user = c.get('user')
    const db = c.get('db')
    const account = await parentOf(db, user.sub, c.req.param('id'))
    if (!account)
      return c.json({ error: 'That grown-up could not be found.' }, 404)
    if (account.id === user.accountId)
      return bad(c, 'That is you. Choose your own password under Access.')
    const password = temporaryPassword()
    await db
      .prepare(
        'UPDATE accounts SET password_hash = ?, must_reset = 1, disabled = 0 WHERE id = ?',
      )
      .bind(await hashSecret(password), account.id)
      .run()
    await deleteSessionsForAccount(db, account.id)
    return c.json({
      parents: await parentList(db, user.sub),
      invite: { login: account.login, password },
    })
  })

  /** Lock the other grown-up out, or let them back in. */
  app.post('/api/app/parents/:id/access', async (c) => {
    const user = c.get('user')
    const db = c.get('db')
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['disabled']) || typeof body.disabled !== 'boolean')
      return bad(c, 'Say whether the grown-up is locked out.')
    const account = await parentOf(db, user.sub, c.req.param('id'))
    if (!account)
      return c.json({ error: 'That grown-up could not be found.' }, 404)
    if (account.id === user.accountId)
      return bad(c, 'You cannot lock yourself out of the board.')
    await db
      .prepare('UPDATE accounts SET disabled = ? WHERE id = ?')
      .bind(body.disabled ? 1 : 0, account.id)
      .run()
    if (body.disabled) {
      // A lockout is meant to shut the door now, so sessions and passkeys go.
      await deletePasskeysForAccount(db, account.id)
      await deleteSessionsForAccount(db, account.id)
    }
    return c.json({ parents: await parentList(db, user.sub) })
  })

  /** Take the other grown-up off this board for good. */
  app.delete('/api/app/parents/:id', async (c) => {
    const user = c.get('user')
    const db = c.get('db')
    const account = await parentOf(db, user.sub, c.req.param('id'))
    if (!account)
      return c.json({ error: 'That grown-up could not be found.' }, 404)
    if (account.id === user.accountId)
      return bad(c, 'You cannot remove your own account.')
    await deletePasskeysForAccount(db, account.id)
    await deleteSessionsForAccount(db, account.id)
    await db.prepare('DELETE FROM accounts WHERE id = ?').bind(account.id).run()
    return c.json({ parents: await parentList(db, user.sub) })
  })

  // ----------------------------------------------------------------- goals

  /** One goal at a time: setting a new one replaces the last. */
  app.post('/api/app/goals', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId', 'title', 'target', 'rewardId']))
      return bad(c, 'Say who is saving, for what, and how much it costs.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say which kid is saving.')
    if (!canTouchKid(c.get('user'), kidId)) return c.json(NOT_YOURS, 403)
    const db = c.get('db')
    const owner = c.get('user').sub
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    let rewardId: string | null = null
    if (body.rewardId !== undefined && body.rewardId !== null) {
      rewardId = readId(body.rewardId)
      if (!rewardId) return bad(c, 'That reward could not be found.')
    }
    let title: string
    let target: number
    if (rewardId) {
      // A goal pinned to a reward takes that reward's own name and price, so the
      // goal on the kid's board can never disagree with the shelf.
      const reward = await db
        .prepare('SELECT title, cost FROM rewards WHERE id = ? AND owner_sub = ?')
        .bind(rewardId, owner)
        .first<{ title: string; cost: number }>()
      if (!reward) return c.json({ error: 'Reward not found.' }, 404)
      title = reward.title
      target = reward.cost
    } else {
      const named = readText(body.title, 60)
      if (!named) return bad(c, 'A goal name needs 1 to 60 characters.')
      const amount = readInt(body.target, 1, MAX_COST)
      if (amount === null)
        return bad(c, `Set the goal between 1 and ${MAX_COST} r-coins.`)
      title = named
      target = amount
    }
    await db.batch([
      db
        .prepare('DELETE FROM goals WHERE owner_sub = ? AND kid_id = ?')
        .bind(owner, kidId),
      db
        .prepare(
          `INSERT INTO goals (id, owner_sub, kid_id, reward_id, title, target, created_at, done_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .bind(
          crypto.randomUUID(),
          owner,
          kidId,
          rewardId,
          title,
          target,
          Date.now(),
        ),
    ])
    return fresh(c)
  })

  app.delete('/api/app/goals/:id', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const row = await db
      .prepare('SELECT kid_id FROM goals WHERE id = ? AND owner_sub = ?')
      .bind(c.req.param('id'), owner)
      .first<{ kid_id: string }>()
    if (!row) return c.json({ error: 'Goal not found.' }, 404)
    if (!canTouchKid(c.get('user'), row.kid_id)) return c.json(NOT_YOURS, 403)
    await db
      .prepare('DELETE FROM goals WHERE id = ? AND owner_sub = ?')
      .bind(c.req.param('id'), owner)
      .run()
    return fresh(c)
  })

  // --------------------------------------------------------------- the safe

  /** A rate between 0 and 10 percent a day, two decimals at most. */
  const readRate = (value: unknown): number | null => {
    const rate = typeof value === 'string' ? Number(value) : value
    if (typeof rate !== 'number' || !Number.isFinite(rate)) return null
    if (rate < 0 || rate > 10) return null
    return Math.round(rate * 100) / 100
  }

  /** Only new deposits take the new rate; coins already in keep their own. */
  app.patch('/api/app/safe/rate', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['rate'])) return bad(c, 'Send the daily rate.')
    const rate = readRate(body.rate)
    if (rate === null)
      return bad(c, 'Set the rate between 0 and 10 percent a day, two decimals at most.')
    const db = c.get('db')
    const owner = c.get('user').sub
    await db
      .prepare(
        `INSERT INTO settings (owner_sub, seeded_at, timezone, week_start, safe_rate)
        VALUES (?, ?, 'UTC', 1, ?)
        ON CONFLICT(owner_sub) DO UPDATE SET safe_rate = excluded.safe_rate`,
      )
      .bind(owner, Date.now(), rate)
      .run()
    return fresh(c)
  })

  /** Coins move out of the wallet and into the safe, at today's rate. */
  app.post('/api/app/safe/deposit', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId', 'amount']))
      return bad(c, 'Say how many r-coins to put in the safe.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say whose safe it is.')
    if (!canTouchKid(c.get('user'), kidId)) return c.json(NOT_YOURS, 403)
    const amount = readInt(body.amount, 1, MAX_COST)
    if (amount === null)
      return bad(c, `Put between 1 and ${MAX_COST} r-coins in the safe.`)
    const db = c.get('db')
    const owner = c.get('user').sub
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const balance = await balanceOf(db, owner, kidId)
    if (balance < amount)
      return bad(
        c,
        `There are only ${balance} r-coins in the wallet to put away.`,
      )
    const setting = await db
      .prepare('SELECT safe_rate FROM settings WHERE owner_sub = ?')
      .bind(owner)
      .first<{ safe_rate: number | null }>()
    const rate = Number(setting?.safe_rate ?? 1)
    const now = Date.now()
    await db.batch([
      db
        .prepare(
          `INSERT INTO safe_deposits (id, owner_sub, kid_id, amount, rate, created_at, released_at)
          VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        )
        .bind(crypto.randomUUID(), owner, kidId, amount, rate, now),
      db
        .prepare(
          `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
          VALUES (?, ?, ?, ?, 'spend', 'Into the safe', ?)`,
        )
        .bind(`safe-${crypto.randomUUID()}`, owner, kidId, -amount, now),
    ])
    return fresh(c)
  })

  /**
   * Opening the safe: vacation, a birthday, a big present. The coins come back
   * to the wallet with their growth, and the deposits are closed out.
   */
  app.post('/api/app/safe/release', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId', 'label']))
      return bad(c, 'Say whose safe to open.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say whose safe to open.')
    const label = readText(body.label, 40) || 'A present'
    const db = c.get('db')
    const owner = c.get('user').sub
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const deposits = await db
      .prepare(
        `SELECT amount, rate, created_at FROM safe_deposits
        WHERE owner_sub = ? AND kid_id = ? AND released_at IS NULL`,
      )
      .bind(owner, kidId)
      .all<{ amount: number; rate: number; created_at: number }>()
    const held = deposits.results ?? []
    if (!held.length) return bad(c, 'There is nothing in the safe to open.')
    const now = Date.now()
    const total = Math.floor(
      held.reduce(
        (sum, row) =>
          sum +
          safeValue(Number(row.amount), Number(row.rate), Number(row.created_at), now),
        0,
      ),
    )
    if (total < 1)
      return bad(c, 'The safe has not grown to a whole r-coin yet.')
    await db.batch([
      db
        .prepare(
          `UPDATE safe_deposits SET released_at = ?
          WHERE owner_sub = ? AND kid_id = ? AND released_at IS NULL`,
        )
        .bind(now, owner, kidId),
      db
        .prepare(
          `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
          VALUES (?, ?, ?, ?, 'earn', ?, ?)`,
        )
        .bind(
          `safe-out-${crypto.randomUUID()}`,
          owner,
          kidId,
          total,
          `Safe: ${label}`,
          now,
        ),
    ])
    return fresh(c)
  })

  // ------------------------------------------------------- money at the rate

  /** A kid asks for their r-coins in money, at the parent's current rate. */
  app.post('/api/app/cash-outs', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId']))
      return bad(c, 'Say whose r-coins to turn into money.')
    const kidId = readId(body.kidId)
    if (!kidId) return bad(c, 'Say whose r-coins to turn into money.')
    if (!canTouchKid(c.get('user'), kidId)) return c.json(NOT_YOURS, 403)
    const db = c.get('db')
    const owner = c.get('user').sub
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const rate = await db
      .prepare(
        `SELECT label, currency, multiplier FROM rates
        WHERE owner_sub = ? AND active = 1 ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(owner)
      .first<{ label: string; currency: string; multiplier: number }>()
    if (!rate)
      return bad(c, 'A grown-up has not set an exchange rate yet.')
    const balance = await balanceOf(db, owner, kidId)
    if (balance < 1)
      return bad(c, 'There are no r-coins to turn into money yet.')
    const waiting = await db
      .prepare(
        `SELECT id FROM cash_outs
        WHERE owner_sub = ? AND kid_id = ? AND status = 'pending'`,
      )
      .bind(owner, kidId)
      .first()
    if (waiting) return bad(c, 'That request is already waiting for a grown-up.')
    await db
      .prepare(
        `INSERT INTO cash_outs (id, owner_sub, kid_id, coins, amount, currency, rate, label, status, created_at, decided_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      )
      .bind(
        crypto.randomUUID(),
        owner,
        kidId,
        balance,
        Math.round(balance * Number(rate.multiplier) * 100) / 100,
        rate.currency,
        Number(rate.multiplier),
        rate.label,
        Date.now(),
      )
      .run()
    return fresh(c)
  })

  app.post('/api/app/cash-outs/:id/decide', async (c) => {
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['approve']) || typeof body.approve !== 'boolean')
      return bad(c, 'Give the money or say not yet.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const row = await db
      .prepare(
        `SELECT id, kid_id, coins, amount, currency FROM cash_outs
        WHERE id = ? AND owner_sub = ? AND status = 'pending'`,
      )
      .bind(c.req.param('id'), owner)
      .first<{ id: string; kid_id: string; coins: number; amount: number; currency: string }>()
    if (!row) return c.json({ error: 'That request is no longer waiting.' }, 404)
    if (body.approve) {
      const balance = await balanceOf(db, owner, row.kid_id)
      if (balance < row.coins)
        return bad(
          c,
          `Not enough r-coins any more — this kid has ${balance} of ${row.coins}.`,
        )
    }
    const now = Date.now()
    const statements = [
      db
        .prepare(
          `UPDATE cash_outs SET status = ?, decided_at = ?
          WHERE id = ? AND owner_sub = ? AND status = 'pending'`,
        )
        .bind(body.approve ? 'approved' : 'rejected', now, row.id, owner),
    ]
    if (body.approve)
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
            VALUES (?, ?, ?, ?, 'spend', ?, ?)`,
          )
          .bind(
            `cash-${row.id}`,
            owner,
            row.kid_id,
            -row.coins,
            `Money: ${row.currency}${row.amount.toFixed(2)}`,
            now,
          ),
      )
    await db.batch(statements)
    return fresh(c)
  })

  // ---------------------------------------------------------- undo a payout

  /** A mistaken approval is reversed by an entry, never by editing history. */
  app.post('/api/app/completions/:id/undo', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const row = await db
      .prepare(
        `SELECT id, kid_id, title, coins FROM completions
        WHERE id = ? AND owner_sub = ? AND status = 'approved'`,
      )
      .bind(id, owner)
      .first<{ id: string; kid_id: string; title: string; coins: number }>()
    if (!row)
      return c.json({ error: 'That payout is no longer there to undo.' }, 404)
    const now = Date.now()
    const changed = await db.batch([
      db
        .prepare(
          `UPDATE completions SET status = 'rejected', decided_at = ?
          WHERE id = ? AND owner_sub = ? AND status = 'approved'`,
        )
        .bind(now, id, owner),
      db
        .prepare(
          `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
          SELECT 'undo-' || id, owner_sub, kid_id, -coins, 'adjust', 'Undo: ' || title, ?
          FROM completions WHERE id = ? AND owner_sub = ? AND status = 'rejected'`,
        )
        .bind(now, id, owner),
    ])
    return changed[0]?.meta?.changes ? fresh(c) : c.json({ error: 'Nothing to undo.' }, 404)
  })

  app.post('/api/app/redemptions/:id/undo', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const id = c.req.param('id')
    const row = await db
      .prepare(
        `SELECT id, title, cost FROM redemptions
        WHERE id = ? AND owner_sub = ? AND status = 'approved'`,
      )
      .bind(id, owner)
      .first<{ id: string; title: string; cost: number }>()
    if (!row)
      return c.json({ error: 'That reward is no longer there to undo.' }, 404)
    const now = Date.now()
    const changed = await db.batch([
      db
        .prepare(
          `UPDATE redemptions SET status = 'rejected', decided_at = ?
          WHERE id = ? AND owner_sub = ? AND status = 'approved'`,
        )
        .bind(now, id, owner),
      db
        .prepare(
          `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
          SELECT 'undo-' || id, owner_sub, kid_id, cost, 'adjust', 'Undo: ' || title, ?
          FROM redemptions WHERE id = ? AND owner_sub = ? AND status = 'rejected'`,
        )
        .bind(now, id, owner),
    ])
    return changed[0]?.meta?.changes ? fresh(c) : c.json({ error: 'Nothing to undo.' }, 404)
  })

  // --------------------------------------------------------------- history

  type HistoryRow = {
    id: string
    kid_id: string
    amount: number
    kind: string
    reason: string
    created_at: number
  }
  const historyQuery = (c: Context<AppContext>) => {
    const filters = ['owner_sub = ?']
    const params: unknown[] = [c.get('user').sub]
    const kidId = readId(c.req.query('kid') ?? '')
    if (kidId) {
      filters.push('kid_id = ?')
      params.push(kidId)
    }
    const kind = c.req.query('kind') ?? ''
    if (kind === 'earn' || kind === 'spend' || kind === 'adjust') {
      filters.push('kind = ?')
      params.push(kind)
    }
    const from = Number(c.req.query('from') ?? '')
    if (Number.isFinite(from) && from > 0) {
      filters.push('created_at >= ?')
      params.push(from)
    }
    const to = Number(c.req.query('to') ?? '')
    if (Number.isFinite(to) && to > 0) {
      filters.push('created_at <= ?')
      params.push(to)
    }
    return { where: filters.join(' AND '), params }
  }
  const historyRows = async (c: Context<AppContext>) => {
    const { where, params } = historyQuery(c)
    const result = await c
      .get('db')
      .prepare(
        `SELECT id, kid_id, amount, kind, reason, created_at FROM ledger
        WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT 300`,
      )
      .bind(...params)
      .all<HistoryRow>()
    return ((result.results ?? []) as HistoryRow[]).map((row) => ({
      id: row.id,
      kidId: row.kid_id,
      amount: row.amount,
      kind:
        row.kind === 'spend'
          ? ('spend' as const)
          : row.kind === 'adjust'
            ? ('adjust' as const)
            : ('earn' as const),
      reason: row.reason,
      createdAt: row.created_at,
    }))
  }

  app.get('/api/app/history', async (c) => {
    return c.json({ entries: await historyRows(c) })
  })

  app.get('/api/app/history.csv', async (c) => {
    const entries = await historyRows(c)
    const kids = await c
      .get('db')
      .prepare('SELECT id, name FROM kids WHERE owner_sub = ?')
      .bind(c.get('user').sub)
      .all<{ id: string; name: string }>()
    const names = new Map(
      ((kids.results ?? []) as { id: string; name: string }[]).map(
        (row) => [row.id, row.name] as const,
      ),
    )
    const lines = [
      'date,kid,r-coins,kind,reason',
      ...entries.map((entry) =>
        [
          new Date(entry.createdAt).toISOString(),
          csvCell(names.get(entry.kidId) ?? 'unknown'),
          String(entry.amount),
          entry.kind,
          csvCell(entry.reason),
        ].join(','),
      ),
    ]
    return c.body(lines.join('\r\n'), 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="r-coin-history.csv"',
    })
  })

  // ---------------------------------------------------------------- photos

  /** Only this household may see a claim photo, and only for its own kid. */
  app.get('/api/app/photos/:id', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const row = await db
      .prepare(
        'SELECT kid_id, photo_key FROM completions WHERE id = ? AND owner_sub = ?',
      )
      .bind(c.req.param('id'), owner)
      .first<{ kid_id: string; photo_key: string | null }>()
    if (!row?.photo_key)
      return c.json({ error: 'No photo with that claim.' }, 404)
    if (!canTouchKid(c.get('user'), row.kid_id)) return c.json(NOT_YOURS, 403)
    if (!c.env.FILES)
      return c.json({ error: 'Photos are not set up on this board.' }, 503)
    const object = await c.env.FILES.get(row.photo_key)
    if (!object) return c.json({ error: 'That photo is gone.' }, 404)
    return new Response(object.body, {
      headers: {
        'Content-Type': object.httpMetadata?.contentType || 'image/jpeg',
        'Cache-Control': 'private, max-age=600',
      },
    })
  })

  // ------------------------------------------------------ grown-up extras

  /** A coin correction that is not a chore: "bonus", "put back a mistake". */
  app.post('/api/app/adjust', async (c) => {
    if (!sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['kidId', 'amount', 'reason']))
      return bad(c, 'Send a kid, an amount and a reason.')
    const kidId = readId(body.kidId)
    const amount = readInt(body.amount, -500, 500)
    const reason = readText(body.reason, 60)
    if (!kidId || amount === null || amount === 0 || !reason)
      return bad(c, 'A correction needs a kid, a whole amount and a reason.')
    const db = c.get('db')
    const owner = c.get('user').sub
    if (!(await ownsKid(db, owner, kidId)))
      return bad(c, 'That kid could not be found.')
    const wallet = await balanceOf(db, owner, kidId)
    if (wallet + amount < 0)
      return bad(c, 'That would take the wallet below zero.')
    await db
      .prepare(
        `INSERT INTO ledger (id, owner_sub, kid_id, amount, kind, reason, created_at)
        VALUES (?, ?, ?, ?, 'adjust', ?, ?)`,
      )
      .bind(crypto.randomUUID(), owner, kidId, amount, reason, Date.now())
      .run()
    return fresh(c)
  })

  /** Every row this board owns, as a JSON file the parent can keep. */
  app.get('/api/app/backup', async (c) => {
    const backup = await backupHousehold(c.get('db'), c.get('user').sub)
    return c.body(JSON.stringify(backup, null, 2), 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="r-coin-backup.json"',
    })
  })

  /** Put a backup back. The board is replaced; logins and passkeys are not. */
  app.post('/api/app/restore', async (c) => {
    if (!sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    const body = readBody(await c.req.json().catch(() => null))
    if (!body || !onlyKeys(body, ['backup', 'confirm']))
      return bad(c, 'Send a backup and confirm the restore.')
    if (body.confirm !== true)
      return bad(c, 'A restore replaces this board. Confirm it first.')
    const backup = readBody(body.backup)
    if (!backup || !readBody(backup.tables))
      return bad(c, 'That file is not an r-coin backup.')
    const db = c.get('db')
    const owner = c.get('user').sub
    const result = await restoreHousehold(db, owner, {
      settings: backup.settings,
      tables: backup.tables,
    })
    return c.json({
      state: await loadState(db, owner, { photos: Boolean(c.env.FILES) }),
      restored: result.restored,
    })
  })

  /** The read-only link on the fridge: create, look at, or switch off. */
  app.get('/api/app/share', async (c) => {
    const row = await c
      .get('db')
      .prepare('SELECT created_at FROM share_links WHERE owner_sub = ?')
      .bind(c.get('user').sub)
      .first<{ created_at: number }>()
    return c.json({
      active: Boolean(row),
      createdAt: row ? Number(row.created_at) : null,
    })
  })

  app.post('/api/app/share', async (c) => {
    if (!sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.get('db')
    const owner = c.get('user').sub
    const household = await db
      .prepare('SELECT name FROM households WHERE id = ?')
      .bind(owner)
      .first<{ name: string }>()
    // A long random token, stored only as a hash: the link is the only copy.
    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '')
    await db
      .prepare(
        `INSERT INTO share_links (owner_sub, token_hash, label, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(owner_sub) DO UPDATE SET token_hash = excluded.token_hash,
          label = excluded.label, created_at = excluded.created_at`,
      )
      .bind(owner, await hashToken(token), household?.name ?? 'Our board', Date.now())
      .run()
    return c.json({ url: `/view/${token}`, createdAt: Date.now() })
  })

  app.delete('/api/app/share', async (c) => {
    if (!sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    await c
      .get('db')
      .prepare('DELETE FROM share_links WHERE owner_sub = ?')
      .bind(c.get('user').sub)
      .run()
    return c.json({ ok: true })
  })

  /**
   * A fridge link. No session, no logins, no coin history: first names,
   * wallets, today's jobs and how many things wait for a grown-up.
   */
  app.get('/api/view/:token', async (c) => {
    const token = c.req.param('token')
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(token))
      return c.json({ error: 'That link is not valid.' }, 404)
    const db = c.env.DB
    if (!db)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await ensureSchema(db)
    const link = await db
      .prepare('SELECT owner_sub, label, created_at FROM share_links WHERE token_hash = ?')
      .bind(await hashToken(token))
      .first<{ owner_sub: string; label: string; created_at: number }>()
    if (!link) return c.json({ error: 'That link is not valid.' }, 404)
    const state = await loadState(db, link.owner_sub)
    return c.json({
      board: {
        label: link.label,
        sharedAt: Number(link.created_at),
        kids: state.kids.map((kid) => ({
          name: kid.name,
          balance: kid.balance,
          streak: kid.streak,
          paused: kid.pausedUntil > Date.now(),
        })),
        chores: state.chores.map((chore) => ({
          title: chore.title,
          coins: chore.coins,
          recurrence: chore.recurrence,
        })),
        waiting: state.completions.length + state.redemptions.length,
      },
    })
  })

  /** Every device signed in to this account, and a way to end one. */
  app.get('/api/auth/sessions', async (c) => {
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'parent' || !user.accountId)
      return c.json(notAllowed, 403)
    const rows = await db
      .prepare(
        `SELECT id, created_at, expires_at FROM sessions
        WHERE account_id = ? AND expires_at > ?
        ORDER BY created_at DESC LIMIT 25`,
      )
      .bind(user.accountId, Date.now())
      .all<{ id: string; created_at: number; expires_at: number }>()
    return c.json({
      sessions: (rows.results ?? []).map((row) => ({
        id: row.id,
        createdAt: Number(row.created_at),
        expiresAt: Number(row.expires_at),
        current: row.id === user.sessionId,
      })),
    })
  })

  app.delete('/api/auth/sessions/:id', async (c) => {
    if (!sameOrigin(c))
      return c.json({ error: 'Cross-origin request refused.' }, 403)
    const db = c.env.DB
    if (!db) return c.json(noDatabase, 503)
    const user = await who(c)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (user.role !== 'parent' || !user.accountId)
      return c.json(notAllowed, 403)
    await db
      .prepare('DELETE FROM sessions WHERE id = ? AND account_id = ?')
      .bind(c.req.param('id'), user.accountId)
      .run()
    return c.json({ ok: true })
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
