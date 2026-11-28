import { expect, test } from 'bun:test'
import { APP_ROUTES, allowedFor, canTouchKid } from '../src/worker/policy'

test('parent-only routes refuse a kid, household routes allow one', () => {
  expect(allowedFor('GET', '/api/app/access')).toBe('parent')
  expect(allowedFor('POST', '/api/app/chores')).toBe('parent')
  expect(allowedFor('GET', '/api/app/parents')).toBe('parent')
  expect(allowedFor('DELETE', '/api/app/parents/abc-123')).toBe('parent')
  expect(allowedFor('DELETE', '/api/app/rates/abc-123')).toBe('parent')
  expect(allowedFor('POST', '/api/app/rates/abc-123/activate')).toBe('parent')

  expect(allowedFor('GET', '/api/app/state')).toBe('household')
  expect(allowedFor('POST', '/api/app/chores/abc-123/complete')).toBe('household')
  expect(allowedFor('POST', '/api/app/goals')).toBe('household')
  expect(allowedFor('GET', '/api/app/photos/abc-123')).toBe('household')
  expect(allowedFor('GET', '/api/app/history.csv')).toBe('parent')
  expect(allowedFor('POST', '/api/app/completions/abc-123/undo')).toBe('parent')
  expect(allowedFor('POST', '/api/app/chores/abc-123/timer')).toBe('household')
  expect(allowedFor('POST', '/api/app/rewards/abc-123/redeem')).toBe('household')
})

test('anything undeclared or mismatched is closed', () => {
  expect(allowedFor('POST', '/api/app/unknown')).toBeNull()
  expect(allowedFor('GET', '/api/app/chores')).toBeNull()
  expect(allowedFor('POST', '/api/app/kids/abc/login/extra')).toBeNull()
  expect(allowedFor('GET', '/api/app/state/../admin')).toBeNull()
  expect(allowedFor('delete', '/api/app/kids/abc/login')).toBe('parent')
  expect(allowedFor('HEAD', '/api/app/state')).toBe('household')
})

test('a kid may only act on their own board', () => {
  const kid = { role: 'kid' as const, kidId: 'k1' }
  expect(canTouchKid(kid, 'k1')).toBe(true)
  expect(canTouchKid(kid, 'k2')).toBe(false)
  expect(canTouchKid({ role: 'parent' as const, kidId: null }, 'k2')).toBe(true)
})

test('every household route in the worker is declared in the policy table', async () => {
  const source = await Bun.file('src/worker/app.ts').text()
  const declared = new Set(APP_ROUTES.map((rule) => `${rule.method} ${rule.path}`))
  const routes = [
    ...source.matchAll(/app\.(get|post|patch|delete)\('(\/api\/app[^']*)'/g),
  ].map((match) => `${match[1]!.toUpperCase()} ${match[2]!}`)

  expect(routes.length).toBe(47)
  const missing = routes.filter((route) => !declared.has(route))
  expect(missing).toEqual([])
  // And the table never promises a route that does not exist.
  const unknown = [...declared].filter((route) => !routes.includes(route))
  expect(unknown).toEqual([])
})
