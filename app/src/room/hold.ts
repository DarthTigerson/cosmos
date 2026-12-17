import * as THREE from 'three'
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'

// Her left arm with her mug (mug.ts). No clip has a mug in it, so on top of
// whatever clip plays the arm is bent to hold it: the hand closed round the
// handle, the mug upright in front of her a little below the chest. Now and
// then she drinks: the mug comes up to her lips and tips just as far as the
// coffee left in it needs, and goes back down. Sitting at her desk with the
// mug beside the keyboard she reaches for it, drinks and puts it back.
//
// Everything is worked out in the world, from where the bones are this
// frame, so it does not depend on how the model's bones are turned (VRM 0 or
// 1): a two-bone reach for shoulder, elbow and wrist, the hand turned so the
// fingers point forward with the palm toward the mug, and the fingers
// curled. Like Life it puts the clip's values back before the clip moves on.

const FINGERS = ['Index', 'Middle', 'Ring', 'Little'] as const
const CURL = [1.25, 1.35, 0.8]
// The mug from her wrist: forward to the knuckles, inward to the mug's
// middle (its handle is in her fist), at the handle's height (mug.ts).
const KNUCKLES = 0.075
const INWARD = 0.075
// Her lips from the head bone (at the top of her neck): the rim goes there.
const LIPS_UP = 0.01
const LIPS_OUT = 0.15
// Seconds: up to her lips, drinking, back down; reaching to the desk.
const UP = 1.1
const SIP = 1.5
const DOWN = 1.0
const REACH = 0.9

export type MugGrip = { pos: THREE.Vector3; yaw: number; tilt: number }

type Phase = 'none' | 'reach' | 'up' | 'sip' | 'down' | 'back'

const smooth = (k: number) => {
  const x = Math.max(0, Math.min(1, k))
  return x * x * (3 - 2 * x)
}

export class MugArm {
  // The mug where her hand holds it this frame, or null when it is not in her hand.
  grip: MugGrip | null = null
  // True while she has the desk mug in her hand to drink from it.
  holding = false
  private saved = new Map<THREE.Object3D, THREE.Quaternion>()
  private bones: Partial<Record<VRMHumanBoneName, THREE.Object3D>> = {}
  private root: THREE.Object3D | null
  private w = 0
  private phase: Phase = 'none'
  private pt = 0
  private nextSip: number
  private fromDesk = false
  private wasCarrying = false
  private v = { s: new THREE.Vector3(), e: new THREE.Vector3(), h: new THREE.Vector3(), t: new THREE.Vector3(), a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3() }
  private q = { a: new THREE.Quaternion(), b: new THREE.Quaternion(), c: new THREE.Quaternion() }
  private m = { a: new THREE.Matrix4(), b: new THREE.Matrix4() }
  private restFinger = new THREE.Vector3()
  private curlAxis = new THREE.Vector3()

  constructor(vrm: VRM, private reduced: boolean) {
    const h = vrm.humanoid
    this.root = h?.normalizedHumanBonesRoot ?? null
    const names: VRMHumanBoneName[] = ['head', 'leftUpperArm', 'leftLowerArm', 'leftHand']
    for (const f of FINGERS) for (const j of ['Proximal', 'Intermediate', 'Distal']) names.push(`left${f}${j}` as VRMHumanBoneName)
    for (const n of names) {
      const b = h?.getNormalizedBoneNode(n)
      if (b) this.bones[n] = b
    }
    // In the rest pose the normalized bones are not turned at all, so the
    // way the fingers point (and the palm, down) is the same in every one.
    const mid = this.bones.leftMiddleProximal
    this.restFinger.copy(mid ? mid.position : new THREE.Vector3(1, 0, 0)).normalize()
    this.curlAxis.crossVectors(this.restFinger, new THREE.Vector3(0, -1, 0)).normalize()
    this.nextSip = this.wait()
  }

  private wait() {
    return (this.reduced ? 50 : 25) + Math.random() * 30
  }

  // A sip now, when she says she takes one (a gesture from the core); the
  // next frame starts it if the mug is at hand with coffee in it.
  sipSoon() {
    if (this.phase === 'none') this.nextSip = 0
  }

  get busy() {
    return this.phase !== 'none'
  }

  // Before the clip moves on: the bones as the clip left them.
  restore() {
    this.saved.forEach((q, b) => b.quaternion.copy(q))
  }

  // After the clip and Life, before vrm.update. carry: the mug is in her
  // hand. desk: where the mug stands when she sits at the desk and may reach
  // for it, else null. level: how full it is (0 to 1).
  update(dt: number, o: { carry: boolean; desk: THREE.Vector3 | null; level: number; yaw: number }) {
    const can = o.level > 0.03
    this.pt += dt
    if (this.phase === 'none') {
      this.nextSip -= dt
      if (this.nextSip <= 0) {
        this.nextSip = this.wait()
        if (can && o.carry) this.go('up', false)
        else if (can && o.desk) this.go('reach', true)
      }
    }
    // Cut short: she put it down, stood up or sat down.
    if (this.fromDesk ? !o.desk : !o.carry) {
      if (this.phase !== 'none') this.go('none', false)
    }
    // Just handed a fresh mug: the first sip comes soon, not in half a minute.
    if (o.carry && !this.wasCarrying && this.phase === 'none') this.nextSip = Math.min(this.nextSip, 4)
    this.wasCarrying = o.carry
    const want = o.carry || this.fromDesk ? 1 : 0
    if (this.phase === 'reach') this.w = smooth(this.pt / REACH)
    else if (this.phase === 'back') this.w = 1 - smooth(this.pt / REACH)
    else this.w += (want - this.w) * Math.min(1, dt * 4)
    if (this.w < 0.002 && !o.carry && !this.fromDesk) {
      this.w = 0
      this.grip = null
      this.holding = false
      return
    }
    this.step()
    this.holding = this.fromDesk && (this.phase === 'up' || this.phase === 'sip' || this.phase === 'down')
    this.pose(o)
  }

  private go(p: Phase, desk: boolean) {
    this.phase = p
    this.pt = 0
    if (p === 'reach' || p === 'up' && !this.fromDesk) this.fromDesk = desk
    if (p === 'none') this.fromDesk = false
  }

  private step() {
    const t = this.pt
    if (this.phase === 'reach' && t >= REACH) this.go('up', true)
    else if (this.phase === 'up' && t >= UP) this.go('sip', this.fromDesk)
    else if (this.phase === 'sip' && t >= SIP) this.go('down', this.fromDesk)
    else if (this.phase === 'down' && t >= DOWN) {
      if (this.fromDesk) {
        this.phase = 'back'
        this.pt = 0
      } else this.go('none', false)
    } else if (this.phase === 'back' && t >= REACH) this.go('none', false)
  }

  // How far up to her lips she has it, 0 to 1.
  private raised() {
    const t = this.pt
    if (this.phase === 'up') return smooth(t / UP)
    if (this.phase === 'sip') return 1
    if (this.phase === 'down') return 1 - smooth(t / DOWN)
    return 0
  }

  private pose(o: { carry: boolean; desk: THREE.Vector3 | null; level: number; yaw: number }) {
    const B = this.bones
    const up = B.leftUpperArm, low = B.leftLowerArm, hand = B.leftHand, head = B.head
    if (!up || !low || !hand || !head) return
    for (const b of [up, low, hand, ...FINGERS.flatMap((f) => [B[`left${f}Proximal`], B[`left${f}Intermediate`], B[`left${f}Distal`]])]) {
      if (!b) continue
      if (!this.saved.has(b)) this.saved.set(b, new THREE.Quaternion())
      this.saved.get(b)!.copy(b.quaternion)
    }
    up.updateWorldMatrix(true, true)
    const { s, t, a, b, c } = this.v
    const fwd = a.set(Math.sin(o.yaw), 0, Math.cos(o.yaw))
    const right = b.set(-Math.cos(o.yaw), 0, Math.sin(o.yaw))
    up.getWorldPosition(s)

    // Where the mug is held (its axis at the handle's height), and its tip.
    // The coffee reaches the rim when tipped by atan(empty part / radius).
    const surface = 0.012 + o.level * (0.095 - 0.03)
    const tip = Math.max(0.35, Math.min(1.15, Math.atan((0.095 - surface) / 0.04)))
    const k = this.raised()
    const tilt = tip * k
    const carryAt = c.copy(s).addScaledVector(fwd, 0.3).addScaledVector(right, 0.12).add(new THREE.Vector3(0, -0.3, 0))
    const g = new THREE.Vector3()
    if (this.fromDesk && o.desk && (this.phase === 'reach' || this.phase === 'back')) {
      g.copy(o.desk).add(new THREE.Vector3(0, 0.0475, 0))
    } else {
      // At her lips: the rim's middle just in front of her mouth.
      head.getWorldPosition(t)
      const lips = t.add(new THREE.Vector3(0, LIPS_UP, 0)).addScaledVector(fwd, LIPS_OUT)
      const fromGrip = new THREE.Vector3(0, 0.095 - 0.0475, 0).applyAxisAngle(right, tilt)
      const sipAt = lips.sub(fromGrip)
      const rest = this.fromDesk && o.desk ? new THREE.Vector3().copy(o.desk).add(new THREE.Vector3(0, 0.0475, 0)) : carryAt
      g.copy(rest).lerp(sipAt, k)
    }
    // The wrist, behind and outside the mug's handle.
    const wrist = g.clone().addScaledVector(fwd, -KNUCKLES).addScaledVector(right, -INWARD)
    this.reach(up, low, hand, wrist, fwd, right)
    this.turnHand(hand, fwd, right)
    this.curl()
    // The mug goes where the hand really is, not where it is going, so it
    // never runs ahead of the arm as it comes up.
    const held = hand.getWorldPosition(new THREE.Vector3()).addScaledVector(fwd, KNUCKLES).addScaledVector(right, INWARD)
    this.grip = { pos: held, yaw: o.yaw, tilt }
  }

  // Two bones: shoulder to elbow to wrist, the elbow down and out.
  private reach(up: THREE.Object3D, low: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3, fwd: THREE.Vector3, right: THREE.Vector3) {
    const S = up.getWorldPosition(new THREE.Vector3())
    const E = low.getWorldPosition(new THREE.Vector3())
    const W = hand.getWorldPosition(new THREE.Vector3())
    const la = S.distanceTo(E), lb = E.distanceTo(W)
    const toT = target.clone().sub(S)
    const d = Math.max(Math.abs(la - lb) + 1e-3, Math.min(la + lb - 1e-3, toT.length()))
    const dir = toT.normalize()
    const pole = new THREE.Vector3(0, -1, 0).addScaledVector(right, -0.7).addScaledVector(fwd, -0.3)
    pole.addScaledVector(dir, -pole.dot(dir)).normalize()
    const x = (la * la - lb * lb + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, la * la - x * x))
    const elbow = S.clone().addScaledVector(dir, x).addScaledVector(pole, h)
    const wrist = S.clone().addScaledVector(dir, d)
    this.aim(up, E.sub(S).normalize(), elbow.clone().sub(S).normalize())
    low.updateWorldMatrix(true, true)
    low.getWorldPosition(E)
    hand.getWorldPosition(W)
    this.aim(low, W.sub(E).normalize(), wrist.sub(E).normalize())
    hand.updateWorldMatrix(true, true)
  }

  // Turns a bone in the world by the turn from one direction to another, as
  // much of it as the arm's weight.
  private aim(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
    const { a, b, c } = this.q
    a.setFromUnitVectors(from, to)
    bone.getWorldQuaternion(b)
    b.premultiply(a)
    bone.parent!.getWorldQuaternion(c).invert()
    this.setLocal(bone, c.multiply(b))
  }

  private setLocal(bone: THREE.Object3D, q: THREE.Quaternion, w = this.w) {
    bone.quaternion.copy(this.saved.get(bone) ?? bone.quaternion).slerp(q, w)
    bone.updateWorldMatrix(false, true)
  }

  // Fingers forward and a little down, the palm toward the mug.
  private turnHand(hand: THREE.Object3D, fwd: THREE.Vector3, right: THREE.Vector3) {
    if (!this.root) return
    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion())
    const f0 = this.restFinger.clone().applyQuaternion(rootQ)
    const p0 = new THREE.Vector3(0, -1, 0).applyQuaternion(rootQ)
    const f1 = fwd.clone().add(new THREE.Vector3(0, -0.15, 0)).normalize()
    const p1 = right.clone()
    const { a, b } = this.m
    a.makeBasis(f0, p0, f0.clone().cross(p0))
    b.makeBasis(f1, p1, f1.clone().cross(p1))
    const want = new THREE.Quaternion().setFromRotationMatrix(b.multiply(a.transpose())).multiply(rootQ)
    const parent = hand.parent!.getWorldQuaternion(new THREE.Quaternion()).invert()
    this.setLocal(hand, parent.multiply(want))
  }

  // Open while she reaches for it, closing as her hand gets there.
  private curl() {
    const t = this.pt / REACH
    const shut = this.phase === 'reach' ? smooth((t - 0.6) / 0.4) : this.phase === 'back' ? 1 - smooth(t / 0.4) : 1
    for (const f of FINGERS) {
      ;(['Proximal', 'Intermediate', 'Distal'] as const).forEach((j, i) => {
        const b = this.bones[`left${f}${j}` as VRMHumanBoneName]
        if (b) this.setLocal(b, new THREE.Quaternion().setFromAxisAngle(this.curlAxis, CURL[i]), this.w * shut)
      })
    }
  }
}
