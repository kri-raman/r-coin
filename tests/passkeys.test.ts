import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Miniflare } from 'miniflare'
import { hashSecret } from '../src/worker/accounts'
import { createApp } from '../src/worker/app'
import type { Env } from '../src/worker/auth'
import type { PasskeySummary } from '../src/shared/types'
import {
  assertionResponse,
  newCredential,
  registrationResponse,
} from './webauthn-harness'

setDefaultTimeout(120_000)

const ORIGIN = 'https://app.example.test'
const RP_ID = 'app.example.test'
const FIRST_PASSWORD = 'parent-password-1'
const PASSWORD = 'parent-password-2'

const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: 'test-passkeys',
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
        env: { DB: { type: 'd1', name: 'rcoin-passkeys' } },
      },
    },
  ],
  port: 0,
})

let env: Env
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  const db = await runtime.getD1Database('DB')
  env = {
    DB: db as unknown as D1Database,
    APP_ORIGIN: ORIGIN,
    ADMIN_LOGIN: 'admin',
    ADMIN_PASSWORD_HASH: await hashSecret('admin-password-1'),
    ASSETS: {
      fetch: async () => new Response('public page'),
    } as unknown as Fetcher,
  }
  app = createApp()
})
afterAll(() => runtime.dispose())

type Reply = {
  status: number
  body: any
  cookie: string | null
}

/** One request as the browser would send it, on the canonical origin. */
async function call(
  path: string,
  method = 'GET',
  body?: unknown,
  cookie?: string | null,
  ip = '10.0.0.1',
): Promise<Reply> {
  const response = await app.request(
    `${ORIGIN}${path}`,
    {
      method,
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'cf-connecting-ip': ip,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )
  const setCookie = response.headers.get('Set-Cookie')
  return {
    status: response.status,
    body: await response.json().catch(() => null),
    cookie: setCookie ? setCookie.split(';')[0]! : null,
  }
}

async function adminCookie(): Promise<string> {
  const reply = await call('/api/auth/login', 'POST', {
    login: 'admin',
    password: 'admin-password-1',
  })
  expect(reply.status).toBe(200)
  return reply.cookie!
}

let counter = 0
type Parent = { login: string; id: string; cookie: string; password: string }

/**
 * A fresh household with one signed-in parent, taken through the same forced
 * password change a real invited parent goes through.
 */
async function newParent(prefix: string): Promise<Parent> {
  const login = `${prefix}-${(counter += 1)}`
  const invite = await call(
    '/api/admin/parents',
    'POST',
    {
      household: `House ${login}`,
      name: 'Priya',
      login,
      password: FIRST_PASSWORD,
    },
    await adminCookie(),
  )
  expect(invite.status).toBe(200)
  const parent = (invite.body.households as {
    parents: { id: string; login: string }[]
  }[])
    .flatMap((household) => household.parents)
    .find((each) => each.login === login)!
  const signIn = await call('/api/auth/login', 'POST', {
    login,
    password: FIRST_PASSWORD,
  })
  expect(signIn.status).toBe(200)
  const reset = await call(
    '/api/auth/password',
    'POST',
    { current: FIRST_PASSWORD, next: PASSWORD },
    signIn.cookie,
  )
  expect(reset.status).toBe(200)
  return { login, id: parent.id, cookie: signIn.cookie!, password: PASSWORD }
}

const startOptions = async (parent: Parent, password = parent.password) => {
  const reply = await call(
    '/api/auth/passkey/register/start',
    'POST',
    { password },
    parent.cookie,
  )
  return reply
}

async function enroll(
  parent: Parent,
  label = 'Test iPad',
  input: { userVerified?: boolean } = {},
) {
  const start = await startOptions(parent)
  expect(start.status).toBe(200)
  const credential = await newCredential()
  const response = await registrationResponse({
    rpID: RP_ID,
    origin: ORIGIN,
    challenge: start.body.options.challenge as string,
    credential,
    userVerified: input.userVerified,
  })
  const finish = await call(
    '/api/auth/passkey/register/finish',
    'POST',
    { response, label },
    parent.cookie,
  )
  return { start, credential, response, finish }
}

/** Start a sign-in and sign the challenge the server just issued. */
async function assertion(
  credential: Awaited<ReturnType<typeof newCredential>>,
  input: {
    origin?: string
    userVerified?: boolean
    signCount?: number
    ip?: string
  } = {},
) {
  const start = await call(
    '/api/auth/passkey/login/start',
    'POST',
    {},
    null,
    input.ip ?? '10.0.0.2',
  )
  expect(start.status).toBe(200)
  const response = await assertionResponse({
    rpID: RP_ID,
    origin: input.origin ?? ORIGIN,
    challenge: start.body.options.challenge as string,
    credential,
    userVerified: input.userVerified,
    signCount: input.signCount,
  })
  return { start, response }
}

/* ------------------------------------------------------------- happy path */

test('a parent enrolls a passkey and signs in with it', async () => {
  const parent = await newParent('enroll')
  const before = await call('/api/auth/passkeys', 'GET', undefined, parent.cookie)
  expect(before.status).toBe(200)
  expect(before.body.passkeys).toHaveLength(0)

  const { finish } = await enroll(parent, 'Priya’s iPad')
  expect(finish.status).toBe(200)
  const stored = finish.body.passkeys as PasskeySummary[]
  expect(stored).toHaveLength(1)
  expect(stored[0]!.label).toBe('Priya’s iPad')

  const second = await enroll(parent, 'Work laptop')
  expect(second.finish.status).toBe(200)
  // The credential the device kept; the server only stored the public half.
  const signed = await assertion(second.credential, { ip: '10.0.1.1' })
  expect(signed.start.status).toBe(200)
  const finished = await call('/api/auth/passkey/login/finish', 'POST', {
    response: signed.response,
  })
  expect(finished.status).toBe(200)
  expect(finished.cookie).toContain('rcoin_session=')
  expect(finished.body.user.login).toBe(parent.login)

  // The session a passkey creates is an ordinary session.
  const board = await call('/api/app/state', 'GET', undefined, finished.cookie)
  expect(board.status).toBe(200)
  expect(board.body.state.kids).toEqual([])
})

test('a used challenge cannot be replayed', async () => {
  const parent = await newParent('replay')
  const enrolled = await enroll(parent)
  expect(enrolled.finish.status).toBe(200)

  const { response } = await assertion(enrolled.credential, { ip: '10.0.1.2' })
  const first = await call('/api/auth/passkey/login/finish', 'POST', { response })
  expect(first.status).toBe(200)
  const again = await call('/api/auth/passkey/login/finish', 'POST', { response })
  expect(again.status).toBe(400)
  expect(again.body.error).toBe(
    'That passkey could not be used. Try again, or sign in with your password.',
  )
})

/* -------------------------------------------------------------- refusals */

test('wrong origin, missing user verification and unknown keys all fail alike', async () => {
  const parent = await newParent('refuse')
  const enrolled = await enroll(parent)
  expect(enrolled.finish.status).toBe(200)

  const wrongOrigin = await assertion(enrolled.credential, {
    origin: 'https://evil.example.test',
    ip: '10.0.0.3',
  })
  const refusedOrigin = await call('/api/auth/passkey/login/finish', 'POST', {
    response: wrongOrigin.response,
  })
  expect(refusedOrigin.status).toBe(400)

  const noUv = await assertion(enrolled.credential, {
    userVerified: false,
    ip: '10.0.0.3',
  })
  const refusedUv = await call('/api/auth/passkey/login/finish', 'POST', {
    response: noUv.response,
  })
  expect(refusedUv.status).toBe(400)

  const stranger = await newCredential()
  const unknown = await assertion(stranger, { ip: '10.0.0.3' })
  const refusedUnknown = await call('/api/auth/passkey/login/finish', 'POST', {
    response: unknown.response,
  })
  expect(refusedUnknown.status).toBe(400)

  // Same words every time: the response must not say which check failed.
  expect(refusedOrigin.body.error).toBe(refusedUv.body.error)
  expect(refusedUv.body.error).toBe(refusedUnknown.body.error)
})

test('an expired challenge is refused', async () => {
  const parent = await newParent('expired')
  const enrolled = await enroll(parent)
  const credential = enrolled.credential

  const start = await call('/api/auth/passkey/login/start', 'POST', {}, null, '10.0.1.3')
  expect(start.status).toBe(200)
  const challenge = start.body.options.challenge as string
  // Age the challenge the way time would.
  await env.DB!.prepare(
    'UPDATE webauthn_challenges SET expires_at = ? WHERE challenge = ?',
  )
    .bind(Date.now() - 1_000, challenge)
    .run()
  const response = await assertionResponse({
    rpID: RP_ID,
    origin: ORIGIN,
    challenge,
    credential,
  })
  const refused = await call('/api/auth/passkey/login/finish', 'POST', { response })
  expect(refused.status).toBe(400)
})

test('enrolling needs the password and a fresh challenge', async () => {
  const parent = await newParent('password')
  const wrong = await startOptions(parent, 'not-my-password')
  expect(wrong.status).toBe(401)
  expect(wrong.body.error).toBe('That password does not match.')

  const first = await enroll(parent)
  expect(first.finish.status).toBe(200)
  // Replaying the same attestation is refused rather than stored twice.
  const replay = await call(
    '/api/auth/passkey/register/finish',
    'POST',
    { response: first.response, label: 'Copy' },
    parent.cookie,
  )
  expect(replay.status).toBe(400)

  const list = await call('/api/auth/passkeys', 'GET', undefined, parent.cookie)
  expect(list.body.passkeys).toHaveLength(1)
})

test('removing a passkey needs the password', async () => {
  const parent = await newParent('remove')
  await enroll(parent, 'Phone')
  await enroll(parent, 'Tablet')
  const list = await call('/api/auth/passkeys', 'GET', undefined, parent.cookie)
  expect(list.body.passkeys).toHaveLength(2)
  const target = (list.body.passkeys as PasskeySummary[])[0]!

  const wrong = await call(
    `/api/auth/passkeys/${target.id}`,
    'DELETE',
    { password: 'nope-nope-nope' },
    parent.cookie,
  )
  expect(wrong.status).toBe(401)

  const removed = await call(
    `/api/auth/passkeys/${target.id}`,
    'DELETE',
    { password: PASSWORD },
    parent.cookie,
  )
  expect(removed.status).toBe(200)
  expect(removed.body.passkeys).toHaveLength(1)
})

/* ---------------------------------------------------------- account lifecycle */

test('disabling revokes sessions and passkeys, a reset keeps the keys', async () => {
  const parent = await newParent('lifecycle')
  await enroll(parent)

  const reset = await call(
    `/api/admin/parents/${parent.id}/reset`,
    'POST',
    {},
    await adminCookie(),
  )
  expect(reset.status).toBe(200)
  expect(
    (await call('/api/app/state', 'GET', undefined, parent.cookie)).status,
  ).toBe(401)
  const afterReset = await env.DB!.prepare(
    'SELECT COUNT(*) AS total FROM passkeys WHERE account_id = ?',
  )
    .bind(parent.id)
    .first<{ total: number }>()
  expect(Number(afterReset?.total)).toBe(1)

  const disabled = await call(
    `/api/admin/parents/${parent.id}/access`,
    'POST',
    { disabled: true },
    await adminCookie(),
  )
  expect(disabled.status).toBe(200)
  const afterDisable = await env.DB!.prepare(
    'SELECT COUNT(*) AS total FROM passkeys WHERE account_id = ?',
  )
    .bind(parent.id)
    .first<{ total: number }>()
  expect(Number(afterDisable?.total)).toBe(0)
  const sessions = await env.DB!.prepare(
    'SELECT COUNT(*) AS total FROM sessions WHERE account_id = ?',
  )
    .bind(parent.id)
    .first<{ total: number }>()
  expect(Number(sessions?.total)).toBe(0)
})

/* ------------------------------------------------------------ bare deploy */

test('without APP_ORIGIN a passkey follows the https address the app is served on', async () => {
  const parent = await newParent('bare')
  // A plain `wrangler deploy` sets no variables at all.
  const bare: Env = { DB: env.DB!, ASSETS: env.ASSETS }
  const origin = 'https://r-coin.example.workers.dev'
  const send = (base: string, path: string, body: unknown, cookie?: string) =>
    app.request(
      `${base}${path}`,
      {
        method: 'POST',
        headers: {
          Origin: base,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      },
      bare,
    )

  const signIn = await send(origin, '/api/auth/login', {
    login: parent.login,
    password: parent.password,
  })
  expect(signIn.status).toBe(200)
  const cookie = signIn.headers.get('Set-Cookie')!.split(';')[0]!

  const start = await send(
    origin,
    '/api/auth/passkey/register/start',
    { password: parent.password },
    cookie,
  )
  expect(start.status).toBe(200)
  const offered = (await start.json()) as {
    options: { rp: { id: string } }
  }
  expect(offered.options.rp.id).toBe('r-coin.example.workers.dev')

  // A plain http address that is not loopback can never run a passkey.
  const lan = 'http://192.168.1.20:8787'
  const refused = await send(
    lan,
    '/api/auth/passkey/register/start',
    { password: parent.password },
    cookie,
  )
  expect(refused.status).toBe(503)
  expect(((await refused.json()) as { error: string }).error).toContain('https')
})

/* -------------------------------------------------------------- migrations */

test('schema versions are recorded once and their tables exist', async () => {
  const { ensureSchema } = await import('../src/worker/db')
  await ensureSchema(env.DB!)
  await ensureSchema(env.DB!)
  const versions = await env.DB!.prepare(
    'SELECT version FROM migrations ORDER BY version',
  ).all<{ version: number }>()
  expect((versions.results ?? []).map((row) => Number(row.version))).toEqual([
    1, 2, 3, 4, 5,
  ])
  const share = await env.DB!.prepare('PRAGMA table_info(share_links)').all<{
    name: string
  }>()
  expect((share.results ?? []).map((row) => row.name)).toContain('token_hash')
  const settings = await env.DB!.prepare('PRAGMA table_info(settings)').all<{
    name: string
  }>()
  expect((settings.results ?? []).map((row) => row.name)).toContain(
    'shared_daily',
  )
  const columns = await env.DB!.prepare('PRAGMA table_info(passkeys)').all<{
    name: string
  }>()
  const names = (columns.results ?? []).map((row) => row.name)
  expect(names).toContain('credential_id')
  expect(names).toContain('public_key')
  expect(names).toContain('counter')
  const safe = await env.DB!.prepare('PRAGMA table_info(safe_deposits)').all<{
    name: string
  }>()
  expect((safe.results ?? []).map((row) => row.name)).toContain('released_at')
})
