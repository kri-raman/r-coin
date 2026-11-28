/**
 * Offline claim handling for the board.
 *
 * The service worker owns the queue (see public/sw.js): it stores a claim in
 * IndexedDB and replays it when the network returns. This module is the page's
 * side of that conversation, and it also keeps a claim in localStorage for the
 * one case the worker cannot help with — a first load where the worker is not
 * in control yet.
 */

export type QueuedClaim = {
  id: string
  choreId: string
  kidId: string
  photo?: string
  at: number
}

export type QueueReport = { count: number; sent?: number; error?: string }

const CLAIM_PATH = /^\/api\/app\/chores\/([A-Za-z0-9-]{1,64})\/complete$/
const FALLBACK_KEY = 'rcoin-pending-claims'

/** A claim only ever goes to the chore's own complete route. */
export function claimFrom(
  path: string,
  kidId: string,
  photo?: string,
): QueuedClaim | null {
  const match = CLAIM_PATH.exec(path)
  if (!match || !kidId) return null
  return {
    id: crypto.randomUUID(),
    choreId: match[1]!,
    kidId,
    ...(photo ? { photo } : {}),
    at: Date.now(),
  }
}

/** A thrown fetch, or our own "could not reach" message, means no network. */
export function looksOffline(error: unknown): boolean {
  if (error instanceof TypeError) return true
  return error instanceof Error && /could not reach/i.test(error.message)
}

export function holdClaim(claim: QueuedClaim): boolean {
  const worker = navigator.serviceWorker?.controller
  if (worker) {
    worker.postMessage({ type: 'rcoin:queue-claim', claim })
    return true
  }
  try {
    const held = heldClaims()
    held.push(claim)
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(held))
    return true
  } catch {
    return false
  }
}

export function heldClaims(): QueuedClaim[] {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? (parsed as QueuedClaim[]) : []
  } catch {
    return []
  }
}

/**
 * Retry what this tab is holding, for browsers (or first loads) where the
 * worker is not in control. The device id travels with the claim, so a copy the
 * worker also managed to send is still only recorded once.
 */
export async function flushHeld(): Promise<void> {
  const held = heldClaims()
  if (!held.length) return
  const left: QueuedClaim[] = []
  for (const claim of held) {
    try {
      const response = await fetch(
        `/api/app/chores/${claim.choreId}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kidId: claim.kidId,
            clientId: claim.id,
            ...(claim.photo ? { photo: claim.photo } : {}),
          }),
        },
      )
      if (!response.ok && (response.status === 429 || response.status >= 500))
        left.push(claim)
    } catch {
      left.push(claim)
    }
  }
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(left))
  } catch {
    // Private mode: the claim is lost with the tab, which is the honest answer.
  }
}

export function askQueueCount(): void {
  navigator.serviceWorker?.controller?.postMessage({ type: 'rcoin:queue-count' })
}

export function askFlush(): void {
  navigator.serviceWorker?.controller?.postMessage({ type: 'rcoin:flush' })
}

/** Listen for the worker's queue reports; returns an unsubscribe function. */
export function onQueue(fn: (report: QueueReport) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined
  const listener = (event: MessageEvent) => {
    const data = event.data as { type?: string } & QueueReport
    if (data?.type !== 'rcoin:queue') return
    fn({
      count: Number(data.count) || 0,
      sent: Number(data.sent) || 0,
      error: typeof data.error === 'string' ? data.error : undefined,
    })
  }
  navigator.serviceWorker.addEventListener('message', listener)
  return () => navigator.serviceWorker.removeEventListener('message', listener)
}

/** Installable home-screen app: the worker is what makes offline work. */
export async function registerWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  try {
    await navigator.serviceWorker.register('/sw.js')
  } catch {
    // The board works without it; only offline use is lost.
  }
}
