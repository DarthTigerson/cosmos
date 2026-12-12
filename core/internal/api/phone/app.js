// The phone's chat with her: the same conversation as the desk app,
// served by the core on its own listener. Plain script, no build step.
'use strict'

const KEY = 'cosmos.phone.key'
const SIZE = 'cosmos.phone.textSize'
const sizes = [['Normal', '16px'], ['Large', '18px'], ['Larger', '20px']]
// At most this many pictures go with one message, each no bigger than this
// on its long side, as on the desk.
const maxShots = 4
const shotSide = 1280

const $ = (id) => document.getElementById(id)
const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { /* private mode */ } },
  drop(k) { try { localStorage.removeItem(k) } catch { /* private mode */ } },
}

let key = store.get(KEY)
let sessionId = 0
let messages = [] // events of this session, oldest first
let pending = [] // what was sent and not yet seen back
let writing = '' // her reply as she writes it
let waiting = false // sent, nothing from her yet
let shots = [] // data: addresses of pictures waiting to go
let stream = null
let her = { name: 'Clarke', awake: true, feeling: '', reachable: true }

// ---------- icons ----------

// Drawn on a 24px grid: a 1.8px line over a faint amber wash (w), with one
// detail in amber (a).
const CAM = 'M4 8.5h2.8l1.7-2.5h7l1.7 2.5H20a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z'
const BUB = 'M12.5 4a7.5 7.5 0 1 1-3.6 14.1L4.5 19.5l1.3-4A7.5 7.5 0 0 1 12.5 4z'
const SCREEN = 'M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z'
const C9 = 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z'
const C8 = 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z'
const CORE = 'M12 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z'
const MOON = 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z'
const BELL = 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.8h-15z'
const CAMV = 'M4 6.5h10a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5z'
const HANDSET = 'M6.8 3.5h2.4l1.4 4-2 1.4a10.5 10.5 0 0 0 6.5 6.5l1.4-2 4 1.4v2.4a2 2 0 0 1-2.2 2A16 16 0 0 1 4.8 5.7a2 2 0 0 1 2-2.2z'
const icons = {
  menu: { s: 'M4 7h16M4 17h16', a: 'M4 12h11' },
  close: { w: C9, s: 'M9 9l6 6M15 9l-6 6' },
  camera: { w: CAM, s: CAM, a: 'M12 10.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6z' },
  send: { w: C9, s: 'M12 16.5v-9M8.5 11L12 7.5l3.5 3.5' },
  newc: { w: BUB, s: BUB, a: 'M12.5 8.5v6M9.5 11.5h6' },
  chat: { w: BUB, s: BUB },
  text: { s: 'M3 18l4.5-11L12 18M4.6 14h5.8', a: 'M14 18l3-7 3 7M15 16h4' },
  conn: { w: SCREEN, s: SCREEN + 'M9 20h6M12 16v4' },
  remove: { w: C8, s: C8 + 'M9.5 9.5l5 5M14.5 9.5l-5 5' },
  awake: { w: CORE, s: 'M12 2.5v1.8M12 19.7v1.8M2.5 12h1.8M19.7 12h1.8M5.3 5.3l1.3 1.3M17.4 17.4l1.3 1.3M5.3 18.7l1.3-1.3M17.4 6.6l1.3-1.3', a: CORE },
  asleep: { w: MOON, s: MOON, a: 'M18 3.5v3M16.5 5h3' },
  bell: { w: BELL, s: BELL, a: 'M10 20a2 2 0 0 0 4 0' },
  video: { w: CAMV, s: CAMV, a: 'M15.5 10.5l5-3v9l-5-3' },
  phone: { w: HANDSET, s: HANDSET, a: 'M14.5 4a5.5 5.5 0 0 1 5.5 5.5' },
}
const iconSize = { menu: 24, close: 22, camera: 22, send: 22, newc: 18, chat: 18, text: 16, conn: 18, bell: 18, remove: 22, awake: 15, asleep: 15, video: 24, phone: 22 }

function icon(name, size = iconSize[name] || 20) {
  const i = icons[name]
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    (i.w ? `<path class="wash" d="${i.w}" stroke="none"/>` : '') +
    `<path d="${i.s}" stroke="currentColor"/>` +
    (i.a ? `<path class="ac" d="${i.a}"/>` : '') + '</svg>'
}
document.querySelectorAll('[data-icon]').forEach((e) => { e.innerHTML = icon(e.dataset.icon) })

// ---------- talking to the core ----------

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { Authorization: `Bearer ${key}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  const data = await res.json().catch(() => null)
  if (res.status === 401) {
    unpaired()
    throw new Error('This phone is not paired any more.')
  }
  if (!res.ok) throw new Error((data && data.error) || `The Mac answered ${res.status}.`)
  return data
}

function unpaired() {
  key = null
  store.drop(KEY)
  keepKeyForWorker()
  if (stream) stream.close()
  stream = null
  show('pair')
}

function show(which) {
  $('pair').hidden = which !== 'pair'
  $('chat').hidden = which !== 'chat'
}

// ---------- pairing ----------

$('pair-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const code = $('pair-code').value.trim()
  if (!code) return
  const btn = e.target.querySelector('button')
  btn.disabled = true
  $('pair-error').hidden = true
  try {
    const res = await fetch('/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Phone' }),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error((data && data.error) || `The Mac answered ${res.status}.`)
    key = data.key
    store.set(KEY, key)
    keepKeyForWorker()
    $('pair-code').value = ''
    start()
  } catch (err) {
    $('pair-error').textContent = err.message === 'Failed to fetch' ? 'The Mac is not answering.' : err.message
    $('pair-error').hidden = false
  } finally {
    btn.disabled = false
  }
})

$('pair-code').addEventListener('input', (e) => {
  let v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
  if (v.length > 4) v = v.slice(0, 4) + '-' + v.slice(4)
  e.target.value = v
})

// ---------- the thread ----------

async function load() {
  const today = await api('/api/today')
  setState(today.state)
  sessionId = today.session ? today.session.id : 0
  messages = today.messages || []
  // What was sent and is now back from the core is no longer pending.
  pending = pending.filter((p) => !messages.some((m) => m.kind === 'user_msg' && m.text === p.text))
  render(true)
}

function setState(st) {
  if (!st) return
  her.name = st.name || 'Clarke'
  her.awake = st.state !== 'asleep'
  her.feeling = (st.feeling || '').trim()
  document.querySelectorAll('.her-name').forEach((el) => { el.textContent = her.name })
  // The service worker names her even when the Mac cannot be reached.
  if ('caches' in self) caches.open('cosmos-phone').then((c) => c.put('/sw-name', new Response(her.name))).catch(() => {})
  $('draft').placeholder = `Message ${her.name}`
  presence()
}

// presence shows how she is: awake or asleep, her mood in her own few
// words, and whether the Mac can be reached at all.
function presence() {
  const awake = her.awake
  const feeling = her.feeling ? her.feeling[0].toUpperCase() + her.feeling.slice(1) : ''
  $('chat').classList.toggle('asleep', !awake)
  if (!her.reachable) {
    $('mood').textContent = ''
    $('status-text').textContent = 'Not reachable'
    $('status-dot').className = 'presence off'
  } else {
    $('mood').textContent = awake ? feeling : ''
    $('status-text').textContent = !awake ? 'asleep' : writing || waiting ? 'writing…' : 'awake'
    $('status-dot').className = 'presence' + (awake ? ' on' : '')
  }
  $('card-icon').innerHTML = icon(awake ? 'awake' : 'asleep')
  $('card-state').textContent = awake ? 'Awake' : 'Asleep'
  $('card-mood').textContent = awake ? her.feeling : ''
}

// loadNow fills in what she is doing in her room, as the core knows it.
async function loadNow() {
  const now = await api('/api/now')
  $('card-now').textContent = now && now.doing ? `Now: ${now.doing}` : ''
  $('card-now').hidden = !(now && now.doing)
}

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

function clock(at) {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function dayLabel(at) {
  const d = new Date(at)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
}

function bubble(m) {
  const mine = m.kind === 'user_msg'
  const box = el('div', 'msg ' + (mine ? 'mine' : 'hers') + (m.pending ? ' pending' : ''))
  const ids = (m.meta && m.meta.image_ids) || []
  for (const id of ids) {
    const img = el('img', 'photo')
    img.alt = 'Photo'
    img.loading = 'lazy'
    img.src = `/api/images/${id}?key=${encodeURIComponent(key)}`
    box.append(img)
  }
  for (const uri of m.shots || []) {
    const img = el('img', 'photo')
    img.alt = 'Photo'
    img.src = uri
    box.append(img)
  }
  const photoOnly = m.text === '(picture)' && (ids.length > 0 || (m.shots || []).length > 0)
  if (m.text && !photoOnly) box.append(el('div', 'bubble', m.text))
  // Where her pictures are from: a site, or her own memory.
  const from = (!mine && m.meta && m.meta.image_from) || []
  if (from.length) box.append(el('div', 'time', from.map((f) => (f === 'your memory' ? 'From her memory' : 'From ' + f)).join(' · ')))
  box.append(el('div', 'time', m.pending ? 'Sending…' : clock(m.at)))
  return box
}

// callChip is the mark a call left where it happened: "Voice call · 04:12".
function callChip(m) {
  const video = m.meta && m.meta.call === 'video'
  const chip = el('div', 'call-chip')
  chip.innerHTML = icon(video ? 'video' : 'phone', 18)
  chip.append(el('span', 'what', m.text), el('span', 'time', clock(m.at)))
  return chip
}

// herRow puts one of her messages beside her face, or beside the space
// for it when another of hers follows.
function herRow(box, face, live) {
  const row = el('div', 'hers-row' + (live ? ' live' : ''))
  if (face) {
    const img = el('img', 'her-face')
    img.src = '/her-96.png'
    img.srcset = '/her-96.png 1x, /her-192.png 2x'
    img.alt = ''
    row.append(img)
  } else {
    row.append(el('div', 'gap'))
  }
  row.append(box)
  return row
}

function render(jump) {
  const thread = $('thread')
  const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120
  thread.replaceChildren()
  const all = messages.concat(pending)
  if (all.length === 0 && !writing && !waiting) {
    thread.append(el('p', 'empty', 'Nothing said yet in this conversation.'))
  }
  let day = ''
  all.forEach((m, i) => {
    const label = dayLabel(m.at)
    if (label !== day) {
      thread.append(el('div', 'day', label))
      day = label
    }
    if (m.kind === 'user_msg') {
      thread.append(bubble(m))
      return
    }
    if (m.kind === 'call') {
      thread.append(callChip(m))
      return
    }
    const next = all[i + 1]
    const last = !next || next.kind === 'user_msg' || next.kind === 'call' || dayLabel(next.at) !== label
    thread.append(herRow(bubble(m), last && !(writing && !next)))
  })
  if (writing) {
    const box = el('div', 'msg hers')
    box.append(el('div', 'bubble', writing))
    thread.append(herRow(box, true, true))
  } else if (waiting) {
    const dots = el('div', 'typing')
    dots.append(el('i'), el('i'), el('i'), el('span', '', `${her.name} is writing`))
    thread.append(dots)
  }
  presence()
  if (jump || nearBottom) thread.scrollTop = thread.scrollHeight
}

// ---------- live from the core ----------

function listen() {
  if (stream) stream.close()
  stream = new EventSource(`/api/events?key=${encodeURIComponent(key)}`)
  stream.onopen = () => {
    connected(true)
    load().catch(() => {})
  }
  stream.onerror = () => connected(false)
  stream.onmessage = (e) => {
    let s
    try { s = JSON.parse(e.data) } catch { return }
    // A call in progress says her replies aloud (call.js).
    if (typeof callSignal === 'function') callSignal(s)
    if (s.kind === 'writing') {
      writing = (s.data && s.data.text) || ''
      render()
    } else if (s.kind === 'interrupted') {
      writing = ''
      render()
    } else if (s.kind === 'message') {
      const ev = s.data || {}
      if (ev.session_id && sessionId && ev.session_id !== sessionId) {
        // What was just sent started a new conversation: follow it there.
        if (ev.kind === 'user_msg' && pending.some((p) => p.text === ev.text)) load().catch(() => {})
        return
      }
      if (!sessionId && ev.session_id) sessionId = ev.session_id
      if (ev.kind === 'call') {
        // A call's mark is sent again as its time adds up.
        messages = messages.filter((m) => m.id !== ev.id).concat([ev]).sort((a, b) => new Date(a.at) - new Date(b.at) || a.id - b.id)
        render()
        return
      }
      if (messages.some((m) => m.id === ev.id)) return
      if (ev.kind === 'user_msg') pending = pending.filter((p) => p.text !== ev.text)
      else { writing = ''; waiting = false }
      messages.push(ev)
      render()
    } else if (s.kind === 'state') {
      her.awake = s.data !== 'asleep'
      presence()
      api('/api/state').then(setState).catch(() => {})
    } else if (s.kind === 'mood') {
      api('/api/state').then(setState).catch(() => {})
    } else if (s.kind === 'room' && !$('drawer').hidden) {
      loadNow().catch(() => {})
    } else if (s.kind === 'sessions' && !$('drawer').hidden) {
      loadSessions().catch(() => {})
    }
  }
}

function connected(on) {
  $('conn-dot').className = 'dot ' + (on ? 'on' : 'off')
  $('conn-text').textContent = on ? 'Connected to the Mac' : 'Reconnecting…'
  her.reachable = on
  presence()
}

// ---------- sending ----------

async function send() {
  const text = $('draft').value.trim()
  if (!text && shots.length === 0) return
  // A photo sent without words goes as "(picture)", as from the desk.
  const body = { text: text || '(picture)' }
  if (shots.length) body.images = shots
  const sent = { kind: 'user_msg', text: body.text, at: new Date().toISOString(), pending: true, shots }
  pending.push(sent)
  shots = []
  drawShots()
  $('draft').value = ''
  grow()
  $('send-error').hidden = true
  waiting = true
  render(true)
  try {
    await api('/api/message', { method: 'POST', body })
    pending = pending.filter((p) => p !== sent)
  } catch (err) {
    pending = pending.filter((p) => p !== sent)
    $('send-error').textContent = err.message === 'Failed to fetch' ? 'The Mac is not answering. Your message was not sent.' : err.message
    $('send-error').hidden = false
    $('draft').value = text
    grow()
  } finally {
    waiting = false
    // What came back over the stream is already shown; this catches anything missed.
    load().catch(() => {})
  }
}

$('send').addEventListener('click', send)

function grow() {
  const t = $('draft')
  t.style.height = 'auto'
  t.style.height = Math.min(t.scrollHeight, 140) + 'px'
}
$('draft').addEventListener('input', grow)

// ---------- the camera ----------

$('camera').addEventListener('click', () => {
  if (shots.length >= maxShots) return
  $('camera-input').click()
})

// No capture attribute: iOS then offers the photo library (where his
// screenshots are), the camera and files, and several can be picked at once.
$('camera-input').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  await addShots(files)
})

// A picture pasted into the message box (a screenshot copied from the
// thumbnail, say) goes with the message too; a paste with no picture in it
// is left alone.
$('draft').addEventListener('paste', (e) => {
  const files = Array.from(e.clipboardData ? e.clipboardData.items : [])
    .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
    .map((i) => i.getAsFile())
    .filter(Boolean)
  if (files.length === 0) return
  e.preventDefault()
  addShots(files)
})

async function addShots(files) {
  for (const file of files.filter((f) => f.type.startsWith('image/') || f.type === '')) {
    if (shots.length >= maxShots) break
    const uri = await shrink(file)
    if (uri) shots = shots.concat([uri]).slice(0, maxShots)
  }
  drawShots()
}

// shrink turns a photo into a JPEG data: address no bigger than shotSide.
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, shotSide / Math.max(bitmap.width, bitmap.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bitmap.width * scale)
    c.height = Math.round(bitmap.height * scale)
    c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', 0.85)
  } catch {
    return null
  }
}

function drawShots() {
  const box = $('shots')
  box.replaceChildren()
  box.hidden = shots.length === 0
  shots.forEach((uri, i) => {
    const shot = el('div', 'shot')
    const img = el('img')
    img.src = uri
    img.alt = `Photo ${i + 1}`
    const x = el('button')
    x.setAttribute('aria-label', `Remove photo ${i + 1}`)
    x.innerHTML = icon('remove')
    x.addEventListener('click', () => {
      shots = shots.filter((_, j) => j !== i)
      drawShots()
    })
    shot.append(img, x)
    box.append(shot)
  })
  $('camera').disabled = shots.length >= maxShots
}

// ---------- the menu ----------

function openMenu() {
  $('drawer').hidden = false
  loadSessions().catch((err) => {
    $('sessions').replaceChildren(el('p', 'error', err.message))
  })
  loadNow().catch(() => { $('card-now').hidden = true })
  drawPush()
}
function closeMenu() { $('drawer').hidden = true }
$('menu-open').addEventListener('click', openMenu)
$('menu-close').addEventListener('click', closeMenu)
$('scrim').addEventListener('click', closeMenu)

function whenLabel(at) {
  const label = dayLabel(at)
  return label === 'Today' ? clock(at) : label === 'Yesterday' ? 'Yesterday' : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' })
}

async function loadSessions() {
  const data = await api('/api/sessions')
  const list = $('sessions')
  list.replaceChildren()
  const open = (data.open || []).slice().sort((a, b) => new Date(b.ended_at || b.started_at) - new Date(a.ended_at || a.started_at))
  for (const s of open) {
    const at = s.ended_at && !s.ended_at.startsWith('0001') ? s.ended_at : s.started_at
    const row = el('button', 'session' + (s.id === data.current ? ' current' : ''))
    row.innerHTML = icon('chat')
    const text = el('span', 'text')
    const top = el('span', 'top')
    top.append(el('span', '', s.title || dayLabel(s.started_at)), el('span', 'when', whenLabel(at)))
    text.append(top, el('span', 'line', s.summary || `${s.messages} message${s.messages === 1 ? '' : 's'}`))
    row.append(text)
    row.addEventListener('click', async () => {
      try {
        if (s.id !== data.current) await api(`/api/sessions/${s.id}/open`, { method: 'POST' })
        closeMenu()
        await load()
      } catch (err) {
        row.append(el('div', 'error', err.message))
      }
    })
    list.append(row)
  }
  if (open.length === 0) list.append(el('p', 'muted', 'No conversations yet.'))
}

$('new-session').addEventListener('click', async () => {
  try {
    await api('/api/sessions', { method: 'POST' })
    closeMenu()
    await load()
  } catch (err) {
    $('sessions').prepend(el('p', 'error', err.message))
  }
})

// ---------- options ----------

function applySize() {
  const i = Math.max(0, sizes.findIndex(([name]) => name === store.get(SIZE)))
  document.documentElement.style.setProperty('--fs', sizes[i][1])
  $('text-size').querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)))
}
for (const [name] of sizes) {
  const b = el('button', '', name)
  b.type = 'button'
  b.addEventListener('click', () => {
    store.set(SIZE, name)
    applySize()
  })
  $('text-size').append(b)
}

// ---------- notifications ----------

// What Apple carries is empty; the service worker (sw.js) asks the Mac
// what she said when one comes. iOS offers this only to an app opened
// from the Home Screen, and asks permission only after a tap.
let worker = null // the service worker's registration
let pushKey = '' // the Mac's public key, fetched before the tap
let pushOn = false
let pushNote = ''

const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches

// keepKeyForWorker hands the phone's key to the service worker, which
// cannot read localStorage, or takes it back.
function keepKeyForWorker() {
  if (!('caches' in self)) return
  caches.open('cosmos-phone').then((c) => (key ? c.put('/sw-key', new Response(key)) : c.delete('/sw-key'))).catch(() => {})
}

async function startWorker() {
  if (!('serviceWorker' in navigator)) return
  try {
    worker = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  } catch (err) {
    worker = null
    pushNote = 'This iPhone would not set up notifications for this page.'
  }
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data && e.data.kind === 'open-session') openSession(e.data.session)
  })
  navigator.serviceWorker.startMessages()
}

// pushState works out what the switch shows: on, off, or why it cannot be.
async function pushState() {
  pushOn = false
  if (!standalone()) return 'Open Clarke from the Home Screen to turn these on'
  if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) return 'This iPhone does not offer notifications here'
  if (!worker) return pushNote || 'This iPhone would not set up notifications for this page.'
  if (Notification.permission === 'denied') return 'Blocked in iPhone Settings'
  const info = await api('/api/push')
  pushKey = info.key
  const sub = await worker.pushManager.getSubscription().catch(() => null)
  pushOn = !!(info.on && sub && Notification.permission === 'granted')
  return ''
}

async function drawPush() {
  const sw = $('push-switch')
  let why = ''
  try {
    why = await pushState()
  } catch (err) {
    why = err.message === 'Failed to fetch' ? 'The Mac is not answering.' : err.message
  }
  sw.setAttribute('aria-checked', String(pushOn))
  sw.disabled = !!why
  $('push-state').textContent = why || (pushOn ? 'On' : 'Off')
}

function b64bytes(s) {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

$('push-switch').addEventListener('click', async () => {
  const sw = $('push-switch')
  if (sw.disabled) return
  sw.disabled = true
  try {
    if (!pushOn) {
      // Asked straight from the tap: iOS ignores a prompt that is not.
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') {
        await drawPush()
        return
      }
      if (!pushKey) pushKey = (await api('/api/push')).key
      const sub = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64bytes(pushKey) })
      keepKeyForWorker()
      await api('/api/push', { method: 'PUT', body: sub.toJSON() })
    } else {
      const sub = await worker.pushManager.getSubscription().catch(() => null)
      if (sub) await sub.unsubscribe().catch(() => {})
      await api('/api/push', { method: 'DELETE' })
    }
    await drawPush()
  } catch (err) {
    await drawPush()
    $('push-state').textContent = err.message === 'Failed to fetch' ? 'The Mac is not answering.' : `Could not change it: ${err.message}`
  }
})

// openSession shows the conversation a notification was about.
async function openSession(id) {
  id = Number(id)
  if (!id || !key) return
  try {
    if (id !== sessionId) await api(`/api/sessions/${id}/open`, { method: 'POST' })
    closeMenu()
    await load()
  } catch { /* the thread stays as it was */ }
}

// ---------- starting ----------

function start() {
  show('chat')
  keepKeyForWorker()
  // Opened from a notification: go to that conversation first.
  const asked = new URLSearchParams(location.search).get('session')
  if (asked) history.replaceState(null, '', '/')
  const first = asked ? api(`/api/sessions/${Number(asked)}/open`, { method: 'POST' }).catch(() => {}) : Promise.resolve()
  first.then(load).catch((err) => {
    $('thread').replaceChildren(el('p', 'empty', err.message === 'Failed to fetch' ? 'The Mac is not answering.' : err.message))
  })
  listen()
}

// Back from the background: the stream may have been cut meanwhile. Going
// to the background closes it, so the Mac knows the app is not being
// looked at and her replies come as notifications.
document.addEventListener('visibilitychange', () => {
  if (!key) return
  if (document.visibilityState === 'hidden') {
    if (stream) stream.close()
    stream = null
  } else if (!stream || stream.readyState === EventSource.CLOSED) listen()
  else load().catch(() => {})
})

applySize()
startWorker()
if (key) start()
else show('pair')
