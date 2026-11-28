import bcrypt from 'bcryptjs'
import type { KidLogin, Role, SessionUser } from '../shared/types'

/** Inside a Worker's CPU budget, and still slow enough to be costly. */
export const BCRYPT_COST = 10
export const SESSION_COOKIE = 'rcoin_session'

const DAY = 86_400_000
export const SESSION_MS = 7 * DAY
export const ADMIN_SESSION_MS = 12 * 60 * 60_000
const MAX_FAILED = 5
const LOCK_MS = 15 * 60_000
/** A valid hash, so a missing one costs the same as a wrong one. */
const DUMMY_HASH =
  '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy'

export type AccountRow = {
  id: string
  household_id: string | null
  role: Role
  login: string
  name: string
  password_hash: string | null
  kid_id: string | null
  must_reset: number
  disabled: number
  last_login_at: number | null
  created_at: number
}

export type SessionRow = {
  id: string
  account_id: string | null
  household_id: string | null
  role: Role
  kid_id: string | null
  unlocked: number
  expires_at: number
}

/** Who is asking. Only `sub` is required so a test can name a household. */
export type Identity = {
  sub: string
  name?: string
  role?: Role
  kidId?: string | null
  login?: string | null
  mustReset?: boolean
  unlocked?: boolean
  accountId?: string | null
  sessionId?: string | null
}

export type Resolved = SessionUser & {
  accountId: string | null
  sessionId: string | null
}

export function resolve(identity: Identity): Resolved {
  return {
    sub: identity.sub,
    name: identity.name ?? 'Parent',
    role: identity.role ?? 'parent',
    kidId: identity.kidId ?? null,
    login: identity.login ?? null,
    mustReset: Boolean(identity.mustReset),
    unlocked: Boolean(identity.unlocked),
    accountId: identity.accountId ?? null,
    sessionId: identity.sessionId ?? null,
  }
}

// ---------------------------------------------------------------- secrets

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  )
}

export function randomSecret(bytes = 32): string {
  const data = new Uint8Array(bytes)
  crypto.getRandomValues(data)
  return hex(data)
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  )
  return hex(new Uint8Array(digest))
}

export function hashSecret(secret: string): Promise<string> {
  return bcrypt.hash(secret, BCRYPT_COST)
}

/** bcrypt comparison that never throws and keeps its cost when no hash exists. */
export async function verifySecret(
  secret: string,
  hash: string | null | undefined,
): Promise<boolean> {
  try {
    const ok = await bcrypt.compare(secret, hash ?? DUMMY_HASH)
    return Boolean(hash) && ok
  } catch {
    return false
  }
}

const COMMON_PASSWORDS = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  '1234567890',
  '12345678910',
  'qwertyuiop',
  'letmein123',
  'iloveyou12',
  'admin12345',
  'welcome123',
  'rcoin12345',
  'changeme123',
])

/** Parent passwords: length first, not composition puzzles. */
export function passwordProblem(password: string, login = ''): string | null {
  if (password.length < 10) return 'Use at least 10 characters.'
  if (new TextEncoder().encode(password).length > 72)
    return 'Keep the password under 72 characters.'
  const lower = password.toLowerCase()
  if (COMMON_PASSWORDS.has(lower)) return 'That password is too easy to guess.'
  if (new Set(lower).size < 4) return 'That password is too easy to guess.'
  if (login.length > 2 && lower.includes(login.toLowerCase()))
    return 'Leave the login out of the password.'
  return null
}

/** Kids type these on a tablet: short, letters or numbers, no symbols. */
export function kidPasswordProblem(password: string): string | null {
  if (!/^[A-Za-z0-9]{4,32}$/.test(password))
    return 'Use 4 to 32 letters or numbers, with no spaces.'
  if (/^(.)\1+$/.test(password))
    return 'That is too easy to guess. Try another one.'
  if (/^(1234|12345|123456|4321|0123|0000|1111|1212|2468|abcd|password)$/i.test(password))
    return 'That is too easy to guess. Try another one.'
  return null
}

export function pinProblem(pin: string): string | null {
  if (!/^\d{4,8}$/.test(pin)) return 'Use 4 to 8 digits.'
  if (/^(\d)\1+$/.test(pin)) return 'That is too easy to guess. Try another one.'
  if (
    /^(1234|12345|123456|1234567|12345678|4321|0123|0987|9876|1357|2468)$/.test(
      pin,
    )
  )
    return 'That is too easy to guess. Try another one.'
  return null
}

/** A one-time password an admin hands to a new parent. */
export function temporaryPassword(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  const data = new Uint8Array(14)
  crypto.getRandomValues(data)
  return Array.from(
    data,
    (byte) => alphabet[byte % alphabet.length] as string,
  ).join('')
}

/** Logins are compared lower case, so a phone keyboard never breaks them. */
export function normalizeLogin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const login = value.trim().toLowerCase()
  if (!/^[a-z0-9._@-]{3,40}$/.test(login)) return null
  return login
}

// ---------------------------------------------------------------- cookies

export function sessionTokenFrom(request: Request): string | null {
  const header = request.headers.get('Cookie')
  if (!header) return null
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    if (part.slice(0, index).trim() === SESSION_COOKIE)
      return part.slice(index + 1).trim() || null
  }
  return null
}

export function sessionCookie(
  token: string,
  secure: boolean,
  maxAgeMs = SESSION_MS,
): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
    maxAgeMs / 1000,
  )}${secure ? '; Secure' : ''}`
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
    secure ? '; Secure' : ''
  }`
}

// --------------------------------------------------------------- sessions

export async function createSession(
  db: D1Database,
  input: {
    accountId: string | null
    householdId: string | null
    role: Role
    kidId?: string | null
    unlocked?: boolean
    ttlMs?: number
  },
): Promise<string> {
  const token = randomSecret(32)
  const id = await hashToken(token)
  const now = Date.now()
  await db
    .prepare(
      `INSERT INTO sessions (id, account_id, household_id, role, kid_id, unlocked, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.accountId,
      input.householdId,
      input.role,
      input.kidId ?? null,
      input.unlocked ? 1 : 0,
      now,
      now + (input.ttlMs ?? SESSION_MS),
    )
    .run()
  return token
}

export async function readSession(
  db: D1Database,
  token: string,
): Promise<SessionRow | null> {
  const id = await hashToken(token)
  const row = await db
    .prepare(
      'SELECT id, account_id, household_id, role, kid_id, unlocked, expires_at FROM sessions WHERE id = ?',
    )
    .bind(id)
    .first<SessionRow>()
  if (!row) return null
  if (Number(row.expires_at) <= Date.now()) {
    await db.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run()
    return null
  }
  return row
}

export async function deleteSession(
  db: D1Database,
  token: string,
): Promise<void> {
  await db
    .prepare('DELETE FROM sessions WHERE id = ?')
    .bind(await hashToken(token))
    .run()
}

/** A changed password signs every other device out. */
export async function deleteOtherSessions(
  db: D1Database,
  accountId: string,
  keep: string | null,
): Promise<void> {
  const statement = keep
    ? db
        .prepare('DELETE FROM sessions WHERE account_id = ? AND id <> ?')
        .bind(accountId, keep)
    : db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(accountId)
  await statement.run()
}

export async function deleteSessionsForAccount(
  db: D1Database,
  accountId: string,
): Promise<void> {
  await db
    .prepare('DELETE FROM sessions WHERE account_id = ?')
    .bind(accountId)
    .run()
}

export async function setSessionUnlocked(
  db: D1Database,
  sessionId: string,
  unlocked: boolean,
): Promise<void> {
  await db
    .prepare('UPDATE sessions SET unlocked = ? WHERE id = ?')
    .bind(unlocked ? 1 : 0, sessionId)
    .run()
}

// ------------------------------------------------------------ throttling

export async function lockedUntil(
  db: D1Database,
  key: string,
): Promise<number> {
  const row = await db
    .prepare('SELECT locked_until FROM login_attempts WHERE key = ?')
    .bind(key)
    .first<{ locked_until: number }>()
  return Number(row?.locked_until) || 0
}

export async function noteFailure(
  db: D1Database,
  key: string,
): Promise<void> {
  const now = Date.now()
  const row = await db
    .prepare('SELECT failed, locked_until FROM login_attempts WHERE key = ?')
    .bind(key)
    .first<{ failed: number; locked_until: number }>()
  const failed = (Number(row?.failed) || 0) + 1
  const lock = failed >= MAX_FAILED
  await db
    .prepare(
      `INSERT INTO login_attempts (key, failed, locked_until, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET failed = excluded.failed, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
    )
    .bind(key, lock ? 0 : failed, lock ? now + LOCK_MS : 0, now)
    .run()
}

export async function clearFailures(
  db: D1Database,
  key: string,
): Promise<void> {
  await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run()
}

// --------------------------------------------------------------- accounts

export async function accountByLogin(
  db: D1Database,
  login: string,
): Promise<AccountRow | null> {
  return db
    .prepare('SELECT * FROM accounts WHERE login = ?')
    .bind(login)
    .first<AccountRow>()
}

export async function accountByKid(
  db: D1Database,
  householdId: string,
  kidId: string,
): Promise<AccountRow | null> {
  return db
    .prepare(
      "SELECT * FROM accounts WHERE household_id = ? AND kid_id = ? AND role = 'kid'",
    )
    .bind(householdId, kidId)
    .first<AccountRow>()
}

export async function kidLogins(
  db: D1Database,
  householdId: string,
): Promise<KidLogin[]> {
  const rows = await db
    .prepare(
      "SELECT kid_id, login FROM accounts WHERE household_id = ? AND role = 'kid'",
    )
    .bind(householdId)
    .all<{ kid_id: string | null; login: string }>()
  return (rows.results ?? [])
    .filter((row) => row.kid_id)
    .map((row) => ({ kidId: row.kid_id as string, login: row.login }))
}

export async function householdPin(
  db: D1Database,
  householdId: string,
): Promise<string | null> {
  const row = await db
    .prepare('SELECT pin_hash FROM households WHERE id = ?')
    .bind(householdId)
    .first<{ pin_hash: string | null }>()
  return row?.pin_hash ?? null
}

/** Boards that predate accounts still need a household row for their PIN. */
export async function ensureHousehold(
  db: D1Database,
  id: string,
  name: string,
): Promise<void> {
  await db
    .prepare(
      'INSERT OR IGNORE INTO households (id, name, pin_hash, created_at) VALUES (?, ?, NULL, ?)',
    )
    .bind(id, name, Date.now())
    .run()
}
