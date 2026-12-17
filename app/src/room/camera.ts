import * as THREE from 'three'

// The smart camera (ROOM-16): it frames her by what she is doing instead of
// one fixed wide view of the room.
//
//   shot     when                          where the camera is
//   ------   ---------------------------   -------------------------------------
//   walk     she is walking                third person, 1.6 m behind, 1.5 m up,
//                                          a little over her shoulder
//   desk     she sits at the desk          over her shoulder, from behind and beside
//                                          her, a little above her head, with the
//                                          monitor she looks at in frame
//   watch    she sits in the armchair     over her shoulder, from behind and beside the
//            at the TV                    armchair, steady: her and the screen in frame
//   bed      she lies or sits on the bed   from the foot and side of the bed,
//                                          her whole body in frame
//   window   she stands at the window      over her shoulder, to see what she sees
//   mirror   she stands at the mirror      over her shoulder: her reflection
//   idle     anything else                 a medium shot, drifting +-10 degrees
//   laptop   mode 'laptop', she sits at    fixed webcam framing from the top of
//            the desk                      the desk monitor, facing her (ROOM-18)
//
// In the room view the camera is a third-person camera, as in a modern game
// (the shots above name what she is doing; only 'laptop' still places it):
// it follows her from behind, a little above, easing round as she turns.
// Dragging looks around her (sideways turns, up and down tilts), and a few
// seconds after letting go it drifts gently back behind her. Scrolling out
// lifts it straight up, as in Baldur's Gate 3, until the whole house is seen
// from above; the walls on the camera's side are cut away (roomStage
// fadeWalls), as in The Sims. Moving between rooms shifts it with her
// (shift), so the picture never jumps.

export type ShotName = 'walk' | 'desk' | 'bed' | 'window' | 'mirror' | 'idle' | 'laptop' | 'watch' | 'printer' | 'mind'

export interface Subject {
  head: THREE.Vector3
  yaw: number
  speed: number
  posture: 'stand' | 'chair' | 'armchair' | 'bedsit' | 'lie'
  // The middle of the TV's screen, in the world.
  tv: THREE.Vector3
  // The hologram over the workshop's printer, in the world, while she stands at the printer.
  holo: THREE.Vector3 | null
  // The hologram over her mind chair, while she sits in it.
  mind: THREE.Vector3 | null
  // Standing at the window or the mirror.
  place: 'window' | 'mirror' | null
  // The side of the bed, from where her whole body shows.
  bedCam: { pos: THREE.Vector3; target: THREE.Vector3 }
  // Her desk monitor's middle, in the world: what she looks at while she works.
  screen: THREE.Vector3
  // Her laptop's camera: on top of the desk monitor, looking at the chair.
  laptopCam: { pos: THREE.Vector3; target: THREE.Vector3 }
}

// How far inside the walls of the room the camera stays; the far corner
// follows the room's size (setRoom).
const MIN = new THREE.Vector3(0.3, 0.3, 0.3)
const GIVE_BACK = 20
const CUT_DIST = 2
const FADE_MS = 150
const IDLE_SIDES = [0, 0.9, -0.9, 1.8, -1.8, Math.PI]

// A critically damped spring step: no overshoot, settles in about 4 / omega s.
function spring(x: THREE.Vector3, v: THREE.Vector3, to: THREE.Vector3, omega: number, dt: number) {
  const e = Math.exp(-omega * dt)
  for (const k of ['x', 'y', 'z'] as const) {
    const d = x[k] - to[k]
    const tmp = (v[k] + omega * d) * dt
    v[k] = (v[k] - omega * tmp) * e
    x[k] = to[k] + (d + tmp) * e
  }
}

// How long after the last drag or scroll the view starts drifting back.
const SETTLE = 3.5
// The zoom she was left at, kept between visits.
const ZOOM_KEY = 'cosmos.room.zoom'

export class SmartCamera {
  enabled = true
  // The free camera has the mouse: the follow camera takes no drag or wheel.
  frozen = false
  // The follow camera: the user's look-around offsets and zoom (0 close
  // behind her, 1 high above the house), eased.
  private yawOff = 0
  private tilt = 0
  private zoom = 0.2
  private zoomS = 0.2
  private grab: { x: number; y: number; moved: boolean } | null = null
  private lastLook = -99
  // 'laptop': while she sits at the desk the camera is fixed there as her
  // webcam; away from it, and in 'smart', she is framed as above.
  private mode: 'smart' | 'laptop' = 'smart'
  shot: ShotName = 'idle'
  reduced = false
  private manual = false
  private dragging = false
  private lastInput = 0
  private t = 0
  private pos = new THREE.Vector3()
  private tgt = new THREE.Vector3()
  private vPos = new THREE.Vector3()
  private vTgt = new THREE.Vector3()
  private lastWant = new THREE.Vector3()
  private started = false
  private cand: ShotName = 'idle'
  private candFor = 0
  private idleSide = 0
  // Her heading as the camera sees it: eased, so a quick turn on the spot
  // swings the view round her instead of whipping it.
  private yawS = 0
  // The idle shot's side as an angle, eased toward the chosen one so a change
  // of side swings round her instead of cutting across.
  private sideS = 0
  private lastT = 0
  private ray = new THREE.Raycaster()
  private occAt = -1
  private occ: { pos: THREE.Vector3; key: string } = { pos: new THREE.Vector3(), key: '' }
  private cutTimer = 0
  private snapNext = false
  private overlay: HTMLDivElement

  constructor(host: HTMLElement, private furniture: THREE.Object3D[], private chair: THREE.Object3D, private bed: THREE.Object3D, private armchair: THREE.Object3D, private dom?: HTMLElement) {
    try {
      const z = Number(localStorage.getItem(ZOOM_KEY))
      if (Number.isFinite(z) && z > 0) this.zoom = this.zoomS = Math.min(1, z)
    } catch {
      // No storage: the default zoom.
    }
    if (dom) {
      dom.addEventListener('pointerdown', this.onDown)
      window.addEventListener('pointermove', this.onMove)
      window.addEventListener('pointerup', this.onUp)
      dom.addEventListener('wheel', this.onWheel, { passive: false })
    }
    this.overlay = document.createElement('div')
    this.overlay.style.cssText = `position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;z-index:1;transition:opacity ${FADE_MS / 2}ms linear`
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative'
    host.appendChild(this.overlay)
  }

  setMode(mode: 'smart' | 'laptop') {
    if (mode === this.mode) return
    this.mode = mode
    this.manual = false
    this.snapNext = true
    this.occAt = -1
  }

  // True while the smart camera, not the user, is moving the camera.
  get driving() {
    return this.enabled && !this.manual
  }

  userStart() {
    this.manual = true
    this.dragging = true
  }

  userEnd() {
    this.dragging = false
    this.lastInput = this.t
  }

  // Smart-camera pose, written into the camera and the orbit target.
  update(dt: number, s: Subject, camera: THREE.PerspectiveCamera, orbitTarget: THREE.Vector3) {
    this.t += dt
    if (this.manual) {
      if (this.dragging) this.lastInput = this.t
      else if (this.enabled && this.t - this.lastInput > GIVE_BACK) {
        // Eases back from wherever the user left it.
        this.manual = false
        this.pos.copy(camera.position)
        this.tgt.copy(orbitTarget)
        this.vPos.set(0, 0, 0)
        this.vTgt.set(0, 0, 0)
      }
    }
    if (!this.driving) {
      this.started = false
      return
    }
    this.choose(s, dt)
    this.lastT = this.t - dt
    if (!this.started || this.snapNext) this.yawS = s.yaw
    // Behind her, the view comes round slowly as she turns.
    else this.yawS += Math.atan2(Math.sin(s.yaw - this.yawS), Math.cos(s.yaw - this.yawS)) * (1 - Math.exp(-(this.shot === 'laptop' ? 3 : 1.3) * dt))
    const want = this.shot === 'laptop' ? this.compute({ ...s, yaw: this.yawS }) : this.follow(s, dt)
    if (!this.started) {
      this.snap(want)
      this.started = true
    } else if (this.shot === 'laptop') {
      const jump = want.target.distanceTo(this.lastWant) > CUT_DIST
      if (jump || this.farChange) this.cut()
    }
    this.farChange = false
    this.lastWant.copy(want.target)
    if (this.snapNext || this.reduced) {
      this.snapNext = false
      this.snap(want)
    } else {
      spring(this.pos, this.vPos, want.pos, 3.4, dt)
      spring(this.tgt, this.vTgt, want.target, 5, dt)
    }
    camera.position.copy(this.pos)
    camera.lookAt(this.tgt)
    orbitTarget.copy(this.tgt)
  }

  private MAX = new THREE.Vector3(5.7, 2.25, 4.3)

  private MINV = MIN.clone()

  // The room she is in is w by d; out of doors the camera keeps over the
  // island instead (`out`, in the room's frame), and may rise higher.
  setRoom(w: number, d: number, out?: { x0: number; x1: number; z0: number; z1: number }) {
    if (out) {
      this.MINV.set(out.x0, 0.3, out.z0)
      this.MAX.set(out.x1, 4, out.z1)
    } else {
      this.MINV.copy(MIN)
      this.MAX.set(w - 0.3, 2.25, d - 0.3)
    }
  }

  // Keeps a hand-placed camera off the back and left walls and the floor.
  clampManual(camera: THREE.PerspectiveCamera) {
    camera.position.x = Math.max(this.MINV.x - 0.05, camera.position.x)
    camera.position.z = Math.max(this.MINV.z - 0.05, camera.position.z)
    camera.position.y = Math.max(0.1, camera.position.y)
  }

  dispose() {
    window.clearTimeout(this.cutTimer)
    this.overlay.remove()
    if (this.dom) {
      this.dom.removeEventListener('pointerdown', this.onDown)
      window.removeEventListener('pointermove', this.onMove)
      window.removeEventListener('pointerup', this.onUp)
      this.dom.removeEventListener('wheel', this.onWheel)
    }
  }

  // ---- looking around: drag and scroll ----

  private following() {
    return this.enabled && !this.frozen && this.shot !== 'laptop'
  }

  private onDown = (e: PointerEvent) => {
    if (!this.following() || e.button !== 0) return
    this.grab = { x: e.clientX, y: e.clientY, moved: false }
  }

  private onMove = (e: PointerEvent) => {
    const g = this.grab
    if (!g) return
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    // A press that has not travelled is still a click on something.
    if (!g.moved && Math.hypot(dx, dy) < 5) return
    g.moved = true
    g.x = e.clientX
    g.y = e.clientY
    this.yawOff -= dx * 0.006
    this.tilt = Math.min(1, Math.max(-0.6, this.tilt + dy * 0.004))
    this.lastLook = this.t
  }

  private onUp = () => {
    if (this.grab?.moved) this.lastLook = this.t
    this.grab = null
  }

  private onWheel = (e: WheelEvent) => {
    if (!this.following()) return
    e.preventDefault()
    this.zoom = Math.min(1, Math.max(0, this.zoom + e.deltaY * 0.0012))
    try {
      localStorage.setItem(ZOOM_KEY, String(this.zoom))
    } catch {
      // Not kept; fine.
    }
  }

  // She went into another room: the frame everything is measured in moves,
  // so the camera moves with it and the picture stays where it was.
  shift(m: THREE.Matrix4, camera: THREE.PerspectiveCamera, orbitTarget: THREE.Vector3) {
    const turn = Math.atan2(m.elements[8], m.elements[0])
    const rot = new THREE.Matrix3().setFromMatrix4(m)
    for (const p of [this.pos, this.tgt, this.lastWant, camera.position, orbitTarget]) p.applyMatrix4(m)
    for (const v of [this.vPos, this.vTgt]) v.applyMatrix3(rot)
    this.yawS += turn
    camera.lookAt(this.tgt)
  }

  // Third person behind her, lifted by the zoom; the user's look-around on
  // top. The target drops from her head to the floor as it rises, so from
  // high up the house is seen around her.
  private follow(s: Subject, dt: number): { pos: THREE.Vector3; target: THREE.Vector3 } {
    if (!this.grab?.moved && this.t - this.lastLook > SETTLE) {
      const k = 1 - Math.exp(-0.9 * dt)
      this.yawOff -= Math.atan2(Math.sin(this.yawOff), Math.cos(this.yawOff)) * k
      this.tilt -= this.tilt * k
    }
    this.zoomS += (this.zoom - this.zoomS) * (this.reduced ? 1 : 1 - Math.exp(-6 * dt))
    const z = this.zoomS
    // Lying down, behind her is the headboard: from the foot of the bed instead.
    const lying = s.posture === 'lie'
    const yaw = this.yawS + (lying ? 0 : Math.PI) + this.yawOff
    const seated = s.posture !== 'stand'
    const back = 1.9 + 2.6 * z + (seated ? 0.2 : 0) + (lying ? 0.4 : 0)
    const up = 1.55 + (lying ? 0.5 : 0) + 13 * z * z + this.tilt * (1.2 + 3 * z)
    const target = s.head.clone()
    target.y = s.head.y - 0.2 - (s.head.y - 0.2) * Math.min(1, z * 1.3)
    const pos = target.clone()
    pos.x += Math.sin(yaw) * back
    pos.z += Math.cos(yaw) * back
    pos.y = Math.max(0.5, up)
    return { pos, target }
  }

  private farChange = false

  private snap(w: { pos: THREE.Vector3; target: THREE.Vector3 }) {
    this.pos.copy(w.pos)
    this.tgt.copy(w.target)
    this.vPos.set(0, 0, 0)
    this.vTgt.set(0, 0, 0)
  }

  // Dark while she goes through a door; light again in the next room, the
  // camera put straight where it belongs there.
  dim(on: boolean) {
    if (this.reduced) return
    this.overlay.style.opacity = on ? '1' : '0'
    if (!on) this.snapNext = true
  }

  // A quick cut: fade to black, jump while dark, fade back in.
  private cut() {
    if (this.reduced || this.cutTimer) return
    this.overlay.style.opacity = '1'
    this.cutTimer = window.setTimeout(() => {
      this.snapNext = true
      this.overlay.style.opacity = '0'
      this.cutTimer = 0
    }, FADE_MS / 2)
  }

  private choose(s: Subject, dt: number) {
    let want: ShotName
    if (s.posture === 'chair') want = this.mode === 'laptop' ? 'laptop' : 'desk'
    else if (s.mind && s.posture === 'armchair') want = 'mind'
    else if (s.posture === 'armchair') want = 'watch'
    else if (s.posture === 'lie' || s.posture === 'bedsit') want = 'bed'
    else if (s.speed > 0.25) want = 'walk'
    else if (s.holo) want = 'printer'
    else want = s.place ?? 'idle'
    if (want === this.cand) this.candFor += dt
    else {
      this.cand = want
      this.candFor = 0
    }
    // A change must hold for a moment so a step or a turn does not flicker it.
    if (want !== this.shot && (this.candFor > 0.6 || !this.started)) {
      const was = this.shot
      this.shot = want
      this.occAt = -1
      if (this.started && was !== want) this.farChange = this.pendingFar(was, want)
    }
  }

  // Shot changes between places far apart cut instead of gliding; the check
  // itself happens once the new pose is known (see update), so just flag it.
  private pendingFar(a: ShotName, b: ShotName) {
    const place = (n: ShotName) => (n === 'desk' ? 0 : n === 'bed' ? 1 : n === 'window' || n === 'mirror' ? 2 : 3)
    return place(a) < 3 && place(b) < 3 && place(a) !== place(b) && !(place(a) === 2 && place(b) === 2)
  }

  private dirOf(yaw: number, rot = 0) {
    return new THREE.Vector3(Math.sin(yaw + rot), 0, Math.cos(yaw + rot))
  }

  private compute(s: Subject): { pos: THREE.Vector3; target: THREE.Vector3 } {
    const head = s.head
    const fwd = this.dirOf(s.yaw)
    // What a viewer behind her would call right.
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x)
    const target = head.clone()
    let pos = new THREE.Vector3()
    let ignore: THREE.Object3D | null = null
    switch (this.shot) {
      case 'laptop':
        pos.copy(s.laptopCam.pos)
        target.copy(s.laptopCam.target)
        ignore = this.chair
        break
      case 'mind': {
        // From the front and a little to the side, above: her tipped back in the
        // chair, and the hologram over her, in one picture.
        const holo = s.mind ?? head
        pos.copy(head).addScaledVector(fwd, 2.6).addScaledVector(right, 1.0)
        pos.y = head.y + 0.55
        target.copy(head).add(holo).multiplyScalar(0.5)
        break
      }
      case 'printer': {
        // From behind her, to the side toward the wall of views, a little above:
        // her and the hologram she faces, between them in the picture.
        const holo = s.holo ?? head
        pos.copy(head).addScaledVector(fwd, -0.9).addScaledVector(right, -1.1)
        pos.y = head.y + 0.2
        target.copy(head).add(holo).multiplyScalar(0.5)
        target.y = Math.min(target.y, head.y - 0.05)
        break
      }
      case 'walk':
        pos.copy(head).addScaledVector(fwd, -1.6).addScaledVector(right, 0.3)
        pos.y = 1.5 + (head.y - 1.4) * 0.3
        break
      case 'desk':
        // Third person, from behind and beside her, a little above her head:
        // her head and shoulder and the monitor she looks at in the picture.
        // `fwd` is her eased heading, so the view follows where she looks.
        pos.copy(head).addScaledVector(fwd, -0.95).addScaledVector(right, 0.42)
        pos.y = head.y + 0.28
        target.lerp(s.screen, 0.7)
        ignore = this.chair
        break
      case 'watch': {
        // From behind and a little to the side of the armchair, above her
        // head, aimed between her and the screen. Fixed to the armchair's
        // heading (her eased yaw barely moves while she sits), never wandering.
        pos.copy(head).addScaledVector(fwd, -1.05).addScaledVector(right, 0.5)
        pos.y = head.y + 0.35
        target.lerp(s.tv, 0.6)
        ignore = this.armchair
        break
      }
      case 'bed':
        pos.copy(s.bedCam.pos)
        target.copy(s.bedCam.target)
        ignore = this.bed
        break
      case 'window':
      case 'mirror':
        pos.copy(head).addScaledVector(fwd, -1.0).addScaledVector(right, 0.35)
        pos.y = head.y + 0.2
        target.copy(head).addScaledVector(fwd, 0.9)
        break
      default: {
        target.y -= 0.15
        const drift = this.reduced ? 0 : Math.sin(this.t * 0.16) * 0.175
        const at = (side: number) => {
          const p = head.clone().addScaledVector(this.dirOf(s.yaw, side + drift), 1.8)
          p.y = head.y + 0.05
          return p
        }
        const ok = (side: number) => {
          const p = at(side)
          return this.inside(p) && this.clear(target, p, null) === null
        }
        if (!ok(IDLE_SIDES[this.idleSide])) {
          const i = IDLE_SIDES.findIndex((_, k) => ok(IDLE_SIDES[k]))
          if (i >= 0) this.idleSide = i
        }
        const dt = Math.min(0.1, this.t - this.lastT)
        const to = IDLE_SIDES[this.idleSide]
        this.sideS += Math.atan2(Math.sin(to - this.sideS), Math.cos(to - this.sideS)) * (1 - Math.exp(-2 * dt))
        pos = at(this.sideS)
      }
    }
    // The webcam is where it is: nothing is checked or pushed.
    if (this.shot === 'laptop') return { pos, target }
    this.clampIn(pos)
    // Pushed toward her when something stands in the way; checked ten times a second.
    const key = `${this.shot}`
    if (this.occAt < 0 || this.t - this.occAt > 0.1 || this.occ.key !== key) {
      const hit = this.clear(target, pos, ignore)
      this.occ.pos.copy(pos)
      if (hit !== null) {
        const dir = pos.clone().sub(target).normalize()
        this.occ.pos.copy(target).addScaledVector(dir, Math.max(0.6, hit - 0.12))
      }
      this.occ.key = key
      this.occAt = this.t
    } else {
      // Between checks the camera keeps its offset from the target.
      const off = this.occ.pos.clone().sub(target)
      const full = pos.clone().sub(target)
      const len = Math.min(off.length(), full.length())
      this.occ.pos.copy(target).addScaledVector(full.normalize(), len)
    }
    return { pos: this.occ.pos.clone(), target }
  }

  private inside(p: THREE.Vector3) {
    return p.x >= MIN.x && p.x <= this.MAX.x && p.z >= MIN.z && p.z <= this.MAX.z
  }

  private clampIn(p: THREE.Vector3) {
    p.clamp(this.MINV, this.MAX)
  }

  // Distance along the ray from the target to the camera at which furniture
  // blocks the view, or null. Hits right at her (a bed she lies in) do not count.
  private clear(from: THREE.Vector3, to: THREE.Vector3, ignore: THREE.Object3D | null): number | null {
    const dir = to.clone().sub(from)
    const len = dir.length()
    if (len < 1e-3) return null
    this.ray.set(from, dir.normalize())
    this.ray.far = len
    for (const h of this.ray.intersectObjects(this.furniture, true)) {
      if (h.distance < 0.3) continue
      let o: THREE.Object3D | null = h.object
      let skip = false
      while (o) {
        // What is hidden (another room) is not in the way.
        if (o === ignore || !o.visible) skip = true
        o = o.parent
      }
      if (!skip) return h.distance
    }
    return null
  }
}
