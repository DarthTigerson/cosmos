import type { RoomActivity, ShelfBook } from '../types'
import { RoomStage, type RoomId } from './roomStage'
import { tuning } from './body'
import { advance, runSelfTest, type Options } from './labTest'
import { DEFAULT_PLACE } from './house'
import * as THREE from 'three'
import type { HomeItem, Model3D } from '../types'

// A test bench for her room that needs neither Electron nor the core (dev
// only: room-lab.html is not part of the production build). It mounts the
// stage full window with a made-up room view, a made-up sky, no camera feed
// and a few made-up books, and a panel of switches for everything the room is
// told: activity, attending, typing, replying, speaking, looking, where the
// bed and the radio stand, the hour. window.__lab does the same from code.

const OBJECTS: { id: RoomId; name: string; ability: string }[] = [
  { id: 'computer', name: 'Computer', ability: 'Workshop + tools' },
  { id: 'tv', name: 'TV', ability: 'Shows + videos' },
  { id: 'bookshelf', name: 'Bookshelf', ability: 'Books' },
  { id: 'radio', name: 'Radio', ability: 'Podcasts' },
  { id: 'window', name: 'Window', ability: 'Weather' },
  { id: 'mirror', name: 'Mirror', ability: 'Her look' },
  { id: 'wardrobe', name: 'Wardrobe', ability: 'Her clothes' },
  { id: 'bed', name: 'Bed', ability: 'Sleep + journal' },
  { id: 'door', name: 'Door', ability: 'Conversation' },
]
const ACTIVITIES: RoomActivity[] = ['idle', 'talking', 'reading', 'resting', 'asleep', 'watching', 'building', 'chair']

const host = document.getElementById('host')!
const stage = new RoomStage(host, OBJECTS)
stage.onClip = (clip, why) => console.log(`[lab] ${(performance.now() / 1000).toFixed(1)}s clip -> ${clip} (${why})`)
void stage.load('./nova.vrm')

// ---- made-up books: covers drawn on a canvas ----
const TITLES = [
  ['The Left Hand of Darkness', 'Ursula K. Le Guin'], ['Piranesi', 'Susanna Clarke'], ['Braiding Sweetgrass', 'Robin Wall Kimmerer'],
  ['The Dispossessed', 'Ursula K. Le Guin'], ['A Psalm for the Wild-Built', 'Becky Chambers'], ['Annihilation', 'Jeff VanderMeer'],
  ['Gödel, Escher, Bach', 'Douglas Hofstadter'], ['The Overstory', 'Richard Powers'], ['Ficciones', 'Jorge Luis Borges'],
  ['Solaris', 'Stanisław Lem'], ['The Wind-Up Bird Chronicle', 'Haruki Murakami'], ['Invisible Cities', 'Italo Calvino'],
  ['Hyperion', 'Dan Simmons'], ['Station Eleven', 'Emily St. John Mandel'], ['The Years', 'Annie Ernaux'],
]
function makeShelf(read: number, waiting: number, reading: boolean): ShelfBook[] {
  const out: ShelfBook[] = []
  let id = 1
  const add = (status: string, isReading: boolean) => {
    const [title, author] = TITLES[(id - 1) % TITLES.length]
    out.push({ id, title: id > TITLES.length ? `${title} ${Math.ceil(id / TITLES.length)}` : title, author, status, has_cover: id % 4 !== 0, part: 1, parts: 1, reading: isReading })
    id++
  }
  for (let i = 0; i < read; i++) add('done', false)
  if (reading) add('reading', true)
  for (let i = 0; i < waiting; i++) add('queued', false)
  return out
}
function coverBlob(id: number): Promise<string | null> {
  const c = document.createElement('canvas')
  c.width = 240
  c.height = 360
  const g = c.getContext('2d')!
  const hue = (id * 67) % 360
  const grad = g.createLinearGradient(0, 0, 240, 360)
  grad.addColorStop(0, `hsl(${hue} 55% 38%)`)
  grad.addColorStop(1, `hsl(${(hue + 40) % 360} 60% 22%)`)
  g.fillStyle = grad
  g.fillRect(0, 0, 240, 360)
  g.fillStyle = `hsl(${(hue + 180) % 360} 70% 70%)`
  g.beginPath()
  g.arc(120, 120, 46 + (id % 5) * 6, 0, Math.PI * 2)
  g.fill()
  g.fillStyle = '#fff'
  g.font = 'bold 22px sans-serif'
  g.textAlign = 'center'
  g.fillText(`Book ${id}`, 120, 300)
  return new Promise((ok) => c.toBlob((b) => ok(b ? URL.createObjectURL(b) : null)))
}
stage.setCoverUrl(coverBlob)
let books: ShelfBook[] | null = makeShelf(9, 4, true)
stage.setShelf(books)

// ---- made-up sky ----
let hour = 15
const sky = () => stage.setOutside({ sky: 'clear', code: 0, temp_c: 18, wind_kph: 8, rain_mm: 0, at: 'Lab', hour })
sky()

// ---- state and switches ----
const state = { activity: 'idle' as RoomActivity, attending: false, typing: false, thinking: false, replying: false, speaking: false, building: false, looking: null as RoomId | null }
const apply = () => {
  stage.setActivity(state.activity)
  stage.setAttending(state.attending || state.typing || state.replying)
  stage.setTyping(state.typing)
  stage.setReplying(state.replying)
  stage.setThinking(state.thinking)
  stage.setSpeaking(state.speaking)
  stage.setBuilding(state.building)
  stage.setLooking(state.looking)
  paint()
}
const places: Record<string, string> = { ...DEFAULT_PLACE }
const sendPlaces = () => stage.setPlaces({ ...places })
sendPlaces()

let scriptTimer = 0
let scriptOn = false
function stopScript() {
  scriptOn = false
  window.clearTimeout(scriptTimer)
}
// Realistic timings, in seconds, scaled by `speed` (2 is twice as fast).
function runScript(speed = 1) {
  stopScript()
  scriptOn = true
  const S = (s: number) => (s * 1000) / speed
  const steps: [() => void, number][] = [
    [() => Object.assign(state, { activity: 'idle', attending: false, typing: false, replying: false, speaking: false, looking: null }), 40],
    [() => Object.assign(state, { activity: 'talking', attending: true }), 6],
    [() => (state.typing = true), 7],
    [() => Object.assign(state, { typing: false, replying: true }), 5],
    [() => Object.assign(state, { replying: false, speaking: true }), 10],
    [() => (state.speaking = false), 8],
    [() => (state.looking = 'window'), 4],
    [() => (state.looking = null), 6],
    [() => Object.assign(state, { activity: 'reading', attending: false }), 70],
    [() => Object.assign(state, { activity: 'talking', attending: true, typing: true }), 25],
    [() => Object.assign(state, { typing: false, speaking: true }), 8],
    [() => Object.assign(state, { speaking: false, activity: 'resting' }), 25],
    [() => Object.assign(state, { typing: true }), 6],
    [() => Object.assign(state, { typing: false, speaking: true }), 6],
    [() => Object.assign(state, { speaking: false, attending: false, activity: 'asleep' }), 35],
    [() => Object.assign(state, { activity: 'talking', attending: true }), 25],
    [() => Object.assign(state, { activity: 'asleep', attending: false }), 40],
    [() => Object.assign(state, { activity: 'idle' }), 30],
  ]
  let i = 0
  const next = () => {
    if (!scriptOn) return
    const [fn, secs] = steps[i % steps.length]
    fn()
    apply()
    console.log(`[lab] script step ${i % steps.length}: ${state.activity} attending=${state.attending} typing=${state.typing} replying=${state.replying} speaking=${state.speaking}`)
    i++
    scriptTimer = window.setTimeout(next, S(secs))
  }
  next()
}

// ---- frame timing ----
const frames: { at: number; dt: number }[] = []
let lastFrame = performance.now()
const tickFrames = (now: number) => {
  frames.push({ at: now, dt: now - lastFrame })
  lastFrame = now
  while (frames.length && now - frames[0].at > 2000) frames.shift()
  requestAnimationFrame(tickFrames)
}
requestAnimationFrame(tickFrames)

function stats() {
  const dts = frames.map((f) => f.dt)
  const avg = dts.length ? dts.reduce((a, b) => a + b, 0) / dts.length : 0
  const d = stage.debug()
  return {
    fps: avg ? Math.round((1000 / avg) * 10) / 10 : 0,
    avgMs: Math.round(avg * 10) / 10,
    worstMs: Math.round(Math.max(0, ...dts) * 10) / 10,
    clip: d.clip,
    activity: state.activity,
    position: { x: Math.round(d.x * 100) / 100, y: Math.round(d.y * 100) / 100, z: Math.round(d.z * 100) / 100, yaw: Math.round(d.yaw * 100) / 100 },
    posture: d.posture,
    state: d.state,
    speed: Math.round(d.speed * 100) / 100,
    book: d.book,
    shot: stage.shot(),
  }
}

// ---- the panel ----
const panel = document.getElementById('panel')!
const readout = document.getElementById('stats')!
const buttons: { el: HTMLButtonElement; on: () => boolean }[] = []
function row(title: string) {
  const h = document.createElement('h4')
  h.textContent = title
  const r = document.createElement('div')
  r.className = 'row'
  panel.append(h, r)
  return r
}
function button(parent: HTMLElement, label: string, click: () => void, on: () => boolean = () => false) {
  const b = document.createElement('button')
  b.textContent = label
  b.onclick = () => {
    click()
    paint()
  }
  parent.append(b)
  buttons.push({ el: b, on })
}
function paint() {
  for (const b of buttons) b.el.classList.toggle('on', b.on())
}

const rAct = row('Activity')
for (const a of ACTIVITIES) button(rAct, a, () => { stopScript(); state.activity = a; apply() }, () => state.activity === a)
const rIn = row('Inputs')
button(rIn, 'attending', () => { state.attending = !state.attending; apply() }, () => state.attending)
button(rIn, 'typing', () => { state.typing = !state.typing; apply() }, () => state.typing)
button(rIn, 'thinking', () => { state.thinking = !state.thinking; apply() }, () => state.thinking)
button(rIn, 'replying', () => { state.replying = !state.replying; apply() }, () => state.replying)
button(rIn, 'building', () => { state.building = !state.building; apply() }, () => state.building)
button(rIn, 'speaking', () => { state.speaking = !state.speaking; apply() }, () => state.speaking)
const rLook = row('Looking at')
button(rLook, 'nothing', () => { state.looking = null; apply() }, () => state.looking === null)
for (const o of OBJECTS) button(rLook, o.id, () => { state.looking = o.id; apply() }, () => state.looking === o.id)
const rMove = row('Move things')
button(rMove, 'bed: left-wall', () => { places.bed = 'left-wall'; sendPlaces() })
button(rMove, 'mirror: back-left', () => { places.mirror = 'back-left'; sendPlaces() })
button(rMove, 'mirror: back-right', () => { places.mirror = 'back-right'; sendPlaces() })
button(rMove, 'radio: front-left', () => { places.radio = 'front-left'; sendPlaces() })
button(rMove, 'radio: front-middle', () => { places.radio = 'front-middle'; sendPlaces() })
button(rMove, 'radio: right-side', () => { places.radio = 'right-side'; sendPlaces() })
button(rMove, 'desk: back-right', () => { places.computer = 'back-right'; sendPlaces() })
button(rMove, 'desk: front-middle', () => { places.computer = 'front-middle'; sendPlaces() })
const rBooks = row('Books')
button(rBooks, 'no shelf data', () => { books = null; stage.setShelf(null) })
button(rBooks, '3 read', () => { books = makeShelf(3, 1, true); stage.setShelf(books) })
button(rBooks, '15 read', () => { books = makeShelf(15, 4, true); stage.setShelf(books) })
button(rBooks, '60 read', () => { books = makeShelf(60, 6, true); stage.setShelf(books) })
const rTime = row('Time of day')
const slider = document.createElement('input')
slider.type = 'range'
slider.min = '0'
slider.max = '24'
slider.step = '0.25'
slider.value = String(hour)
slider.oninput = () => { hour = Number(slider.value); sky() }
rTime.append(slider)
for (const [label, h] of [['morning', 8], ['noon', 13], ['evening', 21], ['night', 2]] as [string, number][]) button(rTime, label, () => { hour = h; slider.value = String(h); sky() })
const rCam = row('Camera')
button(rCam, 'auto camera', () => stage.setAutoCamera(!stage.autoCamera()), () => stage.autoCamera())
const rTest = row('Self test (simulated, a few minutes)')
const testOut = document.createElement('div')
testOut.style.cssText = 'font:11px/1.4 ui-monospace,monospace;white-space:pre-wrap;color:#b9c3e6'
button(rTest, 'run self test', () => { void selfTest().then((r) => { testOut.textContent = `${r.pass ? 'PASS' : 'FAIL'} seed ${r.seed}, ${r.frames} frames\n${Object.entries(r.issues).map(([k, v]) => `${k} x${v.count}`).join('\n')}` }) })
button(rTest, 'quick (x0.2)', () => { void selfTest({ scale: 0.2 }).then((r) => { testOut.textContent = `${r.pass ? 'PASS' : 'FAIL'} seed ${r.seed}, ${r.frames} frames\n${Object.entries(r.issues).map(([k, v]) => `${k} x${v.count}`).join('\n')}` }) })
panel.append(testOut)
const rRun = row('Script')
button(rRun, 'run script', () => runScript(1), () => scriptOn)
button(rRun, 'run script x3', () => runScript(3), () => false)
button(rRun, 'stop', () => stopScript())
paint()

setInterval(() => {
  const s = stats()
  readout.textContent = `${s.fps} fps  avg ${s.avgMs} ms  worst ${s.worstMs} ms\nclip ${s.clip || '-'}\n${s.state}\npos ${s.position.x}, ${s.position.z}  y ${s.position.y}  yaw ${s.position.yaw}\nspeed ${s.speed} m/s  book ${s.book}\nshot ${s.shot}`
}, 250)

// The motion test (labTest.ts) drives the same switches as the panel.
function selfTest(o: Options = {}) {
  stopScript()
  return runSelfTest(
    stage,
    {
      set: (p) => { Object.assign(state, p); apply() },
      move: (id, place) => { places[id] = place; sendPlaces() },
      at: (id) => stage.setAt(id),
    },
    { ...o, onProgress: (m) => { testOut.textContent = m; console.log(`[selftest] ${m}`) } },
  )
}

// A made-up thing of simple shapes: a lamp of a cylinder, a stem and a cone
// shade (up is y, metres), for the items.
function lampModel(): Model3D {
  const part = (g: THREE.BufferGeometry, y: number, color: string) => {
    g.translate(0, y, 0)
    return { color, roughness: 0.5, positions: Array.from(g.getAttribute('position').array), indices: Array.from(g.index!.array) }
  }
  return {
    name: 'lamp',
    up: 'y',
    parts: [
      part(new THREE.CylinderGeometry(0.08, 0.1, 0.03, 24), 0.015, '#2a2a30'),
      part(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 12), 0.18, '#b89a5a'),
      part(new THREE.ConeGeometry(0.13, 0.16, 24, 1, true), 0.4, '#e8d9b8'),
    ],
  }
}
const item = (over: Partial<HomeItem>): HomeItem => ({ model: 1, name: 'lamp', file: 'lamp.json', room: 'study', spot: 'desk', surface: true, size_m: [0.26, 0.48, 0.26], scale: 1, kg: 1, grip: 'hand', at: '', ...over })

// A made-up bookshelf of boxes (z up, as a CAD model comes) for the workshop,
// and five made-up pictures of it for the wall of views.
function shelfModel(): Model3D {
  const box = (w: number, d: number, h: number, x: number, y: number, z: number, color: string) => {
    const g = new THREE.BoxGeometry(w, d, h)
    g.translate(x, y, z)
    return { color, roughness: 0.6, positions: Array.from(g.getAttribute('position').array), indices: Array.from(g.index!.array) }
  }
  const parts = [box(0.04, 0.3, 1.8, -0.4, 0, 0.9, '#8a5a35'), box(0.04, 0.3, 1.8, 0.4, 0, 0.9, '#8a5a35'), box(0.84, 0.3, 0.04, 0, 0, 1.8, '#8a5a35')]
  for (let i = 0; i < 5; i++) parts.push(box(0.8, 0.28, 0.03, 0, 0, 0.02 + i * 0.44, '#a9744a'))
  return { name: 'bookshelf', up: 'z', parts }
}
function viewPictures(): string[] {
  return [0, 1, 2, 3, 4].map((i) => {
    const c = document.createElement('canvas')
    c.width = 240
    c.height = 280
    const g = c.getContext('2d')!
    g.fillStyle = `hsl(${200 + i * 20} 40% 22%)`
    g.fillRect(0, 0, 240, 280)
    g.fillStyle = '#c99a62'
    g.fillRect(70 - i * 6, 30, 100 + i * 12, 220)
    g.fillStyle = '#7a5230'
    for (let k = 0; k < 5; k++) g.fillRect(70 - i * 6, 60 + k * 44, 100 + i * 12, 6)
    return c.toDataURL('image/png')
  })
}

declare global {
  interface Window { __lab: unknown }
}
window.__lab = {
  stats,
  setActivity: (a: RoomActivity) => { stopScript(); state.activity = a; apply() },
  setAttending: (on: boolean) => { state.attending = on; apply() },
  setTyping: (on: boolean) => { state.typing = on; apply() },
  setReplying: (on: boolean) => { state.replying = on; apply() },
  setThinking: (on: boolean) => { state.thinking = on; apply() },
  setSpeaking: (on: boolean) => { state.speaking = on; apply() },
  setBuilding: (on: boolean) => { state.building = on; apply() },
  look: (id: RoomId | null) => { state.looking = id; apply() },
  at: (id: RoomId) => stage.setAt(id),
  movePlace: (id: string, place: string) => { places[id] = place; sendPlaces() },
  setHour: (h: number) => { hour = h; slider.value = String(h); sky() },
  setShelf: (read: number, waiting = 0, reading = true) => { books = makeShelf(read, waiting, reading); stage.setShelf(books) },
  clearShelf: () => { books = null; stage.setShelf(null) },
  runScript,
  stopScript,
  selfTest,
  tuning,
  advance: (secs: number) => advance(stage, secs),
  shot: () => stage.shot(),
  route: (x: number, z: number) => stage.routeTo(x, z),
  stage,
  // Things she made: a lamp on a surface, a big one on a floor place.
  lampModel,
  workshop: (active = true) => stage.injectWorkshop(shelfModel(), viewPictures(), active),
  chair: (c: { thought?: string; reach?: string; reach_at?: string } | undefined) => stage.setChair(c),
  workshopOff: () => stage.setWorkshop(undefined),
  addLamp: (over: Partial<HomeItem> = {}, size = 1) => stage.injectItem(item({ ...over, scale: size }), lampModel()),
  setPhone: (p: 'typing' | 'call' | '') => stage.setPhone(p),
  setCall: (c: { video: boolean; camera: 'selfie' | 'world'; at?: string } | null) => stage.setCall(c ? { ...c, since: new Date().toISOString() } : null),
  callShot: async () => {
    const b = await stage.callShot()
    if (!b) return null
    return new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(b) })
  },
}
apply()
