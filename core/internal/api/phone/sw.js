// The phone's service worker: keeps the app's files so it opens with the Mac
// down, and shows notifications. A push from Apple is
// empty; what she said is fetched from the Mac through the tunnel, and if
// the Mac cannot be reached only that she wrote is shown. iOS takes the
// subscription away from a worker that does not show something for every
// push, so one is always shown.
'use strict'

const KEY_CACHE = 'cosmos-phone'
const KEY_URL = '/sw-key'
const TAG = 'clarke'

// The app's own files are kept on the phone so it opens with the Mac down.
// Bump SHELL when the list changes: older shells are deleted on activate.
const SHELL = 'cosmos-shell-v1'
const FILES = ['/', '/app.css', '/app.js', '/call.js', '/avatar.js', '/mic-worklet.js', '/manifest.webmanifest',
  '/fonts/inter.woff2', '/fonts/space-grotesk.woff2', '/her-96.png', '/her-192.png', '/icon-180.png', '/icon-512.png',
  '/vendor/three-vrm-r169-3.4.0.js']

self.addEventListener('install', (e) => {
  self.skipWaiting()
  // One file that fails to come must not stop the rest from being kept.
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(FILES.map((f) => c.add(new Request(f, { cache: 'reload' })).catch(() => {})))))
})
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('cosmos-shell-') && name !== SHELL) await caches.delete(name)
  await self.clients.claim()
})()))

// Never kept: what the Mac says (it changes, and is private), pairing, the profile, and this worker.
const live = (url) => url.pathname.startsWith('/api/') || url.pathname === '/pair' || url.pathname === '/cosmos.mobileconfig' || url.pathname === '/sw.js'

// The shell comes from the phone at once and is fetched again behind it, so
// an update is there the next time the app opens.
self.addEventListener('fetch', (e) => {
  const req = e.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin || live(url)) return
  // A page opened with ?session=… is the same page.
  const key = req.mode === 'navigate' ? new Request(url.origin + '/') : req
  e.respondWith((async () => {
    const cache = await caches.open(SHELL)
    const kept = await cache.match(key)
    const fresh = fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') cache.put(key, res.clone()).catch(() => {})
      return res
    })
    if (kept) {
      fresh.catch(() => {})
      return kept
    }
    return fresh
  })())
})

// The page keeps the phone's key here, since a worker cannot read
// localStorage.
async function kept(url) {
  try {
    const cache = await caches.open(KEY_CACHE)
    const res = await cache.match(url)
    return res ? (await res.text()) : ''
  } catch {
    return ''
  }
}

async function notice() {
  const key = await kept(KEY_URL)
  if (!key) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 3000)
  try {
    const res = await fetch('/api/notice', { headers: { Authorization: `Bearer ${key}` }, cache: 'no-store', signal: ctrl.signal })
    if (res.status === 204) return { none: true }
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function onPush() {
  const n = await notice()
  let title = (await kept('/sw-name')) || 'Clarke'
  let body = `${title} sent you a message`
  let session = 0
  if (n && n.none) {
    // Already shown by an earlier push: show the same again rather than
    // replacing it with less.
    const shown = await self.registration.getNotifications({ tag: TAG }).catch(() => [])
    if (shown.length) {
      const last = shown[shown.length - 1]
      title = last.title
      body = last.body
      session = (last.data && last.data.session) || 0
    }
  } else if (n) {
    title = n.title || title
    body = n.body || `${title} sent you a message`
    session = n.session_id || 0
  }
  await self.registration.showNotification(title, {
    body,
    tag: TAG,
    icon: '/her-192.png',
    badge: '/her-96.png',
    data: { session },
  })
}

self.addEventListener('push', (e) => e.waitUntil(onPush()))

// A tap opens the app on that conversation, or brings it forward.
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const session = (e.notification.data && e.notification.data.session) || 0
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue
      await w.focus().catch(() => {})
      w.postMessage({ kind: 'open-session', session })
      return
    }
    // Without a session (the Mac could not be asked), the app works out which one once it can.
    await self.clients.openWindow(`/?session=${session || 'latest'}`)
  })())
})
