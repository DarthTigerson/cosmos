import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'

// Her phone (about 15 x 7 x 0.8 cm) in her hand or hands. A dark rounded slab
// with a faintly lit screen. Like the mug's arm (hold.ts) the arms are bent by
// hand on top of whatever clip plays: the phone's pose in the world is chosen
// for what she is doing, and a two-bone reach (Arm) puts each wrist where the
// grip needs it.
//
// The grip: the phone's back rests on the palm, the fingers run across its
// back and curl round the far edge, the thumb comes round the near edge over
// the screen. The phone follows her real right hand, so it never floats off it.
//
//   typing   held before her chest in BOTH hands (one when the left has her
//            mug), her head bowed to it, the thumbs tapping in turn
//   ear      a call without video: against her right ear
//   selfie   a video call from her face: held out in front of her, the screen
//            toward her
//   book     no phone: the right arm rests her hand, palm down and fingers
//            toward the spine, on the right page of the open book (set by
//            the stage in `rest`)
//   world    a video call showing what she looks at: held out the same way,
//            its camera (the back one) looking where she faces
//
// The phone's local axes: width x, height y (up), the screen along +z.

export type PhoneUse = 'typing' | 'ear' | 'selfie' | 'world' | 'book' | ''

const W = 0.07
const H = 0.15
const T = 0.008
const FINGERS = ['Index', 'Middle', 'Ring', 'Little'] as const
// How far each finger bone bends round the edge (radians), and each finger's share.
const CURL = [0.95, 1.2, 0.8]
const SHARE = { Index: 0.85, Middle: 1, Ring: 1, Little: 0.95 }
// The book's old offsets: from the wrist to the hand's middle along the fingers,
// and from the bone's line to its palm surface.
const ALONG = 0.045
const BEHIND = 0.03
// From the wrist bone to the middle of the palm, along the fingers; and from
// the bone's line to the palm's surface.
const PALM = 0.05
const PALM_DEPTH = 0.013

const smooth = (k: number) => {
  const x = Math.max(0, Math.min(1, k))
  return x * x * (3 - 2 * x)
}

type Side = 'left' | 'right'

// One arm and its hand: a two-bone reach, the hand turned, the fingers curled
// round, the thumb aimed. Every bone it moves is put back before the clip moves on.
export class Arm {
  readonly bones: Record<string, THREE.Object3D | undefined> = {}
  private saved = new Map<THREE.Object3D, THREE.Quaternion>()
  private restFinger = new THREE.Vector3()
  private curlAxis = new THREE.Vector3()
  private thumb: THREE.Object3D[] = []
  w = 0

  constructor(vrm: VRM, side: Side, private root: THREE.Object3D | null) {
    const h = vrm.humanoid
    const names = ['UpperArm', 'LowerArm', 'Hand']
    for (const f of FINGERS) for (const j of ['Proximal', 'Intermediate', 'Distal']) names.push(f + j)
    for (const n of names) {
      const b = h?.getNormalizedBoneNode((side + n) as VRMHumanBoneName)
      if (b) this.bones[n] = b
    }
    for (const j of ['Metacarpal', 'Proximal', 'Distal']) {
      const b = h?.getNormalizedBoneNode(`${side}Thumb${j}` as VRMHumanBoneName)
      if (b) this.thumb.push(b)
    }
    const mid = this.bones.MiddleProximal
    this.restFinger.copy(mid ? mid.position : new THREE.Vector3(side === 'left' ? 1 : -1, 0, 0)).normalize()
    this.curlAxis.crossVectors(this.restFinger, new THREE.Vector3(0, -1, 0)).normalize()
  }

  get ok() {
    return !!(this.bones.UpperArm && this.bones.LowerArm && this.bones.Hand)
  }

  get shoulder() {
    return this.bones.UpperArm!.getWorldPosition(new THREE.Vector3())
  }

  get hand() {
    return this.bones.Hand!
  }

  // The bones as the clip left them, taken before this frame's changes.
  save() {
    for (const b of Object.values(this.bones)) if (b) this.saved.set(b, (this.saved.get(b) ?? new THREE.Quaternion()).copy(b.quaternion))
    for (const b of this.thumb) this.saved.set(b, (this.saved.get(b) ?? new THREE.Quaternion()).copy(b.quaternion))
  }

  restore() {
    this.saved.forEach((q, b) => b.quaternion.copy(q))
  }

  private setLocal(bone: THREE.Object3D, q: THREE.Quaternion, w = this.w) {
    bone.quaternion.copy(this.saved.get(bone) ?? bone.quaternion).slerp(q, smooth(w))
    bone.updateWorldMatrix(false, true)
  }

  private aim(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, part = 1) {
    const a = new THREE.Quaternion().setFromUnitVectors(from, to)
    const b = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(a)
    const c = bone.parent!.getWorldQuaternion(new THREE.Quaternion()).invert()
    this.setLocal(bone, c.multiply(b), this.w * part)
  }

  // Shoulder, elbow, wrist: the elbow falls down and out (`out` is the way out).
  reach(target: THREE.Vector3, fwd: THREE.Vector3, out: THREE.Vector3) {
    const up = this.bones.UpperArm!, low = this.bones.LowerArm!, hand = this.bones.Hand!
    const S = up.getWorldPosition(new THREE.Vector3())
    const E = low.getWorldPosition(new THREE.Vector3())
    const W0 = hand.getWorldPosition(new THREE.Vector3())
    const la = S.distanceTo(E), lb = E.distanceTo(W0)
    const toT = target.clone().sub(S)
    const d = Math.max(Math.abs(la - lb) + 1e-3, Math.min(la + lb - 1e-3, toT.length()))
    const dir = toT.normalize()
    const pole = new THREE.Vector3(0, -1, 0).addScaledVector(out, 0.7).addScaledVector(fwd, -0.3)
    pole.addScaledVector(dir, -pole.dot(dir)).normalize()
    const x = (la * la - lb * lb + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, la * la - x * x))
    const elbow = S.clone().addScaledVector(dir, x).addScaledVector(pole, h)
    const wrist = S.clone().addScaledVector(dir, d)
    this.aim(up, E.sub(S).normalize(), elbow.clone().sub(S).normalize())
    low.updateWorldMatrix(true, true)
    low.getWorldPosition(E)
    hand.getWorldPosition(W0)
    this.aim(low, W0.sub(E).normalize(), wrist.sub(E).normalize())
    hand.updateWorldMatrix(true, true)
  }

  // The fingers run along f, the palm faces p.
  turn(f: THREE.Vector3, p: THREE.Vector3) {
    if (!this.root) return
    const hand = this.bones.Hand!
    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion())
    const f0 = this.restFinger.clone().applyQuaternion(rootQ)
    const p0 = new THREE.Vector3(0, -1, 0).applyQuaternion(rootQ)
    const f1 = f.clone().normalize()
    const p1 = p.clone().addScaledVector(f1, -p.dot(f1)).normalize()
    const a = new THREE.Matrix4().makeBasis(f0, p0, f0.clone().cross(p0))
    const b = new THREE.Matrix4().makeBasis(f1, p1, f1.clone().cross(p1))
    const want = new THREE.Quaternion().setFromRotationMatrix(b.multiply(a.transpose())).multiply(rootQ)
    const parent = hand.parent!.getWorldQuaternion(new THREE.Quaternion()).invert()
    this.setLocal(hand, parent.multiply(want))
  }

  // The fingers bent (0 flat, 1 round the edge).
  curl(amount = 1) {
    for (const f of FINGERS) {
      ;(['Proximal', 'Intermediate', 'Distal'] as const).forEach((j, i) => {
        const b = this.bones[f + j]
        if (b) this.setLocal(b, new THREE.Quaternion().setFromAxisAngle(this.curlAxis, CURL[i] * SHARE[f] * amount))
      })
    }
  }

  // The thumb's tip toward a point, its bones each taking part of the turn.
  thumbTo(tip: THREE.Vector3) {
    const t = this.thumb
    const parts = [0.55, 0.8, 1]
    t.forEach((b, i) => {
      const pos = b.getWorldPosition(new THREE.Vector3())
      const next = t[i + 1]
      const from = next ? next.getWorldPosition(new THREE.Vector3()).sub(pos) : pos.clone().sub(b.parent!.getWorldPosition(new THREE.Vector3()))
      if (from.lengthSq() < 1e-8) return
      this.aim(b, from.normalize(), tip.clone().sub(pos).normalize(), parts[i + (3 - t.length)] ?? 1)
    })
  }
}

export class PhoneHold {
  readonly group = new THREE.Group()
  // Where the phone is in the world while it is shown: its camera sits here.
  readonly pos = new THREE.Vector3()
  readonly quat = new THREE.Quaternion()
  // How much of the pose it has, 0 to 1.
  w = 0
  // For 'book': where the hand goes (the page's edge), the fingers' way
  // (toward the spine) and the palm's (into the page).
  rest: { p: THREE.Vector3; u: THREE.Vector3; n: THREE.Vector3 } | null = null
  reduced = false
  private screen: THREE.MeshStandardMaterial
  private owned: { dispose(): void }[] = []
  private headBefore = new THREE.Quaternion()
  private nodded = false
  private head: THREE.Object3D | undefined
  private R: Arm
  private L: Arm
  private leftW = 0
  private use: PhoneUse = ''
  // The pose it is moving through, so a change of use is a movement.
  private curP = new THREE.Vector3()
  private curQ = new THREE.Quaternion()
  private fresh = true
  private t = 0
  private lit = 0.5
  // The thumbs: when the next tap comes, which thumb, how far down each is
  // (0 hovering, 1 on the glass) and where on the screen it goes.
  private nextTap = 0
  private tapSide: Side = 'right'
  private taps: Record<Side, { at: number; x: number; y: number }> = { left: { at: -1, x: -0.015, y: -0.04 }, right: { at: -1, x: 0.015, y: -0.04 } }

  constructor(vrm: VRM, scene: THREE.Scene) {
    const h = vrm.humanoid
    const root = h?.normalizedHumanBonesRoot ?? null
    this.head = h?.getNormalizedBoneNode('head') ?? undefined
    this.R = new Arm(vrm, 'right', root)
    this.L = new Arm(vrm, 'left', root)

    const body = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.35, metalness: 0.5 })
    this.screen = new THREE.MeshStandardMaterial({ color: 0x05070c, emissive: 0x6f8fc9, emissiveIntensity: 0.5, roughness: 0.2 })
    const geo = new RoundedBoxGeometry(W, H, T, 3, 0.009)
    const glass = new THREE.PlaneGeometry(W - 0.007, H - 0.01)
    this.owned.push(body, this.screen, geo, glass)
    const slab = new THREE.Mesh(geo, body)
    const face = new THREE.Mesh(glass, this.screen)
    face.position.z = T / 2 + 0.0004
    slab.castShadow = true
    this.group.add(slab, face)
    this.group.traverse((o) => { o.raycast = () => {} })
    this.group.visible = false
    scene.add(this.group)
  }

  get visible() {
    return this.group.visible
  }

  // The screen is brighter while a video call shows on it.
  setLit(v: number) {
    this.lit = v
  }

  // Before Life puts its own bones back: the head as it was.
  restore() {
    if (this.nodded && this.head) this.head.quaternion.copy(this.headBefore)
    this.nodded = false
    this.R.restore()
    this.L.restore()
  }

  // After the clip and Life, before vrm.update. leftFree: her left hand has
  // no mug in it, so typing can use both hands.
  update(dt: number, use: PhoneUse, yaw: number, posture = 'stand', leftFree = true) {
    this.t += dt
    this.use = use || this.use
    const head = this.head, R = this.R, L = this.L
    if (!R.ok || !head) return
    this.w += ((use ? 1 : 0) - this.w) * Math.min(1, dt * 3.5)
    if (this.w < 0.01 && !use) {
      this.w = 0
      this.group.visible = false
      this.fresh = true
      return
    }
    R.w = this.w
    const two = this.use === 'typing' && leftFree && L.ok
    // The left arm comes in and goes out with its own weight.
    this.leftW += ((two && use ? 1 : 0) - this.leftW) * Math.min(1, dt * 4)
    L.w = Math.min(this.w, this.leftW)
    R.save()
    if (L.ok) L.save()
    R.bones.UpperArm!.updateWorldMatrix(true, true)
    const S = R.shoulder
    const SL = L.ok ? L.shoulder : S.clone()
    const Hd = head.getWorldPosition(new THREE.Vector3())
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
    const right = new THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw))
    const Y = new THREE.Vector3(0, 1, 0)

    // The pose wanted: where the phone's middle is, which way its top and its
    // screen point.
    const p = new THREE.Vector3(), u = new THREE.Vector3(), n = new THREE.Vector3()
    const reclined = posture === 'lie' || posture === 'bedsit'
    switch (this.use) {
      case 'typing': {
        // Between her shoulders; reclined, her thighs rise in front of her: the
        // phone is held higher and nearer her face, over her chest.
        const mid = two ? S.clone().add(SL).multiplyScalar(0.5) : S.clone().addScaledVector(right, -0.04)
        if (reclined) p.copy(mid).addScaledVector(fwd, 0.26).addScaledVector(Y, 0.2)
        else p.copy(mid).addScaledVector(fwd, 0.32).addScaledVector(Y, -0.14)
        n.copy(fwd).multiplyScalar(-0.55).addScaledVector(Y, 0.85)
        u.copy(fwd).multiplyScalar(0.85).addScaledVector(Y, 0.5)
        break
      }
      case 'book':
        if (this.rest) {
          p.copy(this.rest.p)
          u.copy(this.rest.u)
          n.copy(this.rest.n)
        }
        break
      case 'ear':
        if (posture === 'bedsit') {
          // Getting down: held a little off the head until she settles.
          p.copy(Hd).addScaledVector(right, 0.25).addScaledVector(Y, 0.03)
          n.copy(right).multiplyScalar(-1)
          u.copy(Y)
          break
        }
        if (posture === 'lie') {
          // On her side: the phone on the ear that is uppermost, her hand
          // reaching across in front of her face. Head axes from the head bone.
          const hq = head.getWorldQuaternion(new THREE.Quaternion())
          const side = new THREE.Vector3(-1, 0, 0).applyQuaternion(hq)
          if (side.dot(right) < 0) side.negate()
          if (side.y < 0) side.negate()
          p.copy(Hd).addScaledVector(side, 0.105).addScaledVector(new THREE.Vector3(0, 0.03, 0).applyQuaternion(hq), 1)
          n.copy(side).multiplyScalar(-1)
          u.set(0, 1, 0).applyQuaternion(hq)
          break
        }
        p.copy(Hd).addScaledVector(right, 0.1).addScaledVector(Y, 0.03).addScaledVector(fwd, 0.01)
        n.copy(right).multiplyScalar(-1).addScaledVector(fwd, 0.2)
        u.copy(Y).addScaledVector(fwd, 0.2)
        break
      default:
        // At arm's length before her face, a little below it, the screen
        // toward her, tipped back a touch.
        p.copy(Hd).addScaledVector(fwd, 0.42).addScaledVector(right, 0.05).addScaledVector(Y, 0.17)
        n.copy(fwd).multiplyScalar(-1).addScaledVector(Y, -0.2)
        u.copy(Y).addScaledVector(fwd, -0.2)
    }
    n.normalize()
    u.addScaledVector(n, -u.dot(n)).normalize()
    const x = new THREE.Vector3().crossVectors(u, n)
    const wantQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, u, n))
    if (this.fresh) {
      // Comes up from her hip.
      this.curP.copy(S).addScaledVector(right, 0.12).addScaledVector(Y, -0.55)
      this.curQ.copy(wantQ)
      this.fresh = false
    }
    const k = Math.min(1, dt * 6)
    this.curP.lerp(p, k)
    this.curQ.slerp(wantQ, k)
    const cx = new THREE.Vector3(1, 0, 0).applyQuaternion(this.curQ)
    const cu = new THREE.Vector3(0, 1, 0).applyQuaternion(this.curQ)
    const cn = new THREE.Vector3(0, 0, 1).applyQuaternion(this.curQ)

    if (this.use === 'book') {
      // Resting on a page: palm down, fingers toward the spine, a little curled.
      const wrist = this.curP.clone().addScaledVector(cn, -BEHIND).addScaledVector(cu, -ALONG)
      R.reach(wrist, fwd, right)
      R.turn(cu, cn)
      R.curl(0.8)
      this.group.visible = false
    } else {
      // The grip, in the phone's own axes. The right palm lies on the back
      // toward the right edge, its fingers across the back and round the left
      // edge; typing with both hands the left palm lies at the left edge with
      // its fingers across to the right, a little higher so they pass.
      const palm = (gx: number, gy: number) => cx.clone().multiplyScalar(gx).addScaledVector(cu, gy).addScaledVector(cn, -(T / 2 + PALM_DEPTH))
      const fing = (fx: number, fy: number) => cx.clone().multiplyScalar(fx).addScaledVector(cu, fy).normalize()
      const gr = two ? palm(W / 2 - 0.016, -0.03) : palm(0.012, -0.02)
      const fr = two ? fing(-0.9, 0.35) : fing(-0.85, 0.45)
      R.reach(this.curP.clone().add(gr).addScaledVector(fr, -PALM), fwd, right)
      R.turn(fr, cn)
      R.curl(1)
      // The phone sits where the right hand really is: its back on the palm.
      this.pos.copy(R.hand.getWorldPosition(new THREE.Vector3())).addScaledVector(fr, PALM).sub(gr)
      this.quat.copy(this.curQ)
      if (L.w > 0.001) {
        const gl = palm(-(W / 2 - 0.016), 0.01)
        const fl = fing(0.9, 0.3)
        L.reach(this.pos.clone().add(gl).addScaledVector(fl, -PALM), fwd, right.clone().negate())
        L.turn(fl, cn)
        L.curl(1)
      }
      // The thumbs, over the glass.
      this.thumbs(two, cx, cu, cn, R, L)
      this.group.position.copy(this.pos)
      this.group.quaternion.copy(this.quat)
      this.group.visible = this.w > 0.08
    }

    // Head bowed to the phone while she types.
    if (this.use === 'typing' && this.w > 0) {
      this.headBefore.copy(head.quaternion)
      this.nodded = true
      const Rq = new THREE.Quaternion().setFromAxisAngle(right, -0.36 * smooth(this.w))
      const P = head.parent!.getWorldQuaternion(new THREE.Quaternion())
      head.quaternion.premultiply(P.clone().invert().multiply(Rq).multiply(P)).normalize()
    }
    head.updateWorldMatrix(false, true)
    this.screen.emissiveIntensity = this.lit * (0.85 + 0.15 * Math.sin(this.t * 1.7))
  }

  // Each thumb hovers over the lower glass by its own edge; typing, they come
  // down in turn: quick presses, the timing a little irregular. Reduced motion
  // leaves them resting.
  private thumbs(two: boolean, cx: THREE.Vector3, cu: THREE.Vector3, cn: THREE.Vector3, R: Arm, L: Arm) {
    const typing = this.use === 'typing' && !this.reduced
    if (typing && this.t >= this.nextTap) {
      const side: Side = !two || Math.random() < 0.15 ? this.tapSide : this.tapSide === 'left' ? 'right' : 'left'
      this.tapSide = side
      const sign = side === 'left' ? -1 : 1
      this.taps[side] = { at: this.t, x: sign * (0.003 + Math.random() * 0.024), y: -0.055 + Math.random() * 0.05 }
      this.nextTap = this.t + 0.11 + Math.random() * 0.2
    }
    for (const arm of two ? [R, L] : [R]) {
      const side: Side = arm === R ? 'right' : 'left'
      const sign = side === 'left' ? -1 : 1
      const tap = this.taps[side]
      const age = this.t - tap.at
      // A press lasts 0.1 s: down and up.
      const press = typing && age >= 0 && age < 0.1 ? Math.sin((age / 0.1) * Math.PI) : 0
      const rest = { x: sign * 0.02, y: -0.04 }
      const at = typing && age < 0.5 ? tap : rest
      const tip = this.pos.clone().addScaledVector(cx, at.x).addScaledVector(cu, at.y).addScaledVector(cn, T / 2 + 0.006 + 0.012 * (1 - press))
      arm.thumbTo(tip)
    }
  }

  dispose() {
    this.group.removeFromParent()
    this.owned.forEach((o) => o.dispose())
  }
}
