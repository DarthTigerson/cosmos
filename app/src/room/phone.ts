import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'

// Her phone in her RIGHT hand (the mug has the left, the book the right while
// she reads). A dark rounded slab with a faintly lit screen. Like the mug's
// arm (hold.ts) the arm is bent by hand on top of whatever clip plays: the
// phone's pose in the world is chosen for what she is doing, and a two-bone
// reach puts the wrist where that pose needs it, the hand turned so the
// fingers run up the phone and the palm lies on its back, the fingers curled.
//
//   typing   held before her chest, her head bowed to it, a small tremble of
//            the hand for the thumbs
//   ear      a call without video: against her right ear
//   selfie   a video call from her face: held out in front of her, the screen
//            toward her
//   book     no phone: the same arm rests her hand, palm down and fingers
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
const CURL = [1.1, 1.25, 0.8]
// From the wrist to the phone's middle, in the phone's axes: along it and
// behind it (the palm lies on the back).
const ALONG = 0.045
const BEHIND = 0.03

const smooth = (k: number) => {
  const x = Math.max(0, Math.min(1, k))
  return x * x * (3 - 2 * x)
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
  private screen: THREE.MeshStandardMaterial
  private owned: { dispose(): void }[] = []
  private saved = new Map<THREE.Object3D, THREE.Quaternion>()
  private headBefore = new THREE.Quaternion()
  private nodded = false
  private bones: Partial<Record<VRMHumanBoneName, THREE.Object3D>> = {}
  private root: THREE.Object3D | null
  private restFinger = new THREE.Vector3()
  private curlAxis = new THREE.Vector3()
  private use: PhoneUse = ''
  // The pose it is moving through, so a change of use is a movement.
  private curP = new THREE.Vector3()
  private curQ = new THREE.Quaternion()
  private fresh = true
  private t = 0
  private lit = 0.5

  constructor(vrm: VRM, scene: THREE.Scene) {
    const h = vrm.humanoid
    this.root = h?.normalizedHumanBonesRoot ?? null
    const names: VRMHumanBoneName[] = ['head', 'rightUpperArm', 'rightLowerArm', 'rightHand']
    for (const f of FINGERS) for (const j of ['Proximal', 'Intermediate', 'Distal']) names.push(`right${f}${j}` as VRMHumanBoneName)
    for (const n of names) {
      const b = h?.getNormalizedBoneNode(n)
      if (b) this.bones[n] = b
    }
    const mid = this.bones.rightMiddleProximal
    this.restFinger.copy(mid ? mid.position : new THREE.Vector3(-1, 0, 0)).normalize()
    this.curlAxis.crossVectors(this.restFinger, new THREE.Vector3(0, -1, 0)).normalize()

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
    if (this.nodded && this.bones.head) this.bones.head.quaternion.copy(this.headBefore)
    this.nodded = false
    this.saved.forEach((q, b) => b.quaternion.copy(q))
  }

  // After the clip and Life, before vrm.update.
  update(dt: number, use: PhoneUse, yaw: number, posture = 'stand') {
    this.t += dt
    this.use = use || this.use
    const B = this.bones
    const up = B.rightUpperArm, low = B.rightLowerArm, hand = B.rightHand, head = B.head
    if (!up || !low || !hand || !head) return
    this.w += ((use ? 1 : 0) - this.w) * Math.min(1, dt * 3.5)
    if (this.w < 0.01 && !use) {
      this.w = 0
      this.group.visible = false
      this.fresh = true
      return
    }
    for (const b of [up, low, hand, ...FINGERS.flatMap((f) => [B[`right${f}Proximal`], B[`right${f}Intermediate`], B[`right${f}Distal`]])]) {
      if (!b) continue
      if (!this.saved.has(b)) this.saved.set(b, new THREE.Quaternion())
      this.saved.get(b)!.copy(b.quaternion)
    }
    up.updateWorldMatrix(true, true)
    const S = up.getWorldPosition(new THREE.Vector3())
    const Hd = head.getWorldPosition(new THREE.Vector3())
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
    const right = new THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw))
    const Y = new THREE.Vector3(0, 1, 0)

    // The pose wanted: where the phone's middle is, which way its top and its
    // screen point.
    const p = new THREE.Vector3(), u = new THREE.Vector3(), n = new THREE.Vector3()
    const reclined = posture === 'lie' || posture === 'bedsit'
    const wob = use === 'typing' && !this.reduced ? Math.sin(this.t * 9) * 0.004 : 0
    switch (this.use) {
      case 'typing':
        // Reclined, her thighs rise in front of her: the phone is held higher
        // and nearer her face, over her chest, not over her lap.
        if (reclined) p.copy(S).addScaledVector(fwd, 0.2).addScaledVector(right, 0.04).addScaledVector(Y, 0.14)
        else p.copy(S).addScaledVector(fwd, 0.32).addScaledVector(right, 0.04).addScaledVector(Y, -0.14)
        n.copy(fwd).multiplyScalar(-0.55).addScaledVector(Y, 0.85)
        u.copy(fwd).multiplyScalar(0.85).addScaledVector(Y, 0.5)
        break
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
    u.addScaledVector(Y, wob * 10)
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
    const cu = new THREE.Vector3(0, 1, 0).applyQuaternion(this.curQ)
    const cn = new THREE.Vector3(0, 0, 1).applyQuaternion(this.curQ)

    // The wrist: behind the phone and below its middle.
    const wrist = this.curP.clone().addScaledVector(cn, -BEHIND).addScaledVector(cu, -ALONG)
    wrist.addScaledVector(Y, wob)
    this.reach(up, low, hand, wrist, fwd, right)
    this.turnHand(hand, cu, cn)
    this.curl()

    // Head bowed to the phone while she types.
    if (use === 'typing' || (this.w > 0 && this.use === 'typing')) {
      this.headBefore.copy(head.quaternion)
      this.nodded = true
      const R = new THREE.Quaternion().setFromAxisAngle(right, -0.42 * smooth(this.w))
      const P = head.parent!.getWorldQuaternion(new THREE.Quaternion())
      head.quaternion.premultiply(P.clone().invert().multiply(R).multiply(P)).normalize()
    }
    head.updateWorldMatrix(false, true)

    // The phone is where the hand holds it.
    const hp = hand.getWorldPosition(new THREE.Vector3())
    this.pos.copy(hp).addScaledVector(cu, ALONG).addScaledVector(cn, BEHIND)
    this.quat.copy(this.curQ)
    this.group.position.copy(this.pos)
    this.group.quaternion.copy(this.quat)
    this.group.visible = this.w > 0.08 && this.use !== 'book'
    this.screen.emissiveIntensity = this.lit * (0.85 + 0.15 * Math.sin(this.t * 1.7))
  }

  reduced = false

  // Two bones: shoulder to elbow to wrist, the elbow down and out (to the right).
  private reach(up: THREE.Object3D, low: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3, fwd: THREE.Vector3, right: THREE.Vector3) {
    const S = up.getWorldPosition(new THREE.Vector3())
    const E = low.getWorldPosition(new THREE.Vector3())
    const W0 = hand.getWorldPosition(new THREE.Vector3())
    const la = S.distanceTo(E), lb = E.distanceTo(W0)
    const toT = target.clone().sub(S)
    const d = Math.max(Math.abs(la - lb) + 1e-3, Math.min(la + lb - 1e-3, toT.length()))
    const dir = toT.normalize()
    const pole = new THREE.Vector3(0, -1, 0).addScaledVector(right, 0.7).addScaledVector(fwd, -0.3)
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

  private aim(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
    const a = new THREE.Quaternion().setFromUnitVectors(from, to)
    const b = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(a)
    const c = bone.parent!.getWorldQuaternion(new THREE.Quaternion()).invert()
    this.setLocal(bone, c.multiply(b))
  }

  private setLocal(bone: THREE.Object3D, q: THREE.Quaternion, w = this.w) {
    bone.quaternion.copy(this.saved.get(bone) ?? bone.quaternion).slerp(q, smooth(w))
    bone.updateWorldMatrix(false, true)
  }

  // Fingers up the phone, the palm on its back (toward its screen side).
  private turnHand(hand: THREE.Object3D, u: THREE.Vector3, n: THREE.Vector3) {
    if (!this.root) return
    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion())
    const f0 = this.restFinger.clone().applyQuaternion(rootQ)
    const p0 = new THREE.Vector3(0, -1, 0).applyQuaternion(rootQ)
    const f1 = u.clone()
    const p1 = n.clone().addScaledVector(f1, -n.dot(f1)).normalize()
    const a = new THREE.Matrix4().makeBasis(f0, p0, f0.clone().cross(p0))
    const b = new THREE.Matrix4().makeBasis(f1, p1, f1.clone().cross(p1))
    const want = new THREE.Quaternion().setFromRotationMatrix(b.multiply(a.transpose())).multiply(rootQ)
    const parent = hand.parent!.getWorldQuaternion(new THREE.Quaternion()).invert()
    this.setLocal(hand, parent.multiply(want))
  }

  private curl() {
    for (const f of FINGERS) {
      ;(['Proximal', 'Intermediate', 'Distal'] as const).forEach((j, i) => {
        const b = this.bones[`right${f}${j}` as VRMHumanBoneName]
        if (b) this.setLocal(b, new THREE.Quaternion().setFromAxisAngle(this.curlAxis, CURL[i]))
      })
    }
  }

  dispose() {
    this.group.removeFromParent()
    this.owned.forEach((o) => o.dispose())
  }
}
