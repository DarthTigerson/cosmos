// The phone's service worker: only for notifications. A push from Apple is
// empty; what she said is fetched from the Mac through the tunnel, and if
// the Mac cannot be reached only that she wrote is shown. iOS takes the
// subscription away from a worker that does not show something for every
// push, so one is always shown.
'use strict'

const KEY_CACHE = 'cosmos-phone'
const KEY_URL = '/sw-key'
const TAG = 'clarke'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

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
    await self.clients.openWindow(session ? `/?session=${session}` : '/')
  })())
})
