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
  { clip: /^sit/, at: new THREE.Vector3(-0.055, -0.05, 0.02), turn: new THREE.Euler(Math.PI / 2, 0, Math.PI / 2 + 0.15) },
  { clip: /./, at: BOOK_AT, turn: BOOK_TURN },
]

// Lying to read, the open book stands this far in front of her face along
// where she looks (tipped down); it slides sideways (a few
// centimetres at most) toward her right hand, so the hand is on its right page.
const OPEN_AHEAD = 0.3
const OPEN_ANGLE = 0.3

const W = 0.105
const H = 0.15
const T = 0.028

export interface BookPose {
  // The clip she plays, and whether she lies reading with the book open.
  clip: string
  open: boolean
  // Her head, which way she faces, and her right hand, in the world.
  head: THREE.Vector3
  hand: THREE.Vector3
  // Which way her face looks.
  gaze: THREE.Vector3
  yaw: number
}

export class BookProp {
  readonly group = new THREE.Group()
  private holder = new THREE.Group()
  // The open book is in the room, not in her hand.
  readonly open = new THREE.Group()
  private openAt = new THREE.Vector3()
  private openQ = new THREE.Quaternion()
  private placed = false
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
    if (open) return this.rest(dt, pose)
    this.placed = false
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

  // Lying to read: open in front of her face, below her eyes, its pages
  // toward them, anchored to her body, not to the hand, and shifted a little
  // toward her right hand so the hand rests on the edge of the page.
  private rest(dt: number, pose: BookPose) {
    // Along her gaze, tipped down so it falls on the mattress and not in the air.
    const look = pose.gaze.clone().addScaledVector(new THREE.Vector3(0, -1, 0), 0.8).normalize()
    const want = pose.head.clone().addScaledVector(look, OPEN_AHEAD)
    // Pages face back at her eyes, the spine across (horizontal), tipped up.
    const toEyes = pose.head.clone().sub(want).normalize()
    const across = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), toEyes).normalize()
    const up = new THREE.Vector3().crossVectors(toEyes, across).normalize()
    // The right page's outer edge is about W cos(angle) from the spine.
    const edge = W * Math.cos(OPEN_ANGLE)
    const off = Math.max(-0.06, Math.min(0.06, pose.hand.clone().sub(want).dot(across) - edge))
    want.addScaledVector(across, off)
    const wantQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, toEyes))
    if (!this.placed) {
      this.openAt.copy(want)
      this.openQ.copy(wantQ)
      this.placed = true
    }
    const k = 1 - Math.exp(-dt * 6)
    this.openAt.lerp(want, k)
    this.openQ.slerp(wantQ, k)
    this.open.position.copy(this.openAt)
    this.open.quaternion.copy(this.openQ)
  }

  dispose() {
    this.holder.removeFromParent()
    this.open.removeFromParent()
    this.owned.forEach((o) => o.dispose())
  }
}
