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
let pending = [] // what was sent and not yet seen back: {cid, text, at, after, shots}
let writing = '' // her reply as she writes it
let waiting = false // sent, nothing from her yet
let working = '' // the step she is on while a reply is made
let pendingProposals = 0 // changes she waits on his yes for
let sending = false // a message is on its way to the Mac
let loaded = false // the thread has been drawn once
let stuck = true // the thread is scrolled to its end, as the user left it
let notices = [] // rows of news in the thread: {key, text}
const unseen = new Set() // other conversations she spoke in while this one was open
let shots = [] // data: addresses of pictures waiting to go
let stream = null
// reachable is null until the stream has said whether the Mac answers.
let her = { name: 'Clarke', awake: true, feeling: '', reachable: null }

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
const LISTP = 'M9.5 7h10.5M9.5 12h10.5M9.5 17h10.5'
const CALR = 'M5 5.5h14a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z'
const STAR = 'M12 3.5l2.4 5.1 5.6.7-4.1 3.9 1 5.5-4.9-2.7-4.9 2.7 1-5.5L4 9.3l5.6-.7z'
const HOMEP = 'M4 11l8-6.5 8 6.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z'
const PEOPLEP = 'M9 5.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3.5 19a5.5 5.5 0 0 1 11 0z'
const BOOKP = 'M5 4.5h10a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z'
const MICP = 'M12 3.5a3 3 0 0 1 3 3V11a3 3 0 0 1-6 0V6.5a3 3 0 0 1 3-3z'
const icons = {
  claude: { w: BUB, s: BUB, a: 'M9 11.5h7M9 14.5h4' },
  book: { w: BOOKP, s: BOOKP + 'M5 17a3 3 0 0 1 3-3h10', a: 'M9 8h5' },
  podcast: { w: MICP, s: MICP + 'M6 11a6 6 0 0 0 12 0M12 17v3.5', a: 'M9 20.5h6' },
  voice: { w: 'M4.5 9.5h3l4.5-4v13l-4.5-4h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z', s: 'M4.5 9.5h3l4.5-4v13l-4.5-4h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z', a: 'M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11' },
  people: { w: PEOPLEP, s: PEOPLEP, a: 'M16.5 6.5a2.5 2.5 0 0 1 0 5M17.5 14.2A5 5 0 0 1 20.5 19' },
  proposal: { w: MOON, s: MOON, a: 'M16 14.5l1.2 1.2 2.3-2.6' },
  list: { s: LISTP, a: 'M4.5 7h.01M4.5 12h.01M4.5 17h.01' },
  calendar: { w: CALR, s: CALR + 'M4 10h16M8.5 3.5v3M15.5 3.5v3', a: 'M8.5 14.5h.01M12 14.5h.01M15.5 14.5h.01' },
  memory: { w: STAR, s: STAR },
  home: { w: HOMEP, s: HOMEP, a: 'M10 20v-5h4v5' },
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
const iconSize = { claude: 22, book: 22, podcast: 22, voice: 22, people: 22, proposal: 22, list: 22, calendar: 22, memory: 22, home: 22, menu: 24, close: 22, camera: 22, send: 22, newc: 18, chat: 18, text: 16, conn: 18, bell: 18, remove: 22, awake: 15, asleep: 15, video: 24, phone: 22 }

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
  if (!res.ok) {
    const err = new Error((data && data.error) || `The Mac answered ${res.status}.`)
    // The caller can tell a refusal from a reply that failed after the Mac took the message.
    err.status = res.status
    throw err
  }
  return data
}

// A fetch that never reached the Mac fails with a TypeError, whatever words
// the browser puts in it (Chrome, Safari and Firefox each say it differently).
const unreachable = (err) => err instanceof TypeError
const sayErr = (err, whenDown = 'The Mac is not answering.') => (unreachable(err) ? whenDown : err.message)

function unpaired() {
  key = null
  store.drop(KEY)
  keepKeyForWorker()
  if (stream) stream.close()
  stream = null
  clearTimeout(retryTimer)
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
    $('pair-error').textContent = sayErr(err)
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

const TODAY = 'cosmos.phone.today'
let stale = 0 // when the thread on screen was kept, if the Mac could not be reached

// keepToday remembers the thread, so the app can show it with the Mac down.
function keepToday(today) {
  const messages = (today.messages || []).slice(-80).map((m) => ({ ...m, shots: undefined }))
  store.set(TODAY, JSON.stringify({ at: Date.now(), state: today.state, session: today.session, messages }))
}

// showKept draws the thread as it was last seen, read-only and marked as from
// before. It reports whether there was one.
function showKept() {
  let kept = null
  try { kept = JSON.parse(store.get(TODAY) || 'null') } catch { kept = null }
  if (!kept || !Array.isArray(kept.messages)) return false
  setState(kept.state)
  sessionId = kept.session ? kept.session.id : 0
  messages = kept.messages
  stale = kept.at
  loaded = true
  her.reachable = false
  presence()
  composerOff(true)
  notice('stale', `Reading from ${when(new Date(kept.at).toISOString())}. The Mac is not answering.`)
  render(true)
  return true
}

// composerOff stops writing while the thread shown is not the live one.
function composerOff(on) {
  $('draft').disabled = on
  $('camera').disabled = on || shots.length >= maxShots
  $('send').disabled = on || sending
  if (on) $('draft').placeholder = 'Waiting for the Mac…'
  else $('draft').placeholder = `Message ${her.name}`
}

async function load() {
  const today = await api('/api/today')
  keepToday(today)
  if (stale) {
    stale = 0
    composerOff(false)
    notices = notices.filter((n) => n.key !== 'stale')
    drawnSig = ''
  }
  setState(today.state)
  const was = sessionId
  sessionId = today.session ? today.session.id : 0
  messages = today.messages || []
  // A talk between her and Claude is read, not written in.
  readOnly(!!today.session && today.session.started_by === 'claude')
  settle()
  if (sessionId) unseen.delete(sessionId)
  badge()
  // The end of the thread is shown the first time and in another
  // conversation; a refresh after a reconnect leaves the reader where they were.
  const fresh = !loaded || sessionId !== was
  loaded = true
  if (!fresh && threadSig() === drawnSig) return
  render(fresh)
}

// settle drops what was sent once it is back from the core. Each message
// that came back answers one pending bubble, and only one sent after it was
// written, so a repeat of an earlier line is not taken for it.
function settle() {
  const taken = new Set()
  pending = pending.filter((p) => {
    const m = messages.find((x) => x.kind === 'user_msg' && x.id > p.after && x.text === p.text && !taken.has(x.id))
    if (m) taken.add(m.id)
    return !m
  })
}

// notice puts a line of news in the thread; the same key replaces the last
// line of its kind instead of piling up beside it.
function notice(key, text) {
  notices = notices.filter((n) => n.key !== key).concat([{ key, text }]).slice(-3)
  render()
}

// threadSig names what the thread would show, so a refresh that brings
// nothing new does not rebuild it.
let drawnSig = ''
function threadSig() {
  return [messages.map((m) => m.id + (m.kind === 'call' ? m.text : '')).join(','), pending.map((p) => p.cid).join(','),
    writing ? 1 : 0, waiting ? 1 : 0, notices.map((n) => n.key + n.text).join('|'), her.name].join('/')
}

function readOnly(on) {
  const bar = document.querySelector('footer.composer')
  bar.hidden = on
  let note = $('read-only')
  if (on && !note) {
    note = el('p', 'read-only')
    note.id = 'read-only'
    bar.after(note)
  }
  if (note) {
    note.hidden = !on
    note.textContent = `This conversation is between ${her.name} and Claude. You can read it; your messages go to your own sessions.`
  }
}

function setState(st) {
  if (!st) return
  her.state = st
  pendingProposals = st.pending_proposals || 0
  badge()
  if (st.outfit && st.outfit.id) outfitSeen(st.outfit.id)
  her.name = st.name || 'Clarke'
  her.awake = st.state !== 'asleep'
  her.feeling = (st.feeling || '').trim()
  document.querySelectorAll('.her-name').forEach((el) => { el.textContent = her.name })
  // The service worker names her even when the Mac cannot be reached.
  if ('caches' in self) caches.open('cosmos-phone').then((c) => c.put('/sw-name', new Response(her.name))).catch(() => {})
  if (!stale) $('draft').placeholder = `Message ${her.name}`
  presence()
}

// presence shows how she is: awake or asleep, her mood in her own few
// words, and whether the Mac can be reached at all.
function presence() {
  const awake = her.awake
  const feeling = her.feeling ? her.feeling[0].toUpperCase() + her.feeling.slice(1) : ''
  $('chat').classList.toggle('asleep', !awake)
  if (her.reachable === null) {
    // Nothing has answered yet, so nothing is claimed.
    $('mood').textContent = ''
    $('status-text').textContent = 'Connecting…'
    $('status-dot').className = 'presence'
  } else if (!her.reachable) {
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
  const fromClaude = m.kind === 'claude_talk' && m.meta && m.meta.who === 'claude'
  const box = el('div', 'msg ' + (mine ? 'mine' : 'hers') + (fromClaude ? ' claude' : '') + (m.pending ? ' pending' : ''))
  if (fromClaude) box.append(el('div', 'claude-who', 'Claude'))
  const ids = (m.meta && m.meta.image_ids) || []
  const models = (m.meta && m.meta.image_models) || []
  for (const id of ids) {
    const img = el('img', 'photo')
    img.alt = 'Photo'
    img.loading = 'lazy'
    img.src = `/api/images/${id}?key=${encodeURIComponent(key)}`
    if (models.includes(id)) {
      // A 3D model: the picture opens it, with a badge to say so.
      const wrap = el('button', 'model-pic')
      wrap.type = 'button'
      img.alt = '3D model'
      wrap.append(img)
      const badge = el('span', 'model-badge')
      badge.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/></svg>View in 3D'
      wrap.append(badge)
      wrap.onclick = () => openModel(id)
      box.append(wrap)
      continue
    }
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
  // Her question of who this is, with the picture and ways to answer.
  if (!mine && m.meta && m.meta.image_id && m.meta.subject) box.append(faceAsk(m.meta.subject, m.meta.image_id))
  // Where her pictures are from: a site, or her own memory.
  const from = ((!mine && m.meta && m.meta.image_from) || []).filter(Boolean)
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
    setFace(img)
    img.alt = ''
    row.append(img)
  } else {
    row.append(el('div', 'gap'))
  }
  row.append(box)
  return row
}

function nearBottom(thread) {
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120
}

// stepLine is the small line under the writing indicator: the step she is on.
function stepLine() {
  return el('div', 'step', working ? `on: ${working.replace(/[_-]/g, ' ')}` : '')
}

function render(jump) {
  const thread = $('thread')
  // Where the reader is: at the end, or somewhere above it.
  const follow = jump || nearBottom(thread)
  const top = thread.scrollTop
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
    thread.append(herRow(bubble(m), last && !(writing && !next) && !(m.kind === 'claude_talk' && m.meta && m.meta.who === 'claude')))
  })
  for (const n of notices) {
    const row = el('button', 'notice', n.text)
    row.type = 'button'
    row.setAttribute('aria-label', `${n.text} (tap to dismiss)`)
    row.addEventListener('click', () => {
      notices = notices.filter((x) => x !== n)
      render()
    })
    thread.append(row)
  }
  if (writing) {
    const box = el('div', 'msg hers')
    // Read out once, when it is finished, not word by word.
    box.setAttribute('aria-live', 'off')
    box.append(el('div', 'bubble', writing), stepLine())
    thread.append(herRow(box, true, true))
  } else if (waiting) {
    const dots = el('div', 'typing')
    const words = el('div', 'typing-text')
    words.append(el('span', '', `${her.name} is writing`), stepLine())
    dots.append(el('i'), el('i'), el('i'), words)
    thread.append(dots)
  }
  presence()
  drawnSig = threadSig()
  thread.scrollTop = follow ? thread.scrollHeight : top
  stuck = follow
}

// writingNow shows more of her reply by changing only its bubble: the
// rest of the thread, photos included, stays as it is.
function writingNow() {
  const bubble = document.querySelector('#thread .hers-row.live .bubble')
  if (!writing || !bubble) return render()
  const thread = $('thread')
  const follow = nearBottom(thread)
  bubble.textContent = writing
  if (follow) thread.scrollTop = thread.scrollHeight
}

// stepNow changes the status line under the indicator, again without a rebuild.
function stepNow() {
  const line = document.querySelector('#thread .step')
  if (!line) return
  line.textContent = working ? `on: ${working.replace(/[_-]/g, ' ')}` : ''
}

// The reader's place is kept as the thread scrolls, so the keyboard, which
// changes the height without a scroll, can tell whether to keep the end in view.
$('thread').addEventListener('scroll', () => { stuck = nearBottom($('thread')) }, { passive: true })
// A picture that arrives after the thread was scrolled to its end pushes the end away: follow it.
$('thread').addEventListener('load', () => { if (stuck) $('thread').scrollTop = $('thread').scrollHeight }, true)

{
  const vv = window.visualViewport
  const fit = () => {
    const chat = $('chat')
    // Where the page is not zoomed, the chat is as tall as what the keyboard leaves.
    if (vv && vv.scale <= 1.01 && Math.abs(vv.height - innerHeight) > 1) {
      chat.style.height = `${vv.height}px`
      chat.style.top = `${vv.offsetTop}px`
    } else {
      chat.style.height = ''
      chat.style.top = ''
    }
    if (stuck) $('thread').scrollTop = $('thread').scrollHeight
  }
  if (vv) {
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
  }
  addEventListener('resize', fit)
}

// ---------- live from the core ----------

let retryTimer = 0
let retries = 0

function listen() {
  clearTimeout(retryTimer)
  if (stream) stream.close()
  stream = new EventSource(`/api/events?key=${encodeURIComponent(key)}`)
  stream.onopen = () => {
    retries = 0
    connected(true)
    applyWanted().catch(() => {}).then(load).catch(() => {})
  }
  stream.onerror = () => {
    connected(false)
    // The browser keeps trying by itself until the Mac answers with an
    // error: then it stops for good. Find out why, and carry on from here.
    if (stream && stream.readyState === EventSource.CLOSED) lostStream()
  }
  stream.onmessage = (e) => {
    let s
    try { s = JSON.parse(e.data) } catch { return }
    // A call in progress says her replies aloud (call.js).
    if (typeof callSignal === 'function') callSignal(s)
    heard(s)
  }
}

// lostStream asks the Mac whether this phone is still known (a forgotten
// phone gets a 401, which api() turns into the pairing screen) and opens
// the stream again, a little later each time.
async function lostStream() {
  try {
    await api('/api/state')
  } catch (err) {
    if (!key) return
  }
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => { if (key && document.visibilityState !== 'hidden') listen() }, Math.min(30000, 1000 * 2 ** retries++))
}

// heard takes in one thing the core said.
function heard(s) {
  if (s.kind === 'writing') {
    const was = writing
    writing = (s.data && s.data.text) || ''
    if (!!was === !!writing) writingNow()
    else render()
  } else if (s.kind === 'interrupted') {
    writing = ''
    working = ''
    render()
  } else if (s.kind === 'step') {
    const step = s.data || {}
    if (step.state === 'running') working = step.name || ''
    else if (step.name === working) working = ''
    stepNow()
  } else if (s.kind === 'message') {
    const ev = s.data || {}
    if (ev.session_id && sessionId && ev.session_id !== sessionId) {
      // What was just sent started a new conversation: follow it there.
      if (ev.kind === 'user_msg' && pending.some((p) => p.text === ev.text)) load().catch(() => {})
      else if (ev.kind !== 'user_msg' && ev.kind !== 'call') elsewhere(ev)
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
    if (ev.kind !== 'user_msg') { writing = ''; waiting = false; working = '' }
    messages.push(ev)
    settle()
    render()
    sheetSignal('message')
    mindSignal()
  } else if (s.kind === 'state') {
    her.awake = s.data !== 'asleep'
    presence()
    api('/api/state').then(setState).catch(() => {})
    mindSignal()
  } else if (s.kind === 'proposals') {
    api('/api/state').then(setState).catch(() => {})
  } else if (s.kind === 'mood') {
    api('/api/state').then(setState).catch(() => {})
    mindSignal()
  } else if (s.kind === 'sleep') {
    const err = s.data && s.data.error
    if (err) notice('sleep', `${her.name}'s sleep ran into a problem: ${err}`)
  } else if (s.kind === 'room' && !$('drawer').hidden) {
    loadNow().catch(() => {})
  } else if (s.kind === 'sessions' && !$('drawer').hidden) {
    loadSessions().catch(() => {})
  }
  // The sheets (lists, her home...) redraw on their own signals too.
  if (s.kind !== 'message') sheetSignal(s.kind)
}

// elsewhere notes that she spoke in another conversation than the one open.
function elsewhere(ev) {
  unseen.add(ev.session_id)
  badge()
  if (!$('drawer').hidden) loadSessions().catch(() => {})
}

function badge() {
  const news = unseen.size > 0 || pendingProposals > 0
  $('menu-badge').hidden = !news
  $('menu-open').setAttribute('aria-label', news ? 'Menu (something needs a look)' : 'Menu')
  const tile = $('tile-proposals')
  tile.hidden = pendingProposals === 0
  tile.textContent = String(pendingProposals)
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
  if (sending || (!text && shots.length === 0)) return
  // A photo sent without words goes as "(picture)", as from the desk.
  const body = { text: text || '(picture)' }
  if (shots.length) body.images = shots
  // after: what the thread held when this was written, so only a message
  // that came later can be its echo.
  const after = Math.max(0, ...messages.map((m) => m.id || 0))
  const sent = { cid: Math.random().toString(36).slice(2), kind: 'user_msg', text: body.text, at: new Date().toISOString(), after, pending: true, shots }
  pending.push(sent)
  shots = []
  drawShots()
  $('draft').value = ''
  grow()
  $('send-error').hidden = true
  waiting = true
  // Only a double tap is held back: the reply can take a while, and a
  // follow-up written meanwhile still goes (the Mac answers in turn).
  sending = true
  $('send').disabled = true
  setTimeout(() => { sending = false; $('send').disabled = false }, 1500)
  render(true)
  let failed = null
  try {
    await api('/api/message', { method: 'POST', body })
  } catch (err) {
    failed = err
  }
  waiting = false
  working = ''
  // What came back over the stream is already shown; this catches anything missed,
  // and is also how to tell whether the Mac kept the message.
  const seen = await load().then(() => true, () => false)
  const kept = !pending.includes(sent)
  // Until the Mac has been asked again, the bubble stays: it goes when the
  // message shows up in the thread, not when the request ends.
  if (failed || seen) pending = pending.filter((p) => p !== sent)
  if (failed) {
    // A 502 is the Mac saying it kept the message but could not write back;
    // a message seen in the thread was kept as well. Either way it is not
    // sent again, so it does not go back in the box.
    if (failed.status === 502 || kept) {
      notice('send', `${her.name} could not answer that: ${failed.message}`)
    } else {
      $('send-error').textContent = sayErr(failed, 'The Mac is not answering. Your message was not sent.')
      $('send-error').hidden = false
      if (!$('draft').value) $('draft').value = text
      if (body.images && !shots.length) {
        shots = body.images
        drawShots()
      }
      grow()
    }
  }
  sending = false
  $('send').disabled = false
  if (threadSig() !== drawnSig) render()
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
    $('sessions').replaceChildren()
    sessionsError(err)
  })
  loadNow().catch(() => { $('card-now').hidden = true })
  drawPush()
}
function closeMenu() { $('drawer').hidden = true }

// sessionsError shows one line of trouble above the conversations, in place of the last.
function sessionsError(err) {
  const box = $('sessions-error')
  box.textContent = err ? sayErr(err) : ''
  box.hidden = !err
}
$('menu-open').addEventListener('click', openMenu)
$('menu-close').addEventListener('click', closeMenu)
$('scrim').addEventListener('click', closeMenu)

// lastAt is when a conversation last had something in it; the core's empty time is year 1.
function lastAt(s) {
  return s.ended_at && !s.ended_at.startsWith('0001') ? s.ended_at : s.started_at
}

function whenLabel(at) {
  const label = dayLabel(at)
  return label === 'Today' ? clock(at) : label === 'Yesterday' ? 'Yesterday' : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' })
}

async function loadSessions() {
  const data = await api('/api/sessions')
  const list = $('sessions')
  sessionsError(null)
  list.replaceChildren()
  const open = (data.open || []).slice().sort((a, b) => new Date(lastAt(b)) - new Date(lastAt(a)))
  for (const s of open) {
    const at = s.ended_at && !s.ended_at.startsWith('0001') ? s.ended_at : s.started_at
    const row = el('button', 'session' + (s.id === data.current ? ' current' : '') + (unseen.has(s.id) ? ' unseen' : ''))
    row.innerHTML = icon('chat')
    const text = el('span', 'text')
    const top = el('span', 'top')
    top.append(el('span', '', s.title || dayLabel(s.started_at)), el('span', 'when', whenLabel(at)))
    text.append(top, el('span', 'line', s.summary || `${s.messages} message${s.messages === 1 ? '' : 's'}`))
    row.append(text)
    row.addEventListener('click', async () => {
      try {
        sessionsError(null)
        if (s.id !== data.current) await api(`/api/sessions/${s.id}/open`, { method: 'POST' })
        closeMenu()
        await load()
      } catch (err) {
        sessionsError(err)
      }
    })
    list.append(row)
  }
  if (open.length === 0) list.append(el('p', 'muted', 'No conversations yet.'))
}

$('new-session').addEventListener('click', async () => {
  try {
    sessionsError(null)
    await api('/api/sessions', { method: 'POST' })
    closeMenu()
    await load()
  } catch (err) {
    sessionsError(err)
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
    if (e.data && e.data.kind === 'open-session') {
      wanted = String(e.data.session || 'latest')
      applyWanted().then(load).catch(() => {})
    }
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
    why = sayErr(err)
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
    $('push-state').textContent = unreachable(err) ? 'The Mac is not answering.' : `Could not change it: ${err.message}`
  }
})

// ---------- starting ----------

function start() {
  show('chat')
  keepKeyForWorker()
  // Opened from a notification: go to that conversation first (when the Mac answers).
  const asked = new URLSearchParams(location.search).get('session')
  if (asked) {
    history.replaceState(null, '', '/')
    wanted = asked
  }
  applyWanted().then(load).catch((err) => {
    // The Mac is not there: the last thread, marked as from before, else the reason.
    her.reachable = false
    if (!showKept()) $('thread').replaceChildren(el('p', 'empty', sayErr(err)))
    presence()
  })
  listen()
}

// ---- opening the conversation a notification was about ----

let wanted = '' // a session id, or 'latest' when the notification did not say

// applyWanted opens it once the Mac answers; until then it stays wanted.
async function applyWanted() {
  if (!wanted || !key) return
  let id = Number(wanted)
  if (!id) {
    // The notice the worker could not fetch may still be waiting for it here.
    const n = await api('/api/notice').catch((err) => { if (unreachable(err)) throw err; return null })
    id = n && n.session_id ? n.session_id : 0
    if (!id) {
      // Else the conversation she spoke in last.
      const data = await api('/api/sessions')
      const recent = ((data && data.open) || []).filter((x) => x.started_by !== 'claude' && x.messages > 0)
        .sort((a, b) => new Date(lastAt(b)) - new Date(lastAt(a)))[0]
      id = recent ? recent.id : 0
    }
  }
  if (id && id !== sessionId) await api(`/api/sessions/${id}/open`, { method: 'POST' })
  wanted = ''
  closeMenu()
}

// Back from the background: the stream may have been cut meanwhile. Going
// to the background closes it, so the Mac knows the app is not being
// looked at and her replies come as notifications.
document.addEventListener('visibilitychange', () => {
  if (!key) return
  if (document.visibilityState === 'hidden') {
    clearTimeout(retryTimer)
    if (stream) stream.close()
    stream = null
  } else if (!stream || stream.readyState === EventSource.CLOSED) listen()
  else load().catch(() => {})
})

applySize()
startWorker()
if (key) start()
else show('pair')


// ---- The 3D model viewer ----------------------------------------------
// The vendored three bundle only exports what her avatar needs (no meshes
// or geometry), so this is a small WebGL viewer of its own: flat-shaded
// triangles lit by a sky/ground light and one key light, one finger turns,
// two fingers zoom and pan.
const M4 = {
  mul(a, b) {
    const o = new Float32Array(16)
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let v = 0
      for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k]
      o[c * 4 + r] = v
    }
    return o
  },
  persp(fov, asp, n, f) {
    const t = 1 / Math.tan(fov / 2), o = new Float32Array(16)
    o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = (2 * f * n) / (n - f)
    return o
  },
  look(e, c) {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
    const norm = (v) => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const z = norm(sub(e, c))
    const x = norm(cross([0, 1, 0], z))
    const y = cross(z, x)
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
      -(x[0] * e[0] + x[1] * e[1] + x[2] * e[2]), -(y[0] * e[0] + y[1] * e[1] + y[2] * e[2]), -(z[0] * e[0] + z[1] * e[1] + z[2] * e[2]), 1])
  },
}

function hexRGB(h) {
  const n = parseInt((h || '#999999').replace('#', ''), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function openModel(id) {
  const ov = el('div', 'mv-phone')
  const head = el('div', 'mv-head')
  const title = el('div', 'mv-title')
  const name = el('strong', '', 'Loading the model…')
  const file = el('span', '', '')
  title.append(name, file)
  const closeBtn = el('button', 'mv-x')
  closeBtn.type = 'button'
  closeBtn.setAttribute('aria-label', 'Close')
  closeBtn.innerHTML = icon('close', 22)
  head.append(title, closeBtn)
  const seg = el('div', 'mv-seg')
  const stage = el('div', 'mv-stage')
  const canvas = el('canvas')
  const note = el('div', 'mv-note', '')
  const toggles = el('div', 'mv-toggles')
  stage.append(canvas, note, toggles)
  const parts = el('div', 'mv-parts')
  parts.hidden = true
  ov.append(head, seg, stage, parts)
  document.body.append(ov)

  let gl = null, raf = 0, dead = false
  const close = () => {
    dead = true
    cancelAnimationFrame(raf)
    if (gl) { const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext() }
    ov.remove()
  }
  closeBtn.onclick = close

  fetch(`/api/images/${id}/model?key=${encodeURIComponent(key)}`)
    .then((r) => { if (!r.ok) throw new Error('The model is not there any more.'); return r.json() })
    .then((model) => { if (!dead) start(model) })
    .catch((e) => { name.textContent = '3D model'; note.textContent = e.message || 'The model could not be loaded.' })

  function start(model) {
    name.textContent = model.name
    file.textContent = model.file
    gl = canvas.getContext('webgl', { antialias: true })
    if (!gl) { note.textContent = 'This browser cannot draw 3D.'; return }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s }
    const prog = gl.createProgram()
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, 'attribute vec3 p;attribute vec3 n;uniform mat4 mvp;varying vec3 vn;varying vec3 vp;void main(){vn=n;vp=p;gl_Position=mvp*vec4(p,1.0);}'))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER,
      'precision mediump float;varying vec3 vn;varying vec3 vp;uniform vec3 col;uniform vec3 emi;uniform vec3 eye;uniform float rough;uniform float metal;uniform float flat_;' +
      'void main(){vec3 n=normalize(vn);if(!gl_FrontFacing)n=-n;vec3 v=normalize(eye-vp);if(dot(n,v)<0.0&&flat_<0.5)n=-n;' +
      'vec3 l=normalize(vec3(0.5,0.8,0.7));float up=n.y*0.5+0.5;vec3 amb=mix(vec3(0.22,0.22,0.26),vec3(0.75,0.8,0.95),up)*0.8;' +
      'float d=max(dot(n,l),0.0);vec3 h=normalize(l+v);float sp=pow(max(dot(n,h),0.0),mix(80.0,6.0,rough))*(1.0-rough*0.7);' +
      'vec3 base=col*(1.0-metal*0.6);vec3 c=base*(amb+vec3(1.0,0.97,0.92)*d*0.9)+mix(vec3(1.0),col,metal)*sp*0.5*(0.3+metal)+emi;' +
      'if(flat_>0.5)c=col*0.9;gl_FragColor=vec4(pow(c,vec3(0.4545)),1.0);}'))
    gl.linkProgram(prog)
    gl.useProgram(prog)
    const loc = (n) => gl.getUniformLocation(prog, n)
    const u = { mvp: loc('mvp'), col: loc('col'), emi: loc('emi'), eye: loc('eye'), rough: loc('rough'), metal: loc('metal'), flat: loc('flat_') }
    const aP = gl.getAttribLocation(prog, 'p'), aN = gl.getAttribLocation(prog, 'n')

    // Flat-shaded triangles per part, turned upright when the model is z-up.
    const zup = model.up === 'z'
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    const built = model.parts.map((p) => {
      const tris = p.indices.length / 3
      const pos = new Float32Array(tris * 9), nor = new Float32Array(tris * 9), wire = new Float32Array(tris * 18)
      const at = (i) => {
        let x = p.positions[i * 3], y = p.positions[i * 3 + 1], z = p.positions[i * 3 + 2]
        if (zup) { const t = y; y = z; z = -t }
        return [x, y, z]
      }
      for (let t = 0; t < tris; t++) {
        const a = at(p.indices[t * 3]), b = at(p.indices[t * 3 + 1]), c = at(p.indices[t * 3 + 2])
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
        let nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0]
        const l = Math.hypot(nx, ny, nz) || 1
        nx /= l; ny /= l; nz /= l
        ;[a, b, c].forEach((v, k) => {
          pos.set(v, t * 9 + k * 3); nor.set([nx, ny, nz], t * 9 + k * 3)
          for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], v[j]); hi[j] = Math.max(hi[j], v[j]) }
        })
        wire.set([...a, ...b, ...b, ...c, ...c, ...a], t * 18)
      }
      const buf = (data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b }
      return { pos: buf(pos), nor: buf(nor), wire: buf(wire), count: tris * 3, color: hexRGB(p.color), rough: p.roughness ?? 0.5, metal: p.metalness ?? 0 }
    })
    const centre = lo.map((v, i) => (v + hi[i]) / 2)
    const radius = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, 1e-3)
    const fov = 0.7
    const fit = (radius / Math.sin(fov / 2)) * 1.05

    const cam = { yaw: 0.6, pitch: 0.4, dist: fit, tx: centre[0], ty: centre[1], tz: centre[2] }
    const setView = (v) => {
      cam.tx = centre[0]; cam.ty = centre[1]; cam.tz = centre[2]; cam.dist = fit
      if (v === 'Front') { cam.yaw = 0; cam.pitch = 0 }
      else if (v === 'Side') { cam.yaw = Math.PI / 2; cam.pitch = 0 }
      else if (v === 'Top') { cam.yaw = 0; cam.pitch = Math.PI / 2 - 0.001 }
      else { cam.yaw = 0.6; cam.pitch = 0.4 }
    }
    let wireOn = false, turn = false, picked = -1
    const mkBtn = (host, text, fn) => { const b = el('button', '', text); b.type = 'button'; b.onclick = () => fn(b); host.append(b); return b }
    for (const v of ['3D', 'Front', 'Side', 'Top']) {
      mkBtn(seg, v, (b) => { setView(v); seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)) })
    }
    seg.firstChild.classList.add('on')
    mkBtn(toggles, 'Turntable', (b) => { turn = !turn; b.classList.toggle('on', turn) })
    mkBtn(toggles, 'Wireframe', (b) => { wireOn = !wireOn; b.classList.toggle('on', wireOn) })
    const partsBtn = mkBtn(toggles, `Parts · ${model.parts.length}`, (b) => { parts.hidden = !parts.hidden; b.classList.toggle('on', !parts.hidden) })
    partsBtn.className = ''
    const cap = el('div', 'mv-cap', `PARTS · ${model.parts.length}`)
    parts.append(cap)
    model.parts.forEach((p, i) => {
      const row = el('button', 'mv-part')
      row.type = 'button'
      const sw = el('i'); sw.style.background = p.color
      row.append(sw, p.name)
      row.onclick = () => {
        picked = picked === i ? -1 : i
        parts.querySelectorAll('.mv-part').forEach((x, j) => x.classList.toggle('on', j === picked))
      }
      parts.append(row)
    })

    // One finger turns; two fingers zoom and pan.
    const ptrs = new Map()
    let last = null
    const gesture = () => {
      const a = [...ptrs.values()]
      return a.length === 2 ? { d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 } : null
    }
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); last = gesture() })
    canvas.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId)
      if (!p) return
      const dx = e.clientX - p.x, dy = e.clientY - p.y
      p.x = e.clientX; p.y = e.clientY
      if (ptrs.size === 1) {
        cam.yaw -= dx * 0.008
        cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch + dy * 0.008))
      } else if (ptrs.size === 2) {
        const g = gesture()
        if (last && g) {
          cam.dist = Math.max(radius * 0.3, Math.min(fit * 6, cam.dist * (last.d / (g.d || 1))))
          const k = (cam.dist * Math.tan(fov / 2) * 2) / canvas.clientHeight
          const mx = g.x - last.x, my = g.y - last.y
          const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw)
          cam.tx -= mx * k * cy; cam.tz += mx * k * sy; cam.ty += my * k
        }
        last = g
      }
    })
    const up = (e) => { ptrs.delete(e.pointerId); last = gesture() }
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointercancel', up)
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); cam.dist = Math.max(radius * 0.3, Math.min(fit * 6, cam.dist * Math.exp(e.deltaY * 0.001))) }, { passive: false })

    gl.enable(gl.DEPTH_TEST)
    gl.clearColor(0.1, 0.12, 0.2, 1)
    const frame = () => {
      raf = requestAnimationFrame(frame)
      if (document.hidden) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr)
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
      gl.viewport(0, 0, w, h)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      if (turn && !ptrs.size) cam.yaw += 0.006
      const cp = Math.cos(cam.pitch)
      const eye = [cam.tx + cam.dist * cp * Math.sin(cam.yaw), cam.ty + cam.dist * Math.sin(cam.pitch), cam.tz + cam.dist * cp * Math.cos(cam.yaw)]
      const mvp = M4.mul(M4.persp(fov, w / Math.max(h, 1), cam.dist / 100, cam.dist * 20), M4.look(eye, [cam.tx, cam.ty, cam.tz]))
      gl.uniformMatrix4fv(u.mvp, false, mvp)
      gl.uniform3fv(u.eye, eye)
      gl.uniform1f(u.flat, wireOn ? 1 : 0)
      built.forEach((b, i) => {
        gl.uniform3fv(u.col, wireOn ? b.color.map((c) => 0.3 + c * 0.7) : b.color)
        gl.uniform3fv(u.emi, i === picked ? [0.35, 0.22, 0.05] : [0, 0, 0])
        gl.uniform1f(u.rough, b.rough)
        gl.uniform1f(u.metal, b.metal)
        gl.bindBuffer(gl.ARRAY_BUFFER, wireOn ? b.wire : b.pos)
        gl.enableVertexAttribArray(aP)
        gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 0, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, b.nor)
        gl.enableVertexAttribArray(aN)
        gl.vertexAttribPointer(aN, 3, gl.FLOAT, false, 0, 0)
        if (wireOn) { gl.disableVertexAttribArray(aN); gl.vertexAttrib3f(aN, 0, 1, 0); gl.drawArrays(gl.LINES, 0, b.count * 2) }
        else gl.drawArrays(gl.TRIANGLES, 0, b.count)
      })
    }
    frame()
  }
}


// ---------- her picture, as she is dressed ----------

// Her profile picture is drawn from her own body in what she wears now, once
// per outfit, and kept on the phone. Until it exists the old picture shows.
const PORTRAITS = 'cosmos.phone.portraits'
let portraits = {}
try { portraits = JSON.parse(store.get(PORTRAITS) || '{}') || {} } catch { portraits = {} }
let faceOutfit = null
let drawing = false

function setFace(img) {
  const url = faceOutfit && portraits[faceOutfit]
  if (url) { img.removeAttribute('srcset'); img.src = url } else { img.src = '/her-96.png'; img.srcset = '/her-96.png 1x, /her-192.png 2x' }
}

function showFace() {
  document.querySelectorAll('img.her-face').forEach(setFace)
  const url = faceOutfit && portraits[faceOutfit]
  if (url) document.querySelectorAll('.v-img').forEach((i) => { i.src = url })
}

// outfitSeen is told which outfit she wears; a new one is drawn.
function outfitSeen(id) {
  if (id === faceOutfit) return
  faceOutfit = id
  showFace()
  if (!portraits[id]) drawFace(id)
}

async function drawFace(id) {
  if (drawing) return
  drawing = true
  try {
    const [bytes, mod] = await Promise.all([herModel(), import('/avatar.js')])
    // She may have changed again while this loaded.
    const url = await mod.portrait(bytes, 192)
    portraits[id] = url
    // Keep the few latest only.
    const ids = Object.keys(portraits)
    while (ids.length > 6) delete portraits[ids.shift()]
    store.set(PORTRAITS, JSON.stringify(portraits))
    if (faceOutfit === id) showFace()
  } catch (err) {
    console.warn(`Her picture could not be drawn: ${err && err.message}`)
  } finally {
    drawing = false
    // She may have changed while this was drawn.
    if (faceOutfit && faceOutfit !== id && !portraits[faceOutfit]) drawFace(faceOutfit)
  }
}

// ---------- swipe for the menu ----------

// From the left edge, right opens the menu; left closes it. Only a mostly
// sideways drag counts, so scrolling and selecting text are left alone.
{
  const EDGE = 24
  const FAR = 60
  let t = null
  const blocked = (el) =>
    !$('call').hidden || document.querySelector('.mv-phone') || !$('mind').hidden || !$('sheet').hidden || $('chat').hidden ||
    (el && el.closest && el.closest('textarea, input, .mv-phone'))
  document.addEventListener('touchstart', (e) => {
    t = null
    if (e.touches.length !== 1 || blocked(e.target)) return
    const p = e.touches[0]
    const open = !$('drawer').hidden
    if (!open && p.clientX > EDGE) return
    const sel = window.getSelection && window.getSelection()
    if (sel && !sel.isCollapsed) return
    t = { x: p.clientX, y: p.clientY, open }
  }, { passive: true })
  document.addEventListener('touchmove', (e) => {
    if (!t || e.touches.length !== 1) return
    const p = e.touches[0]
    const dx = p.clientX - t.x
    const dy = p.clientY - t.y
    if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { t = null; return }
    if (Math.abs(dx) < FAR || Math.abs(dx) < 1.5 * Math.abs(dy)) return
    if (!t.open && dx > 0) openMenu()
    else if (t.open && dx < 0) closeMenu()
    t = null
  }, { passive: true })
  document.addEventListener('touchend', () => { t = null }, { passive: true })
  document.addEventListener('touchcancel', () => { t = null }, { passive: true })
}

// ---------- her mind ----------

function meter(label, value, note) {
  const box = el('div', 'meter')
  const l = el('span', 'meter-label', label)
  if (note) l.append(el('em', '', note))
  const track = el('div', 'track')
  track.setAttribute('role', 'meter')
  track.setAttribute('aria-label', label)
  track.setAttribute('aria-valuenow', String(Math.round(value * 100)))
  const fill = el('div', 'fill')
  fill.style.width = `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`
  track.append(fill)
  box.append(l, track)
  return box
}

function section(title, node) {
  const s = el('section', 'mind-sec')
  s.append(el('h3', '', title), node)
  return s
}

function listOf(items, none) {
  if (!items.length) return el('p', 'mind-none', none)
  const ul = el('ul', 'mind-list')
  items.forEach((x) => { const li = el('li', x.hers ? 'hers' : '', x.text); ul.append(li) })
  return ul
}

// Which of her moments the day list shows, and what each is called. The
// talk itself is in the chat; this is what happened inside her.
const moodKinds = { appraisal: 'Felt', noticed: 'Noticed', journal: 'Journal', sleep: 'Sleep', system: '', initiative: 'Reached out' }
const dayShown = 8
let dayAll = false

function strength(x = 0) {
  return x >= 0.7 ? 'strongly' : x >= 0.4 ? 'clearly' : 'a little'
}

function momentRow(e) {
  const li = el('li', 'moment')
  li.append(el('span', 'when', clock(e.at)))
  const body = el('span', 'what')
  const label = moodKinds[e.kind]
  const m = e.meta || {}
  let text = e.text
  if (e.kind === 'appraisal') text = `${m.emotion ? `felt ${m.emotion}, ${strength(m.intensity)}` : e.text}${m.about ? ` · ${m.about}` : ''}`
  if (label && e.kind !== 'appraisal') body.append(el('em', '', label + ' '))
  body.append(document.createTextNode(e.kind === 'appraisal' ? text[0].toUpperCase() + text.slice(1) : text))
  li.append(body)
  return li
}

function drawMind(st, values, day) {
  const m = (st && st.mood) || {}
  $('mind-feeling').textContent = her.awake ? (her.feeling ? her.feeling[0].toUpperCase() + her.feeling.slice(1) : 'Awake') : 'Asleep'
  const body = $('mind-body')
  const feel = el('div')
  feel.append(meter('Warmth', m.warmth || 0), meter('Energy', m.energy || 0), meter('Confidence', m.confidence || 0))
  const rest = el('div')
  const note = m.restless_label ? `${m.restless_label}${m.restless_what ? ' · ' + m.restless_what : ''}` : ''
  rest.append(meter('Restless', m.restless || 0, note))
  if (m.restless_why) rest.append(el('p', 'mind-none', m.restless_why))
  const parts = [section('How she feels', feel), section('Restlessness', rest),
    section('Today', listOf(((st && st.influences) || []).map((text) => ({ text })), 'Nothing in particular is weighing on her or lifting her today.'))]
  if (values) parts.push(section('What she values', listOf(values.filter((v) => v.active !== false).map((v) => ({ text: v.text, hers: v.origin === 'hers' })), 'No values yet.')))
  if (day) {
    // What she means to bring up: waiting for its time, or asked and waiting for an answer.
    const wants = (day.intentions || []).map((i) => ({ text: i.status === 'sent' ? `${i.text} (asked, waiting for an answer)` : `${i.text}${when(i.trigger_at) ? ' · ' + when(i.trigger_at) : ''}` }))
    parts.push(section('On her mind', listOf(wants, 'Nothing she is waiting to bring up.')))
    parts.push(section('Learned today', listOf((day.learned || []).map((x) => ({ text: x.content })), 'Nothing new kept yet today.')))
    const mine = (day.stream || []).filter((e) => e.kind in moodKinds && e.text).reverse()
    const ul = el('ul', 'mind-moments')
    mine.slice(0, dayAll ? mine.length : dayShown).forEach((e) => ul.append(momentRow(e)))
    const box = el('div')
    if (mine.length === 0) box.append(el('p', 'mind-none', 'Nothing has stirred in her yet today.'))
    else box.append(ul)
    if (mine.length > dayShown) {
      const more = el('button', 'more', dayAll ? 'Show fewer' : `Show ${mine.length - dayShown} more`)
      more.type = 'button'
      more.addEventListener('click', () => {
        dayAll = !dayAll
        drawMind(st, values, day)
      })
      box.append(more)
    }
    parts.push(section('Her day', box))
  }
  // A redraw while it is open keeps the reader's place.
  const top = body.scrollTop
  body.replaceChildren(...parts)
  body.scrollTop = top
}

let mindData = null
async function openMind() {
  $('mind').hidden = false
  $('mind-close').focus()
  dayAll = false
  mindData = null
  drawMind(her.state, null, null)
  await refreshMind()
}

// refreshMind reads her day again and redraws it where it is.
async function refreshMind() {
  try {
    const mind = await api('/api/mind').catch((err) => { if (!key) throw err; return null })
    if ($('mind').hidden) return
    if (mind) {
      setState(mind.state)
      mindData = mind
      drawMind(mind.state, mind.values, mind)
      return
    }
    // A core without her day: the meters and values alone.
    const [st, vals] = await Promise.all([api('/api/state'), api('/api/values').catch(() => null)])
    if ($('mind').hidden) return
    setState(st)
    drawMind(st, vals && vals.values ? vals.values : null, null)
  } catch { /* what the page has stays */ }
}

// mindSignal: her feelings or the day moved while her mind is open.
let mindTimer = 0
function mindSignal() {
  if ($('mind').hidden) return
  clearTimeout(mindTimer)
  mindTimer = setTimeout(refreshMind, 400)
}
function closeMind() { $('mind').hidden = true }
$('face-open').addEventListener('click', openMind)
$('face-open').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMind() } })
$('mind-close').addEventListener('click', closeMind)
$('mind-scrim').addEventListener('click', closeMind)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (!$('sheet').hidden) closeSheet()
  else if (!$('mind').hidden) closeMind()
})

// ---------- lists, what is coming up, her memories, her home ----------

// A time as a person says it: today at 14:30, tomorrow, or the date. The
// core's empty time (year 1) is nothing.
function when(at) {
  const d = new Date(at)
  if (!at || d.getFullYear() < 2000) return ''
  const t = new Date()
  const next = new Date()
  next.setDate(t.getDate() + 1)
  const hm = clock(at)
  if (d.toDateString() === t.toDateString()) return `today ${hm}`
  if (d.toDateString() === next.toDateString()) return `tomorrow ${hm}`
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${hm}`
}

function agendaDay(at) {
  const d = new Date(at)
  const next = new Date()
  next.setDate(next.getDate() + 1)
  if (d.toDateString() === new Date().toDateString()) return 'Today'
  if (d.toDateString() === next.toDateString()) return 'Tomorrow'
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
}

const sentence = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : '')
const sheets = {
  claude: { title: 'Talks with Claude', draw: drawClaude, on: ['sessions', 'claude'] },
  books: { title: 'Books', draw: drawBooks, on: ['books'] },
  podcasts: { title: 'Podcasts', draw: drawPodcasts, on: ['podcasts'] },
  voice: { title: 'Her voice', draw: drawVoice, on: [] },
  people: { title: 'People', draw: drawPeople, on: ['people'] },
  proposals: { title: 'Her proposals', draw: drawProposals, on: ['proposals', 'state'] },
  home: { title: 'Her home', draw: drawHome, on: ['room', 'tv', 'state'] },
  lists: { title: 'Lists', draw: drawLists, on: ['lists'] },
  calendar: { title: 'Coming up', draw: drawCalendar, on: ['message'] },
  memories: { title: 'Memories', draw: drawMemories, on: ['memories'] },
}
let sheetName = ''
let sheetTimer = 0

function openSheet(name) {
  closeMenu()
  sheetName = name
  $('sheet-title').textContent = sheets[name].title
  $('sheet-sub').textContent = ''
  $('sheet-error').hidden = true
  $('sheet-body').replaceChildren(el('p', 'mind-none', 'Loading…'))
  $('sheet').hidden = false
  $('sheet-close').focus()
  refreshSheet()
}

function closeSheet() {
  $('sheet').hidden = true
  sheetName = ''
}

function sheetError(err) {
  $('sheet-error').textContent = err ? sayErr(err) : ''
  $('sheet-error').hidden = !err
}

async function refreshSheet() {
  const name = sheetName
  if (!name) return
  try {
    await sheets[name].draw($('sheet-body'))
    if (sheetName === name) sheetError(null)
  } catch (err) {
    if (sheetName !== name) return
    // Nothing drawn yet: say so where the list would be.
    const body = $('sheet-body')
    if (body.children.length === 1 && body.firstChild.classList.contains('mind-none')) body.replaceChildren()
    sheetError(err)
  }
}

// sheetSignal redraws the open sheet when the core says its thing changed.
function sheetSignal(kind) {
  if (!sheetName || !sheets[sheetName].on.includes(kind)) return
  clearTimeout(sheetTimer)
  sheetTimer = setTimeout(refreshSheet, 250)
}

// sheetPut fills the sheet, keeping what was being typed and where it was scrolled to.
function sheetPut(name, nodes) {
  if (sheetName !== name) return
  const body = $('sheet-body')
  const kept = {}
  body.querySelectorAll('input[data-keep]').forEach((i) => { kept[i.dataset.keep] = { v: i.value, focus: i === document.activeElement } })
  const top = body.scrollTop
  body.replaceChildren(...nodes)
  body.querySelectorAll('input[data-keep]').forEach((i) => {
    const k = kept[i.dataset.keep]
    if (!k) return
    i.value = k.v
    if (k.focus) i.focus()
  })
  body.scrollTop = top
}

// doSheet runs something the person asked for and draws the sheet again,
// or says why it did not work.
async function doSheet(work) {
  sheetError(null)
  try {
    await work()
  } catch (err) {
    sheetError(err)
  }
  await refreshSheet()
}

document.querySelectorAll('[data-sheet]').forEach((b) => b.addEventListener('click', () => openSheet(b.dataset.sheet)))
$('sheet-close').addEventListener('click', closeSheet)
$('sheet-scrim').addEventListener('click', closeSheet)

// ---- lists ----

const startedLists = []

function listAdd(name) {
  const form = el('form', 'list-add')
  const input = el('input')
  input.type = 'text'
  input.placeholder = `Add to ${name}`
  input.setAttribute('aria-label', `Add to ${name}`)
  input.dataset.keep = `add-${name}`
  input.enterKeyHint = 'done'
  input.autocomplete = 'off'
  const add = el('button', 'add', 'Add')
  add.type = 'submit'
  form.append(input, add)
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const text = input.value.trim()
    if (!text) return
    input.value = ''
    doSheet(() => api('/api/lists', { method: 'POST', body: { list: name, text } }))
  })
  return form
}

function listItem(it) {
  const li = el('li', it.done ? 'ticked' : '')
  const box = el('input')
  box.type = 'checkbox'
  box.checked = it.done
  box.id = `item-${it.id}`
  box.addEventListener('change', () => doSheet(() => api(`/api/lists/items/${it.id}`, { method: 'PUT', body: { done: box.checked } })))
  const label = el('label', '', it.text)
  label.htmlFor = box.id
  const x = el('button', 'item-x')
  x.type = 'button'
  x.setAttribute('aria-label', `Remove ${it.text}`)
  x.innerHTML = icon('remove', 20)
  x.addEventListener('click', () => doSheet(() => api(`/api/lists/items/${it.id}`, { method: 'DELETE' })))
  li.append(box, label, x)
  return li
}

async function drawLists() {
  const items = (await api('/api/lists')) || []
  const groups = new Map(startedLists.map((n) => [n, []]))
  for (const it of items) groups.set(it.list, (groups.get(it.list) || []).concat([it]))
  const nodes = []
  if (groups.size === 0) nodes.push(el('p', 'mind-none', `No lists yet. Tell ${her.name} "add milk to the shopping list", or start one below.`))
  for (const [name, all] of groups) {
    const open = all.filter((i) => !i.done)
    const sec = el('section', 'list')
    const head = el('div', 'list-head')
    head.append(el('h3', '', name), el('span', 'sub', open.length === 0 ? 'all done' : `${open.length} to go`))
    const ul = el('ul', 'list-items')
    for (const it of open.concat(all.filter((i) => i.done))) ul.append(listItem(it))
    sec.append(head, ul, listAdd(name))
    nodes.push(sec)
  }
  const fresh = el('form', 'list-add new-list')
  const input = el('input')
  input.type = 'text'
  input.placeholder = 'Start a new list, e.g. packing'
  input.setAttribute('aria-label', 'Name of a new list')
  input.dataset.keep = 'new-list'
  input.autocomplete = 'off'
  const go = el('button', 'add', 'Start')
  go.type = 'submit'
  fresh.append(input, go)
  fresh.addEventListener('submit', (e) => {
    e.preventDefault()
    const name = input.value.trim().toLowerCase()
    if (!name) return
    input.value = ''
    if (!groups.has(name)) startedLists.push(name)
    refreshSheet()
  })
  nodes.push(fresh)
  sheetPut('lists', nodes)
}

// ---- coming up ----

const COMING_DAYS = 14

async function drawCalendar() {
  const items = (await api('/api/calendar')) || []
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  const to = new Date(from)
  to.setDate(to.getDate() + COMING_DAYS + 1)
  const days = new Map()
  for (const it of items.filter((i) => new Date(i.at) >= from && new Date(i.at) < to).sort((a, b) => new Date(a.at) - new Date(b.at))) {
    const key = agendaDay(it.at)
    days.set(key, (days.get(key) || []).concat([it]))
  }
  $('sheet-sub').textContent = 'Today and the next two weeks'
  const nodes = []
  if (days.size === 0) nodes.push(el('p', 'mind-none', `Nothing coming up. Ask ${her.name} to add an event or to remind you of something.`))
  for (const [day, list] of days) {
    const ul = el('ul', 'agenda')
    for (const it of list) {
      const li = el('li')
      li.append(el('span', 'when', it.duration_min === 1440 ? 'all day' : clock(it.at)))
      const what = el('span', 'what', it.title)
      if (it.location) what.append(el('em', '', ` · ${it.location}`))
      const every = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[it.repeat]
      li.append(what, el('span', 'sub', it.kind + (every ? ` · every ${every}` : '')))
      ul.append(li)
    }
    nodes.push(section(day, ul))
  }
  sheetPut('calendar', nodes)
}

// ---- memories ----

let memTab = 'fact'
let memQuery = ''
let memAll = []
let memFull = false
const memCap = 150

async function drawMemories() {
  memAll = ((await api('/api/memories')) || []).filter((m) => (m.kind === 'fact' || m.kind === 'reflection') && !m.archived)
  if (sheetName !== 'memories') return
  const body = $('sheet-body')
  // The search box stays put while the results under it are redrawn.
  let results = body.querySelector('.mem-results')
  if (!results) {
    const search = el('input', 'mem-search')
    search.type = 'search'
    search.placeholder = 'Search what she knows'
    search.setAttribute('aria-label', 'Search memories')
    search.value = memQuery
    search.addEventListener('input', () => {
      memQuery = search.value
      memFull = false
      memList()
    })
    const tabs = el('div', 'segments mem-tabs')
    tabs.setAttribute('role', 'group')
    tabs.setAttribute('aria-label', 'Which memories')
    for (const [t, label] of [['fact', 'Facts'], ['reflection', 'Reflections']]) {
      const b = el('button', '', label)
      b.type = 'button'
      b.dataset.tab = t
      b.addEventListener('click', () => {
        memTab = t
        memFull = false
        memList()
      })
      tabs.append(b)
    }
    results = el('div', 'mem-results')
    body.replaceChildren(search, tabs, results)
  }
  memList()
}

function memList() {
  const body = $('sheet-body')
  const results = body.querySelector('.mem-results')
  if (!results) return
  body.querySelectorAll('.mem-tabs button').forEach((b) => {
    const n = memAll.filter((m) => m.kind === b.dataset.tab).length
    b.textContent = `${b.dataset.tab === 'fact' ? 'Facts' : 'Reflections'} ${n}`
    b.setAttribute('aria-pressed', String(b.dataset.tab === memTab))
  })
  const q = memQuery.trim().toLowerCase()
  const shown = memAll.filter((m) => m.kind === memTab && (!q || `${m.content} ${m.category}`.toLowerCase().includes(q)))
  $('sheet-sub').textContent = `${shown.length} ${shown.length === 1 ? 'memory' : 'memories'}${q ? ' match' : ''}`
  const nodes = []
  if (shown.length === 0) {
    nodes.push(el('p', 'mind-none', q ? `Nothing she knows matches “${memQuery.trim()}”.` : memTab === 'fact' ? 'Nothing yet. She picks things up as you talk.' : 'No reflections yet. They come from sleep.'))
  } else {
    // Facts by what they are about; reflections newest first.
    const rows = memTab === 'fact' ? shown : shown.slice().reverse()
    const cut = memFull ? rows : rows.slice(0, memCap)
    const groups = new Map()
    for (const m of cut) {
      const g = memTab === 'fact' ? m.category || 'other' : ''
      groups.set(g, (groups.get(g) || []).concat([m]))
    }
    for (const g of [...groups.keys()].sort()) {
      const ul = el('ul', 'mem-list')
      for (const m of groups.get(g)) {
        const li = el('li')
        li.append(el('span', 'mem-content', m.content), el('span', 'sub', `learned ${whenLabel(m.created_at)}`))
        ul.append(li)
      }
      nodes.push(g ? section(g, ul) : ul)
    }
    if (cut.length < rows.length) {
      const more = el('button', 'more', `Show all ${rows.length}`)
      more.type = 'button'
      more.addEventListener('click', () => {
        memFull = true
        memList()
      })
      nodes.push(more)
    }
  }
  results.replaceChildren(...nodes)
}

// ---- her home ----

let going = '' // the outfit she is walking to change into
let homeNote = ''

// The colours of each outfit's little figure, as on the desk's wardrobe card.
const OUTFIT_COLOURS = {
  'space-suit': ['#d8dbe4', '#9aa0b2'], 'outfit-1105': ['#f1f0ec', '#2b3042'], 'outfit-25': ['#2a2a2e', '#121214'],
  'long-hair': ['#eef2f8', '#c9a95a'], dress: ['#b3202e', '#5e0f18'],
}
function figure(id) {
  const [a, b] = OUTFIT_COLOURS[id] || ['#8b95b3', '#4a5372']
  const f = el('i', 'fig')
  f.style.background = `linear-gradient(${a}, ${b})`
  f.setAttribute('aria-hidden', 'true')
  return f
}

async function drawHome() {
  const room = await api('/api/room')
  if (sheetName !== 'home') return
  const nodes = []
  const c = room.clarke || {}
  // Where she is and what she is doing.
  const where = el('div', 'home-now')
  where.append(el('strong', '', c.doing ? sentence(c.doing) : `${her.name} is here`))
  const sub = [c.room ? `in the ${c.room}` : '', c.looking ? `looking at the ${c.looking}` : ''].filter(Boolean).join(' · ')
  if (sub) where.append(el('span', 'sub', sub))
  if (room.mug && room.mug.spot) where.append(el('span', 'sub', room.mug.spot === 'hand' ? 'Her mug is in her hand' : `Her mug is on the ${room.mug.spot}`))
  nodes.push(section('Right now', where))

  // Her TV, and a way to switch it off.
  const tv = room.tv
  const tvBox = el('div', 'home-tv')
  if (tv) {
    const t = el('div', 'tv-text')
    t.append(el('strong', '', tv.series ? `${tv.series} · ${tv.title}` : tv.title + (tv.year ? ` (${tv.year})` : '')))
    t.append(el('span', 'sub', `${tv.by === 'thomas' ? 'You put it on' : `${her.name} put it on`} · since ${clock(tv.started_at)}`))
    const stop = el('button', 'stop', 'Stop')
    stop.type = 'button'
    stop.addEventListener('click', () => doSheet(() => api('/api/tv/stop', { method: 'POST' })))
    tvBox.append(t, stop)
  } else tvBox.append(el('p', 'mind-none', 'The TV is off.'))
  const tvWrap = el('div', 'home-tvwrap')
  tvWrap.append(tvBox, tvSearch())
  nodes.push(section('On her TV', tvWrap))

  // Her wardrobe: tap an outfit and she walks over and puts it on.
  const now = room.outfit
  if (going && now && now.id === going) going = ''
  const all = room.wardrobe || []
  const ward = el('div', 'home-ward')
  if (now) {
    const row = el('div', 'ward-row now')
    const words = (all.find((o) => o.id === now.id) || {}).words
    const t = el('span', 'tv-text')
    t.append(el('strong', '', now.name), el('span', 'sub', `${words ? sentence(words) + '. ' : ''}Wearing it now.`))
    row.append(figure(now.id), t)
    ward.append(row)
    // The portrait follows what she wears, even before the core says so itself.
    if (now.id !== faceOutfit) outfitSeen(now.id)
  }
  const goingTo = all.find((o) => o.id === going)
  if (goingTo) ward.append(el('p', 'home-going', `Walking to her wardrobe to put on the ${goingTo.name.toLowerCase()}…`))
  if (homeNote) ward.append(el('p', 'error', homeNote))
  for (const o of all.filter((x) => !now || x.id !== now.id)) {
    const row = el('button', 'ward-row pick' + (o.id === going ? ' going' : ''))
    row.type = 'button'
    row.disabled = !!going
    const t = el('span', 'tv-text')
    t.append(el('strong', '', o.name), el('span', 'sub', sentence(o.words) + '.'))
    row.append(figure(o.id), t, el('span', 'wear', o.id === going ? 'Changing…' : 'Wear'))
    row.addEventListener('click', () => {
      going = o.id
      homeNote = ''
      api('/api/wardrobe/wear', { method: 'POST', body: { outfit: o.id } })
        .catch((err) => { going = ''; homeNote = sayErr(err) })
        .then(() => refreshSheet())
      refreshSheet()
    })
    ward.append(row)
  }
  nodes.push(section('Wardrobe', ward))
  sheetPut('home', nodes)
}

// ---- pictures that are gone ----

// An image the Mac can no longer give (an expired picture) shows a plain
// placeholder instead of the browser's broken-image mark. Load errors do not
// bubble, so this listens on the way down.
const GONE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#1a2033"/><g fill="none" stroke="#7d879b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="10" y="12" width="28" height="24" rx="3"/><path d="M10 30l8-8 7 7 5-5 8 8"/><circle cx="31" cy="19" r="2"/></g></svg>')
document.addEventListener('error', (e) => {
  const img = e.target
  if (!(img instanceof HTMLImageElement) || img.dataset.gone) return
  img.dataset.gone = '1'
  img.removeAttribute('srcset')
  img.classList.add('gone')
  img.src = GONE
}, true)

// enlarge shows a picture full size until it is tapped.
function enlarge(src, alt) {
  const ov = el('button', 'fullpic')
  ov.type = 'button'
  ov.setAttribute('aria-label', 'Close the picture')
  const img = el('img')
  img.src = src
  img.alt = alt
  ov.append(img)
  ov.addEventListener('click', () => ov.remove())
  document.body.append(ov)
}

function facePic(id, size, alt) {
  const src = `/api/images/${id}?key=${encodeURIComponent(key)}`
  const b = el('button', 'face-pic')
  b.type = 'button'
  b.style.width = b.style.height = `${size}px`
  b.setAttribute('aria-label', `Enlarge: ${alt}`)
  const img = el('img')
  img.alt = alt
  img.loading = 'lazy'
  img.src = src
  b.append(img)
  b.addEventListener('click', () => { if (!img.classList.contains('gone')) enlarge(src, alt) })
  return b
}

// ---- "who is this?" ----

const faceKinds = ['son', 'daughter', 'partner', 'friend', 'family', 'colleague', 'guest']
const faceSettled = new Map() // subject -> what was said, once it is answered
const faceChecked = new Map() // subject -> when the Mac was last asked if it still is a question

// faceAsk is her question about a face she does not know (subject
// "faces:<group>") or half knows ("maybe:<face>"), with the picture and
// the answers the desk has.
function faceAsk(subject, image) {
  const [kind, id] = subject.split(':')
  const box = el('div', 'face-ask')
  const side = el('div', 'face-answers')
  box.append(facePic(image, 96, 'The face she is asking about'), side)
  const done = (text) => {
    faceSettled.set(subject, text)
    side.replaceChildren(el('p', 'face-done', text))
  }
  const problem = el('p', 'error')
  const answer = async (body, said) => {
    problem.hidden = true
    try {
      await api(kind === 'maybe' ? `/api/faces/maybe/${id}` : `/api/faces/groups/${id}`, { method: 'POST', body })
      done(said)
      sheetSignal('people')
    } catch (err) {
      problem.textContent = sayErr(err)
      problem.hidden = false
    }
  }
  const chip = (text, fn, pressed) => {
    const b = el('button', 'chip', text)
    b.type = 'button'
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed))
    b.addEventListener('click', fn)
    return b
  }
  if (faceSettled.has(subject)) { done(faceSettled.get(subject)); return box }
  if (kind === 'maybe') {
    const row = el('div', 'chips')
    row.append(chip('yes', () => answer({ yes: true }, 'Thanks. She is surer now.')), chip('no', () => answer({ yes: false }, 'Not them. She will ask about them as someone new.')))
    side.append(row, problem)
  } else {
    let relationship = ''
    const name = el('input')
    name.placeholder = 'Their name'
    name.setAttribute('aria-label', 'Their name')
    name.autocomplete = 'off'
    const form = el('form', 'face-name')
    const go = el('button', 'add', "That's them")
    go.type = 'submit'
    form.append(name, go)
    const rel = el('div', 'chips')
    rel.hidden = true
    const drawRel = () => {
      rel.replaceChildren(...faceKinds.map((k) => chip(k, () => { relationship = relationship === k ? '' : k; drawRel() }, relationship === k)))
    }
    drawRel()
    name.addEventListener('input', () => { rel.hidden = !name.value.trim() })
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const who = name.value.trim()
      if (who) answer({ name: who, relationship }, `That was ${who}. She will know them next time.`)
    })
    const known = el('div', 'chips')
    const pick = el('div', 'chips')
    pick.hidden = true
    known.append(
      chip("that's me", () => answer({ person_id: -1 }, `That was you, ${her.state && her.state.user ? her.state.user : 'you'}.`)),
      chip('someone she knows…', async () => {
        pick.hidden = !pick.hidden
        if (pick.hidden || pick.children.length) return
        try {
          const people = (await api('/api/people')) || []
          pick.replaceChildren(...people.map((p) => chip(p.name, () => answer({ person_id: p.id }, `That was ${p.name}.`))))
        } catch (err) {
          problem.textContent = sayErr(err)
          problem.hidden = false
        }
      }),
      chip("don't remember them", () => answer({ forget: true }, 'Forgotten. The pictures are deleted.')))
    side.append(form, rel, known, pick, problem)
  }
  problem.hidden = true
  // Whether it is still a question: an answer given before is not asked again.
  if (!faceChecked.has(subject) || Date.now() - faceChecked.get(subject) > 30000) {
    faceChecked.set(subject, Date.now())
    const settled = kind === 'maybe'
      ? api(`/api/faces/${id}`).then((f) => f.status !== 'maybe', () => true)
      : api('/api/faces/unknown').then((gs) => !(gs || []).some((g) => g.id === Number(id)), () => false)
    settled.then((yes) => { if (yes && box.isConnected) done('Answered.') })
  }
  return box
}

// ---- her proposals ----

const proposalKind = { value: 'a value', writing: 'how I write', planning: 'how I plan', bug: 'a bug I noticed' }
function planWords(mode, intent) {
  if (mode === 'once') return `Plan ${intent} requests in one go, up front.`
  if (mode === 'steps') return `Plan ${intent} requests one step at a time.`
  return `Choose for each ${intent} request.`
}
// What the change is, and what stands now, as the desk's Sleep screen says it.
function proposalSides(p) {
  if (p.kind === 'planning') return { now: planWords(p.before, p.target), next: planWords(p.after, p.target) }
  if (p.kind === 'value' && p.target === 'new') return { now: 'Not one of my values yet.', next: p.after }
  if (p.kind === 'writing') return { now: 'No rule about this yet.', next: p.after }
  if (p.kind === 'bug') return { now: 'Approving puts it on the cosmos platform tasks list.', next: p.after }
  return { now: p.before, next: p.after }
}

async function drawProposals() {
  const data = await api('/api/sleep')
  const list = (data && data.pending) || []
  if (sheetName !== 'proposals') return
  pendingProposals = list.length
  badge()
  $('sheet-sub').textContent = list.length ? `${list.length} waiting for your yes` : ''
  const nodes = []
  if (list.length === 0) nodes.push(el('p', 'mind-none', `Nothing ${her.name} wants to change.`))
  for (const p of list) {
    const { now, next } = proposalSides(p)
    const card = el('article', 'proposal')
    card.append(el('span', 'kind', proposalKind[p.kind] || p.kind), el('p', 'next', next), el('p', 'sub', `Now: ${now}`))
    if (p.reason) card.append(el('p', 'sub', `Why: ${p.reason}`))
    const row = el('div', 'actions')
    const yes = el('button', 'accept', 'Accept')
    const no = el('button', 'decline', 'Decline')
    for (const [b, approve] of [[yes, true], [no, false]]) {
      b.type = 'button'
      b.addEventListener('click', () => {
        yes.disabled = no.disabled = true
        doSheet(() => api(`/api/proposals/${p.id}`, { method: 'POST', body: { approve } }))
      })
    }
    row.append(yes, no)
    card.append(row)
    nodes.push(card)
  }
  sheetPut('proposals', nodes)
}

// ---- people ----

let personOpen = 0

async function drawPeople() {
  const [people, strangers] = await Promise.all([api('/api/people'), api('/api/faces/unknown').catch(() => [])])
  if (sheetName !== 'people') return
  const list = (people || []).slice().sort((a, b) => b.closeness - a.closeness)
  const open = list.find((p) => p.id === personOpen)
  if (open) return drawPerson(open)
  personOpen = 0
  $('sheet-sub').textContent = `${list.length} ${list.length === 1 ? 'person' : 'people'}`
  const nodes = []
  const groups = strangers || []
  if (groups.length) {
    // Faces she has seen and cannot place: answer them here.
    const box = el('div', 'strangers')
    for (const g of groups) box.append(faceAsk(`faces:${g.id}`, g.cover))
    nodes.push(section('Faces to name', box))
  }
  if (list.length === 0) nodes.push(el('p', 'mind-none', `${her.name} does not know anyone yet. She learns names as you talk.`))
  const ul = el('ul', 'people')
  for (const p of list) {
    const row = el('button', 'person')
    row.type = 'button'
    const top = el('span', 'top')
    top.append(el('strong', '', p.name), el('span', 'sub', p.relationship ? `${p.relationship} · ${closenessWord(p.closeness)}` : 'not sure yet'))
    row.append(top)
    const line = p.notes || (p.heard ? `You said: ${p.heard}` : '')
    if (line) row.append(el('span', 'line', line))
    row.addEventListener('click', () => { personOpen = p.id; refreshSheet() })
    ul.append(row)
  }
  if (list.length) nodes.push(ul)
  sheetPut('people', nodes)
}

function closenessWord(c) {
  return c >= 0.8 ? 'very close' : c >= 0.6 ? 'close' : c >= 0.4 ? 'familiar' : 'distant'
}

// drawPerson is one person: how they are known, and their pictures, if any.
async function drawPerson(p) {
  const faces = (await api(`/api/people/${p.id}/faces`).catch(() => [])) || []
  if (sheetName !== 'people') return
  $('sheet-sub').textContent = ''
  const back = el('button', 'more', '‹ People')
  back.type = 'button'
  back.addEventListener('click', () => { personOpen = 0; refreshSheet() })
  const nodes = [back]
  const card = el('div', 'home-now')
  card.append(el('strong', '', p.name))
  card.append(el('span', 'sub', [p.relationship || 'not sure yet', closenessWord(p.closeness)].join(' · ')))
  if ((p.aliases || []).length) card.append(el('span', 'sub', `Also called ${p.aliases.join(', ')}`))
  if (p.last_mentioned && new Date(p.last_mentioned).getFullYear() > 2000) card.append(el('span', 'sub', `Last mentioned ${whenLabel(p.last_mentioned)}`))
  nodes.push(card)
  if (p.notes) nodes.push(section('What she knows', el('p', 'notes', p.notes)))
  const pics = el('div', 'face-row')
  for (const f of faces) pics.append(facePic(f.image_id, 84, `${p.name}, ${whenLabel(f.at)}`))
  nodes.push(section('Pictures', faces.length ? pics : el('p', 'mind-none', 'No pictures of them.')))
  sheetPut('people', nodes)
}

// ---- her TV: put something on ----

let tvQuery = ''
let tvFound = null // what the last search found, or null
let tvNote = '' // why a search or a play did not work
let tvTimer = 0

// tvSearch is the search box under the TV: type, see posters, tap to play.
function tvSearch() {
  const box = el('div', 'tv-search')
  const input = el('input')
  input.type = 'search'
  input.placeholder = 'Search her Jellyfin'
  input.setAttribute('aria-label', 'Search her Jellyfin')
  input.dataset.keep = 'tv-q'
  input.autocomplete = 'off'
  input.value = tvQuery
  const results = el('div', 'tv-results')
  const note = el('p', 'error')
  const draw = () => {
    note.textContent = tvNote
    note.hidden = !tvNote
    if (tvFound === null) return results.replaceChildren()
    if (tvFound.length === 0) return results.replaceChildren(el('p', 'mind-none', `Nothing in her library matches “${tvQuery.trim()}”.`))
    results.replaceChildren(...tvFound.map((it) => tvItem(it, draw)))
  }
  input.addEventListener('input', () => {
    tvQuery = input.value
    clearTimeout(tvTimer)
    if (!tvQuery.trim()) { tvFound = null; tvNote = ''; return draw() }
    tvTimer = setTimeout(async () => {
      const asked = tvQuery
      try {
        const r = await api(`/api/jellyfin/search?q=${encodeURIComponent(asked.trim())}`)
        if (asked !== tvQuery) return
        tvFound = (r && r.items) || []
        tvNote = ''
      } catch (err) {
        if (asked !== tvQuery) return
        tvFound = null
        // The Mac says why: most often that Jellyfin is not connected there.
        tvNote = unreachable(err) ? 'The Mac is not answering.' : /connect|jellyfin|library|sign/i.test(err.message) ? `Jellyfin is not connected on the Mac (${err.message}).` : err.message
      }
      draw()
    }, 300)
  })
  box.append(input, note, results)
  draw()
  return box
}

function tvItem(it, draw) {
  const row = el('div', 'tv-item')
  const poster = el('div', 'tv-poster')
  if (it.poster) {
    const img = el('img')
    img.alt = ''
    img.loading = 'lazy'
    img.src = `${it.poster}?key=${encodeURIComponent(key)}`
    poster.append(img)
  }
  const text = el('div', 'tv-text')
  text.append(el('strong', '', it.series ? `${it.series} · ${it.title}` : it.title))
  const kind = it.kind === 'Movie' ? 'Film' : it.kind === 'Episode' ? 'Episode' : 'Video'
  const mins = it.runtime_min ? (it.runtime_min >= 60 ? `${Math.floor(it.runtime_min / 60)} h ${it.runtime_min % 60} m` : `${it.runtime_min} m`) : ''
  text.append(el('span', 'sub', [kind, it.year, mins].filter(Boolean).join(' · ')))
  const play = el('button', 'stop', 'Play')
  play.type = 'button'
  play.addEventListener('click', async () => {
    play.disabled = true
    try {
      await api('/api/tv/play', { method: 'POST', body: { item_id: it.id } })
      tvQuery = ''
      tvFound = null
      tvNote = ''
      refreshSheet()
    } catch (err) {
      tvNote = sayErr(err)
      play.disabled = false
      draw()
    }
  })
  row.append(poster, text, play)
  return row
}

// ---- her voice ----

async function drawVoice() {
  const data = await api('/api/voices')
  const nodes = []
  if (data.missing) nodes.push(el('p', 'mind-none', `Her own voice is not ready (${data.missing}), so she uses the Mac's built-in one.`))
  const list = el('div', 'vopts')
  list.setAttribute('role', 'radiogroup')
  list.setAttribute('aria-label', 'Her voice')
  for (const v of data.voices || []) {
    const on = v.id === data.current
    const row = el('button', 'vopt' + (on ? ' on' : ''))
    row.type = 'button'
    row.setAttribute('role', 'radio')
    row.setAttribute('aria-checked', String(on))
    const [name, ...rest] = v.label.split(' · ')
    const t = el('span', 'tv-text')
    t.append(el('strong', '', name), el('span', 'sub', rest.join(' · ')))
    row.append(t, el('span', 'wear', on ? 'Her voice' : 'Use'))
    row.addEventListener('click', () => { if (!on) doSheet(() => api('/api/voices', { method: 'PUT', body: { voice: v.id } })) })
    list.append(row)
  }
  nodes.push(list)
  sheetPut('voice', nodes)
}

// ---- books ----

const bookWords = { waiting: 'not read', queued: 'tonight', opening: 'reading', reading: 'reading', digesting: 'reading', thinking: 'reading', done: 'read', failed: 'did not work' }

async function drawBooks() {
  const view = await api('/api/books')
  const books = (view && view.books) || []
  if (sheetName !== 'books') return
  const nodes = []
  if (view && view.enabled === false) nodes.push(el('p', 'mind-none', 'Reading is turned off on the Mac.'))
  if (books.length === 0) nodes.push(el('p', 'mind-none', 'No books on her shelf yet. Add them from the Mac.'))
  const ul = el('ul', 'shelf')
  for (const b of books) {
    const li = el('li', 'book')
    const cover = el('div', 'cover')
    if (b.has_cover) {
      const img = el('img')
      img.alt = ''
      img.loading = 'lazy'
      img.src = `/api/books/${b.id}/cover?key=${encodeURIComponent(key)}`
      cover.append(img)
    } else cover.append(el('span', '', (b.title || '?')[0]))
    const text = el('div', 'tv-text')
    text.append(el('strong', '', b.title))
    if (b.author) text.append(el('span', 'sub', b.author))
    const state = bookWords[b.status] || b.status
    text.append(el('span', 'pill ' + (state === 'reading' ? 'live' : b.status), b.status === 'failed' && b.error ? b.error : state))
    if (b.status === 'waiting' || b.status === 'failed') {
      const go = el('button', 'stop', b.status === 'failed' ? 'Try again' : 'Read this next')
      go.type = 'button'
      go.addEventListener('click', () => doSheet(() => api(`/api/books/${b.id}/read`, { method: 'POST' })))
      text.append(go)
    }
    li.append(cover, text)
    ul.append(li)
  }
  if (books.length) nodes.push(ul)
  sheetPut('books', nodes)
}

// ---- podcasts ----

const episodeWords = { waiting: 'not heard', queued: 'queued for tonight', downloading: 'listening', transcribing: 'listening', reading: 'listening', thinking: 'listening', done: 'heard', failed: 'did not work' }
let showOpen = 0

async function drawPodcasts() {
  const view = await api('/api/podcasts')
  if (sheetName !== 'podcasts') return
  const feeds = (view && view.feeds) || []
  const feed = feeds.find((f) => f.id === showOpen)
  if (feed) return drawShow(feed)
  showOpen = 0
  $('sheet-sub').textContent = ''
  const nodes = []
  if (view && view.enabled === false) nodes.push(el('p', 'mind-none', 'Podcasts are turned off on the Mac.'))
  if (feeds.length === 0) nodes.push(el('p', 'mind-none', 'She does not follow any shows yet.'))
  const ul = el('ul', 'shelf')
  for (const f of feeds) {
    const row = el('button', 'book show')
    row.type = 'button'
    row.append(showArt(f))
    const text = el('div', 'tv-text')
    text.append(el('strong', '', f.title))
    const heard = (view.listened || {})[f.id] || 0
    const unheard = (view.unheard || {})[f.id] || 0
    text.append(el('span', 'sub', `${heard} heard · ${unheard} not yet`))
    row.append(text)
    row.addEventListener('click', () => { showOpen = f.id; refreshSheet() })
    ul.append(row)
  }
  if (feeds.length) nodes.push(ul)
  sheetPut('podcasts', nodes)
}

function showArt(f) {
  const art = el('div', 'cover')
  if (f.has_art) {
    const img = el('img')
    img.alt = ''
    img.loading = 'lazy'
    img.src = `/api/podcasts/feeds/${f.id}/art?key=${encodeURIComponent(key)}`
    art.append(img)
  } else art.append(el('span', '', (f.title || '?')[0]))
  return art
}

// drawShow lists one show's episodes, newest first.
async function drawShow(f) {
  const eps = ((await api(`/api/podcasts/feeds/${f.id}/episodes`)) || []).slice().sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
  if (sheetName !== 'podcasts') return
  $('sheet-sub').textContent = f.title
  const back = el('button', 'more', '‹ Podcasts')
  back.type = 'button'
  back.addEventListener('click', () => { showOpen = 0; refreshSheet() })
  const nodes = [back]
  if (eps.length === 0) nodes.push(el('p', 'mind-none', 'No episodes here.'))
  const ul = el('ul', 'shelf episodes')
  for (const e of eps) {
    const li = el('li', 'episode')
    const text = el('div', 'tv-text')
    text.append(el('strong', '', e.title))
    const mins = e.duration_sec ? `${Math.round(e.duration_sec / 60)} min` : ''
    text.append(el('span', 'sub', [whenLabel(e.published_at), mins].filter(Boolean).join(' · ')))
    const word = episodeWords[e.status] || e.status
    text.append(el('span', 'pill ' + (word === 'listening' ? 'live' : e.status), e.status === 'failed' && e.error ? e.error : word))
    if (e.status === 'waiting' || e.status === 'failed') {
      const go = el('button', 'stop', 'Listen')
      go.type = 'button'
      go.addEventListener('click', () => doSheet(() => api(`/api/podcasts/episodes/${e.id}/listen`, { method: 'POST' })))
      text.append(go)
    }
    li.append(text)
    ul.append(li)
  }
  nodes.push(ul)
  sheetPut('podcasts', nodes)
}

// ---- her talks with Claude ----

// The conversations she has had with Claude about what she built, newest
// first, closed ones too. The phone reads them and cannot write in them.
let talkOpen = 0
const talkWords = { talking: 'talking now', done: 'finished', failed: 'did not work' }

async function drawClaude() {
  const data = await api('/api/claude')
  if (sheetName !== 'claude') return
  const talks = (data && data.talks) || []
  const open = talkOpen ? talks.find((x) => x.id === talkOpen) : null
  if (open) return drawTalk(open)
  talkOpen = 0
  $('sheet-sub').textContent = 'Between her and Claude. You can read them here.'
  const nodes = []
  if (talks.length === 0) {
    nodes.push(el('p', 'mind-none', data && data.available === false ? 'Claude is not set up on the Mac, so she has no talks with it.' : `${her.name} has not talked with Claude yet.`))
  }
  const ul = el('ul', 'shelf')
  for (const x of talks) {
    const row = el('button', 'book show')
    row.type = 'button'
    const t = el('div', 'tv-text')
    t.append(el('strong', '', x.title || 'A talk with Claude'))
    t.append(el('span', 'pill ' + (x.status === 'talking' ? 'live' : x.status), x.status === 'failed' && x.error ? x.error : talkWords[x.status] || x.status))
    const lines = (x.lines || []).length
    t.append(el('span', 'sub', `${talkDates(x)} · ${lines} line${lines === 1 ? '' : 's'}`))
    row.append(t)
    row.addEventListener('click', () => { talkOpen = x.id; refreshSheet() })
    ul.append(row)
  }
  if (talks.length) nodes.push(ul)
  sheetPut('claude', nodes)
}

// talkDates: when it began, and when it ended if it has.
function talkDates(x) {
  const began = whenLabel(x.started_at)
  const ended = x.ended_at && new Date(x.ended_at).getFullYear() > 2000 && x.status !== 'talking' ? whenLabel(x.ended_at) : ''
  return ended && ended !== began ? `${began} to ${ended}` : began
}

function drawTalk(x) {
  $('sheet-sub').textContent = x.title || 'A talk with Claude'
  const back = el('button', 'more', '‹ Talks')
  back.type = 'button'
  back.addEventListener('click', () => { talkOpen = 0; refreshSheet() })
  const thread = el('div', 'talk-thread')
  for (const l of x.lines || []) {
    // Her side sits on the left as in the chat; Claude's lines carry its name and colour.
    thread.append(herRow(bubble({ kind: 'claude_talk', text: l.text, at: l.at, meta: { who: l.who } }), false))
  }
  if (x.waiting) thread.append(el('p', 'mind-none', `${x.waiting === 'claude' ? 'Claude' : her.name} is writing…`))
  const nodes = [back, el('p', 'sub', `${talkWords[x.status] || x.status} · ${talkDates(x)}`), thread]
  if (x.shared && x.shared.length) nodes.push(section('What went to Claude', listOf(x.shared.map((f) => ({ text: f })), '')))
  sheetPut('claude', nodes)
}
