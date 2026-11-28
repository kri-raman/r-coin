/*
 * r-coin's service worker. Two jobs:
 *
 * 1. Keep the board openable with no network: the shell is cached, hashed
 *    assets are cached as they are used, and /api/ is never cached or served
 *    from a stale copy.
 * 2. Hold on to a kid's "I did it!" when the network is down and replay it
 *    when it comes back. Every queued claim carries an id made on the device,
 *    and the Worker stores one row per id, so a replayed claim can never be
 *    recorded twice or paid twice.
 *
 * iOS has no Background Sync, so the replay runs the next time the app makes a
 * request of its own (the board polls every ten seconds) or when the page asks
 * for it after coming back online. Nothing is lost while the tab is closed.
 */

const SHELL_CACHE = 'r-coin-shell-v3'
const ASSET_CACHE = 'r-coin-assets-v2'
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
]
const QUEUE_DB = 'r-coin-queue'
const QUEUE_STORE = 'claims'
const FLUSH_EVERY_MS = 4000

let flushing = null
let lastFlush = 0

// ------------------------------------------------------------------ the queue

function openQueue() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(QUEUE_DB, 1)
    request.onupgradeneeded = () => {
      const handle = request.result
      if (!handle.objectStoreNames.contains(QUEUE_STORE))
        handle.createObjectStore(QUEUE_STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore(mode, run) {
  const handle = await openQueue()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = handle.transaction(QUEUE_STORE, mode)
      let outcome
      run(transaction.objectStore(QUEUE_STORE), (value) => {
        outcome = value
      })
      transaction.oncomplete = () => resolve(outcome)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    handle.close()
  }
}

const queueClaims = () =>
  withStore('readonly', (store, keep) => {
    const request = store.getAll()
    request.onsuccess = () => keep(request.result || [])
  })

const putClaim = (claim) =>
  withStore('readwrite', (store) => {
    store.put(claim)
  })

const dropClaim = (id) =>
  withStore('readwrite', (store) => {
    store.delete(id)
  })

// ----------------------------------------------------------------- sending

async function sendClaim(claim) {
  const body = { kidId: claim.kidId, clientId: claim.id }
  if (claim.photo) body.photo = claim.photo
  let response
  try {
    response = await fetch(`/api/app/chores/${claim.choreId}/complete`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    return { left: true }
  }
  if (response.ok) return { sent: true }
  // Busy or broken: keep it for the next attempt.
  if (response.status === 429 || response.status >= 500) return { left: true }
  // Refused for good (already waiting, done again, signed out): drop it and say
  // why, so a claim that can never land does not sit there forever.
  const payload = await response.json().catch(() => ({}))
  return { error: (payload && payload.error) || 'That job could not be sent.' }
}

async function flush() {
  if (flushing) return flushing
  flushing = (async () => {
    const claims = await queueClaims().catch(() => [])
    let sent = 0
    let left = 0
    let error = ''
    for (const claim of claims) {
      const outcome = await sendClaim(claim)
      if (outcome.sent) sent += 1
      if (outcome.error) error = outcome.error
      if (outcome.left) {
        left += 1
        continue
      }
      await dropClaim(claim.id).catch(() => undefined)
    }
    lastFlush = Date.now()
    if (claims.length) {
      await broadcast({ type: 'rcoin:queue', count: left, sent, error })
    }
    return { count: left, sent, error }
  })().finally(() => {
    flushing = null
  })
  return flushing
}

function flushSoon() {
  if (Date.now() - lastFlush < FLUSH_EVERY_MS) return undefined
  return flush()
}

async function broadcast(message) {
  const windows = await self.clients.matchAll({
    includeUncontrolled: true,
    type: 'window',
  })
  for (const client of windows) client.postMessage(message)
}

async function count() {
  const claims = await queueClaims().catch(() => [])
  return claims.length
}

// ------------------------------------------------------------------- events

self.addEventListener('message', (event) => {
  const data = event.data || {}
  const source = event.source
  if (data.type === 'rcoin:queue-claim' && data.claim && data.claim.id) {
    event.waitUntil(
      (async () => {
        await putClaim(data.claim).catch(() => undefined)
        const held = await count()
        if (source) source.postMessage({ type: 'rcoin:queue', count: held })
        await broadcast({ type: 'rcoin:queue', count: held })
      })(),
    )
    return
  }
  if (data.type === 'rcoin:queue-count') {
    event.waitUntil(
      (async () => {
        const held = await count()
        if (source) source.postMessage({ type: 'rcoin:queue', count: held })
      })(),
    )
    return
  }
  if (data.type === 'rcoin:flush') {
    event.waitUntil(flush())
    return
  }
  if (data.type === 'rcoin:skip-waiting') {
    event.waitUntil(self.skipWaiting())
  }
})

/**
 * Cache the shell and the scripts it points at, so the very first offline open
 * has a working board rather than an HTML file with missing assets. The build
 * hashes those names, so they are read out of the page itself.
 */
async function precache() {
  // One missing file must not stop the app being installable.
  const shell = await caches.open(SHELL_CACHE)
  await Promise.all(SHELL.map((url) => shell.add(url).catch(() => undefined)))
  try {
    const page = await fetch('/', { cache: 'reload' })
    if (!page.ok) return
    await shell.put('/', page.clone())
    await shell.put('/index.html', page.clone())
    const html = await page.text()
    const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(
      (match) => match[1],
    )
    const assets = await caches.open(ASSET_CACHE)
    await Promise.all(
      [...new Set(urls)].map((url) => assets.add(url).catch(() => undefined)),
    )
  } catch {
    // Offline install: the shell list above is still cached.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, ASSET_CACHE])
      const names = await caches.keys()
      await Promise.all(
        names.filter((name) => !keep.has(name)).map((name) => caches.delete(name)),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  // Board data is always the network's answer, never a cached copy.
  if (url.pathname.startsWith('/api/')) {
    event.waitUntil(flushSoon())
    return
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request)
          if (response.ok) {
            const cache = await caches.open(SHELL_CACHE)
            await cache.put('/index.html', response.clone())
          }
          return response
        } catch {
          const cached =
            (await caches.match('/index.html')) || (await caches.match('/'))
          return (
            cached ||
            new Response('r-coin needs the network the first time it opens.', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          )
        }
      })(),
    )
    event.waitUntil(flushSoon())
    return
  }

  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request)
        if (cached) return cached
        const response = await fetch(request)
        if (response.ok) {
          const cache = await caches.open(ASSET_CACHE)
          await cache.put(request, response.clone())
        }
        return response
      })(),
    )
    event.waitUntil(flushSoon())
    return
  }

  event.waitUntil(flushSoon())
})
