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
// The camera glides on a critically damped spring. When the place being
// framed jumps more than 2 m, or the shot changes to somewhere far, it cuts
// with a 150 ms fade instead. It stays inside the room and is pushed toward
// her when a wall or a piece of furniture is in the way. Dragging or zooming
// takes over; after 20 s of no input it eases back.

export type ShotName = 'walk' | 'desk' | 'bed' | 'window' | 'mirror' | 'idle' | 'laptop' | 'watch'

export interface Subject {
  head: THREE.Vector3
  yaw: number
  speed: number
  posture: 'stand' | 'chair' | 'armchair' | 'bedsit' | 'lie'
  // The middle of the TV's screen, in the world.
  tv: THREE.Vector3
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
// The nearest, across the floor, the gliding camera comes to what it looks at.
const MIN_AWAY = 0.95
const v1 = new THREE.Vector3()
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

export class SmartCamera {
  enabled = true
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

  constructor(host: HTMLElement, private furniture: THREE.Object3D[], private chair: THREE.Object3D, private bed: THREE.Object3D, private armchair: THREE.Object3D) {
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
    else this.yawS += Math.atan2(Math.sin(s.yaw - this.yawS), Math.cos(s.yaw - this.yawS)) * (1 - Math.exp(-3 * dt))
    const want = this.compute({ ...s, yaw: this.yawS })
    if (!this.started) {
      this.snap(want)
      this.started = true
    } else {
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
    // Gliding from one side of her to the other must go round, not through
    // her head: the view would spin in a frame as the camera passes.
    const off = v1.copy(this.pos).sub(this.tgt)
    off.y = 0
    const d = off.length()
    if (d < MIN_AWAY && this.shot !== 'laptop') {
      if (d < 1e-3) off.set(Math.sin(s.yaw), 0, Math.cos(s.yaw))
      const y = this.pos.y
      this.pos.copy(this.tgt).addScaledVector(off.normalize(), MIN_AWAY)
      this.pos.y = y
      // Never through a wall.
      this.pos.x = Math.min(this.MAX.x, Math.max(MIN.x, this.pos.x))
      this.pos.z = Math.min(this.MAX.z, Math.max(MIN.z, this.pos.z))
    }
    camera.position.copy(this.pos)
    camera.lookAt(this.tgt)
    orbitTarget.copy(this.tgt)
  }

  private MAX = new THREE.Vector3(5.7, 2.25, 4.3)

  // The room she is in is w by d.
  setRoom(w: number, d: number) {
    this.MAX.set(w - 0.3, 2.25, d - 0.3)
    this.snapNext = true
  }

  // Keeps a hand-placed camera off the back and left walls and the floor.
  clampManual(camera: THREE.PerspectiveCamera) {
    camera.position.x = Math.max(0.25, camera.position.x)
    camera.position.z = Math.max(0.25, camera.position.z)
    camera.position.y = Math.max(0.1, camera.position.y)
  }

  dispose() {
    window.clearTimeout(this.cutTimer)
    this.overlay.remove()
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
    else if (s.posture === 'armchair') want = 'watch'
    else if (s.posture === 'lie' || s.posture === 'bedsit') want = 'bed'
    else if (s.speed > 0.25) want = 'walk'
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
    p.clamp(MIN, this.MAX)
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
