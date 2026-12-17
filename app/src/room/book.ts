import * as THREE from 'three'
import type { VRM } from '@pixiv/three-vrm'

// The book in her hand (ROOM-14): a small hardcover, two boards, a block of
// pages and a spine, in a warm cloth colour (or the real cover of the book
// she is reading). It hangs from her RIGHT HAND's raw bone, so it follows the
// pose that is drawn. A raw bone's own axes depend on how the model was
// rigged, so each frame the holder is turned to the axes of the NORMALIZED
// hand (the same in every VRM: the right arm along -x, palm down, thumb
// forward) and then by BOOK_TURN; BOOK_AT is where the book's middle sits, in
// those axes and metres. These two are the numbers to tune by eye.

export const BOOK_AT = new THREE.Vector3(-0.055, -0.045, 0.02)
export const BOOK_TURN = new THREE.Euler(Math.PI / 2, 0, Math.PI / 2 + 0.3)

// In the hand, closed, the offset is tuned per clip: the first row whose
// pattern matches the clip playing is used, and the last row is the rest.
// (Lying to read the book is open and rests in front of her instead.)
const IN_HAND: { clip: RegExp; at: THREE.Vector3; turn: THREE.Euler }[] = [
  // Walking the arm swings the book against her hip: a little out and forward.
  { clip: /^walk/, at: new THREE.Vector3(-0.075, -0.03, 0.04), turn: BOOK_TURN },
  { clip: /^sit/, at: new THREE.Vector3(-0.055, -0.045, 0.02), turn: new THREE.Euler(Math.PI / 2, 0, Math.PI / 2 + 0.15) },
  { clip: /./, at: BOOK_AT, turn: BOOK_TURN },
]

// Lying to read, the open book rests on the mattress: a point this far along
// where she looks, dropped onto the bed's top, tipped up toward her eyes by
// OPEN_TILT, its two halves in a shallow V of OPEN_ANGLE each.
const OPEN_AHEAD = 0.3
const OPEN_TILT = 0.52
const OPEN_ANGLE = 0.3

const W = 0.105
const H = 0.15
const T = 0.028

export interface BookPose {
  // The clip she plays, and whether she lies reading with the book open.
  clip: string
  open: boolean
}

// Where the open book lies, and where her right hand goes: on the outer edge
// of the right page. across is the book's width toward her right, n its pages'
// normal (toward her eyes, tipped up), away its length along the page.
export class OpenBook {
  readonly pos = new THREE.Vector3()
  readonly quat = new THREE.Quaternion()
  readonly across = new THREE.Vector3(1, 0, 0)
  readonly n = new THREE.Vector3(0, 1, 0)
  private placed = false

  // surfaceY: the height of the bed's top at a point.
  update(dt: number, head: THREE.Vector3, gaze: THREE.Vector3, surfaceY: (x: number, z: number) => number) {
    // Along her gaze, dropped onto the mattress.
    const look = gaze.clone().setY(0)
    if (look.lengthSq() < 1e-4) look.set(0, 0, 1)
    look.normalize()
    const want = head.clone().addScaledVector(look, OPEN_AHEAD)
    want.y = surfaceY(want.x, want.z) + 0.012
    // Tipped up toward her: the horizontal way back to her head, and up.
    const h = look.clone().negate()
    const n = new THREE.Vector3(0, Math.cos(OPEN_TILT), 0).addScaledVector(h, Math.sin(OPEN_TILT)).normalize()
    const across = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), h).normalize()
    const up = new THREE.Vector3().crossVectors(n, across).normalize()
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, n))
    if (!this.placed) {
      this.pos.copy(want)
      this.quat.copy(q)
      this.placed = true
    }
    const k = 1 - Math.exp(-dt * 5)
    this.pos.lerp(want, k)
    this.quat.slerp(q, k)
    this.across.set(1, 0, 0).applyQuaternion(this.quat)
    this.n.set(0, 0, 1).applyQuaternion(this.quat)
  }

  reset() {
    this.placed = false
  }

  // The outer edge of the right page, a little in from it, on its surface.
  edge(into = new THREE.Vector3()) {
    return into.copy(this.pos).addScaledVector(this.across, W * Math.cos(OPEN_ANGLE) * 0.85).addScaledVector(this.n, 0.014)
  }
}

export class BookProp {
  readonly group = new THREE.Group()
  private holder = new THREE.Group()
  // The open book is in the room, not in her hand.
  readonly open = new THREE.Group()
  readonly anchor = new OpenBook()
  private front: THREE.MeshStandardMaterial
  private owned: { dispose(): void }[] = []
  private hand: THREE.Object3D | null = null
  private normal: THREE.Object3D | null = null
  private qa = new THREE.Quaternion()
  private qb = new THREE.Quaternion()
  private turn = new THREE.Quaternion().setFromEuler(BOOK_TURN)
  private fadeTo = 0
  private shown = 0

  constructor(vrm: VRM, scene: THREE.Scene, cloth = 0x8c4a2f) {
    this.hand = vrm.humanoid?.getRawBoneNode('rightHand') ?? null
    this.normal = vrm.humanoid?.getNormalizedBoneNode('rightHand') ?? null
    const board = new THREE.MeshStandardMaterial({ color: cloth, roughness: 0.65 })
    const pages = new THREE.MeshStandardMaterial({ color: 0xece3cf, roughness: 0.9 })
    this.front = new THREE.MeshStandardMaterial({ color: cloth, roughness: 0.6 })
    this.owned.push(board, pages, this.front)
    const add = (w: number, h: number, t: number, m: THREE.Material | THREE.Material[], x: number, y: number, z: number) => {
      const geo = new THREE.BoxGeometry(w, h, t)
      this.owned.push(geo)
      const mesh = new THREE.Mesh(geo, m)
      mesh.position.set(x, y, z)
      mesh.castShadow = true
      this.group.add(mesh)
    }
    // Local: width x, height y, thickness z; the front board faces +z.
    const bt = 0.004
    add(W, H, bt, board, 0, 0, -T / 2 + bt / 2)
    // The front board shows the cover on its outer face (+z).
    add(W, H, bt, [board, board, board, board, this.front, board], 0, 0, T / 2 - bt / 2)
    add(W - 0.012, H - 0.01, T - 2 * bt, pages, 0.004, 0, 0)
    add(0.006, H, T, board, -W / 2 + 0.003, 0, 0)
    // The same book open, for reading in bed: two halves in a shallow V, the
    // pages toward her eyes (+z), the cover outside (the front one on the right half).
    const half = (side: 1 | -1) => {
      const g = new THREE.Group()
      const mats = side === 1 ? [board, board, board, board, board, this.front] : board
      const b = new THREE.Mesh(new THREE.BoxGeometry(W, H, 0.004), mats)
      const p = new THREE.Mesh(new THREE.BoxGeometry(W - 0.008, H - 0.01, 0.011), pages)
      this.owned.push(b.geometry, p.geometry)
      b.position.set(side * W / 2, 0, 0)
      p.position.set(side * (W / 2 - 0.001), 0, 0.004 / 2 + 0.0055)
      b.castShadow = p.castShadow = true
      g.add(b, p)
      // Each half leans up from the spine toward her.
      g.rotation.y = -side * OPEN_ANGLE
      return g
    }
    this.open.add(half(1), half(-1))
    this.open.visible = false
    this.holder.add(this.group)
    this.holder.visible = false
    this.holder.scale.setScalar(0)
    this.hand?.add(this.holder)
    scene.add(this.open)
  }

  // The cover of the book in hand: the real picture, or the cloth colour.
  setCover(tex: THREE.Texture | null, colour?: THREE.ColorRepresentation) {
    this.front.map = tex
    this.front.color.set(tex ? 0xffffff : (colour ?? 0x8c4a2f))
    this.front.needsUpdate = true
  }

  // Shown or not; it grows in and out of her hand rather than blinking.
  show(on: boolean) {
    this.fadeTo = on ? 1 : 0
  }

  get visible() {
    return this.fadeTo > 0
  }

  // After the pose is final for the frame (vrm.update), before drawing.
  update(dt: number, pose: BookPose) {
    this.shown += (this.fadeTo - this.shown) * Math.min(1, dt * 8)
    if (Math.abs(this.fadeTo - this.shown) < 0.01) this.shown = this.fadeTo
    const open = pose.open && this.shown > 0
    this.open.visible = open
    this.holder.visible = !open && this.shown > 0
    this.holder.scale.setScalar(Math.max(0.001, this.shown))
    this.open.scale.setScalar(Math.max(0.001, this.shown))
    if (open) {
      this.open.position.copy(this.anchor.pos)
      this.open.quaternion.copy(this.anchor.quat)
      return
    }
    this.anchor.reset()
    if (!this.holder.visible || !this.hand || !this.normal) return
    const row = IN_HAND.find((r) => r.clip.test(pose.clip)) ?? IN_HAND[IN_HAND.length - 1]
    if (row.turn !== this.turnFor) {
      this.turnFor = row.turn
      this.turn.setFromEuler(row.turn)
    }
    // Holder world rotation = the normalized hand's, then the row's turn.
    this.normal.getWorldQuaternion(this.qa)
    this.hand.getWorldQuaternion(this.qb).invert()
    this.holder.quaternion.copy(this.qb.multiply(this.qa)).multiply(this.turn)
    // offset (normalized-hand axes) -> raw-hand axes = rawWorld^-1 * normWorld * offset
    this.normal.getWorldQuaternion(this.qa)
    this.hand.getWorldQuaternion(this.qb).invert()
    this.holder.position.copy(row.at).applyQuaternion(this.qa).applyQuaternion(this.qb)
  }

  private turnFor: THREE.Euler = BOOK_TURN

  dispose() {
    this.holder.removeFromParent()
    this.open.removeFromParent()
    this.owned.forEach((o) => o.dispose())
  }
}
