import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { PasskeySummary } from '../shared/types'
import { isLoopback } from './auth'
import type { Env } from './auth'

/**
 * Passkeys are bound to one origin and one relying-party ID. When APP_ORIGIN is
 * set it wins, so a canonical address pins the RP ID even if the app is also
 * reached on another hostname. Otherwise the request's own origin is used, but
 * only when it is trusted: a loopback dev server, or any https origin, because a
 * plain `wrangler deploy` has no APP_ORIGIN at all and the passkey is bound to
 * whatever address the browser is looking at. A plain http address that is not
 * loopback cannot use WebAuthn, so it is refused here rather than half-working.
 */
export type RelyingParty = { origin: string; rpID: string }

export function relyingParty(request: Request, env: Env): RelyingParty | null {
  const configured = env.APP_ORIGIN
  const served = new URL(request.url)
  const local = isLoopback(request) ? served.origin : null
  const raw = configured || local || (served.protocol === 'https:' ? served.origin : null)
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const secure = url.protocol === 'https:' || local !== null
  if (!secure) return null
  return { origin: url.origin, rpID: url.hostname }
}

export const RP_NAME = 'r-coin'
export const CHALLENGE_MS = 5 * 60_000
export const PASSKEY_LIMIT = 10

export type ChallengeKind = 'register' | 'login'

type ChallengeRow = { challenge: string }

/**
 * Save a challenge with its purpose. Old rows are swept on every write, so the
 * table only ever holds live (or barely spent) nonces.
 */
export async function saveChallenge(
  db: D1Database,
  input: { challenge: string; accountId: string | null; kind: ChallengeKind },
): Promise<void> {
  const now = Date.now()
  await db
    .prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?')
    .bind(now)
    .run()
  await db
    .prepare(
      `INSERT INTO webauthn_challenges (challenge, account_id, kind, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(input.challenge, input.accountId, input.kind, now + CHALLENGE_MS, now)
    .run()
}

/**
 * Spend a challenge: it must exist, belong to this purpose and account, be
 * unexpired and unused. The UPDATE is the check, so two requests racing to use
 * one challenge cannot both win.
 */
export async function consumeChallenge(
  db: D1Database,
  input: { challenge: string; accountId: string | null; kind: ChallengeKind },
): Promise<boolean> {
  const now = Date.now()
  const scope =
    input.accountId === null
      ? 'account_id IS NULL'
      : 'account_id = ?'
  const where = `challenge = ? AND kind = ? AND used_at IS NULL AND expires_at > ? AND ${scope}`
  const statement = db
    .prepare(`UPDATE webauthn_challenges SET used_at = ? WHERE ${where} RETURNING challenge`)
    .bind(
      now,
      input.challenge,
      input.kind,
      now,
      ...(input.accountId === null ? [] : [input.accountId]),
    )
  const row = await statement.first<ChallengeRow>()
  return Boolean(row)
}

export type PasskeyRow = {
  id: string
  account_id: string
  credential_id: string
  public_key: string
  counter: number
  transports: string
  label: string
  device_type: string | null
  backed_up: number
  created_at: number
  last_used_at: number | null
}

export const mapPasskey = (row: PasskeyRow): PasskeySummary => ({
  id: row.id,
  label: row.label,
  createdAt: Number(row.created_at) || 0,
  lastUsedAt: row.last_used_at ? Number(row.last_used_at) : null,
  backedUp: Boolean(row.backed_up),
})

export async function listPasskeys(
  db: D1Database,
  accountId: string,
): Promise<PasskeySummary[]> {
  const rows = await db
    .prepare(
      `SELECT id, account_id, credential_id, public_key, counter, transports, label,
        device_type, backed_up, created_at, last_used_at
      FROM passkeys WHERE account_id = ? ORDER BY created_at ASC`,
    )
    .bind(accountId)
    .all<PasskeyRow>()
  return (rows.results ?? []).map(mapPasskey)
}

export async function passkeyRows(
  db: D1Database,
  accountId: string,
): Promise<PasskeyRow[]> {
  const rows = await db
    .prepare('SELECT * FROM passkeys WHERE account_id = ? ORDER BY created_at ASC')
    .bind(accountId)
    .all<PasskeyRow>()
  return rows.results ?? []
}

export async function passkeyByCredential(
  db: D1Database,
  credentialId: string,
): Promise<PasskeyRow | null> {
  return db
    .prepare('SELECT * FROM passkeys WHERE credential_id = ?')
    .bind(credentialId)
    .first<PasskeyRow>()
}

export function transportsOf(text: string): AuthenticatorTransport[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean) as AuthenticatorTransport[]
}

export async function savePasskey(
  db: D1Database,
  input: {
    accountId: string
    credential: {
      id: string
      publicKey: Uint8Array
      counter: number
      transports?: readonly string[]
    }
    label: string
    deviceType: string | null
    backedUp: boolean
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO passkeys (id, account_id, credential_id, public_key, counter,
        transports, label, device_type, backed_up, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    )
    .bind(
      crypto.randomUUID(),
      input.accountId,
      input.credential.id,
      toBase64Url(input.credential.publicKey),
      input.credential.counter,
      (input.credential.transports ?? []).join(','),
      input.label,
      input.deviceType,
      input.backedUp ? 1 : 0,
      Date.now(),
    )
    .run()
}

/** True when this account already registered the credential the client sent. */
export async function credentialTaken(
  db: D1Database,
  credentialId: string,
): Promise<boolean> {
  return Boolean(await passkeyByCredential(db, credentialId))
}

export async function deletePasskey(
  db: D1Database,
  accountId: string,
  id: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM passkeys WHERE id = ? AND account_id = ?')
    .bind(id, accountId)
    .first()
  if (!row) return false
  await db.prepare('DELETE FROM passkeys WHERE id = ?').bind(id).run()
  return true
}

export async function deletePasskeysForAccount(
  db: D1Database,
  accountId: string,
): Promise<void> {
  await db.prepare('DELETE FROM passkeys WHERE account_id = ?').bind(accountId).run()
}

// ------------------------------------------------------------------ encoding

export function toBase64Url(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
    const out = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index += 1)
      out[index] = binary.charCodeAt(index)
    return out
  } catch {
    return null
  }
}

/** A UTF-8 buffer the WebAuthn types accept as a BufferSource. */
export function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text))
}

/**
 * The challenge a browser signed, read from its clientDataJSON. Verification
 * still checks the JSON itself; this only selects which stored nonce to spend.
 */
export function challengeFromClientData(clientDataJSON: string): string | null {
  const raw = fromBase64Url(clientDataJSON)
  if (!raw) return null
  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as {
      challenge?: unknown
      type?: unknown
    }
    return typeof parsed.challenge === 'string' ? parsed.challenge : null
  } catch {
    return null
  }
}

export type RegistrationResponse = RegistrationResponseJSON
export type AuthenticationResponse = AuthenticationResponseJSON
