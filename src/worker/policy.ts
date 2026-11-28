import type { Role } from '../shared/types'

/**
 * Who may call a household route.
 *
 * `parent` — a grown-up of that household only.
 * `household` — a grown-up, or a signed-in kid acting on their own board; the
 *   handler still checks the kid owns the row it is touching.
 *
 * There is deliberately no default: a route that is not listed here cannot be
 * called at all, so adding a handler means deciding who may use it.
 */
export type Allowed = 'parent' | 'household'

type Rule = { method: string; path: string; allow: Allowed }

export const APP_ROUTES: Rule[] = [
  // ------------------------------------------------------------- parent only
  { method: 'GET', path: '/api/app/access', allow: 'parent' },
  { method: 'GET', path: '/api/app/history', allow: 'parent' },
  { method: 'GET', path: '/api/app/history.csv', allow: 'parent' },
  { method: 'PATCH', path: '/api/app/settings', allow: 'parent' },
  { method: 'GET', path: '/api/app/parents', allow: 'parent' },
  { method: 'POST', path: '/api/app/parents', allow: 'parent' },
  { method: 'POST', path: '/api/app/parents/:id/reset', allow: 'parent' },
  { method: 'POST', path: '/api/app/parents/:id/access', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/parents/:id', allow: 'parent' },
  { method: 'POST', path: '/api/app/pin', allow: 'parent' },
  { method: 'POST', path: '/api/app/kids', allow: 'parent' },
  { method: 'PATCH', path: '/api/app/kids/:id', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/kids/:id', allow: 'parent' },
  { method: 'POST', path: '/api/app/kids/:id/login', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/kids/:id/login', allow: 'parent' },
  { method: 'POST', path: '/api/app/chores', allow: 'parent' },
  { method: 'PATCH', path: '/api/app/chores/:id', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/chores/:id', allow: 'parent' },
  { method: 'POST', path: '/api/app/completions/:id/decide', allow: 'parent' },
  { method: 'POST', path: '/api/app/completions/:id/undo', allow: 'parent' },
  { method: 'POST', path: '/api/app/rewards', allow: 'parent' },
  { method: 'PATCH', path: '/api/app/rewards/:id', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/rewards/:id', allow: 'parent' },
  { method: 'POST', path: '/api/app/redemptions/:id/decide', allow: 'parent' },
  { method: 'POST', path: '/api/app/redemptions/:id/undo', allow: 'parent' },
  { method: 'PATCH', path: '/api/app/safe/rate', allow: 'parent' },
  { method: 'POST', path: '/api/app/safe/release', allow: 'parent' },
  { method: 'POST', path: '/api/app/cash-outs/:id/decide', allow: 'parent' },
  { method: 'POST', path: '/api/app/adjust', allow: 'parent' },
  { method: 'GET', path: '/api/app/backup', allow: 'parent' },
  { method: 'POST', path: '/api/app/restore', allow: 'parent' },
  { method: 'GET', path: '/api/app/share', allow: 'parent' },
  { method: 'POST', path: '/api/app/share', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/share', allow: 'parent' },
  { method: 'POST', path: '/api/app/rates', allow: 'parent' },
  { method: 'PATCH', path: '/api/app/rates/:id', allow: 'parent' },
  { method: 'POST', path: '/api/app/rates/:id/activate', allow: 'parent' },
  { method: 'DELETE', path: '/api/app/rates/:id', allow: 'parent' },

  // --------------------------------------------------- a kid (their own rows)
  { method: 'GET', path: '/api/app/state', allow: 'household' },
  { method: 'GET', path: '/api/app/photos/:id', allow: 'household' },
  { method: 'POST', path: '/api/app/goals', allow: 'household' },
  { method: 'POST', path: '/api/app/safe/deposit', allow: 'household' },
  { method: 'POST', path: '/api/app/cash-outs', allow: 'household' },
  { method: 'DELETE', path: '/api/app/goals/:id', allow: 'household' },
  { method: 'POST', path: '/api/app/chores/:id/complete', allow: 'household' },
  { method: 'POST', path: '/api/app/chores/:id/timer', allow: 'household' },
  { method: 'POST', path: '/api/app/rewards/:id/redeem', allow: 'household' },
]

const rules = APP_ROUTES.map((rule) => ({
  ...rule,
  test: new RegExp(`^${rule.path.replace(/:[A-Za-z0-9_]+/g, '[^/]+')}$`),
}))

/** The policy for this request, or null when nobody may call it. */
export function allowedFor(method: string, path: string): Allowed | null {
  const wanted = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase()
  const hit = rules.find((rule) => rule.method === wanted && rule.test.test(path))
  return hit ? hit.allow : null
}

export const OUT_OF_SCOPE = { error: 'A grown-up has to do that.' }
export const NOT_YOURS = { error: 'That is not your board.' }

/**
 * A grown-up may touch any kid in their household; a kid only themself. The
 * household itself is already fixed by the session, never by the request.
 */
export function canTouchKid(
  user: { role: Role; kidId: string | null },
  kidId: string,
): boolean {
  return user.role === 'parent' || user.kidId === kidId
}
