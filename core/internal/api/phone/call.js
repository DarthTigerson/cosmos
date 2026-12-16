// A call with her from the phone, voice or video: the desk's call (app/src/
// avatar/call.ts, speech.ts and Avatar.tsx) in plain script. The microphone
// goes to the Mac over one socket and her voice comes back over it; the
// Mac decides when he started and stopped speaking. A paired phone is
// him, so everything said is for her. Uses app.js's helpers ($, el, api,
// key, her, load).
'use strict'

// ---------- icons ----------

const LOCK = 'M7 10.5h10a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1z'
const MIC = 'M12 3.5a3 3 0 0 1 3 3V11a3 3 0 0 1-6 0V6.5a3 3 0 0 1 3-3z'
const SPK = 'M4.5 9.5h3l4.5-4v13l-4.5-4h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z'
const VCAM = 'M4 6.5h10a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5z'
const HANG = 'M3 14.2c5-4.6 13-4.6 18 0l-2 2.4-3.6-1.3-.3-2.6a10 10 0 0 0-6.2 0l-.3 2.6L5 16.6z'
const PHONE = 'M6.8 3.5h2.4l1.4 4-2 1.4a10.5 10.5 0 0 0 6.5 6.5l1.4-2 4 1.4v2.4a2 2 0 0 1-2.2 2A16 16 0 0 1 4.8 5.7a2 2 0 0 1 2-2.2z'
const SCR = 'M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z'
const callIcons = {
  down: { s: 'M6 9.5l6 6 6-6', size: 22 },
  lock: { w: LOCK, s: LOCK + 'M8.8 10.5V8a3.2 3.2 0 0 1 6.4 0v2.5', a: 'M12 14v2.5', size: 14, line: 2 },
  'lock-small': { w: LOCK, s: LOCK + 'M8.8 10.5V8a3.2 3.2 0 0 1 6.4 0v2.5', a: 'M12 14v2.5', size: 12, line: 2.2 },
  mic: { w: MIC, s: MIC + 'M6 11a6 6 0 0 0 12 0M12 17v3.5', a: 'M9 20.5h6' },
  'mic-off': { s: MIC + 'M6 11a6 6 0 0 0 12 0M12 17v3.5M9 20.5h6', a: 'M4.5 4.5l15 15', cls: 'onamber' },
  'mic-off-small': { s: MIC + 'M6 11a6 6 0 0 0 12 0M12 17v3.5', a: 'M4.5 4.5l15 15', cls: 'onamber', size: 18, line: 2.2 },
  speaker: { w: SPK, s: SPK, a: 'M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11' },
  'speaker-on': { s: SPK, a: 'M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11', cls: 'onamber' },
  video: { w: VCAM, s: VCAM, a: 'M15.5 10.5l5-3v9l-5-3' },
  camera: { w: VCAM, s: VCAM + 'M15.5 10.5l5-3v9l-5-3', a: 'M8.8 12a1.3 1.3 0 1 1 0 .01' },
  'camera-off': { s: VCAM + 'M15.5 10.5l5-3v9l-5-3', a: 'M3.5 4l17 16', cls: 'onamber' },
  'cam-off': { w: VCAM, s: VCAM + 'M15.5 10.5l5-3v9l-5-3', a: 'M3.5 4l17 16', size: 26 },
  flip: { w: 'M12 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z', s: 'M5 10.5a7 7 0 0 1 12.6-3.2M19 13.5a7 7 0 0 1-12.6 3.2', a: 'M18 3.8v3.7h-3.7M6 20.2v-3.7h3.7' },
  phone: { w: PHONE, s: PHONE, a: 'M14.5 4a5.5 5.5 0 0 1 5.5 5.5' },
  end: { w: HANG, s: HANG, cls: 'onred', size: 28 },
  'screen-off': { w: SCR, s: SCR + 'M9 20h6M12 16v4', a: 'M9.5 7.5l5 5M14.5 7.5l-5 5', cls: 'warn', size: 22 },
}

function callIcon(name, size) {
  const i = callIcons[name]
  size = size || i.size || 26
  return `<svg class="ic ${i.cls || ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke-width="${i.line || 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    (i.w ? `<path class="wash" d="${i.w}" stroke="none"/>` : '') +
    `<path d="${i.s}" stroke="currentColor"/>` +
    (i.a ? `<path class="ac" d="${i.a}"/>` : '') + '</svg>'
}
document.querySelectorAll('[data-cicon]').forEach((e) => { e.innerHTML = callIcon(e.dataset.cicon) })

// ---------- her voice: speech sounds to mouth shapes (speech.ts) ----------

const SHUT = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
const shapes = {}
const shape = (sounds, s) => { for (const c of sounds) shapes[c] = s }
shape('pbm', {})
shape('fv', { ih: 0.25 })
shape('θð', { ih: 0.3, aa: 0.08 })
shape('tdnlɾɫ', { ih: 0.3, aa: 0.1 })
shape('kgŋxɡ', { aa: 0.22 })
shape('szʃʒ', { ee: 0.3, ih: 0.15 })
shape('ʧʤ', { ou: 0.3, ih: 0.15 })
shape('ɹr', { oh: 0.3, ou: 0.15 })
shape('w', { ou: 0.75 })
shape('j', { ee: 0.5 })
shape('hɦʔ', { aa: 0.18 })
shape('ɑaæ', { aa: 0.95 })
shape('ʌɐ', { aa: 0.6 })
shape('əɜɚɝᵊ', { aa: 0.35, oh: 0.1 })
shape('ɛe', { ee: 0.45, aa: 0.3 })
shape('iɪ', { ee: 0.75, ih: 0.2 })
shape('ɔɒ', { oh: 0.85, aa: 0.15 })
shape('oO', { oh: 0.8 })
shape('uʊ', { ou: 0.9 })
shape('A', { ee: 0.45, aa: 0.4 })
shape('I', { aa: 0.8, ee: 0.2 })
shape('W', { aa: 0.7, ou: 0.3 })
shape('Y', { oh: 0.6, ee: 0.3 })
shape('Q', { oh: 0.5, ou: 0.4 })
const fullMouth = (s) => ({ ...SHUT, ...s })
const mixMouth = (a, b, t) => ({ aa: a.aa + (b.aa - a.aa) * t, ih: a.ih + (b.ih - a.ih) * t, ou: a.ou + (b.ou - a.ou) * t, ee: a.ee + (b.ee - a.ee) * t, oh: a.oh + (b.oh - a.oh) * t })

function timeline(marks) {
  const out = []
  for (const [start, length, sound] of marks) {
    const last = out[out.length - 1]
    if (sound === 'ː' && last) { last.until = start + length; continue }
    if (sound === 'ˈ' || sound === 'ˌ') continue
    const sh = shapes[sound]
    if (sh === undefined) {
      if (length > 0.12) out.push({ at: start, until: start + length, mouth: SHUT })
      continue
    }
    out.push({ at: start, until: start + length, mouth: fullMouth(sh) })
  }
  return out
}

function mouthAt(line, t, from) {
  let i = from
  while (i < line.length - 1 && line[i + 1].at <= t) i++
  const cur = line[i]
  if (!cur || t < cur.at - 0.02) return [SHUT, i]
  const next = line[i + 1]
  if (t >= cur.until) {
    if (next && next.at - t < 0.09) return [mixMouth(SHUT, next.mouth, 0.5), i]
    return [SHUT, i]
  }
  const through = (t - cur.at) / Math.max(0.02, cur.until - cur.at)
  if (next && through > 0.6) return [mixMouth(cur.mouth, next.mouth, ((through - 0.6) / 0.4) * 0.6), i]
  return [cur.mouth, i]
}

// sentences splits text where a listener would hear a break.
function sentences(text) {
  const out = []
  let cur = ''
  for (let i = 0; i < text.length; i++) {
    cur += text[i]
    const ends = '.!?…'.includes(text[i]) || text[i] === '\n'
    const next = text[i + 1]
    if (ends && (next === undefined || next === ' ' || next === '\n') && cur.trim().length > 1) {
      out.push(cur.trim())
      cur = ''
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}
// A sentence with a number or an address in it waits for the finished
// reply: a rewrite can change those.
const risky = /\d|https?:\/\/|www\./i
const sharedLines = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i }

// ---------- the call ----------

let call = null // the call in progress, or null

function newCall(kind) {
  return {
    id: Math.random().toString(36).slice(2) + Date.now().toString(36),
    kind,
    ws: null,
    ctx: null,
    mic: null,
    master: null, // her voice, all of it: louder or not
    level: null, // her voice, ducked while she might be cut off
    louder: false,
    muted: false,
    shown: true, // the call screen, not the chat
    offline: false,
    paused: false, // the app went to the background
    ending: false,
    spent: 0, // ms connected before now
    since: 0, // when this connection opened, or 0
    retries: 0,
    retryTimer: 0,
    tick: 0,
    // Her voice: sentences in order, each asked for as soon as it is known.
    nextId: 0,
    waiting: new Map(),
    queue: [],
    running: false,
    source: null,
    generation: 0,
    frame: 0,
    // What of the reply being written has been said; whether the rest is
    // not to be said (he cut in) or waits for the finished reply.
    said: [],
    hushed: false,
    settling: false,
    // What he said, sent to her one message at a time.
    busy: false,
    queued: [],
    queuedHeard: 0,
    ear: 'listening',
    caption: ['', ''],
    // Video: her figure and his camera.
    face: null,
    faceLoading: null,
    cam: null,
    camOn: true,
    facing: 'user',
  }
}

function socketURL() {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/call?key=${encodeURIComponent(key)}`
}

// startCall is called straight from the tap: iOS gives the microphone
// and lets sound play only from one.
async function startCall(kind) {
  closeCallMenu()
  if (call) { showCall(true); return }
  const c = newCall(kind)
  call = c
  const Ctx = window.AudioContext || window.webkitAudioContext
  c.ctx = new Ctx()
  c.ctx.resume().catch(() => {})
  try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record' } catch { /* not offered */ }
  c.master = c.ctx.createGain()
  c.level = c.ctx.createGain()
  const squash = c.ctx.createDynamicsCompressor() // keeps "louder" from clipping
  c.level.connect(c.master)
  c.master.connect(squash)
  squash.connect(c.ctx.destination)
  $('call').className = 'call ' + kind
  showCall(true)
  drawControls()
  setEar('listening')
  setCaption('')
  c.tick = setInterval(drawTime, 500)
  drawTime()
  try {
    await openMic(c)
  } catch (err) {
    if (call !== c) return
    endCall(true)
    $('send-error').textContent = `${her.name} cannot hear you: the microphone is not allowed for this app. ${err && err.message ? '(' + err.message + ')' : ''}`
    $('send-error').hidden = false
    return
  }
  if (kind === 'video') startVideo(c)
  connect(c)
}

async function openMic(c) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  if (call !== c) { stream.getTracks().forEach((t) => t.stop()); return }
  await c.ctx.audioWorklet.addModule('/mic-worklet.js')
  const source = c.ctx.createMediaStreamSource(stream)
  const node = new AudioWorkletNode(c.ctx, 'cosmos-mic', { numberOfInputs: 1, numberOfOutputs: 0 })
  node.port.onmessage = (e) => {
    // Muted, the track gives silence, so the Mac still hears time pass.
    if (c.ws && c.ws.readyState === WebSocket.OPEN) c.ws.send(e.data.pcm)
  }
  source.connect(node)
  stream.getAudioTracks().forEach((t) => { t.enabled = !c.muted })
  c.mic = { stream, source, node }
}

function closeMic(c) {
  if (!c.mic) return
  c.mic.node.port.onmessage = null
  try { c.mic.source.disconnect(); c.mic.node.disconnect() } catch { /* gone */ }
  c.mic.stream.getTracks().forEach((t) => t.stop())
  c.mic = null
}

function connect(c) {
  clearTimeout(c.retryTimer)
  if (c.ws) { c.ws.onclose = null; try { c.ws.close() } catch { /* gone */ } }
  const ws = new WebSocket(socketURL())
  ws.binaryType = 'arraybuffer'
  c.ws = ws
  $('call-off').classList.add('trying')
  ws.onopen = () => {
    if (call !== c || c.ws !== ws) return
    ws.send(JSON.stringify({ type: 'call', call: c.id, kind: c.kind }))
    c.since = Date.now()
    c.retries = 0
    setOffline(false)
  }
  ws.onmessage = (e) => onDown(c, e.data)
  ws.onclose = () => {
    if (call !== c || c.ws !== ws) return
    if (c.since) c.spent += Date.now() - c.since
    c.since = 0
    for (const w of c.waiting.values()) w.reject(new Error('the call was cut'))
    c.waiting.clear()
    if (c.ending || c.paused) return
    stopSpeaking(c)
    setOffline(true)
    // Tried again by itself for a minute; after that, by the button.
    if (c.retries < 12) {
      c.retries++
      c.retryTimer = setTimeout(() => { if (call === c && c.offline && !c.paused) connect(c) }, 5000)
    } else $('call-off').classList.remove('trying')
  }
}

function callSend(c, v) {
  if (c.ws && c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(v))
}

function onDown(c, data) {
  if (call !== c) return
  if (typeof data !== 'string') {
    // Her voice: a header, then the sound.
    const view = new DataView(data)
    const size = view.getUint32(0, true)
    let head
    try { head = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size))) } catch { return }
    const w = c.waiting.get(head.id)
    if (!w) return
    c.waiting.delete(head.id)
    if (head.error) w.reject(new Error(head.error))
    else w.resolve({ audio: data.slice(4 + size), marks: head.marks || [] })
    return
  }
  let m
  try { m = JSON.parse(data) } catch { return }
  switch (m.type) {
    case 'start':
      // Something began: she goes quieter until it is clear it is him.
      duck(c, true)
      break
    case 'dropped':
    case 'ignored':
    case 'overheard':
      duck(c, false)
      if (!c.running && !c.busy) setEar('listening')
      break
    case 'cut':
      // He is speaking over her: she stops, and leaves the rest unsaid.
      if (!c.running) return
      stopSpeaking(c)
      c.hushed = true
      break
    case 'writing':
      setEar('thinking')
      break
    case 'say':
      if (m.cut || c.running) {
        c.hushed = true
        stopSpeaking(c)
      }
      duck(c, false)
      tell(c, m.text || '', m.heard || 0)
      break
    case 'problem':
      setEar('listening')
      // What the Mac could not do (hear her, say it) is shown for a moment.
      if (m.text) callNote(m.text)
      break
    case 'view':
      showView(c, m.jpeg)
      break
    case 'ended':
      if (c.ws) c.ws.close()
      break
  }
}

// ---------- what he says, to her ----------

async function tell(c, words, heard) {
  if (!words) return
  if (c.busy) {
    c.queued.push(words)
    if (heard) c.queuedHeard = heard
    return
  }
  c.busy = true
  setEar('thinking')
  let text = words
  let from = heard
  while (text && call === c) {
    const body = { text, spoken: true }
    if (from) body.heard = from
    const seen = c.kind === 'video' ? still(c) : null
    if (seen) body.seen = seen
    try {
      await api('/api/message', { method: 'POST', body })
    } catch (err) {
      // The thread shows what arrived; the call says what did not.
      callNote(unreachable(err) ? `The Mac is not answering. ${her.name} did not get that.` : `${her.name} did not get that: ${err.message}`)
    }
    text = c.queued.join(' ')
    from = c.queuedHeard
    c.queued = []
    c.queuedHeard = 0
  }
  c.busy = false
  if (call === c && !c.running) {
    setEar('listening')
    callSend(c, { type: 'idle' })
  }
}

// still is what his camera sees now, as a JPEG no bigger than 768 pixels,
// sent with what he says so that she sees him, as from the desk.
function still(c) {
  const v = $('you')
  if (!c.cam || !c.camOn || !v || v.readyState < 2 || !v.videoWidth) return null
  const scale = Math.min(1, 768 / Math.max(v.videoWidth, v.videoHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(v.videoWidth * scale)
  canvas.height = Math.round(v.videoHeight * scale)
  canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.82)
}

// ---------- her voice ----------

// callSignal hears the core's stream (app.js) while a call is on: she
// says her reply as she writes it, each sentence once the next has begun,
// the last when the reply is finished.
function callSignal(s) {
  const c = call
  if (!c) return
  if (s.kind === 'step') {
    const step = s.data || {}
    if (step.state !== 'running') return
    if (step.name === 'route') {
      c.said = []
      c.hushed = false
      c.settling = false
      if (!c.running) setEar('thinking')
    }
    // A second draft: what of the first was still to come is dropped.
    if ((step.name === 'rewrite' || step.name === 'writer') && c.said.length > 0) {
      stopSpeaking(c)
      c.settling = true
    }
    return
  }
  if (s.kind === 'writing') {
    if (c.hushed || c.settling) return
    const done = sentences((s.data && s.data.text) || '').slice(0, -1)
    for (let i = c.said.length; i < done.length; i++) {
      if (risky.test(done[i])) break
      c.said.push(done[i])
      speak(c, done[i])
    }
    return
  }
  if (s.kind === 'interrupted') {
    setTimeout(() => { if (call === c && !c.running && !c.busy) { setEar('listening'); callSend(c, { type: 'idle' }) } }, 500)
    return
  }
  if (s.kind !== 'message') return
  const m = s.data || {}
  if (m.kind !== 'nova_msg' && m.kind !== 'initiative') return
  const already = c.said
  c.said = []
  c.settling = false
  if (c.hushed) {
    c.hushed = false
    return
  }
  const final = sentences(m.text || '')
  const from = sharedLines(already, final)
  const rest = final.slice(from)
  if (from < already.length && rest.length > 0) {
    stopSpeaking(c)
    speak(c, 'Sorry, let me put that better.')
  }
  for (const line of rest) speak(c, line)
  setTimeout(() => { if (call === c && !c.running && !c.busy) { setEar('listening'); callSend(c, { type: 'idle' }) } }, 500)
}

function speak(c, text) {
  const words = text.trim()
  if (!words || !c.ws || c.ws.readyState !== WebSocket.OPEN) return
  const gen = c.generation
  const id = ++c.nextId
  const sound = new Promise((resolve, reject) => {
    c.waiting.set(id, { resolve, reject })
    callSend(c, { type: 'speak', id, text: words, voice: '' })
  })
  c.queue.push(sound
    .then(async (res) => {
      if (gen !== c.generation) return null
      return { buffer: await c.ctx.decodeAudioData(res.audio), marks: res.marks, text: words, id }
    })
    .catch(() => null))
  if (!c.running) run(c)
}

async function run(c) {
  c.running = true
  const gen = c.generation
  herSpeaking(c, true)
  while (c.queue.length && gen === c.generation) {
    const clip = await c.queue.shift()
    if (clip && gen === c.generation && call === c) await play(c, clip, gen)
  }
  if (gen === c.generation) {
    c.running = false
    herSpeaking(c, false)
  }
}

function play(c, clip, gen) {
  const source = c.ctx.createBufferSource()
  source.buffer = clip.buffer
  source.connect(c.level)
  const line = timeline(clip.marks)
  return new Promise((resolve) => {
    let at = 0
    const started = c.ctx.currentTime
    const tick = () => {
      if (gen !== c.generation) return
      if (c.face && line.length) {
        const [mouth, i] = mouthAt(line, c.ctx.currentTime - started, at)
        at = i
        c.face.setMouth(mouth)
      }
      c.frame = requestAnimationFrame(tick)
    }
    source.onended = () => {
      cancelAnimationFrame(c.frame)
      if (c.face) c.face.setMouth(SHUT)
      if (c.source === source) c.source = null
      resolve()
    }
    c.source = source
    source.start()
    callSend(c, { type: 'played', id: clip.id })
    setCaption(clip.text)
    tick()
  })
}

// stopSpeaking cuts her off and drops whatever she was about to say.
function stopSpeaking(c) {
  c.generation++
  c.queue = []
  cancelAnimationFrame(c.frame)
  try { if (c.source) c.source.stop() } catch { /* ended */ }
  c.source = null
  duck(c, false)
  if (c.face) c.face.setMouth(SHUT)
  if (c.running) {
    c.running = false
    herSpeaking(c, false)
  }
}

function herSpeaking(c, on) {
  callSend(c, { type: 'her', speaking: on })
  if (c.face) c.face.setSpeaking(on)
  if (on) setEar('speaking')
  else {
    setEar(c.busy ? 'thinking' : 'listening')
    if (!c.busy) callSend(c, { type: 'idle' })
  }
}

function duck(c, on) {
  if (!c.level) return
  const g = c.level.gain
  g.cancelScheduledValues(c.ctx.currentTime)
  g.setTargetAtTime(on ? 0.25 : 1, c.ctx.currentTime, 0.05)
}

// callNote says one short thing on the call screen and takes it away again.
let noteTimer = 0
function callNote(text) {
  const box = $('call-note')
  box.textContent = text
  box.hidden = false
  clearTimeout(noteTimer)
  noteTimer = setTimeout(() => { box.hidden = true }, 5000)
}

// ---------- what she sees from her home ----------

// While her phone shows her home, the Mac sends pictures of it. They take the
// place of her drawn face; when none come for a while, her face is back.
const VIEW_GAP = 3000
let viewTimer = 0

function showView(c, jpeg) {
  if (typeof jpeg !== 'string' || !jpeg.startsWith('data:image/') || c.kind !== 'video') return
  const box = $('call').querySelector('.her-video')
  $('her-view').src = jpeg
  box.classList.add('viewing')
  clearTimeout(viewTimer)
  viewTimer = setTimeout(endView, VIEW_GAP)
}

function endView() {
  clearTimeout(viewTimer)
  $('call').querySelector('.her-video').classList.remove('viewing')
  $('her-view').removeAttribute('src')
}

// ---------- his camera and her figure ----------

async function startVideo(c) {
  $('you-tile').hidden = false
  openCamera(c)
  if (c.face || c.faceLoading) return
  const box = $('call').querySelector('.her-video')
  box.classList.remove('ready')
  c.faceLoading = (async () => {
    try {
      const [bytes, mod] = await Promise.all([herModel(), import('/avatar.js')])
      if (call !== c || c.kind !== 'video') return
      const face = await mod.openFace($('her-3d'), bytes)
      if (call !== c || c.kind !== 'video') { face.stop(); return }
      c.face = face
      face.setSpeaking(c.running)
      face.setThinking(c.ear === 'thinking')
      box.classList.add('ready')
    } catch (err) {
      // Her portrait stays in her place.
      console.warn(`Her figure could not be drawn: ${err && err.message}`)
    } finally {
      c.faceLoading = null
    }
  })()
}

function stopVideo(c) {
  endView()
  closeCamera(c)
  $('you-tile').hidden = true
  if (c.face) { c.face.stop(); c.face = null }
  $('call').querySelector('.her-video').classList.remove('ready')
}

async function openCamera(c) {
  closeCamera(c)
  const tile = $('you-tile')
  tile.classList.toggle('front', c.facing === 'user')
  tile.classList.toggle('off', !c.camOn)
  if (!c.camOn) return
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: c.facing, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
    if (call !== c || c.kind !== 'video' || !c.camOn) { stream.getTracks().forEach((t) => t.stop()); return }
    c.cam = stream
    const v = $('you')
    v.srcObject = stream
    v.play().catch(() => {})
  } catch {
    c.camOn = false
    tile.classList.add('off')
    drawControls()
  }
}

function closeCamera(c) {
  if (c.cam) c.cam.getTracks().forEach((t) => t.stop())
  c.cam = null
  $('you').srcObject = null
}

// herModel is her body, kept on the phone and fetched again only when
// the Mac's copy changed.
async function herModel() {
  const url = '/api/her.vrm'
  let cache = null
  let kept = null
  try {
    cache = await caches.open('cosmos-her')
    kept = await cache.match(url)
  } catch { /* no cache here */ }
  const headers = { Authorization: `Bearer ${key}` }
  const tag = kept && kept.headers.get('ETag')
  if (tag) headers['If-None-Match'] = tag
  let res
  try {
    res = await fetch(url, { headers, cache: 'no-store' })
  } catch (err) {
    if (kept) return kept.arrayBuffer()
    throw err
  }
  if (res.status === 304 && kept) return kept.arrayBuffer()
  if (!res.ok) throw new Error(`the Mac answered ${res.status}`)
  const bytes = await res.arrayBuffer()
  if (cache) cache.put(url, new Response(bytes, { headers: { ETag: res.headers.get('ETag') || '', 'Content-Type': 'model/gltf-binary' } })).catch(() => {})
  return bytes
}

// ---------- the screen ----------

function showCall(on) {
  if (!call) on = false
  if (call) call.shown = on
  $('call').hidden = !on
  $('oncall').hidden = on || !call
  if (call && call.face) call.face.pause(!on)
}

function fmt(ms) {
  const s = Math.floor(ms / 1000)
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`
}

function drawTime() {
  const c = call
  if (!c) return
  const t = fmt(c.spent + (c.since ? Date.now() - c.since : 0))
  document.querySelectorAll('.call-time').forEach((e) => { e.textContent = t })
  $('oncall-time').textContent = t
}

function setEar(ear) {
  const c = call
  if (!c) return
  c.ear = ear
  if (c.face) c.face.setThinking(ear === 'thinking')
  const box = $('call-state')
  $('call').classList.toggle('speaking', ear === 'speaking' && !c.offline)
  if (c.offline) {
    box.className = 'v-state warn'
    box.textContent = c.paused ? 'Paused' : "Can't reach the Mac"
    return
  }
  box.className = 'v-state' + (ear === 'listening' ? '' : ' lit')
  box.replaceChildren()
  if (ear === 'speaking') {
    box.innerHTML = '<span class="spot"></span><span class="bars"><i></i><i></i><i></i></span>'
    box.append(el('span', '', `${her.name} is speaking`))
  } else if (ear === 'thinking') {
    box.innerHTML = '<span class="spot"></span><span class="dots"><i></i><i></i><i></i></span>'
    box.append(el('span', '', 'Thinking…'))
  } else box.append(el('span', '', 'Listening…'))
}

// setCaption shows her newest line, the one before it faded.
function setCaption(text) {
  const c = call
  const box = $('call-caption')
  if (!c) return
  if (text) c.caption = [c.caption[1], text]
  else c.caption = ['', '']
  box.querySelector('.cap-old').textContent = c.caption[0] ? '…' + c.caption[0] : ''
  box.querySelector('.cap-new').textContent = c.caption[1]
  box.hidden = !c.caption[1]
}

function setOffline(on) {
  const c = call
  if (!c) return
  c.offline = on
  $('call').classList.toggle('offline', on)
  $('call-off').hidden = !on
  if (on) {
    const at = fmt(c.spent)
    if (c.paused) {
      $('off-title').textContent = 'The call paused while the app was away'
      $('off-body').textContent = `The iPhone stops the microphone in the background. Carry on from ${at}?`
      $('off-retry-text').textContent = 'Carry on'
      $('off-back').textContent = 'End call'
      $('call-off').classList.remove('trying')
    } else {
      $('off-title').textContent = 'The tunnel is off or the Mac is asleep'
      $('off-body').textContent = c.spent > 0 ? `Her voice stopped at ${at}. Trying to reach her again…` : 'Trying to reach her…'
      $('off-retry-text').textContent = 'Try again'
      $('off-back').textContent = 'Back to chat'
    }
  }
  setEar(on ? c.ear : c.running ? 'speaking' : c.busy ? 'thinking' : 'listening')
  drawControls()
  drawTime()
}

function control(name, label, iconName, opts = {}) {
  const b = el('button', 'ctl' + (opts.on ? ' on' : '') + (opts.end ? ' end' : ''))
  b.setAttribute('aria-label', opts.aria || label)
  if (opts.pressed !== undefined) b.setAttribute('aria-pressed', String(opts.pressed))
  const disc = el('span', 'disc')
  disc.innerHTML = callIcon(iconName, opts.end ? (call && call.kind === 'video' ? 25 : 28) : call && call.kind === 'video' ? 23 : 26)
  b.append(disc, el('span', 'ctl-label', label))
  b.addEventListener('click', opts.act)
  return b
}

function drawControls() {
  const c = call
  if (!c) return
  const box = $('call-controls')
  const mute = control('mute', c.muted ? 'Unmute' : 'Mute', c.muted ? 'mic-off' : 'mic', { on: c.muted, pressed: c.muted, act: toggleMute })
  const end = control('end', 'End', 'end', { end: true, aria: 'End the call', act: () => endCall() })
  $('call').classList.toggle('muted', c.muted)
  if (c.kind === 'video') {
    box.replaceChildren(
      mute,
      control('camera', 'Camera', c.camOn ? 'camera' : 'camera-off', { on: !c.camOn, pressed: c.camOn, aria: c.camOn ? 'Turn your camera off' : 'Turn your camera on', act: toggleCamera }),
      control('flip', 'Flip', 'flip', { aria: 'Switch camera', act: flipCamera }),
      control('voice', 'Voice', 'phone', { aria: 'Switch to a voice call', act: () => switchKind('voice') }),
      end)
  } else {
    // A web app cannot choose between the earpiece and the speaker on
    // an iPhone; this makes her voice louder instead.
    box.replaceChildren(
      mute,
      control('louder', 'Louder', c.louder ? 'speaker-on' : 'speaker', { on: c.louder, pressed: c.louder, aria: 'Make her voice louder', act: toggleLouder }),
      control('video', 'Video', 'video', { aria: 'Switch to a video call', act: () => switchKind('video') }),
      end)
  }
}

function toggleMute() {
  const c = call
  if (!c) return
  c.muted = !c.muted
  if (c.mic) c.mic.stream.getAudioTracks().forEach((t) => { t.enabled = !c.muted })
  drawControls()
}

function toggleLouder() {
  const c = call
  if (!c) return
  c.louder = !c.louder
  c.master.gain.setTargetAtTime(c.louder ? 2.2 : 1, c.ctx.currentTime, 0.05)
  drawControls()
}

function toggleCamera() {
  const c = call
  if (!c) return
  c.camOn = !c.camOn
  if (c.camOn) openCamera(c)
  else {
    closeCamera(c)
    $('you-tile').classList.add('off')
  }
  drawControls()
}

function flipCamera() {
  const c = call
  if (!c) return
  c.facing = c.facing === 'user' ? 'environment' : 'user'
  c.camOn = true
  openCamera(c)
  drawControls()
}

// switchKind keeps the same call open and changes what is shown.
function switchKind(kind) {
  const c = call
  if (!c || c.kind === kind) return
  c.kind = kind
  $('call').className = 'call ' + kind + (c.offline ? ' offline' : '') + (c.muted ? ' muted' : '')
  callSend(c, { type: 'call', call: c.id, kind })
  if (kind === 'video') startVideo(c)
  else stopVideo(c)
  setEar(c.ear)
  drawControls()
}

// endCall hangs up: the Mac puts the call in the thread, and the chat
// comes back.
async function endCall(quiet) {
  const c = call
  if (!c) return
  c.ending = true
  clearTimeout(c.retryTimer)
  clearInterval(c.tick)
  stopSpeaking(c)
  if (c.ws && c.ws.readyState === WebSocket.OPEN) {
    const ws = c.ws
    const done = new Promise((resolve) => {
      ws.addEventListener('close', resolve)
      setTimeout(resolve, 1500)
    })
    callSend(c, { type: 'end' })
    await done
    try { ws.close() } catch { /* gone */ }
  } else if (c.ws) {
    c.ws.onclose = null
    try { c.ws.close() } catch { /* gone */ }
  }
  closeMic(c)
  stopVideo(c)
  try { if (navigator.audioSession) navigator.audioSession.type = 'auto' } catch { /* not offered */ }
  c.ctx.close().catch(() => {})
  call = null
  endView()
  $('call-note').hidden = true
  $('call').classList.remove('offline', 'speaking', 'muted')
  $('call-off').hidden = true
  showCall(false)
  if (!quiet) load().catch(() => {})
}

// ---------- the menu, and getting about ----------

function openCallMenu() {
  if (call) { showCall(true); return }
  const bar = $('chat').querySelector('.bar')
  $('call-menu').style.setProperty('--menu-top', bar.getBoundingClientRect().bottom + 'px')
  $('call-menu').hidden = false
  $('call-open').setAttribute('aria-expanded', 'true')
}
function closeCallMenu() {
  $('call-menu').hidden = true
  $('call-open').setAttribute('aria-expanded', 'false')
}

$('call-open').addEventListener('click', () => ($('call-menu').hidden ? openCallMenu() : closeCallMenu()))
$('call-scrim').addEventListener('click', closeCallMenu)
document.querySelectorAll('[data-call]').forEach((b) => b.addEventListener('click', () => startCall(b.dataset.call)))
$('call-down').addEventListener('click', () => showCall(false))
$('oncall').addEventListener('click', () => showCall(true))

$('off-retry').addEventListener('click', async () => {
  const c = call
  if (!c) return
  if (c.paused) {
    // Carried on from a tap, so iOS gives the microphone back.
    c.paused = false
    c.ctx.resume().catch(() => {})
    try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record' } catch { /* not offered */ }
    try {
      await openMic(c)
    } catch {
      endCall()
      return
    }
    if (c.kind === 'video') startVideo(c)
    if (c.face) c.face.pause(false)
  }
  c.retries = 0
  connect(c)
})
$('off-back').addEventListener('click', () => endCall())

// The iPhone stops the microphone when the app goes to the background:
// the call pauses there cleanly, and carries on from a tap.
document.addEventListener('visibilitychange', () => {
  const c = call
  if (!c || document.visibilityState !== 'hidden' || c.paused) return
  c.paused = true
  clearTimeout(c.retryTimer)
  stopSpeaking(c)
  if (c.ws) {
    const ws = c.ws
    if (c.since) c.spent += Date.now() - c.since
    c.since = 0
    c.ws = null
    try { ws.close() } catch { /* gone */ }
  }
  closeMic(c)
  closeCamera(c)
  if (c.face) c.face.pause(true)
  c.ctx.suspend().catch(() => {})
  setOffline(true)
  showCall(true)
})
