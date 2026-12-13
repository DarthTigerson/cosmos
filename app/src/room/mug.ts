import * as THREE from 'three'
import type { RoomId } from './roomStage'
import type { MugGrip } from './hold'

// Her mug (the approved mockup): amber, "WORLD'S BEST Daughter" on the
// front, "love, Father" on the back. It stands on a surface in her room (an
// anchor furniture.ts puts on each, so it goes where the furniture goes) or
// is in her LEFT hand: the book has the right one. In the hand it is put
// where her arm holds it (hold.ts): upright while she carries it, tipped to
// her lips while she drinks, the coffee in it staying level. Taken from a
// surface it eases into her hand rather than jumping.
//
// Its origin is the middle of its base, its handle along local +x and the
// front words at local -z (u = 0.5 on the body).

// The thing she walks to for each surface.
export const MUG_NEAR: Record<string, RoomId> = {
  desk: 'computer',
  nightstand: 'bed',
  windowsill: 'window',
  bookshelf: 'bookshelf',
  tv: 'tv',
  radio: 'radio',
}

const R = 0.04
const H = 0.095
const T = 0.004
const AMBER = '#d6a15c'
const INK = '#2a1d14'
const HEART = '#8f2f25'
// macOS fonts, so nothing is fetched: the room works offline.
const SCRIPT = '"Snell Roundhand", "Brush Script MT", cursive'
const CAPS = '"Futura", "Avenir Next", "Arial Black", sans-serif'
// How long a coffee steams, and how long until it is drunk (mug.go).
const HOT = 20 * 60e3
const DRUNK = 90 * 60e3
// Seconds it takes to come from where it stood into her hand.
const EASE = 0.35

function heart(c: CanvasRenderingContext2D, x: number, y: number, s: number) {
  c.save()
  c.translate(x, y)
  c.scale(s, s)
  c.fillStyle = HEART
  c.beginPath()
  c.moveTo(0, 0.3)
  c.bezierCurveTo(-0.6, -0.15, -0.35, -0.75, 0, -0.38)
  c.bezierCurveTo(0.35, -0.75, 0.6, -0.15, 0, 0.3)
  c.fill()
  c.restore()
}

function paint(canvas: HTMLCanvasElement) {
  const c = canvas.getContext('2d')!
  c.fillStyle = AMBER
  c.fillRect(0, 0, canvas.width, canvas.height)
  c.fillStyle = INK
  c.textAlign = 'center'
  const fx = canvas.width / 2
  c.font = `bold 54px ${CAPS}`
  c.letterSpacing = '10px'
  c.fillText("WORLD'S BEST", fx, 190)
  c.letterSpacing = '0px'
  c.font = `bold 150px ${SCRIPT}`
  c.fillText('Daughter', fx, 350)
  heart(c, fx + 300, 160, 46)
  // The back is split over the seam (u = 0 and 1), so it is drawn at both edges.
  c.font = `bold 76px ${SCRIPT}`
  for (const bx of [0, canvas.width]) {
    c.fillText('love, Father', bx, 290)
    heart(c, bx, 360, 40)
  }
}

export class MugProp {
  readonly group = new THREE.Group()
  private coffee: THREE.Mesh
  private steam: THREE.Sprite[] = []
  private owned: { dispose(): void }[] = []
  private filled: number | null = null
  private inHand = false
  // Where it was when she took it, eased from over EASE seconds.
  private fromP = new THREE.Vector3()
  private fromQ = new THREE.Quaternion()
  private took = Infinity
  private q = new THREE.Quaternion()
  private tq = new THREE.Quaternion()
  private t = 0

  constructor(private scene: THREE.Scene, private surfaces: Record<string, THREE.Object3D>, private reduced: boolean) {
    const canvas = document.createElement('canvas')
    canvas.width = 2048
    canvas.height = 512
    paint(canvas)
    const map = new THREE.CanvasTexture(canvas)
    map.colorSpace = THREE.SRGBColorSpace
    map.anisotropy = 4
    const body = new THREE.MeshStandardMaterial({ map, roughness: 0.3 })
    const glaze = new THREE.MeshStandardMaterial({ color: AMBER, roughness: 0.3 })
    const inside = new THREE.MeshStandardMaterial({ color: 0xf2e8d8, roughness: 0.25, side: THREE.BackSide })
    const floor = new THREE.MeshStandardMaterial({ color: 0xf2e8d8, roughness: 0.25 })
    const brew = new THREE.MeshStandardMaterial({ color: 0x3b2116, roughness: 0.15, metalness: 0.1 })
    this.owned.push(map, body, glaze, inside, floor, brew)
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, y: number, rx = 0, cast = true) => {
      this.owned.push(geo)
      const mesh = new THREE.Mesh(geo, m)
      mesh.position.y = y
      mesh.rotation.x = rx
      mesh.castShadow = cast
      mesh.receiveShadow = true
      this.group.add(mesh)
      return mesh
    }
    add(new THREE.CylinderGeometry(R, R * 0.94, H, 64, 1, true), body, H / 2)
    add(new THREE.CylinderGeometry(R - T, R * 0.94 - T, H - 0.006, 48, 1, true), inside, H / 2 + 0.003, 0, false)
    add(new THREE.TorusGeometry(R - T / 2, T / 2, 8, 64), glaze, H, Math.PI / 2)
    add(new THREE.CircleGeometry(R * 0.94, 48), glaze, 0.0005, Math.PI / 2)
    add(new THREE.CircleGeometry(R - T, 48), floor, 0.006, -Math.PI / 2, false)
    const handle = add(new THREE.TorusGeometry(0.024, 0.0062, 10, 32, Math.PI * 1.15), glaze, H * 0.5)
    handle.rotation.z = -Math.PI * 0.575
    handle.position.x = R + 0.004
    this.coffee = add(new THREE.CircleGeometry(R - T - 0.0005, 48), brew, H - 0.014, -Math.PI / 2, false)
    this.coffee.visible = false

    // Steam: a few soft puffs that rise and fade.
    const puff = document.createElement('canvas')
    puff.width = puff.height = 64
    const pc = puff.getContext('2d')!
    const grd = pc.createRadialGradient(32, 32, 0, 32, 32, 32)
    grd.addColorStop(0, 'rgba(255,255,255,0.55)')
    grd.addColorStop(1, 'rgba(255,255,255,0)')
    pc.fillStyle = grd
    pc.fillRect(0, 0, 64, 64)
    const puffTex = new THREE.CanvasTexture(puff)
    this.owned.push(puffTex)
    for (let i = 0; i < 7; i++) {
      const m = new THREE.SpriteMaterial({ map: puffTex, transparent: true, depthWrite: false, opacity: 0 })
      this.owned.push(m)
      const s = new THREE.Sprite(m)
      s.userData.t = i / 7
      s.raycast = () => {}
      this.group.add(s)
      this.steam.push(s)
    }
    this.group.traverse((o) => { o.raycast = () => {} })
  }

  setFilled(at: string | undefined) {
    this.filled = at ? Date.parse(at) : null
  }

  // How full it is, 0 to 1.
  get level() {
    const age = this.filled === null ? Infinity : Date.now() - this.filled
    return Math.max(0, 1 - age / DRUNK)
  }

  // Puts it on a surface, or in her hand ('hand').
  put(spot: string) {
    const was = this.inHand
    this.inHand = spot === 'hand'
    if (this.inHand) {
      if (!was && this.group.parent) {
        this.group.getWorldPosition(this.fromP)
        this.group.getWorldQuaternion(this.fromQ)
        this.took = 0
      }
      this.scene.add(this.group)
      return
    }
    ;(this.surfaces[spot] ?? this.surfaces.desk).add(this.group)
    this.group.position.set(0, 0, 0)
    // The words face into the room, a little turned.
    this.group.rotation.set(0, Math.PI + 0.35, 0)
  }

  // After the pose is final for the frame (vrm.update), before drawing.
  // grip is where her hand holds it (hold.ts): the mug's middle at the
  // handle's height, her heading and how far it is tipped toward her.
  update(dt: number, grip: MugGrip | null) {
    this.t += dt
    let tilt = 0
    if (this.inHand && grip) {
      // Handle (+x) to her left, so the front words face her.
      tilt = grip.tilt
      this.q.setFromEuler(new THREE.Euler(-tilt, grip.yaw, 0, 'YXZ'))
      const p = new THREE.Vector3(0, -0.0475, 0).applyQuaternion(this.q).add(grip.pos)
      this.took += dt
      const k = Math.min(1, this.took / EASE)
      if (k < 1) {
        const e = k * k * (3 - 2 * k)
        p.lerpVectors(this.fromP, p, e)
        this.tq.copy(this.fromQ).slerp(this.q, e)
        this.q.copy(this.tq)
      }
      this.group.position.copy(p)
      this.group.quaternion.copy(this.q)
    }
    const age = this.filled === null ? Infinity : Date.now() - this.filled
    const level = this.level
    this.coffee.visible = level > 0.03
    this.coffee.position.y = 0.012 + level * (H - 0.03)
    // The coffee stays level as the mug tips.
    this.coffee.rotation.x = -Math.PI / 2 + tilt
    const hot = age < HOT && !this.reduced ? 1 - age / HOT : 0
    for (const s of this.steam) {
      s.userData.t = (s.userData.t + dt * 0.22) % 1
      const k = s.userData.t as number
      s.position.set(Math.sin(k * 6 + s.id) * 0.008, H + 0.005 + k * 0.09, Math.cos(k * 5 + s.id) * 0.006)
      s.scale.setScalar(0.02 + k * 0.045)
      ;(s.material as THREE.SpriteMaterial).opacity = Math.sin(k * Math.PI) * 0.28 * Math.min(1, hot * 3)
    }
  }

  dispose() {
    this.group.removeFromParent()
    for (const o of this.owned) o.dispose()
  }
}
