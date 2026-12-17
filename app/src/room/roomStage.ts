import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { type VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm'
import { ease, type Face, FaceLayer, type Mouth } from '../avatar/stage'
import type { Seen } from '../avatar/sight'
import { type Built, buildRoom, frameShift, houseFrame } from './furniture'
import { type Island, buildIsland } from './island'
import { ROOM_H, BUILT, DEFAULT_PLACE, FIXED, FOOT, PLAN, ROOMS, doorTo, homeOf, insideDoor, roomOf, route, type RoomName } from './house'
import { Life, Saccades } from './life'
import { Behaviour, type Inputs, type World } from './behaviour'
import { Body } from './body'
import { Monitor, type MonitorData } from './monitor'
import { SmartCamera, type ShotName, type Subject } from './camera'
import { BookProp } from './book'
import { MUG_NEAR, MugProp } from './mug'
import { MugArm } from './hold'
import { OrnamentProp, type ClaudeWriting } from './ornament'
import { ClipBank, type ClipName, SPECS } from './clips'
import { Navigator, type Pt, type Rect } from './paths'
import type { CallState, Grip, HomeItem, RoomActivity, ShelfBook, Sun, TVNow } from '../types'
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js'
import { HomeItems, type ModelLoader } from './items'
import { Hologram, ViewsWall } from './workshop'
import { poseDoor } from './atlantisDoor'
import { MindChair, RECLINE } from './mindchair'
import { Arm } from './phone'
import { PhoneHold, type PhoneUse } from './phone'
import { ARMCHAIR, type Place, frameOf, sideOf, spotOf } from './places'
import { type Outside, MOON_DIR, SkyDome, type SkyKind, coverOf, phaseAt, sunAt } from './weather'
import { AoPipeline } from './ao'

// The room is a small home of her abilities: every object is something she
// can really do. Thomas can orbit it and click things; her figure stands at
// whatever she is using. Units are metres, x to the right, z toward the
// viewer, y up. The back wall is along z = 0 and the left wall along x = 0.
// The look is the approved three.js mockup; the objects are in furniture.ts,
// the surfaces in textures.ts, the weather in weather.ts, her life in life.ts.

export type RoomId = 'computer' | 'tv' | 'bookshelf' | 'radio' | 'window' | 'mirror' | 'bed' | 'door' | 'wardrobe'
  // Built in, not moved about (house.ts FIXED).
  | 'coffee' | 'fridge' | 'printer' | 'chair' | 'workbench' | 'builds' | 'pictures' | 'tree' | 'flowers' | 'sea' | 'beach' | 'east' | 'west'

export interface RoomLabel {
  id: RoomId
  name: string
  ability: string
}

const FRAME = 1 / 30
const AMBER = 0xe0a458
const TINT = 0x3a2410

// Her TV screen, where she looks when Thomas's camera shows there, is read
// live from the glass, since the TV can be moved.
const SCREEN_ASPECT = 1.08 / 0.62
// How long an object takes to slide to its new place.
const SLIDE = 1.2

// Her facing. A heading `yaw` points along (sin yaw, 0, cos yaw), so yaw 0 is
// +z, toward the viewer, and atan2(dx, dz) is the heading to a point.
// VRMUtils.rotateVRM0 turns a VRM 0 model (which faces -z natively) round by
// PI so it faces +z like a VRM 1 model, and that rotation lives in
// scene.rotation.y. So the scene's rotation is the heading plus that PI for a
// VRM 0 model, and the heading alone for a VRM 1 model. Writing the heading
// straight into rotation.y threw the PI away and left a VRM 0 model facing
// the opposite way to everything it was meant to look at.

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
// Steps a value toward a target by at most `by`.
const move = (v: number, to: number, by: number) => (v < to ? Math.min(to, v + by) : Math.max(to, v - by))

// Whether an object is drawn: it and everything it hangs from is visible
// (the rooms she is not in are hidden, and a ray still finds them).
export function shown(o: THREE.Object3D | null) {
  for (; o; o = o.parent) if (!o.visible) return false
  return true
}

export class RoomStage {
  private renderer: THREE.WebGLRenderer
  private labels = new CSS2DRenderer()
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(46, 1, 0.05, 400)
  private controls: OrbitControls
  private smart: SmartCamera
  private deskScreenMat: THREE.Material
  private seated = false
  private deskShot = false
  // Her face: mood, lip-sync and the face she copies (avatar/stage.ts).
  private fl = new FaceLayer()
  // 'room' keeps the smart camera; 'laptop' is her webcam on the desk monitor.
  private view: 'room' | 'laptop' = 'room'
  private close = false
  private monitor = new Monitor()
  private built: Built
  private pmrem: THREE.PMREMGenerator
  private envTarget: THREE.WebGLRenderTarget
  private envRoom = new RoomEnvironment()
  private tags = new Map<RoomId, CSS2DObject>()
  private ray = new THREE.Raycaster()
  // 'god' is the free camera: fly round and inspect the house.
  private cam: 'third' | 'first' | 'god' = 'third'
  private fly = { yaw: 0, pitch: 0, speed: 2.5, keys: new Set<string>(), drag: false }
  private hover = false
  // The things she made (items.ts) and the loader for their models, which
  // the app sets (the lab sets none: it puts its own in).
  loadModel: ModelLoader | null = null
  private items: HomeItems
  // The workshop's hologram and wall of views (workshop.ts), and how the app
  // fetches one of her pictures as an address the wall can draw.
  private hologram: Hologram
  // The mind chair alive (mindchair.ts), her arms on its pads, and the last
  // reach it answered.
  private mindChair: MindChair
  private mindL: Arm | null = null
  private mindR: Arm | null = null
  private reachKey = ''
  private wall: ViewsWall
  loadPicture: ((id: number) => Promise<string | null>) | null = null
  private shopKey = ''
  // Her phone (phone.ts) and what it is doing; the call she is on.
  private phone: PhoneHold | null = null
  private phoneWant: 'typing' | 'call' | '' = ''
  private call: CallState | null = null
  private callCam = new THREE.PerspectiveCamera(62, 360 / 640, 0.05, 400)
  private callRT: THREE.WebGLRenderTarget | null = null
  private callOut: THREE.WebGLRenderTarget | null = null
  private callQuad: FullScreenQuad | null = null
  private callCanvas: HTMLCanvasElement | null = null
  private callAt = 0
  private callBusy = false
  // Sends one frame of what her phone sees to the core (the app sets it) and
  // tells the room's corner picture.
  postFrame: ((jpeg: Blob) => Promise<void>) | null = null
  onCallFrame: (jpeg: Blob | null) => void = () => {}
  // Soft contact shadow (ao.ts); none when motion is reduced.
  private ao: AoPipeline | null = null
  // What the sunlit patch gives back to the room, and where the sun's shadow
  // camera was last fitted.
  private bounce = new THREE.PointLight(0xffd7a0, 0, 4.5, 2)
  private sunKey = ''
  // Told when the camera mode changes on its own (the F or Escape key).
  onCam: (cam: 'third' | 'first' | 'god') => void = () => {}
  private reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  // Materials swapped for a tinted copy when picked, kept to restore and free.
  private tinted = new Map<THREE.Mesh, { original: THREE.Material; hex: number }>()
  private selected: RoomId | null = null
  private vrm: VRM | null = null
  private life: Life | null = null
  private saccades = new Saccades()
  // Where her eyes are pointed.
  private gaze = new THREE.Object3D()
  // Shown until the model loads, and kept if it never does.
  private stand: THREE.Object3D
  // Her heading, not the scene's rotation: see the note on facing above.
  private yaw = 0
  // Seeing the room through her own eyes instead of the camera.
  private eyes = false
  private eyeQ = new THREE.Quaternion()
  private modelYaw = 0
  private turnErr = 0
  // Her body, what she does and the book in her hand (body.ts, behaviour.ts).
  private nav = new Navigator()
  private body: Body | null = null
  private behaviour: Behaviour | null = null
  private book: BookProp | null = null
  // Whether she wants the book in hand; the phone wins the hand over it.
  private bookWant = false
  // Her mug (mug.ts): where the core says it is, where it is now (it is
  // 'hand' while she carries it), and where it is drawn.
  private mug: MugProp
  // Her left arm holding it, and drinking from it (hold.ts).
  private mugArm: MugArm | null = null
  // Claude's light on her desk (ornament.ts).
  private ornament: OrnamentProp
  private mugWant = 'desk'
  private mugAt = 'desk'
  private mugDrawn = ''
  private mugKnown = false
  private inputs: Inputs = { activity: 'idle', attending: false, typing: false, replying: false, speaking: false, looking: null, at: 'computer' }
  private footprints = new Map<string, Rect>()
  private readingId: number | null = null
  // Told when a clip changes: the lab logs it.
  onClip: (clip: string, why: string) => void = () => {}
  private at: RoomId = 'computer'
  // What the core says she has turned to look at, and what her own eyes are
  // on for the moment while a still is taken.
  private looking: RoomId | null = null
  private glance: RoomId | null = null
  // Where each movable object stands (a place id), and those on their way.
  private placeOf: Record<string, string> = { ...DEFAULT_PLACE }
  private placesKnown = false
  private skyDome = new SkyDome()
  private slides = new Map<string, { from: Place; to: Place; t: number; secs: number }>()
  // How she moves each piece of furniture, by its weight (weight.go).
  private grips: Partial<Record<string, Grip>> = {}
  private anchors = new Map<RoomId, THREE.Vector3>()
  private eyesQueue: Promise<unknown> = Promise.resolve()
  // The user's camera on her TV.
  private video: HTMLVideoElement | null = null
  private feedTex: THREE.VideoTexture | null = null
  // Something from Jellyfin plays on the TV instead of his camera
  // (ROOM-22): its own video element, picture and material.
  private tvVideo: HTMLVideoElement | null = null
  private tvTex: THREE.VideoTexture | null = null
  private tvMat: THREE.MeshStandardMaterial | null = null
  private tvId = ''
  // For seeking: the stream's address, whether the file plays as it is (the
  // video seeks in it) or is transcoded (asked for again from the point, so
  // its own clock starts at tvFrom), and its length from Jellyfin.
  private tvSrc = ''
  private tvDirect = false
  private tvFrom = 0
  private tvDur = 0
  private tvWaiting = false
  private tvRetry = false
  // Told when the video reaches its end (or cannot play), with its item id.
  onTvEnded: (itemId: string) => void = () => {}
  // A build is on her monitor (monitor.ts), so his camera keeps to the TV.
  private building = false
  private down = { x: 0, y: 0 }
  private hovered = false
  private last = 0
  private t = 0
  private raf = 0
  private tmp = new THREE.Vector3()
  private aimAt = new THREE.Vector3()
  private disposed = false
  private resize: ResizeObserver
  // Weather outside.
  private outside: Outside | null = null
  private sun: Sun | undefined
  private outsideAt = 0
  private shown = { day: 0, warm: 0, cover: 0 }
  // How much of the room's own light is on: fades to 0 while she sleeps (ROOM-21), 1 otherwise.
  private lit = 1
  private bedLit = 1
  private screenBase = -1
  private tvBase = 0
  private feedBase = 0.9
  private skyKey = ''
  private fallKey = ''
  // The island her house stands on, the sea round it and what falls on it.
  private island: Island = buildIsland()
  private flashT = 0
  private nextFlash = 8 + Math.random() * 12
  onPick: (id: RoomId) => void = () => {}
  // Told when her model is in.
  onReady: () => void = () => {}

  constructor(private host: HTMLElement, items: RoomLabel[]) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power', stencil: true })
    this.renderer.localClippingEnabled = true
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    host.appendChild(this.renderer.domElement)
    // The labels sit over the canvas but must not catch the pointer, or the
    // room could neither be orbited nor clicked.
    const over = this.labels.domElement
    over.style.position = 'absolute'
    over.style.inset = '0'
    over.style.pointerEvents = 'none'
    host.appendChild(over)

    this.pmrem = new THREE.PMREMGenerator(this.renderer)
    this.envTarget = this.pmrem.fromScene(this.envRoom, 0.04)
    this.scene.environment = this.envTarget.texture
    this.scene.environmentIntensity = 0.25

    this.built = buildRoom(this.scene)
    this.scene.add(this.bounce)
    this.items = new HomeItems(this.built, () => this.loadModel)
    this.items.onFloor = () => this.rebuildNav()
    this.renderer.localClippingEnabled = true
    this.hologram = new Hologram(this.built.holo, [...this.built.holo.children])
    this.wall = new ViewsWall(this.built.views)
    this.mindChair = new MindChair(this.built.mind, this.scene, this.reduced)
    if (!this.reduced) this.ao = new AoPipeline(this.renderer)
    // The sky is a dome round the camera (SkyDome); below its rim, the haze
    // over the sea, whose colour follows the sky (applyWeather).
    this.scene.fog = new THREE.Fog(0x0b0e17, 40, 170)
    this.scene.add(this.skyDome.group)
    this.scene.background = (this.scene.fog as THREE.Fog).color
    this.scene.add(this.island.group)
    this.placeIsland()
    this.mug = new MugProp(this.scene, this.built.surfaces, this.reduced)
    this.ornament = new OrnamentProp(this.built.surfaces.claude, this.reduced)
    for (const item of items) this.addLabel(item)
    this.scene.add(this.gaze)
    this.showCeilings()

    // A capsule stands in for her until the model arrives.
    this.stand = new THREE.Group()
    const capsule = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 1.0, 4, 12), new THREE.MeshStandardMaterial({ color: AMBER, roughness: 0.6 }))
    capsule.position.y = 0.7
    capsule.castShadow = true
    this.stand.add(capsule)
    this.scene.add(this.stand)
    this.placeAt(this.at, true)
    this.measureFootprints()
    this.rebuildNav()

    // The smart camera frames her by what she is doing (camera.ts); the first
    // frame places it. Dragging or zooming takes over from it. The user may
    // not take the camera behind the back or left wall.
    const def = ROOMS[this.built.current]
    const centre = new THREE.Vector3(def.w / 2 - 0.05, 1.2, def.d / 2 - 0.1)
    this.camera.position.set(centre.x + 1.5, centre.y + 0.4, centre.z + 2.0)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.target.copy(centre)
    this.controls.enableDamping = true
    this.controls.enablePan = false
    this.controls.minDistance = 0.8
    this.controls.maxDistance = 13
    this.controls.maxPolarAngle = Math.PI / 2 + 0.25
    this.deskScreenMat = this.built.deskScreen.material as THREE.Material
    ;(this.deskScreenMat as THREE.MeshStandardMaterial).emissiveMap = this.monitor.texture
    this.deskScreenMat.needsUpdate = true
    const furniture = Object.entries(this.built.groups).filter(([id]) => id !== 'window').map(([, g]) => g)
    this.smart = new SmartCamera(host, furniture, this.built.chair, this.built.groups.bed, this.built.armchair, this.renderer.domElement)
    this.smart.reduced = this.reduced
    this.smart.setRoom(def.w, def.d, this.outBounds(this.built.current))
    this.controls.addEventListener('start', () => this.smart.userStart())
    this.controls.addEventListener('end', () => this.smart.userEnd())

    host.addEventListener('pointerenter', this.onEnter)
    host.addEventListener('pointerleave', this.onLeave)
    window.addEventListener('keydown', this.onKey)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
    this.renderer.domElement.addEventListener('pointerdown', this.onDown)
    this.renderer.domElement.addEventListener('pointerup', this.onUp)
    this.renderer.domElement.addEventListener('pointermove', this.onMove)
    this.renderer.domElement.addEventListener('wheel', this.onWheel, { passive: false })
    this.resize = new ResizeObserver(() => this.fit())
    this.resize.observe(host)
    this.fit()
    this.applyWeather(0, true)
    this.raf = requestAnimationFrame(this.tick)
  }

  private fit() {
    const box = this.host.getBoundingClientRect()
    if (box.width < 2 || box.height < 2) return
    this.renderer.setSize(box.width, box.height)
    this.labels.setSize(box.width, box.height)
    const aspect = box.width / box.height
    this.camera.aspect = aspect
    // Pull back on narrow rails so the whole room still fits.
    this.camera.fov = this.eyes ? 70 : this.view === 'laptop' ? (this.close ? 34 : 58) : aspect < 0.9 ? 72 : aspect < 1.3 ? 62 : 56
    this.camera.updateProjectionMatrix()
  }

  // ---------- her face and the view ----------

  // The same face as her portrait had: feelings, her mouth with her speech and
  // the face she copies from your camera.
  setFace(face: Face) { this.fl.face = face }
  setMouth(mouth: Mouth) { this.fl.mouth = mouth }
  see(seen: Seen | null) { this.fl.seen = seen }

  // 'laptop' shows her from her own laptop's camera, fixed on the desk (close:
  // the face only), with no labels and no orbiting; 'room' is the smart camera.
  setView(view: 'room' | 'laptop', close = false) {
    this.view = view
    this.close = close
    this.smart.setMode(view === 'laptop' ? 'laptop' : 'smart')
    // The follow camera takes the mouse itself; the orbit controls are only
    // for when it is switched off (the lab).
    this.controls.enabled = view === 'room' && !this.smart.enabled
    this.labels.domElement.style.display = view === 'room' ? '' : 'none'
    this.renderer.domElement.style.cursor = ''
    this.fit()
  }

  // ---------- labels and picking ----------

  // The label shows only for the selected object, above it.
  private addLabel(item: RoomLabel) {
    const group = this.built.groups[item.id]
    if (!group) return
    const text = document.createElement('div')
    text.className = 'room-label'
    const title = document.createElement('b')
    title.textContent = item.name
    const sub = document.createElement('span')
    sub.textContent = item.ability
    text.append(title, sub)
    const label = new CSS2DObject(text)
    group.updateWorldMatrix(true, true)
    const b = new THREE.Box3().setFromObject(group)
    // The window's group includes the far sky; its label belongs on the glass.
    const z = item.id === 'window' ? 0 : (b.min.z + b.max.z) / 2
    // Kept in the group's own frame so the label follows it when it moves.
    this.anchors.set(item.id, group.worldToLocal(new THREE.Vector3((b.min.x + b.max.x) / 2, b.max.y + 0.12, z)))
    label.position.set(0, 0, 0)
    label.visible = false
    this.scene.add(label)
    this.tags.set(item.id, label)
  }

  private tint(id: RoomId, on: boolean) {
    this.built.groups[id]?.traverse((o) => {
      const mesh = o as THREE.Mesh
      const m = mesh.material as THREE.MeshStandardMaterial | undefined
      // The lamp shades are driven by the hour and must keep their material.
      if (!mesh.isMesh || !m?.emissive || this.built.screenMats.has(m) || this.built.shades.includes(m) || mesh === this.built.tvGlass) return
      let saved = this.tinted.get(mesh)
      if (!saved) {
        // Each piece gets its own copy so the glow does not spread to
        // everything that shares the material.
        saved = { original: m, hex: m.emissive.getHex() }
        this.tinted.set(mesh, saved)
        mesh.material = m.clone()
      }
      ;(mesh.material as THREE.MeshStandardMaterial).emissive.setHex(on ? TINT : saved.hex)
    })
  }

  // Selecting warms the object and shows its label.
  setSelected(id: RoomId | null) {
    if (this.selected) {
      this.tint(this.selected, false)
      const old = this.tags.get(this.selected)
      if (old) old.visible = false
    }
    this.selected = id
    if (id) {
      this.tint(id, true)
      const tag = this.tags.get(id)
      if (tag) tag.visible = true
    }
  }

  private idAt(e: PointerEvent): RoomId | null {
    const box = this.renderer.domElement.getBoundingClientRect()
    const pointer = new THREE.Vector2(((e.clientX - box.left) / box.width) * 2 - 1, -((e.clientY - box.top) / box.height) * 2 + 1)
    this.ray.setFromCamera(pointer, this.camera)
    for (const hit of this.ray.intersectObjects(Object.values(this.built.groups), true)) {
      if (!shown(hit.object)) continue
      let o: THREE.Object3D | null = hit.object
      while (o && !o.userData?.id) o = o.parent
      if (o) return o.userData.id as RoomId
    }
    return null
  }

  private onDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY }
    if (this.cam === 'god') {
      this.fly.drag = true
      this.renderer.domElement.setPointerCapture(e.pointerId)
    }
  }

  // A click is a press and release that did not travel; a drag is an orbit.
  private onUp = (e: PointerEvent) => {
    this.fly.drag = false
    if (this.view !== 'room' || this.cam === 'god' || Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 5) return
    const id = this.idAt(e)
    if (id) this.onPick(id)
  }

  private onMove = (e: PointerEvent) => {
    if (this.cam === 'god') {
      if (this.fly.drag) {
        this.fly.yaw -= e.movementX * 0.004
        this.fly.pitch = THREE.MathUtils.clamp(this.fly.pitch - e.movementY * 0.004, -1.5, 1.5)
      }
      return
    }
    const over = e.buttons || this.view !== 'room' ? false : this.idAt(e) !== null
    if (over !== this.hovered) {
      this.hovered = over
      this.renderer.domElement.style.cursor = over ? 'pointer' : ''
    }
  }

  // ---------- places ----------

  // Told where each movable object stands. The first time it simply is
  // there; after that a change slides it over.
  setPlaces(places: Partial<Record<string, string>>, grips: Partial<Record<string, Grip>> = {}) {
    this.grips = { ...this.grips, ...grips }
    const first = !this.placesKnown
    this.placesKnown = true
    let atMoved = false
    for (const id of Object.keys(DEFAULT_PLACE)) {
      const to = places[id]
      // A place is one of the places of the room the thing lives in.
      const p = to ? ROOMS[homeOf(id)!].places[to] : undefined
      if (!to || !p || to === this.placeOf[id]) continue
      const g = this.built.groups[id]
      if (!g) continue
      // Where she stands to take hold of it, before it moves.
      const before = this.spot(id as RoomId)
      this.placeOf[id] = to
      this.built.arrange(id, p)
      if (id === this.at) atMoved = true
      if (first || this.reduced) {
        g.position.set(p.x, 0, p.z)
        g.rotation.y = p.yaw
        this.slides.delete(id)
        continue
      }
      // She moves it herself when she is in its room: it goes with her as
      // she walks it over. Otherwise, or when she cannot just now, it slides.
      const slide = { from: { x: g.position.x, z: g.position.z, yaw: g.rotation.y }, to: p, t: 0, secs: SLIDE }
      let moving = false
      const move = (secs: number) => {
        if (moving) return
        moving = true
        this.slides.set(id, { ...slide, from: { x: g.position.x, z: g.position.z, yaw: g.rotation.y }, secs })
      }
      const after = this.spot(id as RoomId)
      const xz = (v: THREE.Vector3) => ({ x: v.x, z: v.z })
      const herRoom = homeOf(id) === this.built.current
      if (!herRoom || !this.behaviour?.shift({ pos: xz(before.pos), face: before.face }, { pos: xz(after.pos), face: after.face }, this.grips[id] ?? 'carry', move, () => move(SLIDE))) move(SLIDE)
    }
    this.rebuildNav()
    // She goes to where the thing will stand, walking if it is not the first.
    if (atMoved) this.placeAt(this.at, first)
    this.behaviour?.retarget()
  }

  // A hall door slides open while she is within a couple of metres of it,
  // early enough that she never meets it shut, and slides shut once she has
  // gone on. Eased, about half a second each way.
  private doors(dt: number) {
    const fig = this.figure()
    const at = new THREE.Vector3()
    for (const door of this.built.automaticDoors) {
      door.frame.getWorldPosition(at)
      const near = Math.hypot(at.x - fig.position.x, at.z - fig.position.z) < 1.9
      const target = near ? 1 : 0
      if (door.travel !== target) poseDoor(door, this.reduced ? target : move(door.travel, target, dt / 0.55))
    }
  }

  private slide(dt: number) {
    for (const [id, s] of this.slides) {
      s.t = Math.min(1, s.t + dt / s.secs)
      const k = s.t * s.t * (3 - 2 * s.t)
      const g = this.built.groups[id]
      g.position.set(lerp(s.from.x, s.to.x, k), 0, lerp(s.from.z, s.to.z, k))
      g.rotation.y = s.from.yaw + wrap(s.to.yaw - s.from.yaw) * k
      if (s.t >= 1) this.slides.delete(id)
    }
    this.tags.forEach((tag, id) => {
      const g = this.built.groups[id]
      const a = this.anchors.get(id)
      if (!g || !a) return
      if (id === this.selected) tag.visible = shown(g)
      if (!tag.visible) return
      g.updateWorldMatrix(true, false)
      tag.position.copy(a).applyMatrix4(g.matrixWorld)
    })
  }

  // The frame an object will have once it has arrived, so she can go to it
  // before it does.
  // Where a movable thing will stand in its room; undefined for the window
  // and the door, which are fixed in their walls.
  private placeOfId(id: string): Place | undefined {
    const home = homeOf(id)
    return home ? ROOMS[home].places[this.placeOf[id]] : undefined
  }

  private frame(id: RoomId): THREE.Matrix4 {
    const p = this.placeOfId(id)
    if (p) return frameOf(p)
    const g = this.built.groups[id]
    if (!g) return new THREE.Matrix4()
    g.updateWorldMatrix(true, false)
    return g.matrixWorld
  }

  private side(id: RoomId) {
    const p = this.placeOfId(id)
    return p ? sideOf(p, ROOMS[homeOf(id)!]) : 1
  }

  // Where she is for the minimap: the room, her place and heading in its
  // frame, and, while she walks, the way ahead through the doors to the spot
  // of what she is going to (each point in the frame of its room).
  mapState(): { room: RoomName; x: number; z: number; yaw: number; way: { room: RoomName; x: number; z: number }[] } | null {
    const b = this.body
    if (!b) return null
    const room = this.built.current
    const way: { room: RoomName; x: number; z: number }[] = []
    const to = this.behaviour?.heading()
    if (to && b.posture === 'stand' && b.clip === 'walk') {
      way.push({ room, x: b.x, z: b.z })
      let r = room
      for (const next of route(room, roomOf(to, room))) {
        const d = doorTo(r, next)
        if (!d) break
        const out = insideDoor(ROOMS[r], d, 0)
        way.push({ room: r, x: out.x, z: out.z })
        r = next
      }
      const f = FIXED[to]
      if (f && f.room === r) way.push({ room: r, x: f.stand[0], z: f.stand[1] })
      else if (this.built.groups[to] && roomOf(to, room) === r) {
        const s = this.spot(to).pos
        way.push({ room: r, x: s.x, z: s.z })
      }
    }
    return { room, x: b.x, z: b.z, yaw: b.yaw, way }
  }

  // The movable things, each in its room's frame, for the minimap.
  mapThings(): { id: RoomId; room: RoomName; x: number; z: number }[] {
    const out: { id: RoomId; room: RoomName; x: number; z: number }[] = []
    for (const id of Object.keys(DEFAULT_PLACE) as RoomId[]) {
      const g = this.built.groups[id]
      const room = homeOf(id)
      if (g && room) out.push({ id, room, x: g.position.x, z: g.position.z })
    }
    return out
  }

  // Whether the picture is through her own eyes (the minimap hides then).
  get throughEyes() {
    return this.eyes
  }

  // Where she stands for an object, what she looks at there, and the heading
  // that faces it.
  private spot(id: RoomId) {
    // Built into a room: its spot in that room's frame, carried into the
    // frame of the room she is in.
    const f = FIXED[id]
    if (f) {
      const m = frameShift(f.room, this.built.current)
      const pos = new THREE.Vector3(f.stand[0], 0, f.stand[1]).applyMatrix4(m)
      const look = new THREE.Vector3(...f.look).applyMatrix4(m)
      return { pos, look, face: Math.atan2(look.x - pos.x, look.z - pos.z) }
    }
    const s = spotOf(id, this.side(id))
    const m = this.frame(id)
    const pos = new THREE.Vector3(s.stand[0], 0, s.stand[1]).applyMatrix4(m)
    const look = new THREE.Vector3(...s.look).applyMatrix4(m)
    return { pos, look, face: Math.atan2(look.x - pos.x, look.z - pos.z) }
  }

  // The same point on the object as it is this moment, sliding or not.
  private liveLook(id: RoomId, into = new THREE.Vector3()) {
    const f = FIXED[id]
    if (f && f.room === this.built.current) return into.set(...f.look)
    const g = this.built.groups[id]
    // Not in the room she is in (on her way to it, or the hall's missing
    // window): straight ahead of her at eye height.
    if (!g || roomOf(id, this.built.current) !== this.built.current) {
      const fig = this.figure()
      const yaw = this.body ? this.body.yaw : this.yaw
      return into.set(fig.position.x + Math.sin(yaw) * 2, 1.4, fig.position.z + Math.cos(yaw) * 2)
    }
    const s = spotOf(id, this.side(id))
    g.updateWorldMatrix(true, false)
    return into.set(...s.look).applyMatrix4(g.matrixWorld)
  }

  // Who is writing in her talk with Claude: the light on her desk glows while Claude does.
  setClaude(w: ClaudeWriting) {
    this.ornament.set(w)
  }

  // ---------- her mug ----------

  // Where the core says her mug is, and when she filled it. The first time
  // it simply is there; after that she carries it over herself
  // (Behaviour.errand), unless she is in bed and it just goes.
  setMug(m: { spot: string; filled_at?: string } | null) {
    if (!m) return
    this.mug.setFilled(m.filled_at)
    const first = !this.mugKnown
    this.mugKnown = true
    if (m.spot === this.mugWant && !first) return
    this.mugWant = m.spot
    const from = this.mugAt
    if (from === m.spot) return
    const done = () => { this.mugAt = m.spot }
    const near = (spot: string) => (spot === 'hand' ? null : MUG_NEAR[spot] ?? null)
    if (first || this.reduced || !this.behaviour?.errand(near(from), near(m.spot), () => { this.mugAt = 'hand' }, done)) done()
  }

  // In her hand while she sits at her desk it stands on the desk, and while
  // she lies down (or before her model is in) on the nightstand.
  private mugSpot() {
    let spot = this.mugAt
    if (spot === 'hand') {
      const p = this.body?.posture
      if (!this.body || p === 'lie' || p === 'bedsit' && this.inputs.activity !== 'watching') spot = 'nightstand'
      else if (p === 'chair') spot = 'desk'
    }
    return spot
  }

  // Her arm with the mug: holding it while she carries it, and now and then
  // a drink, from her hand or, sitting quietly at her desk, from the desk.
  private holdMug(dt: number) {
    const arm = this.mugArm
    const body = this.body
    if (!arm || !body) return
    const spot = this.mugSpot()
    const quiet = body.posture === 'chair' && !body.locked && /^(sit-idle|sit-talk|thinking|sit-think)/.test(body.clip ?? '')
    const desk = spot === 'desk' && (quiet || arm.busy) && body.posture === 'chair'
      ? this.built.surfaces.desk.getWorldPosition(new THREE.Vector3())
      : null
    arm.update(dt, { carry: spot === 'hand', desk, level: this.mug.level, yaw: body.yaw })
  }

  private drawMug() {
    const spot = this.mugArm?.holding ? 'hand' : this.mugSpot()
    if (spot === this.mugDrawn) return
    this.mugDrawn = spot
    this.mug.put(spot)
  }

  // ---------- her ----------

  private screenData: MonitorData | null = null

  setAt(id: RoomId) {
    if (id === this.at) return
    const wasPrinter = id === 'printer' || this.at === 'printer'
    this.at = id
    this.inputs.at = id
    this.behaviour?.set({ at: id })
    this.placeAt(id, false)
    if (wasPrinter && this.screenData) this.setScreen(this.screenData)
  }

  // What the core says she has turned to; null is back to what she is at.
  setLooking(id: RoomId | null) {
    this.looking = id
    this.inputs.looking = id
  }

  // What the core says she is up to: asleep, reading, talking, idle, resting.
  setActivity(a: RoomActivity | undefined) {
    this.inputs.activity = a as RoomActivity
    this.behaviour?.set({ activity: a as RoomActivity })
  }

  // The user is typing; she is writing a reply; her voice is playing.
  setTyping(on: boolean) { this.inputs.typing = on; this.behaviour?.set({ typing: on }) }
  setReplying(on: boolean) { this.inputs.replying = on; this.behaviour?.set({ replying: on }) }
  // A reply is being made and none of it is written yet: she thinks.
  setThinking(on: boolean) { this.inputs.thinking = on; this.behaviour?.set({ thinking: on }) }
  setSpeaking(on: boolean) {
    if (on && !this.inputs.speaking) this.glanceUntil = this.t + 1.8
    this.inputs.speaking = on
    this.behaviour?.set({ speaking: on })
  }
  // A workshop build under way: she is at the desk working, as if typing.
  setBuilding(on: boolean) { this.inputs.building = on; this.behaviour?.set({ building: on }) }
  // The time until which she looks at the TV (at him) before going back to her monitor.
  private glanceUntil = 0

  // Her books, as the core lists them, and where their covers come from (a
  // URL an <img> can load without a taint: the lab and the room give blob
  // URLs).
  setShelf(books: ShelfBook[] | null) {
    this.built.shelf.set(books)
    const reading = books?.find((b) => b.reading) ?? null
    this.readingId = reading?.id ?? null
    this.dressBook()
  }

  setCoverUrl(fn: (id: number) => Promise<string | null>) {
    this.built.shelf.coverUrl = fn
    this.built.shelf.onCover = (id) => {
      if (id === this.readingId) this.dressBook()
    }
  }

  // The cover of the book in her hand is the real one when there is one.
  private dressBook() {
    if (!this.book) return
    const id = this.readingId
    if (id === null) { this.book.setCover(null); return }
    void this.built.shelf.ensure(id).then((c) => {
      if (this.readingId === id) this.book?.setCover(c.tex, c.hue ?? undefined)
    })
  }

  // The capsule that stands in for her goes straight to where she is at.
  private placeAt(id: RoomId, jump: boolean) {
    void jump
    if (this.vrm) return
    const { pos, face } = this.spot(id)
    this.stand.position.copy(pos)
    this.yaw = face
    this.stand.rotation.y = face
  }

  private figure(): THREE.Object3D {
    return this.vrm ? this.vrm.scene : this.stand
  }

  // ---- the floor: what blocks her, and where she sits and lies ----

  // The footprint of each movable thing in its own frame, measured once.
  private measureFootprints() {
    this.scene.updateMatrixWorld(true)
    for (const id of Object.keys(DEFAULT_PLACE)) {
      const g = this.built.groups[id]
      if (!g) continue
      const skip = new Set<THREE.Object3D>()
      // The desk chair is sat in, not walked round; the armchair has a
      // footprint of its own (it stands in front of the TV, not under it).
      if (id === 'computer') this.built.chair.traverse((o) => skip.add(o))
      if (id === 'tv') this.built.armchair.traverse((o) => skip.add(o))
      const box = new THREE.Box3()
      g.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.isMesh && !skip.has(o)) box.expandByObject(m)
      })
      // Into its room's own frame first: the rooms stand around the one she
      // is in, so the world is not any room's frame.
      const inv = frameOf(ROOMS[homeOf(id)!].places[DEFAULT_PLACE[id]]).invert().multiply(this.built.rooms[homeOf(id)!].group.matrixWorld.clone().invert())
      const local = new THREE.Box3()
      for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) local.expandByPoint(new THREE.Vector3(x, 0, z).applyMatrix4(inv))
      this.footprints.set(id, { x0: local.min.x, x1: local.max.x, z0: local.min.z, z1: local.max.z })
    }
    const arm = new THREE.Box3()
    this.built.armchair.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) arm.expandByObject(m)
    })
    const inv = frameOf(ROOMS.living.places[DEFAULT_PLACE.tv]).invert().multiply(this.built.rooms.living.group.matrixWorld.clone().invert())
    const local = new THREE.Box3()
    for (const x of [arm.min.x, arm.max.x]) for (const z of [arm.min.z, arm.max.z]) local.expandByPoint(new THREE.Vector3(x, 0, z).applyMatrix4(inv))
    this.footprints.set('armchair', { x0: local.min.x, x1: local.max.x, z0: local.min.z, z1: local.max.z })
  }

  // Whether she can watch from the armchair where the TV will stand: it must
  // lie inside the room, touch nothing else and have free floor in front of
  // it to step in by. Worked out whenever the layout changes (rebuildNav).
  private armOk = true

  // The grid again from where everything will stand.
  private rebuildNav() {
    const room = this.built.rooms[this.built.current]
    const { w, d } = room.def
    const rects: Rect[] = [...room.blocks, ...this.items.rects(this.built.current)]
    let arm: Rect | null = null
    // Only what is in the room she is in.
    const here = (id: string) => homeOf(id === 'armchair' ? 'tv' : id) === this.built.current
    for (const [id, f] of this.footprints) {
      if (!here(id)) continue
      // The armchair is the TV's, and stands where the TV does.
      const p = this.placeOfId(id === 'armchair' ? 'tv' : id)
      if (!p) continue
      const m = frameOf(p)
      const b = new THREE.Box3()
      for (const x of [f.x0, f.x1]) for (const z of [f.z0, f.z1]) b.expandByPoint(new THREE.Vector3(x, 0, z).applyMatrix4(m))
      const r = { x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z }
      rects.push(r)
      if (id === 'armchair') arm = r
    }
    // The lamp, the plants and the like.
    const rounds = room.rounds
    if (room.def.open) {
      // Out of doors she can walk all round the island: the grid spans it
      // (on the plan, moved into the garden's frame), the house in its middle
      // is solid, and the sea and the bushes are not ground.
      const g = PLAN[this.built.current], isl = this.island
      const dx = -g.x, dz = -g.z
      const b = isl.bounds
      // The house is two blocks (the workshop wing sticks out east): solid.
      for (const f of FOOT) rects.push({ x0: f.x0 + dx, x1: f.x1 + dx, z0: f.z0 + dz, z1: f.z1 + dz })
      const all = [...rounds, ...isl.bushes.map((u) => ({ x: u.x + dx, z: u.z + dz, r: u.r }))]
      this.nav.set(rects, all, b.x1 - b.x0, b.z1 - b.z0, { ox: b.x0 + dx, oz: b.z0 + dz, cell: 0.2, area: (q) => isl.ground(q.x - dx, q.z - dz) })
    } else this.nav.set(rects, rounds, w, d)
    if (arm) {
      const a: Rect = arm
      const gap = 0.08
      let ok = a.x0 > gap && a.x1 < w - gap && a.z0 > gap && a.z1 < d - gap
      for (const [id, f] of this.footprints) {
        if (!ok) break
        if (id === 'armchair' || id === 'tv' || !here(id)) continue
        const p = this.placeOfId(id)
        if (!p) continue
        const m = frameOf(p)
        const b = new THREE.Box3()
        for (const x of [f.x0, f.x1]) for (const z of [f.z0, f.z1]) b.expandByPoint(new THREE.Vector3(x, 0, z).applyMatrix4(m))
        ok = b.max.x + gap < a.x0 || b.min.x - gap > a.x1 || b.max.z + gap < a.z0 || b.min.z - gap > a.z1
      }
      for (const c of rounds) if (ok && c.x + c.r > a.x0 - gap && c.x - c.r < a.x1 + gap && c.z + c.r > a.z0 - gap && c.z - c.r < a.z1 + gap) ok = false
      // The floor she steps in on, in front of it, is free.
      if (ok) {
        const p = this.armPose(0.4, false)
        ok = this.nav.isFree({ x: p.stand.x + (p.stand.x - p.seat.x), z: p.stand.z + (p.stand.z - p.seat.z) })
      }
      this.armOk = ok
    }
  }

  // A point of an object's own frame, in the world: where it will be (the
  // place it is going to) or where it is this moment (sliding or not).
  private toWorld(id: 'computer' | 'bed' | 'tv', local: THREE.Vector3, live: boolean, inner?: THREE.Object3D) {
    const g = this.built.groups[id]
    const m = new THREE.Matrix4()
    if (live) {
      g.updateWorldMatrix(true, false)
      m.copy(g.matrixWorld)
    } else m.copy(this.frame(id))
    const v = local.clone()
    if (inner) {
      inner.updateMatrix()
      // inner is somewhere inside the group: carry its local matrix up to the group.
      const chain = new THREE.Matrix4()
      for (let o: THREE.Object3D | null = inner; o && o !== g; o = o.parent) chain.premultiply(o.matrix)
      v.applyMatrix4(chain)
    }
    return { p: v.applyMatrix4(m), q: new THREE.Quaternion().setFromRotationMatrix(m) }
  }

  private chairPose(travel: number, live: boolean) {
    const c = this.built.chair
    const at = this.toWorld('computer', new THREE.Vector3(0, 0, 0.05), live, c)
    // The chair turns with the desk and with its own twist.
    const chainQ = new THREE.Quaternion()
    for (let o: THREE.Object3D | null = c; o && o !== this.built.groups.computer; o = o.parent) chainQ.premultiply(o.quaternion)
    const q = at.q.clone().multiply(chainQ)
    const F = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
    const E = new THREE.Vector3(1, 0, 0).applyQuaternion(q)
    const seat: Pt = { x: at.p.x, z: at.p.z }
    // The side toward the middle of the room, unless that is blocked.
    let sd = E.clone()
    if ((2.95 - seat.x) * E.x + (2.3 - seat.z) * E.z < 0) sd.negate()
    const spotOf = (d: THREE.Vector3): Pt => ({ x: seat.x + d.x * travel, z: seat.z + d.z * travel })
    if (!this.nav.isFree(spotOf(sd)) && this.nav.isFree(spotOf(sd.clone().negate()))) sd = sd.negate()
    return { seat, yaw: Math.atan2(F.x, F.z), stand: spotOf(sd), out: Math.atan2(sd.x, sd.z) }
  }

  // The armchair, in the TV's frame: the middle of its seat, the way she
  // faces in it (to the TV) and where she stands to sit back into it, in
  // front of it, facing the same way.
  private armPose(travel: number, live: boolean) {
    const at = this.toWorld('tv', new THREE.Vector3(0, 0, ARMCHAIR.z), live)
    const F = new THREE.Vector3(0, 0, -1).applyQuaternion(at.q)
    const seat: Pt = { x: at.p.x, z: at.p.z }
    const yaw = Math.atan2(F.x, F.z)
    return { seat, yaw, stand: { x: seat.x + F.x * travel, z: seat.z + F.z * travel }, out: yaw }
  }

  // The side of the bed she goes in by, held while she is on it: if the bed
  // is moved to a place that faces the other way, she stays where she sits.
  private bedSideHeld = 1

  private bedPose(travel: number, live: boolean) {
    const side = live ? this.bedSideHeld : this.side('bed')
    const L = (x: number, z: number) => this.toWorld('bed', new THREE.Vector3(x, 0, z), live).p
    const p = this.toWorld('bed', new THREE.Vector3(0, 0, 0), live)
    const dir = (v: THREE.Vector3) => v.applyQuaternion(p.q)
    const outV = dir(new THREE.Vector3(side, 0, 0))
    const fwd = dir(new THREE.Vector3(0, 0, 1))
    const z = 0.92
    const yaw = Math.atan2(fwd.x, fwd.z)
    const pt = (v: THREE.Vector3): Pt => ({ x: v.x, z: v.z })
    return {
      stand: pt(L(side * (0.55 + travel), z)), sit: pt(L(side * 0.55, z)), lie: pt(L(0, z)),
      out: Math.atan2(outV.x, outV.z), yaw, readYaw: yaw - Math.PI / 2,
    }
  }

  // What the lab and the console want to know.
  debug() {
    const b = this.body
    return {
      clip: b?.clip ?? '',
      posture: b?.posture ?? 'stand',
      state: this.behaviour?.state ?? '',
      x: b ? b.x : this.figure().position.x,
      z: b ? b.z : this.figure().position.z,
      y: b ? b.y : 0,
      yaw: b ? b.yaw : this.yaw,
      speed: b?.speed ?? 0,
      book: this.book?.visible ?? false,
    }
  }

  // Walk path from where she is to a point, for tests.
  routeTo(x: number, z: number) {
    return this.nav.plan(this.body ? this.body.pos : { x: this.figure().position.x, z: this.figure().position.z }, { x, z })
  }

  private world(): World {
    return {
      nav: this.nav,
      chair: (t) => this.chairPose(t, false),
      seatNow: () => this.chairPose(0.4, true).seat,
      // The bed is only a way to watch when it is in the TV's room; else the
      // armchair it is, even crowded.
      armchair: (t) => (this.armOk || roomOf('bed', this.built.current) !== roomOf('tv', this.built.current) ? this.armPose(t, false) : null),
      armchairNow: (t) => this.armPose(t, true),
      mind: () => this.mindPose(),
      lieNow: () => this.bedPose(0.4, true).lie,
      bed: (t) => this.bedPose(t, false),
      bedNow: (t) => this.bedPose(t, true),
      chairNow: (t) => this.chairPose(t, true),
      spot: (id) => {
        const s = this.spot(id)
        return { pos: { x: s.pos.x, z: s.pos.z }, face: s.face }
      },
      hour: () => this.hour(),
      outdoors: () => {
        const h = this.hour() % 24
        const sky = this.outside?.sky ?? 'clear'
        const sun = this.sun ?? { rise: 7, set: 19.5 }
        return h >= sun.rise && h < sun.set + 0.5 && (sky === 'clear' || sky === 'cloudy' || sky === 'overcast')
      },
      room: () => this.built.current,
      roomOf: (id) => roomOf(id, this.built.current),
      nextRoom: (to) => route(this.built.current, to)[0] ?? null,
      door: (next) => {
        const def = ROOMS[this.built.current]
        // In the doorway, facing out through it.
        const p = insideDoor(def, doorTo(this.built.current, next)!, 0.02)
        return { pos: { x: p.x, z: p.z }, face: wrap(p.yaw + Math.PI) }
      },
      dim: (on) => this.smart.dim(on),
      enter: (next) => {
        const from = this.built.current
        this.setRoom(next)
        // Just inside the door she came through (or, jumping rooms at the
        // start, the door on the way back).
        const back = doorTo(next, from) ?? doorTo(next, route(next, from)[0])
        if (!back) return { pos: { x: ROOMS[next].w / 2, z: ROOMS[next].d / 2 }, face: 0 }
        // The same doorway seen from this side: she carries on walking in.
        const p = insideDoor(ROOMS[next], back, 0.15)
        return { pos: { x: p.x, z: p.z }, face: p.yaw }
      },
      through: (next, at, yaw) => {
        const from = this.built.current
        const m = frameShift(from, next)
        this.setRoom(next)
        const p = new THREE.Vector3(at.x, 0, at.z).applyMatrix4(m)
        const back = doorTo(next, from)!
        const inside = insideDoor(ROOMS[next], back, 0.7)
        return { pos: { x: p.x, z: p.z }, face: wrap(yaw + Math.atan2(m.elements[8], m.elements[0])), inside: { x: inside.x, z: inside.z } }
      },
      arrive: () => {
        this.setRoom('hall')
        const p = insideDoor(ROOMS.hall, ROOMS.hall.frontDoor!, 0.6)
        return { pos: { x: p.x, z: p.z }, face: p.yaw }
      },
    }
  }

  // Shows another room of her home: its walls, its window and lamp, its
  // floor for walking and the camera's bounds.
  // Out of doors, the island's walkable bounds in the room's frame (the
  // camera keeps over them); undefined in a room.
  private outBounds(name: RoomName) {
    if (!ROOMS[name].open) return undefined
    const g = PLAN[name], b = this.island.bounds
    return { x0: b.x0 - g.x - 1, x1: b.x1 - g.x + 1, z0: b.z0 - g.z - 1, z1: b.z1 - g.z + 1 }
  }

  setRoom(name: RoomName) {
    if (name === this.built.current) return
    const from = this.built.current
    this.built.enter(name)
    this.placeIsland()
    this.smart.shift(frameShift(from, name), this.camera, this.controls.target)
    this.rebuildNav()
    this.smart.setRoom(ROOMS[name].w, ROOMS[name].d, this.outBounds(name))
    // The rain or snow falls past the new window, if it has one.
    this.fallKey = '-'
    this.applyWeather(0, true)
    this.onRoom(name)
  }

  // The island stands round the house as the rooms do: in the frame of the
  // room she is in.
  private placeIsland() {
    this.island.group.matrix.copy(houseFrame(this.built.current)).invert()
    this.island.group.matrixWorldNeedsUpdate = true
  }

  // Told when she goes into another room.
  onRoom: (room: RoomName) => void = () => {}

  // Her body (an outfit's model, see her wardrobe): loaded with the clips
  // for what she is doing now first, the rest following; null if it would
  // not load.
  private async loadBody(url: string): Promise<{ vrm: VRM; bank: ClipBank } | null> {
    const loader = new GLTFLoader()
    loader.register((parser) => new VRMLoaderPlugin(parser))
    const gltf = await loader.loadAsync(url)
    if (this.disposed) return null
    const vrm = gltf.userData.vrm as VRM | undefined
    if (!vrm) throw new Error(`${url} has no VRM in it`)
    VRMUtils.rotateVRM0(vrm)
    vrm.scene.traverse((o) => {
      o.frustumCulled = false
      const mesh = o as THREE.Mesh
      if (mesh.isMesh) mesh.castShadow = mesh.receiveShadow = true
    })
    // She is not shown until the first clip is in, so she is never seen in
    // the arms-out pose.
    const bank = new ClipBank(vrm)
    bank.onFail = (name, why) => console.warn(`Her room: clip ${name} failed to load: ${why}`)
    const first = this.clipsFor(this.inputs.activity)
    await Promise.all([bank.want(first[0]), bank.want('walk'), bank.want('idle-female')])
    if (this.disposed) {
      VRMUtils.deepDispose(vrm.scene)
      return null
    }
    void bank.warm([...first, ...this.clipsFor('idle'), ...this.clipsFor('talking'), ...this.clipsFor('resting'), ...this.clipsFor('asleep'), ...this.clipsFor('chair'), ...this.clipsFor('building'), ...(Object.keys(SPECS) as ClipName[])])
    return { vrm, bank }
  }

  // What she wears: the first call brings her in; a later one has her change
  // at her wardrobe. The new body loads while she walks there; once she
  // stands at it (or lies in bed, or after a while) the picture dims for a
  // moment and she is in the other outfit.
  private wearing = ''
  private wearTurn = 0
  // Whether she has been given a body to come in yet.
  get dressed() {
    return this.wearing !== ''
  }
  async wear(url: string) {
    if (url === this.wearing) return
    this.wearing = url
    if (!this.vrm) return this.load(url)
    const turn = ++this.wearTurn
    let next: { vrm: VRM; bank: ClipBank } | null = null
    try {
      next = await this.loadBody(url)
    } catch (e) {
      console.warn(`Her room: the outfit ${url} could not be loaded; she keeps what she has on. ${(e as Error).message}`)
    }
    if (!next) return
    if (turn !== this.wearTurn) {
      VRMUtils.deepDispose(next.vrm.scene)
      return
    }
    const began = performance.now()
    const ready = () => {
      const b = this.body
      if (!b || b.posture !== 'stand') return true
      const s = this.spot('wardrobe').pos
      return roomOf('wardrobe', this.built.current) === this.built.current && b.clip !== 'walk' && Math.hypot(b.x - s.x, b.z - s.z) < 0.5
    }
    while (!this.disposed && turn === this.wearTurn && !ready() && performance.now() - began < 45000) await new Promise((r) => setTimeout(r, 200))
    if (this.disposed || turn !== this.wearTurn) {
      VRMUtils.deepDispose(next.vrm.scene)
      return
    }
    this.smart.dim(true)
    await new Promise((r) => setTimeout(r, 450))
    this.install(next.vrm, next.bank)
    this.smart.dim(false)
  }

  async load(url: string) {
    try {
      this.wearing = url
      const loaded = await this.loadBody(url)
      if (!loaded) return
      this.install(loaded.vrm, loaded.bank)
      this.onReady()
    } catch (e) {
      // The capsule stays; the room still works without her model.
      console.warn(`Her room: her model or idle clip could not be loaded, a capsule stands in. ${(e as Error).message}`)
    }
  }

  // Puts a body in the room as her: the first, or in place of the one she had.
  private install(vrm: VRM, bank: ClipBank) {
    const old = this.body
    const oldVrm = this.vrm
    this.modelYaw = vrm.meta?.metaVersion === '0' ? Math.PI : 0
    const body = new Body(vrm, bank, this.nav, this.modelYaw)
    body.onChange = (clip, why) => this.onClip(clip, why)
    this.body = body
    if (old && this.behaviour) {
      // Changed clothes: the new body stands where the old one was, and
      // what she was doing carries on.
      body.place(old.x, old.z, old.yaw, old.posture)
      this.behaviour.rebody(body)
    } else {
      this.behaviour = new Behaviour(body, this.world())
      this.behaviour.set(this.inputs)
    }
    const wasReading = this.book?.visible ?? false
    this.book?.dispose()
    this.book = new BookProp(vrm, this.scene)
    this.bookWant = wasReading
    this.behaviour.onBook = (on) => { this.bookWant = on }
    this.mugArm = new MugArm(vrm, this.reduced)
    this.phone?.dispose()
    this.phone = new PhoneHold(vrm, this.scene)
    this.phone.reduced = this.reduced
    const mroot = vrm.humanoid?.normalizedHumanBonesRoot ?? null
    this.mindL = new Arm(vrm, 'left', mroot)
    this.mindR = new Arm(vrm, 'right', mroot)
    this.mugDrawn = ''
    this.scene.add(vrm.scene)
    this.scene.remove(this.stand)
    if (oldVrm) {
      this.scene.remove(oldVrm.scene)
      VRMUtils.deepDispose(oldVrm.scene)
    }
    if (vrm.lookAt) vrm.lookAt.target = this.gaze
    this.life = new Life(vrm, this.reduced)
    this.fl.addParts(vrm)
    this.vrm = vrm
    this.dressBook()
  }

  // The clips to have ready for an activity, the first of them at once.
  private clipsFor(a: RoomActivity | undefined): ClipName[] {
    switch (a) {
      case 'talking': return ['sit-idle', 'idle-female', 'sit-down', 'stand-up', 'typing', 'sit-to-type', 'type-to-sit', 'sit-talk', 'sit-think']
      case 'asleep': return ['sleep', 'idle-female', 'sit-down', 'lie-down', 'stand-up']
      case 'resting': return ['lie-idle', 'idle-female', 'sit-down', 'lie-down', 'stand-up', 'lie-nod', 'lie-talk']
      case 'chair': return ['sit-idle', 'idle-female', 'sit-down', 'stand-up', 'walk']
      case 'building': return ['thinking', 'idle-female', 'look-around', 'walk', 'sit-down', 'stand-up']
      case 'reading': return ['lie-read', 'idle-female', 'sit-down', 'lie-down', 'stand-up', 'lie-idle', 'lie-nod']
      default: return ['idle-female', 'happy-idle', 'sit-down', 'stand-up', 'sit-idle']
    }
  }

  // Thomas is talking to her: she turns to the TV to look at him, if his
  // camera is on it.
  setAttending(on: boolean) {
    if (on && !this.inputs.attending) this.glanceUntil = this.t + 1.8
    this.inputs.attending = on
    this.behaviour?.set({ attending: on })
  }

  private get looksAtTv() {
    return this.inputs.attending && !!this.video && !this.tvTex
  }

  // ---------- the TV ----------

  // What her desk monitor shows: the chat or her tools (monitor.ts).
  setScreen(data: MonitorData) {
    this.screenData = data
    // A 3D model is made at the printer, not at the desk: the monitor stays on
    // the chat (or her tools) while she is there.
    if (this.at === 'printer' && data.build) data = { ...data, build: undefined }
    this.monitor.set(data)
    const building = !!data.build && !data.build.ended
    if (building !== this.building) {
      this.building = building
      this.applyScreens()
    }
  }

  setFeed(stream: MediaStream | null) {
    const b = this.built
    this.dropFeed()
    if (!stream) {
      this.applyScreens()
      return
    }
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.autoplay = true
    video.srcObject = stream
    void video.play().catch((e) => console.warn(`Her room: the TV cannot play your camera: ${(e as Error).message}`))
    const tex = new THREE.VideoTexture(video)
    tex.colorSpace = THREE.SRGBColorSpace
    // Shown as a mirror shows you.
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    const fitFeed = () => {
      const va = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3
      const rx = va < SCREEN_ASPECT ? 1 : SCREEN_ASPECT / va
      const ry = va < SCREEN_ASPECT ? va / SCREEN_ASPECT : 1
      tex.repeat.set(-rx, ry)
      tex.offset.set((1 + rx) / 2, (1 - ry) / 2)
    }
    fitFeed()
    video.addEventListener('loadedmetadata', fitFeed)
    this.video = video
    this.feedTex = tex
    b.feedMat.emissiveMap = tex
    b.feedMat.needsUpdate = true
    this.applyScreens()
  }

  // Plays something on the TV, from the url of the core's stream (with the
  // token), or puts his camera back when there is nothing. Sound follows the
  // setting; the picture fills the screen.
  setTv(now: TVNow | null, src: string | null) {
    if (!now || !src) {
      if (this.tvVideo) {
        this.dropTv()
        this.applyScreens()
      }
      return
    }
    if (this.tvVideo && this.tvId === now.item_id) {
      this.tvVideo.muted = !now.sound
      return
    }
    this.dropTv()
    const id = now.item_id
    const video = document.createElement('video')
    video.crossOrigin = 'anonymous'
    video.playsInline = true
    video.autoplay = true
    video.preload = 'auto'
    video.volume = 0.6
    video.muted = !now.sound
    video.addEventListener('ended', () => this.onTvEnded(id))
    video.addEventListener('waiting', () => { this.tvWaiting = true })
    video.addEventListener('playing', () => { this.tvWaiting = false })
    video.addEventListener('error', () => {
      console.warn(`Her room: the TV cannot play ${now.title}: ${video.error?.message || 'the stream failed'}`)
      // A transcode asked for again after a seek can fail while the server
      // is still ending the last one: one more try before the TV gives up.
      if (this.tvRetry && this.tvVideo === video) {
        this.tvRetry = false
        video.src = `${this.tvSrc}&start=${this.tvFrom.toFixed(1)}`
        void video.play().catch(() => {})
        return
      }
      this.onTvEnded(id)
    })
    video.src = src
    this.tvSrc = src
    this.tvDirect = now.direct
    this.tvFrom = 0
    this.tvDur = now.duration_sec
    this.tvWaiting = true
    void video.play().catch((e) => {
      // A seek that loads the stream again cuts this play short; that is
      // not a reason to lose the sound.
      if ((e as Error).name !== 'NotAllowedError') return
      // Sound may need a click first: play on, silent, rather than stall,
      // and bring the sound back with his next click.
      console.warn(`Her room: the TV could not start with sound: ${(e as Error).message}`)
      video.muted = true
      void video.play().catch(() => {})
      const unmute = () => {
        if (this.tvVideo === video && now.sound) video.muted = false
      }
      window.addEventListener('pointerdown', unmute, { once: true })
    })
    const tex = new THREE.VideoTexture(video)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
    const fit = () => {
      const va = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : SCREEN_ASPECT
      // Filled to the screen, the overflow cropped, as his camera is.
      const rx = va > SCREEN_ASPECT ? SCREEN_ASPECT / va : 1
      const ry = va > SCREEN_ASPECT ? 1 : va / SCREEN_ASPECT
      tex.repeat.set(rx, ry)
      tex.offset.set((1 - rx) / 2, (1 - ry) / 2)
    }
    fit()
    video.addEventListener('loadedmetadata', fit)
    const mat = this.built.feedMat.clone()
    mat.emissiveMap = tex
    mat.needsUpdate = true
    this.tvVideo = video
    this.tvTex = tex
    this.tvMat = mat
    this.tvId = id
    this.applyScreens()
  }

  // How far the film has played, for the TV card; null when nothing plays.
  // The item on her TV, '' when none.
  get tvItem() {
    return this.tvVideo ? this.tvId : ''
  }

  tvProgress(): { t: number; d: number; waiting: boolean } | null {
    const v = this.tvVideo
    if (!v) return null
    const d = this.tvDirect && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : this.tvDur
    return { t: this.tvFrom + v.currentTime, d, waiting: this.tvWaiting }
  }

  // Jumps to t seconds in: a file seeks itself; a transcode starts again
  // from there, which takes the server a few seconds.
  tvSeek(t: number) {
    const v = this.tvVideo
    if (!v) return
    const d = this.tvProgress()?.d ?? 0
    t = Math.max(0, d > 0 ? Math.min(t, d - 1) : t)
    if (this.tvDirect) {
      v.currentTime = t
      return
    }
    this.tvFrom = t
    this.tvWaiting = true
    this.tvRetry = true
    v.src = `${this.tvSrc}&start=${t.toFixed(1)}`
    void v.play().catch(() => {})
  }

  private dropTv() {
    if (this.tvVideo) {
      this.tvVideo.pause()
      this.tvVideo.removeAttribute('src')
      this.tvVideo.load()
      this.tvVideo = null
    }
    this.tvTex?.dispose()
    this.tvTex = null
    this.tvMat?.dispose()
    this.tvMat = null
    this.tvId = ''
  }

  // Thomas's camera shows on the TV, never on her desk monitor: the monitor
  // is hers (chat, tools, builds). With no camera the TV keeps its look.
  private applyScreens() {
    const b = this.built
    const on = !!this.video
    const tvFeed = on
    // Something playing takes the TV; his camera comes back when it stops.
    b.tvGlass.material = this.tvMat ?? (tvFeed ? b.feedMat : b.tvGlassMat)
    this.tvBase = tvFeed || this.tvMat ? 0.9 : 0
    b.deskScreen.material = this.deskScreenMat
  }

  // ---------- the camera ----------

  // The shot the smart camera is in now.
  shot(): ShotName {
    return this.smart.shot
  }

  setAutoCamera(on: boolean) {
    this.smart.enabled = on
    this.controls.enabled = this.view === 'room' && !on && !this.eyes
  }

  autoCamera() {
    return this.smart.enabled
  }

  private subject(): Subject {
    const body = this.body
    const fig = this.figure()
    const head = new THREE.Vector3()
    const bone = this.vrm?.humanoid?.getRawBoneNode('head')
    if (bone) {
      bone.getWorldPosition(head)
      head.y += 0.09
    } else head.set(fig.position.x, 1.4, fig.position.z)
    const posture = body?.posture ?? 'stand'
    let place: Subject['place'] = null
    if (posture === 'stand') {
      for (const id of ['window', 'mirror'] as const) {
        // Only what is in this room (the hall has no window).
        if (!this.built.groups[id] || roomOf(id, this.built.current) !== this.built.current) continue
        const p = this.spot(id).pos
        if (Math.hypot(p.x - head.x, p.z - head.z) < 0.7) place = id
      }
    }
    // The foot side of the bed, on the side toward the room.
    const bed = this.built.groups.bed
    bed.updateWorldMatrix(true, false)
    const side = this.side('bed')
    const screen = this.built.deskScreen
    screen.updateWorldMatrix(true, false)
    const screenAt = screen.localToWorld(new THREE.Vector3(0, 0, 0))
    const laptopCam = {
      pos: screen.localToWorld(new THREE.Vector3(0, 0.2, 0.06)),
      target: head.clone().sub(new THREE.Vector3(0, 0.06, 0)),
    }
    const mind = this.mindChair.lit > 0.05 ? this.built.mind.holo.getWorldPosition(new THREE.Vector3()) : null
    const holo = this.at === 'printer' && posture === 'stand' && this.built.current === 'workshop' ? this.built.holo.getWorldPosition(new THREE.Vector3()) : null
    return {
      head,
      holo,
      mind,
      screen: screenAt,
      laptopCam,
      yaw: body ? body.yaw : this.yaw,
      speed: body?.speed ?? 0,
      posture,
      place,
      tv: this.built.tvGlass.getWorldPosition(new THREE.Vector3()),
      // From the side of the bed toward the room, by the pillow end, above the
      // mattress; aimed at her head (lower, so her face is in the
      // upper third of the picture), never at the middle of the bed.
      bedCam: this.bedShot(bed, side, head),

    }
  }

  // The camera by the bed. Lying to read she faces the pillow end, so no
  // spot at the bedside sees the book past her; the camera goes up over the
  // bed on the room side and looks down at her face and the open pages.
  // Otherwise it keeps the foot-side view aimed at her head.
  private bedShot(bed: THREE.Object3D, side: number, head: THREE.Vector3) {
    const usual = { pos: new THREE.Vector3(side * 1.55, 1.3, 1.0).applyMatrix4(bed.matrixWorld), target: head.clone().add(new THREE.Vector3(0, -0.45, 0)) }
    if (!this.bookResting || !this.book) return usual
    const book = this.book.anchor.pos
    const local = bed.worldToLocal(book.clone())
    const pos = bed.localToWorld(new THREE.Vector3(local.x + side * 0.7, local.y + 1.1, local.z + 0.15))
    return { pos, target: head.clone().add(book).multiplyScalar(0.5).add(new THREE.Vector3(0, -0.05, 0)) }
  }

  // The stream itself belongs to sight.ts; only the picture is let go.
  private dropFeed() {
    if (this.video) {
      this.video.pause()
      this.video.srcObject = null
      this.video = null
    }
    if (this.feedTex) {
      this.built.feedMat.emissiveMap = null
      this.feedTex.dispose()
      this.feedTex = null
    }
  }

  // ---------- her eyes ----------

  // One still from her own eyes, as a JPEG data URI: she turns to the object,
  // waits for the turn to mostly settle (at most 1.2 s), then a camera at her
  // head, a little in front of her face at eye height, looks at the object
  // and is drawn once into a 768x512 float target without her own body or the
  // labels. A render target gets neither tone mapping nor the sRGB encoding
  // the screen gets, so both are applied here on the pixels to match what is
  // on screen. Stills are taken one at a time.
  // A thing in another room of her home: she is on her way there, so this
  // waits up to `walk` ms for her to be in that room (a glance does not wait).
  eyesOn(object: RoomId, walk = 0): Promise<string> {
    const run = this.eyesQueue.then(() => this.takeEyes(object, walk))
    this.eyesQueue = run.catch(() => {})
    return run
  }

  private async takeEyes(object: RoomId, walk: number): Promise<string> {
    if (!this.built.groups[object]) throw new Error(`there is no ${object} in her room`)
    const there = () => roomOf(object, this.built.current) === this.built.current
    const set = performance.now()
    while (!there() && !this.disposed && performance.now() - set < walk) await new Promise((r) => setTimeout(r, 100))
    if (!there()) throw new Error(`the ${object} is in another room`)
    this.glance = object
    try {
      const began = performance.now()
      while (performance.now() - began < 1200 && !(this.turnErr < 0.12 && !this.disposed)) await new Promise((r) => setTimeout(r, 50))
      if (this.disposed) throw new Error('her room was closed')
      return this.renderEyes(object)
    } finally {
      this.glance = null
    }
  }

  private renderEyes(object: RoomId): string {
    const W = 768, H = 512
    const fig = this.figure()
    const target = this.liveLook(object, new THREE.Vector3())
    const head = new THREE.Vector3()
    const bone = this.vrm?.humanoid?.getRawBoneNode('head')
    if (bone) bone.getWorldPosition(head)
    else head.set(fig.position.x, 1.45, fig.position.z)
    // The head's bone sits at its base; eyes are a little above and the lens a
    // little in front of the face, toward what she looks at.
    head.y += 0.09
    const fwd = new THREE.Vector3(target.x - head.x, 0, target.z - head.z)
    if (fwd.lengthSq() < 1e-6) fwd.set(Math.sin(this.yaw), 0, Math.cos(this.yaw))
    fwd.normalize()
    head.addScaledVector(fwd, 0.12)
    const cam = new THREE.PerspectiveCamera(65, W / H, 0.05, 400)
    cam.position.copy(head)
    cam.lookAt(target)
    cam.updateMatrixWorld(true)

    const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true })
    const hidden: THREE.Object3D[] = [fig, ...[...this.tags.values()].filter((t) => t.visible)]
    const was = hidden.map((o) => o.visible)
    hidden.forEach((o) => (o.visible = false))
    const buf = new Float32Array(W * H * 4)
    try {
      this.renderer.setRenderTarget(rt)
      this.renderer.clear()
      this.renderer.render(this.scene, cam)
      this.renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf)
    } finally {
      this.renderer.setRenderTarget(null)
      hidden.forEach((o, i) => (o.visible = was[i]))
      rt.dispose()
    }

    // ACES filmic as three applies it, then sRGB, rows turned the right way up.
    const exposure = this.renderer.toneMappingExposure / 0.6
    const aces = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
    const srgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas to draw her sight on')
    const img = ctx.createImageData(W, H)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = ((H - 1 - y) * W + x) * 4
        const o = (y * W + x) * 4
        const r = Math.max(0, buf[i]) * exposure, g = Math.max(0, buf[i + 1]) * exposure, b = Math.max(0, buf[i + 2]) * exposure
        const tr = 1.60475 * aces(0.59719 * r + 0.35458 * g + 0.04823 * b) - 0.53108 * aces(0.076 * r + 0.90834 * g + 0.01566 * b) - 0.07367 * aces(0.0284 * r + 0.13383 * g + 0.83777 * b)
        const tg = -0.10208 * aces(0.59719 * r + 0.35458 * g + 0.04823 * b) + 1.10813 * aces(0.076 * r + 0.90834 * g + 0.01566 * b) - 0.00605 * aces(0.0284 * r + 0.13383 * g + 0.83777 * b)
        const tb = -0.00327 * aces(0.59719 * r + 0.35458 * g + 0.04823 * b) - 0.07276 * aces(0.076 * r + 0.90834 * g + 0.01566 * b) + 1.07602 * aces(0.0284 * r + 0.13383 * g + 0.83777 * b)
        img.data[o] = Math.round(255 * srgb(Math.min(1, Math.max(0, tr))))
        img.data[o + 1] = Math.round(255 * srgb(Math.min(1, Math.max(0, tg))))
        img.data[o + 2] = Math.round(255 * srgb(Math.min(1, Math.max(0, tb))))
        img.data[o + 3] = 255
      }
    }
    ctx.putImageData(img, 0, 0)
    return canvas.toDataURL('image/jpeg', 0.82)
  }

  // ---------- her mind chair ----------

  // Where the seat is (the middle of the pan), which way it faces, where she
  // stands to step in and the way she faces going out; in the room's frame.
  private mindPose() {
    const m = this.built.mind
    m.group.updateMatrixWorld(true)
    const seat = m.group.localToWorld(m.seatAt.clone())
    const stand = m.group.localToWorld(new THREE.Vector3(0, 0, 0.95))
    const facing = m.group.getWorldDirection(new THREE.Vector3())
    const yaw = Math.atan2(facing.x, facing.z)
    return { seat: { x: seat.x, z: seat.z }, yaw, stand: { x: stand.x, z: stand.z }, out: Math.atan2(stand.x - seat.x, stand.z - seat.z) }
  }

  // Whether she sits in it, settled: the seat may tip back.
  private mindSeated() {
    const b = this.body
    return !!b && this.inputs.activity === 'chair' && this.behaviour?.mindSeat === true && b.posture === 'armchair' && b.clip === 'sit-idle'
  }

  // She tips back with the seat: about its hinge, as one.
  private tiltFigure() {
    const k = this.mindChair.tilt
    if (k < 0.001) return
    const m = this.built.mind
    m.group.updateMatrixWorld(true)
    const fig = this.figure()
    const hinge = m.group.localToWorld(m.hinge.clone())
    const axis = new THREE.Vector3(1, 0, 0).transformDirection(m.group.matrixWorld)
    const q = new THREE.Quaternion().setFromAxisAngle(axis, -RECLINE * k * k * (3 - 2 * k))
    fig.position.sub(hinge).applyQuaternion(q).add(hinge)
    fig.quaternion.premultiply(q)
    fig.updateMatrixWorld(true)
  }

  // Her palms lie flat on the glowing pads: a two-bone reach to each, the hand
  // turned flat, the fingers a little curled.
  private mindArms() {
    const L = this.mindL, R = this.mindR
    if (!L || !R || !L.ok || !R.ok) return
    const w = this.mindChair.lit > 0.05 && this.mindChair.tilt > 0 ? Math.min(1, this.mindChair.tilt * 2) : this.mindSeated() ? 0.3 : 0
    if (w <= 0.001 || (this.phone?.w ?? 0) > 0.05) return
    const m = this.built.mind
    m.seat.updateMatrixWorld(true)
    const fwd = new THREE.Vector3(0, 0, 1).transformDirection(m.seat.matrixWorld)
    const down = new THREE.Vector3(0, -1, 0).transformDirection(m.seat.matrixWorld)
    const side = new THREE.Vector3(1, 0, 0).transformDirection(m.group.matrixWorld) // her left
    for (const [arm, pad, out] of [[L, m.pads[0], side.clone()], [R, m.pads[1], side.clone().negate()]] as const) {
      arm.save()
      arm.w = w
      const at = pad.getWorldPosition(new THREE.Vector3())
      arm.reach(at.addScaledVector(down, -0.035).addScaledVector(fwd, -0.05), fwd, out)
      arm.turn(fwd, down)
      arm.curl(0.2)
    }
  }

  // The thing she reached for by thought: where it is, in the world (the whole
  // house is drawn in the room's frame, so a thing in another room is simply
  // there, through the walls).
  private thingPoint(id: string): THREE.Vector3 | null {
    const f = FIXED[id]
    if (f) {
      const r = this.built.rooms[f.room]
      return r ? r.group.localToWorld(new THREE.Vector3(...f.look)) : null
    }
    const g = this.built.groups[id]
    if (!g) return null
    g.updateWorldMatrix(true, true)
    return new THREE.Box3().setFromObject(g).getCenter(new THREE.Vector3())
  }

  // What the core says of her in the chair: the step she thinks of, and a
  // thing she just reached for (a pulse of light goes there once).
  setChair(c: { thought?: string; reach?: string; reach_at?: string } | undefined) {
    this.mindChair.setThought(c?.thought ?? '')
    const key = c?.reach ? `${c.reach}|${c.reach_at}` : ''
    if (key && key !== this.reachKey && c?.reach) {
      const p = this.thingPoint(c.reach)
      if (p) this.mindChair.pulse(p)
    }
    this.reachKey = key
  }

  // ---------- her things, her phone, the call ----------

  // The things she made and put in her home (HOME-9).
  setItems(items: HomeItem[] | undefined) {
    this.items.set(items ?? [])
  }

  // For the lab: a thing with its model already in hand.
  injectItem(it: HomeItem, m: import('../types').Model3D) {
    this.items.inject(it, m)
  }

  // What the workshop shows: the model in the printer's light, its pictures on
  // the wall (the core's workshop view; undefined when no build made a model).
  setWorkshop(w: { model: number; pictures: number[]; active: boolean } | undefined) {
    const key = `${w?.model ?? ''}|${(w?.pictures ?? []).join(',')}`
    if (key !== this.shopKey) {
      const was = this.shopKey.split('|')
      this.shopKey = key
      if (was[0] !== String(w?.model ?? '')) this.hologram.set(w ? w.model : null, this.loadModel)
      if (was[1] !== (w?.pictures ?? []).join(',')) this.wall.set(w?.pictures ?? [], this.loadPicture)
    }
    this.hologram.setActive(!!w?.active)
    // In the chair the model shows above her while she builds, else her thoughts' shape.
    this.mindChair.setBuilding(!!w?.active)
    this.mindChair.model.setActive(!!w?.active)
    const mk = w?.active ? w.model : null
    if (mk !== this.mindModel) {
      this.mindModel = mk
      this.mindChair.model.set(mk, this.loadModel)
    }
  }
  private mindModel: number | null = null

  // For the lab: a model and pictures already in hand.
  injectWorkshop(m: import('../types').Model3D, urls: string[], active: boolean) {
    this.hologram.show(m)
    this.hologram.setActive(active)
    this.mindChair.setBuilding(active)
    this.mindChair.model.show(m)
    this.mindChair.model.setActive(active)
    let n = 0
    this.wall.set(urls.map(() => ++n), async (id) => urls[id - 1])
  }

  // What her phone is doing in her hand: typing a reply, on a call, or put away.
  // A gesture she wrote: her face and head (any posture), and her body when
  // she stands.
  gesture(move: string | undefined, face: string | undefined) {
    if (move === 'sip') {
      this.mugArm?.sipSoon()
      this.fl.gesture(undefined, face)
      return
    }
    this.fl.gesture(move, face)
    if (move) this.behaviour?.gesture(move)
  }

  setPhone(phone: 'typing' | 'call' | '' | undefined) {
    this.phoneWant = phone ?? ''
  }

  private phoneUse(): PhoneUse {
    return this.phoneBase() || (this.bookResting ? 'book' : '')
  }

  private phoneBase(): PhoneUse {
    if (this.phoneWant === 'call' || this.call) {
      if (!this.call?.video) return 'ear'
      return this.call.camera === 'world' ? 'world' : 'selfie'
    }
    return this.phoneWant === 'typing' ? 'typing' : ''
  }

  // The call she is on; with video her phone's camera is drawn from the room
  // about nine times a second and sent to the core.
  setCall(call: CallState | null | undefined) {
    this.call = call ?? null
    this.phone?.setLit(this.call?.video ? 1.1 : 0.5)
    if (!this.call?.video) this.stopCall()
  }

  private stopCall() {
    this.callRT?.dispose()
    this.callOut?.dispose()
    this.callQuad?.dispose()
    this.callRT = this.callOut = null
    this.callQuad = null
    this.onCallFrame(null)
  }

  private callTick(now: number) {
    if (!this.call?.video || this.callBusy || now - this.callAt < 115) return
    this.callAt = now
    this.callBusy = true
    this.callShot()
      .then((blob) => {
        if (!blob || !this.call?.video) return
        this.onCallFrame(blob)
        return this.postFrame?.(blob)
      })
      .catch((e) => console.warn(`Her phone: a frame did not go: ${(e as Error).message}`))
      .finally(() => (this.callBusy = false))
  }

  // One picture from her phone's camera, as a JPEG; null while the phone is
  // not yet in her hand. Not through the occlusion pass, and the shadows are
  // the ones just drawn.
  async callShot(): Promise<Blob | null> {
    const ph = this.phone
    const call = this.call
    if (!ph || !call || ph.w < 0.4 || this.host.clientWidth < 2) return null
    const W = 360, H = 640
    if (!this.callRT) {
      this.callRT = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: true, samples: 2 })
      this.callOut = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType })
      this.callQuad = new FullScreenQuad(new THREE.ShaderMaterial({
        uniforms: { tMap: { value: this.callRT.texture } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        // The renderer's own tone mapping (ACES, as the canvas has) and sRGB,
        // done by hand because a target is not tone mapped.
        fragmentShader: `varying vec2 vUv; uniform sampler2D tMap;
          #include <tonemapping_pars_fragment>
          void main() {
            vec3 c = ACESFilmicToneMapping(max(texture2D(tMap, vUv).rgb, 0.0));
            c = clamp(c, 0.0, 1.0);
            c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
            gl_FragColor = vec4(c, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }))
      this.callCanvas = document.createElement('canvas')
      this.callCanvas.width = W
      this.callCanvas.height = H
    }
    // Where it looks from: the phone, its screen toward her for the selfie
    // (the front camera looks back at her face) and its back toward the
    // world for the other.
    const cam = this.callCam
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(ph.quat)
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(ph.quat)
    const head = this.vrm?.humanoid?.getRawBoneNode('head')
    const face = head ? head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.11, 0)) : ph.pos.clone().addScaledVector(n, -0.4)
    cam.fov = 62
    if (call.camera === 'world') {
      cam.position.copy(ph.pos).addScaledVector(n, -0.012)
      cam.up.set(0, 1, 0)
      const at = call.at as RoomId | undefined
      const aim = at && this.built.groups[at] ? this.liveLook(at, new THREE.Vector3()) : cam.position.clone().addScaledVector(n, -5)
      if (at && this.built.groups[at]) cam.fov = 55
      cam.lookAt(aim)
    } else {
      // The arm is short of 40 cm, so the lens is wide enough to take her
      // in from where the phone really is.
      cam.fov = 72
      cam.position.copy(ph.pos).addScaledVector(n, 0.012)
      cam.up.copy(u)
      cam.lookAt(face)
    }
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld(true)

    const r = this.renderer
    const dome = this.skyDome
    const wasEyes = this.eyes
    const headBone = this.vrm?.humanoid?.getRawBoneNode('head')
    if (wasEyes) headBone?.scale.setScalar(1)
    const undo = this.solidHouse()
    const shadows = r.shadowMap.autoUpdate
    r.shadowMap.autoUpdate = false
    dome.follow(cam)
    const px = new Uint8Array(W * H * 4)
    try {
      r.setRenderTarget(this.callRT)
      r.clear()
      r.render(this.scene, cam)
      r.setRenderTarget(this.callOut)
      this.callQuad!.render(r)
      r.readRenderTargetPixels(this.callOut!, 0, 0, W, H, px)
    } finally {
      r.setRenderTarget(null)
      r.shadowMap.autoUpdate = shadows
      dome.follow(this.camera)
      undo()
      if (wasEyes) headBone?.scale.setScalar(0.001)
    }
    const c = this.callCanvas!
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(W, H)
    // Rows come up from the bottom.
    for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4)
    ctx.putImageData(img, 0, 0)
    return new Promise((ok) => c.toBlob((b) => ok(b), 'image/jpeg', 0.7))
  }

  // The house as it really stands, whatever the room camera has cut away:
  // walls whole, doors and the furniture that stepped aside back. Returns the
  // way back.
  private solidHouse(): () => void {
    const back: (() => void)[] = []
    for (const name of BUILT) {
      for (const w of this.built.rooms[name]?.walls ?? []) {
        for (const m of w.mats) {
          const was = [m.opacity, m.transparent, m.depthWrite, m.colorWrite] as const
          m.opacity = 1
          m.transparent = false
          m.depthWrite = true
          m.colorWrite = true
          back.push(() => Object.assign(m, { opacity: was[0], transparent: was[1], depthWrite: was[2], colorWrite: was[3] }))
        }
        for (const x of w.extras) {
          const was = x.visible
          x.visible = true
          back.push(() => (x.visible = was))
        }
      }
    }
    const pieces = [...Object.values(this.built.groups), ...this.built.decor, this.built.armchair]
    for (const o of pieces) {
      const was = o.visible
      o.visible = true
      back.push(() => (o.visible = was))
    }
    return () => back.forEach((f) => f())
  }

  // ---------- the weather ----------

  // When the sun rises and sets where the user lives; undefined keeps a
  // mild day's.
  setSun(s: Sun | undefined) {
    this.sun = s
    this.skyKey = ''
  }

  setOutside(o: Outside | null) {
    this.outside = o
    this.outsideAt = performance.now()
  }

  private hour() {
    if (this.outside) return this.outside.hour + (performance.now() - this.outsideAt) / 3.6e6
    const d = new Date()
    return d.getHours() + d.getMinutes() / 60
  }

  // Sky, light and falling weather follow the hour and the sky outside.
  private applyWeather(dt: number, first = false) {
    const b = this.built
    const kind: SkyKind = this.outside?.sky ?? 'clear'
    const p = phaseAt(this.hour(), this.sun)
    const cover = coverOf(kind, this.outside?.cloud_pct)
    const rate = first ? 1000 : 1.5
    this.shown.day = ease(this.shown.day, p.day, rate, dt || 1)
    this.shown.warm = ease(this.shown.warm, p.warm, rate, dt || 1)
    this.shown.cover = ease(this.shown.cover, cover, rate, dt || 1)
    const { day, warm, cover: c } = this.shown

    const key = `${Math.round(day * 40)}|${Math.round(warm * 20)}|${kind}|${Math.round(c * 10)}|${Math.round(p.hour * 4)}`
    if (key !== this.skyKey) {
      this.skyKey = key
      this.skyDome.paint({ day, warm, hour: p.hour, sun: p.sun }, kind, c)
    }
    this.island.wind(this.outside?.wind_kph ?? 0, this.outside?.gust_kph ?? 0, this.outside?.wind_deg ?? 0)
    this.fallFor(kind)

    // Lightning, now and then in a storm: a brief flash of sky and light.
    let flash = 0
    if (this.flashT > 0) {
      this.flashT -= dt
      flash = Math.max(0, this.flashT / 0.4) * (Math.sin(this.flashT * 45) > -0.3 ? 1 : 0.35)
    } else if (kind === 'storm' && !this.reduced) {
      this.nextFlash -= dt
      if (this.nextFlash <= 0) {
        this.flashT = 0.4
        this.nextFlash = 8 + Math.random() * 12
      }
    }
    b.flash.opacity = flash * 0.7

    const L = b.lights
    // The window's light: the sun where it really is in the sky (the dome's
    // own maths), or the moon at night, dim and blue; clouds dim it. Near
    // dawn and dusk the weight of each goes through zero before the light
    // changes sides, so it never jumps.
    const sunUp = day >= 0.2
    const dir = (sunUp ? sunAt(p, this.sunV) : this.sunV.copy(MOON_DIR))
    dir.y = Math.max(0.1, dir.y)
    dir.normalize()
    const sunW = THREE.MathUtils.smoothstep(day, 0.2, 0.5)
    const moonW = 1 - THREE.MathUtils.smoothstep(day, 0.02, 0.2)
    const sunI = (5.5 + warm * 1.2) * sunW * (1 - 0.9 * c)
    if (sunUp) L.sun.color.set(0xfff1dc).lerp(this.amber, warm * 0.6)
    else L.sun.color.set(0x9db8ff)
    L.sun.intensity = (sunUp ? sunI : 0.9 * moonW * (1 - 0.6 * c)) + flash * 4
    this.fitSun(dir)
    this.bounceFrom(dir, sunUp ? sunI : 0, warm)
    L.hemi.color.set(0x9fb4e8).lerp(this.skyDay, day)
    L.hemi.intensity = lerp(0.3, 1.5, day) * (1 + 0.25 * c) + flash * 1.2
    this.renderer.toneMappingExposure = lerp(1.05, 0.95, day)
    // The haze and the sea: night blue to a pale day, greyed by cloud, warm at
    // the ends of the day; a flash of lightning lights them.
    const grey = new THREE.Color(0x161b2c).lerp(new THREE.Color(0x8f98a6), day)
    const haze = new THREE.Color(0x2a3260).lerp(new THREE.Color(0xcfe3f2), day).lerp(new THREE.Color(0xf0a070), warm * 0.6).lerp(grey, c * 0.7)
    if (kind === 'fog') haze.lerp(new THREE.Color(0x262b3b).lerp(new THREE.Color(0xc9ced6), day), 0.9)
    this.skyDome.update(this.reduced ? 0 : dt, this.outside?.wind_kph ?? 0, this.outside?.wind_deg ?? 0, haze, flash)
    haze.lerp(new THREE.Color(0xffffff), flash * 0.5)
    ;(this.scene.fog as THREE.Fog).color.copy(haze)
    // How far one can see at home sets how thick the haze is.
    const vis = this.outside?.vis_m
    const far = vis ? Math.min(170, Math.max(25, vis / 60)) : kind === 'fog' ? 60 : 170
    ;(this.scene.fog as THREE.Fog).near = Math.min(far * 0.25, kind === 'fog' ? 8 : 40)
    ;(this.scene.fog as THREE.Fog).far = far
    this.island.sea.color.set(0x07121c).lerp(new THREE.Color(0x1d5a6d), day).lerp(grey.clone().multiplyScalar(0.6), c * 0.5)
    // Lamps are on in the evening and night, low by day, and come up on a
    // dark grey afternoon.
    const lamp = Math.min(1, Math.max(0, 1 - day + 0.35 * c * day))
    L.floor.intensity = lerp(0.6, 3.4, lamp)
    L.bed.intensity = lerp(0.4, 3.2, lamp)
    L.desk.intensity = lerp(0.8, 6, lamp)
    for (const s of b.shades) s.emissiveIntensity = 0.1 + 0.5 * lamp

    // While she sleeps the lamps, fairy lights and screens fade off over about
    // three seconds, leaving the window's light; the bedside lamp is on while
    // she reads and dim while she rests. They come back when she wakes.
    const act = this.inputs.activity
    const step = first ? 1 : dt / 3
    this.lit = move(this.lit, act === 'asleep' ? 0 : 1, step)
    this.bedLit = move(this.bedLit, act === 'asleep' ? 0 : act === 'resting' ? 0.4 : 1, step)
    const lit = this.lit
    L.floor.intensity *= lit
    L.desk.intensity *= lit
    L.monitor.intensity = 0.8 * lit
    L.bed.intensity *= this.bedLit
    b.tvLight.intensity = this.tvBase * lit
    for (const s of b.shades) s.emissiveIntensity *= lit
    b.glow.emissiveIntensity = (this.reduced ? 2 : 2 + Math.sin(this.t * 2) * 0.25) * lit
    if (this.screenBase < 0) this.screenBase = (this.deskScreenMat as THREE.MeshStandardMaterial).emissiveIntensity
    ;(this.deskScreenMat as THREE.MeshStandardMaterial).emissiveIntensity = this.screenBase * lit
    b.feedMat.emissiveIntensity = this.feedBase * lit
    if (this.tvMat) this.tvMat.emissiveIntensity = this.feedBase * lit
    // A little more exposure in the dark so the bed is not black.
    this.renderer.toneMappingExposure += 0.35 * (1 - lit) * (1 - day)
  }

  private sunV = new THREE.Vector3()
  private amber = new THREE.Color(0xffb77a)
  private skyDay = new THREE.Color(0xcfe0ff)

  // Points the sun's shadow camera along the light and fits it to the whole
  // house (all the rooms are drawn, so the walls of the others shade this one
  // too). Done only when the light or the room changes.
  private fitSun(dir: THREE.Vector3) {
    const key = `${this.built.current}|${dir.x.toFixed(3)}|${dir.y.toFixed(3)}|${dir.z.toFixed(3)}`
    if (key === this.sunKey) return
    this.sunKey = key
    const sun = this.built.lights.sun
    const pts: THREE.Vector3[] = []
    for (const name of BUILT) {
      const r = this.built.rooms[name]
      if (!r || r.def.open) continue
      r.group.updateWorldMatrix(true, false)
      for (const x of [0, r.def.w]) for (const y of [0, ROOM_H]) for (const z of [0, r.def.d]) pts.push(r.group.localToWorld(new THREE.Vector3(x, y, z)))
    }
    const centre = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3())
    sun.position.copy(centre).addScaledVector(dir, 40)
    sun.target.position.copy(centre)
    sun.updateMatrixWorld()
    sun.target.updateMatrixWorld()
    const cam = sun.shadow.camera
    cam.position.copy(sun.position)
    cam.lookAt(centre)
    cam.updateMatrixWorld()
    const inv = cam.matrixWorld.clone().invert()
    const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate()
    for (const p of pts) {
      p.applyMatrix4(inv)
      lo.min(p)
      hi.max(p)
    }
    Object.assign(cam, { left: lo.x - 0.3, right: hi.x + 0.3, bottom: lo.y - 0.3, top: hi.y + 0.3, near: Math.max(0.5, -hi.z - 1), far: -lo.z + 1 })
    cam.updateProjectionMatrix()
  }

  // The patch of sun on the floor gives some light back to the room: a soft
  // point light where the beam through the window lands.
  private bounceFrom(dir: THREE.Vector3, sunI: number, warm: number) {
    const r = this.built.rooms[this.built.current]
    const win = r.def.window
    if (!win || sunI <= 0.01) {
      this.bounce.intensity = 0
      return
    }
    const at = new THREE.Vector3((win.x0 + win.x1) / 2, (win.y0 + win.y1) / 2, 0)
    r.group.updateWorldMatrix(true, false)
    const w = r.group.localToWorld(at.clone())
    // The beam runs from the window along -dir; to the floor.
    const t = (w.y - 0.1) / dir.y
    const floor = r.group.worldToLocal(w.addScaledVector(dir, -t))
    floor.set(THREE.MathUtils.clamp(floor.x, 0.5, r.def.w - 0.5), 0.9, THREE.MathUtils.clamp(floor.z, 0.5, r.def.d - 0.5))
    this.bounce.position.copy(r.group.localToWorld(floor))
    this.bounce.color.set(0xffe4bd).lerp(this.amber, warm * 0.5)
    this.bounce.intensity = sunI * 0.5
  }

  // Rain or snow, over the island round the house.
  private fallFor(kind: SkyKind) {
    const o = this.outside
    const rainy = kind === 'drizzle' || kind === 'rain' || kind === 'storm'
    const snowy = kind === 'snow'
    const wind = o?.wind_kph ?? 0
    const mm = o?.rain_mm ?? 0
    const base = kind === 'drizzle' ? 40 : kind === 'rain' ? 90 : 170
    const count = Math.round(Math.min(240, base + mm * 25) * (this.reduced ? 0.5 : 1))
    const key = rainy ? `rain|${count}|${Math.round(wind / 8)}` : snowy ? `snow|${this.reduced ? 1 : 0}` : ''
    if (key === this.fallKey) return
    this.fallKey = key
    const slow = this.reduced ? 0.4 : 1
    this.island.fall(rainy ? 'rain' : snowy ? 'snow' : '', (rainy ? count : this.reduced ? 40 : 90) * 12, wind, slow)
  }

  // ---------- the loop ----------

  private tick = (now: number) => {
    if (this.disposed) return
    this.raf = requestAnimationFrame(this.tick)
    const dt = Math.min(0.1, (now - this.last) / 1000)
    if (dt < FRAME) return
    this.last = now
    if (document.hidden) return
    this.t += dt
    const t = this.t
    const b = this.built
    this.applyWeather(dt)
    this.island.update(this.reduced ? dt * 0.5 : dt, t)
    // The model on the workshop's printer turns slowly in its light.
    b.holo.rotation.y += dt * (this.reduced ? 0.15 : 0.5)
    b.holo.position.y = 1.3 + (this.reduced ? 0 : Math.sin(t * 1.3) * 0.03)
    this.hologram.update(dt, this.reduced)
    if (!this.reduced) {
      // Curtains lean in the wind a little.
      const wind = Math.min(1, (this.outside?.wind_kph ?? 0) / 50)
      b.curtains.forEach((c, i) => {
        // Only into the room: a negative turn about x swings the hem away
        // from the wall, a positive one would push it through.
        c.rotation.x = -(0.5 + 0.5 * Math.sin(t * 0.7 + i * 1.3)) * (0.012 + wind * 0.05) - wind * 0.02
      })
    }

    this.slide(dt)
    this.doors(dt)
    const fig = this.figure()
    const body = this.body
    const beh = this.behaviour
    const standing = !body || body.posture === 'stand'
    if (standing && !body?.locked) this.bedSideHeld = this.side('bed')
    // At her object she faces it; told to look at another, or glancing at one
    // for a still, she turns to that instead. Looking at Thomas on the TV her
    // body turns part of the way and her head all of it. Sitting or lying
    // only the head and eyes turn.
    const focus = this.glance ?? this.looking ?? this.at
    const away = focus !== this.at
    const tvPos = b.tvGlass.getWorldPosition(this.tmp)
    const px = body ? body.x : fig.position.x
    const pz = body ? body.z : fig.position.z
    const toTv = Math.atan2(tvPos.x - px, tvPos.z - pz)
    // Sitting at the desk in her laptop's view she looks into the camera. In
    // the room she looks at her monitor while she works (typing, replying,
    // building) and at the TV, where he is, only for a moment when he sends a
    // message or she starts to speak.
    const seated = body?.posture === 'chair'
    const viewer = this.view === 'laptop' && seated && !away
    const working = this.inputs.typing || this.inputs.replying || this.inputs.building
    const glancing = this.t < this.glanceUntil
    // Watching her TV, in the armchair or on the bed, her eyes stay on the
    // screen: no glances away, only the small jumps of eyes at rest on it.
    const watching = this.watchingTv()
    const tvHere = homeOf('tv') === this.built.current
    const tv = tvHere && !away && !viewer && (watching || (seated ? glancing || ((beh?.glanceTv ?? false) && !working) : this.looksAtTv || (beh?.glanceTv ?? false)))
    const watch = tv || viewer
    const cam = this.camera.position
    const aim = this.liveLook(focus, this.aimAt)
    const toFocus = Math.atan2(aim.x - px, aim.z - pz)
    const base = this.spot(this.at).face
    if (body) {
      body.lookYaw = away ? toFocus : tv && this.looksAtTv ? base + 0.6 * wrap(toTv - base) : null
      this.yaw = body.yaw
    }
    // How far the turn has come, for the stills: only a standing body turns.
    this.turnErr = body && standing && body.lookYaw !== null ? Math.abs(wrap(body.lookYaw - body.yaw)) : 0.05

    // Her eyes: the TV when he is there, else what she works at or has
    // turned to, with the small jumps living eyes make; lying, up or at her book.
    this.saccades.update(dt, !watch || watching, (this.reduced ? 0.25 : 1) * (watching ? 2.5 : 1))
    let eyes: THREE.Vector3 = viewer ? cam : tv ? tvPos : aim
    const lying = body?.posture === 'lie'
    if (lying && !tv && !away && this.vrm) {
      const head = this.vrm.humanoid?.getRawBoneNode('head')
      const hp = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(px, 0.8, pz)
      const hand = this.vrm.humanoid?.getRawBoneNode('rightHand')
      eyes = this.bookResting && this.book ? this.book.anchor.pos.clone() : this.book?.visible && hand ? hand.getWorldPosition(new THREE.Vector3()) : hp.add(new THREE.Vector3(0, 1.2, 0))
    }
    this.gaze.position.set(
      ease(this.gaze.position.x, eyes.x + this.saccades.x, 18, dt),
      ease(this.gaze.position.y, eyes.y + this.saccades.y, 18, dt),
      ease(this.gaze.position.z, eyes.z, 18, dt),
    )

    // The head, relative to a body that is not turning with it.
    const headAim = viewer ? Math.atan2(cam.x - px, cam.z - pz) : tv ? toTv : away ? toFocus : this.yaw
    let headTurn = 0
    if (watch || away) {
      if (lying && body) {
        // Her spine lies along the bed: the head turns about it, left or
        // right of the bed's length by which side the thing is on.
        const side = Math.sin(headAim - this.yaw)
        headTurn = Math.max(-0.9, Math.min(0.9, side * 1.3))
      } else headTurn = Math.max(standing ? -1.2 : -1.0, Math.min(standing ? 1.2 : 1.0, wrap(headAim - this.yaw)))
    }
    // The clips that move her head themselves leave less to the drift on top.
    const clip = body?.clip ?? ''
    const headClip = /^(talk-|nod|gaze|sit-talk|lie-talk|lie-nod|typing|look-around|thinking|sit-think)/.test(clip)
    const mood = {
      drift: lying ? 0.2 : headClip || watching ? 0.35 : 1,
      breath: beh?.asleep ? 0.55 : 1,
      closed: beh?.asleep ? 1 : this.mindChair.lit > 0.5 ? 0.85 : 0,
    }
    this.phone?.restore()
    this.mindL?.restore()
    this.mindR?.restore()
    this.life?.restore()
    this.mugArm?.restore()
    beh?.update(dt)
    this.mindChair.update(dt, this.mindSeated(), !!this.inputs.building || this.inputs.activity === 'chair')
    const figNow = this.figure()
    figNow.rotation.x = figNow.rotation.z = 0
    body?.update(dt)
    this.tiltFigure()
    if (!body) fig.rotation.y = this.yaw + this.modelYaw
    this.life?.apply(dt, headTurn, watch, mood, { head: this.fl.head, neck: this.fl.neck })
    this.holdMug(dt)
    this.mindArms()
    this.bookRest(dt)
    if (body) this.phone?.update(dt, this.phoneUse(), body.yaw, body.posture, !this.mugArm?.grip)
    this.items.mugAt(this.mugDrawn)
    this.fl.step(dt, !!beh?.asleep || this.mindChair.tilt > 0.6)
    if (this.vrm?.expressionManager) this.fl.express(this.vrm.expressionManager, dt)
    this.vrm?.update(dt)
    this.updateBook(dt)
    this.drawMug()
    this.mug.update(dt, this.mugArm?.grip ?? null)
    this.ornament.update(dt)
    this.updateCamera(dt)
    // While another screen is open her room is hidden: she carries on, but
    // nothing is drawn.
    if (this.host.clientWidth < 2) return
    this.draw()
    this.labels.render(this.scene, this.camera)
    this.callTick(now)
  }

  // Which way her face looks, turned to agree with her body (VRM 0 and 1 face
  // opposite ways), as through her eyes; with her heading mixed in, so a face
  // turned up to the ceiling still has a way.
  private herGaze() {
    const gaze = new THREE.Vector3(0, 0, 1)
    const y = this.body?.yaw ?? this.yaw
    const hb = this.vrm?.humanoid?.getRawBoneNode('head')
    if (hb) {
      gaze.applyQuaternion(hb.getWorldQuaternion(new THREE.Quaternion()))
      if (gaze.x * Math.sin(y) + gaze.z * Math.cos(y) < 0) gaze.negate()
    }
    return gaze.add(new THREE.Vector3(Math.sin(y), 0, Math.cos(y)).multiplyScalar(0.6))
  }

  // The top of the bed (the quilt, a pillow) under a point.
  private bedTop(x: number, z: number) {
    this.bedRay.set(new THREE.Vector3(x, 1.6, z), new THREE.Vector3(0, -1, 0))
    const hit = this.bedRay.intersectObject(this.built.groups.bed, true)[0]
    return hit ? hit.point.y : 0.66
  }
  private bedRay = new THREE.Raycaster()
  private bookResting = false

  // Lying to read, the open book lies on the mattress ahead of her and her
  // right arm reaches to rest the hand on its page. Before the phone's arm moves.
  private bookRest(dt: number) {
    const book = this.book, ph = this.phone, body = this.body
    this.bookResting = !!book && !!ph && !this.phoneBase() && this.bookWant && body?.posture === 'lie' && body.clip === 'lie-read'
    if (!this.bookResting || !book || !ph) {
      if (ph) ph.rest = null
      return
    }
    const head = this.vrm?.humanoid?.getRawBoneNode('head')?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3()
    const a = book.anchor
    a.update(dt, head, this.herGaze(), (x, z) => this.bedTop(x, z))
    ph.rest = { p: a.edge(), u: a.across.clone().negate(), n: a.n.clone().negate() }
  }

  // The book: in hand, or open on the bed while she lies reading. A phone in
  // her right hand sends it away until the phone is put away.
  private updateBook(dt: number) {
    const book = this.book
    if (!book) return
    const clip = this.body?.clip ?? ''
    // Lying or getting down to lie, the closed book is on the bed, not in her
    // hand (in hand it sank into her chest and thigh); she takes it up open.
    const down = this.body?.posture === 'lie' || this.body?.posture === 'bedsit'
    book.show(this.bookWant && !this.phoneBase() && (!down || clip === 'lie-read') && !/^(sit-down|lie-down)/.test(clip))
    book.update(dt, { clip, open: this.body?.posture === 'lie' && clip === 'lie-read' })
  }

  // The picture: through the occlusion pass when there is one.
  draw() {
    if (this.ao) this.ao.render(this.scene, this.camera)
    else this.renderer.render(this.scene, this.camera)
  }

  // The walls the camera is outside of, and the walls she is outside of
  // (in the rooms she is not in), fade away, as in The Sims: from behind
  // her or from high above, what is in front of the camera is cut away and
  // the house shows. A wall takes its window, curtains and doors with it.
  // Gone, it still casts its shadow.
  private fadeWalls(dt: number) {
    const inv = new THREE.Matrix4()
    const c = new THREE.Vector3()
    const h = new THREE.Vector3()
    const fig = this.figure()
    const outside = !!ROOMS[this.built.current].open
    // The free camera sees real walls: nothing is cut away.
    const real = this.cam === 'god'
    for (const name of BUILT) {
      const room = this.built.rooms[name]
      if (!room) continue
      inv.copy(room.group.matrixWorld).invert()
      c.copy(this.camera.position).applyMatrix4(inv)
      h.set(fig.position.x, 1, fig.position.z).applyMatrix4(inv)
      const def = ROOMS[name]
      for (const w of room.walls) {
        let out: boolean
        if (real) out = false
        else if (outside) {
          // Out in the garden she and the camera are both outside the house:
          // a wall goes only when it stands between them.
          const a = w.axis === 'x' ? c.x : c.z, b = w.axis === 'x' ? h.x : h.z
          const t = (w.at - a) / (b - a)
          const o = w.axis === 'x' ? c.z + (h.z - c.z) * t : c.x + (h.x - c.x) * t
          out = (a - w.at) * (b - w.at) < 0 && o > -0.3 && o < (w.axis === 'x' ? def.d : def.w) + 0.3
        } else {
          const camOut = ((w.axis === 'x' ? c.x : c.z) - w.at) * w.inner < 0.02
          const herOut = name !== this.built.current && ((w.axis === 'x' ? h.x : h.z) - w.at) * w.inner < 0
          out = camOut || herOut
        }
        w.show += ((out ? 0 : 1) - w.show) * (1 - Math.exp(-14 * dt))
        if (Math.abs(w.show - (out ? 0 : 1)) < 0.01) w.show = out ? 0 : 1
        const solid = w.show > 0.99
        // A wall that is cut away is not drawn but still stands for the light:
        // the sun comes in at the window and nowhere else, whatever the camera.
        const gone = w.show <= 0.02
        for (const m of w.mats) {
          m.opacity = w.show
          m.transparent = !solid
          m.depthWrite = solid
          m.colorWrite = !gone
        }
        for (const x of w.extras) x.visible = w.show > 0.5
      }
    }
    // Furniture between the camera and her steps aside too, as the walls
    // do: the camera can be behind the wardrobe once its wall is cut away.
    // The bed, her desk and the fixed door and window always stay.
    const eye = this.camera.position
    const chest = new THREE.Vector3(fig.position.x, 1.1, fig.position.z)
    const dir = chest.clone().sub(eye)
    const far = dir.length()
    this.occRay.set(eye, dir.normalize())
    this.occRay.far = far
    for (const [id, g] of Object.entries(this.built.groups)) {
      if (id === 'bed' || id === 'computer' || id === 'door' || id === 'window') continue
      // The armchair is a child of the TV but steps aside on its own: the
      // chair's back can be in the way while the TV across the room is not.
      const arm = this.built.armchair
      const pieces: THREE.Object3D[][] = arm.parent === g ? [[arm], g.children.filter((c) => c !== arm)] : [[g]]
      pieces.forEach((objs, k) => this.occlude(`${id}.${k}`, objs, chest, fig.position, far, dt))
    }
    // And the furniture built into the rooms (the kitchen's, the workshop's).
    this.built.decor.forEach((d, i) => this.occlude(`decor.${i}`, [d], chest, fig.position, far, dt))
  }

  // Hides a piece of furniture only while its real shape, not its bounding
  // box, lies between the camera and her, or the camera is in it; it comes back once the view has
  // been clear for a moment, so it does not flicker at an edge. What she sits
  // or stands in always stays.
  private occlude(key: string, objs: THREE.Object3D[], chest: THREE.Vector3, feet: THREE.Vector3, far: number, dt: number) {
    const show = (v: boolean) => objs.forEach((o) => (o.visible = v))
    if (this.cam === 'god') return show(true)
    this.occBox.makeEmpty()
    for (const o of objs) this.occBox.expandByObject(o)
    if (this.occBox.containsPoint(chest) || this.occBox.containsPoint(feet)) {
      this.occClear.set(key, 1)
      return show(true)
    }
    const hit = this.occRay.intersectObjects(objs, true)[0]
    // In the way, or so near the camera (or round it) that it fills the view.
    const close = this.occBox.expandByScalar(0.35).containsPoint(this.camera.position)
    if (close || (hit && hit.distance < far - 0.25)) {
      this.occClear.set(key, 0)
      return show(false)
    }
    const clear = (this.occClear.get(key) ?? 1) + dt
    this.occClear.set(key, clear)
    if (clear > 0.4) show(true)
  }
  private occClear = new Map<string, number>()
  private occRay = new THREE.Raycaster()
  private occBox = new THREE.Box3()


  // The near plane follows how far away the camera looks. Depth is shared out
  // from it, so a near plane kept at 5 cm for close shots left the overview,
  // 20 m out, about a millimetre to tell a picture from its frame or a door
  // from its wardrobe, and flat things flickered. Close up and through her
  // eyes it stays at 5 cm.
  private fitNear() {
    const near = this.eyes || this.cam === 'god' ? 0.05 : THREE.MathUtils.clamp(this.camera.position.distanceTo(this.controls.target) * 0.03, 0.05, 0.6)
    if (Math.abs(near - this.camera.near) < 0.01) return
    this.camera.near = near
    this.camera.updateProjectionMatrix()
  }

  private updateCamera(dt: number) {
    const seated = this.body?.posture === 'chair'
    const deskShot = seated && this.smart.shot === 'desk'
    if (seated !== this.seated || deskShot !== this.deskShot) {
      this.seated = seated
      this.deskShot = deskShot
      this.applyScreens()
    }
    this.monitor.update(dt)
    if (this.cam === 'god') this.flyCamera(dt)
    else this.smart.update(dt, this.subject(), this.camera, this.controls.target)
    if (this.eyes) this.throughHerEyes(dt)
    this.fadeWalls(dt)
    if (!this.smart.driving && !this.eyes && this.cam !== 'god') {
      this.controls.update()
      this.smart.clampManual(this.camera)
    }
    this.fitNear()
    this.skyDome.follow(this.camera)
  }

  // ---------- the free camera ----------

  get freeCam() { return this.cam === 'god' }
  setFreeCam(on: boolean) { this.setCam(on ? 'god' : 'third') }
  camMode() { return this.cam }

  // Third person is the smart camera, first person her eyes, god the free
  // camera. (setView is the room/laptop view, a different thing.)
  setCam(cam: 'third' | 'first' | 'god') {
    if (cam === this.cam) return
    const was = this.cam
    this.cam = cam
    this.applyEyes(cam === 'first')
    const god = cam === 'god'
    this.smart.frozen = god
    if (god) {
      // Start from where the camera is, looking the way it looks.
      const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ')
      this.fly.yaw = e.y
      this.fly.pitch = e.x
      this.fly.keys.clear()
      this.camera.near = 0.05
      this.camera.updateProjectionMatrix()
    } else if (was === 'god') {
      this.fly.drag = false
      this.fly.keys.clear()
      this.wake()
    }
    this.controls.enabled = !god && cam !== 'first' && this.view === 'room' && !this.smart.enabled
    this.labels.domElement.style.display = god || cam === 'first' || this.view !== 'room' ? 'none' : ''
    this.renderer.domElement.style.cursor = god ? 'grab' : ''
    this.onCam(cam)
  }

  // Back from the free camera: the pieces that step aside are judged afresh.
  private wake() {
    this.occClear.clear()
  }

  private typing_(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
  }
  private onEnter = () => { this.hover = true }
  private onLeave = () => { this.hover = false }
  private onBlur = () => { this.fly.keys.clear() }
  private onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || this.typing_(e) || this.view !== 'room' || this.host.clientWidth < 2) return
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
    if (k === 'f' && (this.hover || this.cam === 'god')) {
      this.setCam(this.cam === 'god' ? 'third' : 'god')
      return e.preventDefault()
    }
    if (this.cam !== 'god') return
    if (k === 'Escape') return this.setCam('third')
    if ('wasdqe '.includes(k) || k.startsWith('Arrow') || k === 'Shift') {
      this.fly.keys.add(k)
      e.preventDefault()
    }
  }
  private onKeyUp = (e: KeyboardEvent) => {
    this.fly.keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key)
  }
  // The mouse wheel sets how fast the free camera flies.
  private onWheel = (e: WheelEvent) => {
    if (this.cam !== 'god') return
    e.preventDefault()
    this.fly.speed = THREE.MathUtils.clamp(this.fly.speed * Math.exp(-e.deltaY * 0.002), 0.3, 20)
  }

  private flyCamera(dt: number) {
    const f = this.fly, k = f.keys
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(f.pitch, f.yaw, 0, 'YXZ'))
    this.camera.quaternion.copy(q)
    const move = new THREE.Vector3(
      (k.has('d') || k.has('ArrowRight') ? 1 : 0) - (k.has('a') || k.has('ArrowLeft') ? 1 : 0),
      0,
      (k.has('s') || k.has('ArrowDown') ? 1 : 0) - (k.has('w') || k.has('ArrowUp') ? 1 : 0),
    )
    if (move.lengthSq()) this.camera.position.addScaledVector(move.normalize().applyQuaternion(q), f.speed * dt)
    const up = (k.has('e') || k.has(' ') ? 1 : 0) - (k.has('q') || k.has('Shift') ? 1 : 0)
    this.camera.position.y += up * f.speed * dt
    // The orbit target follows in front, so leaving picks up from here.
    this.controls.target.copy(this.camera.position).addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(q), 3)
  }

  // Through her eyes: the camera sits just in front of her face and turns with
  // her head, smoothed a little so her breathing and nods do not shake it.
  // Her head is folded away so it does not fill the picture.
  setEyes(on: boolean) {
    this.setCam(on ? 'first' : this.cam === 'first' ? 'third' : this.cam)
  }

  private applyEyes(on: boolean) {
    if (on === this.eyes) return
    this.eyes = on
    this.controls.enabled = !on && this.view === 'room' && !this.smart.enabled
    this.labels.domElement.style.display = on || this.view !== 'room' ? 'none' : ''
    if (!on) this.vrm?.humanoid?.getRawBoneNode('head')?.scale.setScalar(1)
    if (on) this.eyeQ.copy(this.camera.quaternion)
    this.fit()
  }

  // The rooms' ceilings are always there. Each faces down, so from inside
  // (through her eyes, or the camera low in a room looking up) it is a
  // ceiling, and from above it is not drawn at all and the cutaway still
  // looks into the rooms.
  private showCeilings() {
    for (const r of Object.values(this.built.rooms)) if (r.ceiling) r.ceiling.visible = true
  }

  // She sits in front of her TV with something playing on it.
  private watchingTv() {
    const p = this.body?.posture
    return this.behaviour?.activity() === 'watching' && (p === 'armchair' || p === 'bedsit')
  }

  private eyeP: THREE.Vector3 | null = null

  private throughHerEyes(dt: number) {
    const bone = this.vrm?.humanoid?.getNormalizedBoneNode('head')
    if (!bone) return
    // Every frame, as her model may have loaded after the switch.
    this.vrm?.humanoid?.getRawBoneNode('head')?.scale.setScalar(0.001)
    const head = bone.getWorldPosition(new THREE.Vector3())
    const q = bone.getWorldQuaternion(new THREE.Quaternion())
    // Which way her face points: the head's forward, turned to agree with
    // the way her body faces (VRM 0 and 1 models face opposite ways).
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
    const body = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw))
    if (fwd.x * body.x + fwd.z * body.z < 0) fwd.negate()
    // When she is using something (her monitor at the desk, the TV, the book
    // in her hand, a thing she has turned to) the view holds on it: aimed at
    // it from where the eye is, slowly smoothed, so it stays put in the frame
    // however the head bobs, and narrow enough that it fills most of it.
    // Otherwise it goes where her face points.
    const eye = head.clone().add(new THREE.Vector3(0, 0.08, 0)).addScaledVector(fwd, 0.1)
    const focus = this.eyesFocus(eye)
    // The head bone shakes with breathing: holding on something, her eye is
    // steadied, the head's own sway only a little.
    if (focus) {
      this.eyeP ??= eye.clone()
      this.eyeP.lerp(eye, 1 - Math.exp(-dt * 3))
      eye.copy(this.eyeP)
    } else this.eyeP = null
    this.camera.position.copy(eye)
    const aim = focus ? focus.aim : eye.clone().add(fwd)
    const look = new THREE.Matrix4().lookAt(eye, aim, new THREE.Vector3(0, 1, 0))
    const want = new THREE.Quaternion().setFromRotationMatrix(look)
    this.eyeQ.slerp(want, 1 - Math.exp(-dt * (focus ? 4 : 10)))
    this.camera.quaternion.copy(this.eyeQ)
    const fov = focus ? focus.fov : 70
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * (1 - Math.exp(-dt * 4))
      if (Math.abs(this.camera.fov - fov) <= 0.05) this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }
  }

  // What her eyes hold on, and how wide they see: the thing fills about
  // `fill` of the picture's width (or height, if that is tighter).
  private eyesFocus(eye: THREE.Vector3): { aim: THREE.Vector3; fov: number } | null {
    const frame = (aim: THREE.Vector3, w: number, h: number, fill: number) => {
      const d = Math.max(0.2, eye.distanceTo(aim))
      const aspect = this.camera.aspect || 1.5
      const byH = 2 * Math.atan(h / fill / 2 / d)
      const byW = 2 * Math.atan(Math.tan(Math.atan(w / fill / 2 / d)) / aspect)
      const fov = THREE.MathUtils.radToDeg(Math.max(byH, byW))
      return { aim, fov: Math.min(62, Math.max(30, fov)) }
    }
    const p = this.body?.posture
    if (this.watchingTv()) return frame(this.built.tvGlass.getWorldPosition(new THREE.Vector3()), 1.08, 0.62, 0.8)
    if (this.looking && this.looking !== this.at && this.built.groups[this.looking]) return { aim: this.liveLook(this.looking), fov: 55 }
    if (p === 'chair') return frame(this.built.deskScreen.getWorldPosition(new THREE.Vector3()), 0.58, 0.34, 0.8)
    const hand = this.vrm?.humanoid?.getRawBoneNode('rightHand')
    // Lying with the book open on the bed: its pages fill the view.
    if (this.bookResting && this.book) return frame(this.book.anchor.pos.clone().addScaledVector(this.book.anchor.n, 0.01), 0.24, 0.17, 0.85)
    if (this.book?.visible && hand) return { aim: hand.getWorldPosition(new THREE.Vector3()), fov: 50 }
    return null
  }

  dispose() {
    this.disposed = true
    this.skyDome.dispose()
    this.ao?.dispose()
    this.smart.dispose()
    this.monitor.dispose()
    cancelAnimationFrame(this.raf)
    this.resize.disconnect()
    const el = this.renderer.domElement
    this.host.removeEventListener('pointerenter', this.onEnter)
    this.host.removeEventListener('pointerleave', this.onLeave)
    window.removeEventListener('keydown', this.onKey)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    el.removeEventListener('pointerdown', this.onDown)
    el.removeEventListener('pointerup', this.onUp)
    el.removeEventListener('pointermove', this.onMove)
    el.removeEventListener('wheel', this.onWheel)
    this.controls.dispose()
    this.dropFeed()
    this.dropTv()
    this.book?.dispose()
    this.phone?.dispose()
    this.items.dispose()
    this.hologram.dispose()
    this.mindChair.dispose()
    this.stopCall()
    this.mug.dispose()
    this.ornament.dispose()
    this.body?.dispose()
    if (this.vrm) VRMUtils.deepDispose(this.vrm.scene)
    this.island.dispose()
    const b = this.built
    b.reflector.dispose()
    b.bulbs.dispose()
    // Materials put aside when a piece was tinted are no longer in the scene.
    this.tinted.forEach((s) => s.original.dispose())
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh
      m.geometry?.dispose()
      const mat = m.material as THREE.Material | THREE.Material[] | undefined
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
      else mat?.dispose()
    })
    b.feedMat.dispose()
    b.tvGlassMat.dispose()
    b.textures.forEach((t) => t.dispose())
    this.tags.forEach((tag) => tag.element.remove())
    this.envRoom.dispose()
    this.envTarget.dispose()
    this.pmrem.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
    this.labels.domElement.remove()
  }
}
