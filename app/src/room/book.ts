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

const W = 0.105
const H = 0.15
const T = 0.028

export class BookProp {
  readonly group = new THREE.Group()
  private holder = new THREE.Group()
  private front: THREE.MeshStandardMaterial
  private owned: { dispose(): void }[] = []
  private hand: THREE.Object3D | null = null
  private normal: THREE.Object3D | null = null
  private qa = new THREE.Quaternion()
  private qb = new THREE.Quaternion()
  private turn = new THREE.Quaternion().setFromEuler(BOOK_TURN)
  private fadeTo = 0
  private shown = 0

  constructor(vrm: VRM, cloth = 0x8c4a2f) {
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
    this.holder.add(this.group)
    this.holder.visible = false
    this.holder.scale.setScalar(0)
    this.hand?.add(this.holder)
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
  update(dt: number) {
    this.shown += (this.fadeTo - this.shown) * Math.min(1, dt * 8)
    if (Math.abs(this.fadeTo - this.shown) < 0.01) this.shown = this.fadeTo
    this.holder.visible = this.shown > 0
    this.holder.scale.setScalar(Math.max(0.001, this.shown))
    if (!this.holder.visible || !this.hand || !this.normal) return
    // Holder world rotation = the normalized hand's, then BOOK_TURN.
    this.normal.getWorldQuaternion(this.qa)
    this.hand.getWorldQuaternion(this.qb).invert()
    this.holder.quaternion.copy(this.qb.multiply(this.qa)).multiply(this.turn)
    this.placeOffset()
  }

  private placeOffset() {
    // offset (normalized-hand axes) -> raw-hand axes = rawWorld^-1 * normWorld * offset
    this.normal!.getWorldQuaternion(this.qa)
    this.hand!.getWorldQuaternion(this.qb).invert()
    this.holder.position.copy(BOOK_AT).applyQuaternion(this.qa).applyQuaternion(this.qb)
  }

  dispose() {
    this.holder.removeFromParent()
    this.owned.forEach((o) => o.dispose())
  }
}
