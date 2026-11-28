import { createFreebuffAuth } from '@freebuff/auth'
import type { FreebuffAuth, FreebuffUser } from '@freebuff/auth'
import {
  deleteSession,
  readSession,
  resolve,
  sessionTokenFrom,
} from './accounts'
import type { Identity, Resolved } from './accounts'

export type Env = {
  ASSETS: Fetcher
  DB?: D1Database
  /** Optional: photo proof sent with a chore claim lives here. */
  FILES?: R2Bucket
  FREEBUFF_CLIENT_ID?: string
  FREEBUFF_ISSUER?: string
  APP_ORIGIN?: string
  /** The app admin signs in with these, never with a stored account. */
  ADMIN_LOGIN?: string
  ADMIN_PASSWORD_HASH?: string
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** A dev server on this machine, where the request origin is trustworthy. */
export function isLoopback(request: Request): boolean {
  return LOOPBACK.has(new URL(request.url).hostname)
}

export function isLocalPreview(request: Request, env: Env): boolean {
  return (
    !env.FREEBUFF_CLIENT_ID &&
    !env.APP_ORIGIN &&
    // Once accounts are configured, even a loopback server asks for a login.
    !env.ADMIN_PASSWORD_HASH &&
    isLoopback(request)
  )
}

export function adminLoginName(env: Env): string {
  return (env.ADMIN_LOGIN || 'admin').trim().toLowerCase()
}

export function adminConfigured(env: Env): boolean {
  return Boolean(env.ADMIN_PASSWORD_HASH)
}

let cached: { key: string; auth: FreebuffAuth } | undefined

export function getAuth(env: Env): FreebuffAuth | null {
  if (!env.FREEBUFF_CLIENT_ID || !env.APP_ORIGIN) return null
  // The canonical origin comes from Sites, never from a request Host header.
  const origin = new URL(env.APP_ORIGIN)
  const key = JSON.stringify([
    env.FREEBUFF_CLIENT_ID,
    env.FREEBUFF_ISSUER,
    env.APP_ORIGIN,
  ])
  if (cached?.key !== key) {
    cached = {
      key,
      auth: createFreebuffAuth({
        clientId: env.FREEBUFF_CLIENT_ID,
        issuer: env.FREEBUFF_ISSUER || undefined,
        baseUrl: env.APP_ORIGIN,
        allowInsecureLocalhost:
          origin.protocol === 'http:' && LOOPBACK.has(origin.hostname),
      }),
    }
  }
  return cached.auth
}

type AccountNameRow = {
  id: string
  name: string
  login: string
  must_reset: number
  disabled: number
  kid_id: string | null
}

/**
 * Identity, most specific first: a local account session, then the Freebuff
 * sign-in (whose household is its subject), then a loopback-only preview.
 */
export async function currentUser(
  request: Request,
  env: Env,
): Promise<Resolved | null> {
  if (env.DB) {
    const token = sessionTokenFrom(request)
    if (token) {
      const session = await readSession(env.DB, token)
      if (session) {
        if (session.role === 'admin')
          return resolve({
            sub: 'admin',
            name: 'App admin',
            role: 'admin',
            login: adminLoginName(env),
            sessionId: session.id,
          })
        const account = session.account_id
          ? await env.DB.prepare(
              'SELECT id, name, login, must_reset, disabled, kid_id FROM accounts WHERE id = ?',
            )
              .bind(session.account_id)
              .first<AccountNameRow>()
          : null
        if (!account || account.disabled) {
          await deleteSession(env.DB, token)
          return null
        }
        const unlocked = session.role === 'kid' && Boolean(session.unlocked)
        return resolve({
          sub: session.household_id ?? account.id,
          name: account.name,
          role: unlocked ? 'parent' : session.role,
          kidId: session.kid_id,
          login: account.login,
          mustReset: Boolean(account.must_reset),
          unlocked,
          accountId: account.id,
          sessionId: session.id,
        })
      }
    }
  }

  const auth = getAuth(env)
  if (auth) {
    const user: FreebuffUser | null = await auth.getUser(request)
    if (user)
      return resolve({
        sub: user.sub,
        name: user.name || user.email || 'Parent',
        role: 'parent',
        login: user.email ?? null,
      })
    return null
  }

  // A single preview identity keeps first run usable without provisioning.
  // This fallback never applies on a hosted origin or to incomplete auth config.
  return isLocalPreview(request, env)
    ? resolve({ sub: 'local-preview', name: 'Local preview', role: 'parent' })
    : null
}

export function appOrigin(request: Request, env: Env): string | null {
  // A loopback dev server may trust its own origin; a hosted one never does.
  return (
    env.APP_ORIGIN ||
    (isLoopback(request) ? new URL(request.url).origin : null)
  )
}

/**
 * The origins a mutating request may claim: the one the request arrived on,
 * plus the canonical one when configured. A cross-site page sends its own
 * origin and is still refused.
 */
export function allowedOrigins(request: Request, env: Env): string[] {
  const origins = [new URL(request.url).origin]
  if (env.APP_ORIGIN) origins.push(new URL(env.APP_ORIGIN).origin)
  return [...new Set(origins)]
}

/** Cookies are only marked Secure when the app is actually served over TLS. */
export function secureCookies(request: Request, env: Env): boolean {
  const origin = appOrigin(request, env) ?? new URL(request.url).origin
  return origin.startsWith('https:')
}

export type Authenticate = (
  request: Request,
  env: Env,
) => Promise<Identity | Resolved | null>
