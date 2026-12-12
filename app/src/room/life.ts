import * as THREE from 'three'
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'
import { ease, rand, spring, type Spring } from '../avatar/stage'

type V3 = { x: number; y: number; z: number }

// The light layer of life on top of her idle clip, borrowed from the stage
// of her portrait (avatar/stage.ts): breathing, blinks, a head that drifts,
// and small nods while she listens to Thomas. The clip sets the pose; each
// frame this adds a little on top and puts the clip's own value back first,
// so nothing piles up.
export class Life {
  private saved = new Map<THREE.Object3D, THREE.Quaternion>()
  private t = 0
  private blink = 0
  private nextBlink = 2
  private again = false
  private nodAt = -1
  private nextNod = 2
  private headYaw: Spring = { x: 0, v: 0 }
  private headPitch: Spring = { x: 0, v: 0 }
  private calm: number
  private drift = 1
  private shut = 0
  private phase = 0

  constructor(private vrm: VRM, reduced: boolean) {
    // Reduced motion keeps the blinks and the breath but little else.
    this.calm = reduced ? 0.25 : 1
  }

  private bone(name: VRMHumanBoneName) {
    return this.vrm.humanoid?.getNormalizedBoneNode(name) ?? null
  }

  // A small rotation on a bone, on top of what the clip gave it.
  private turn(name: VRMHumanBoneName, x: number, y: number, z: number) {
    const b = this.bone(name)
    if (!b) return
    if (!this.saved.has(b)) this.saved.set(b, new THREE.Quaternion())
    this.saved.get(b)!.copy(b.quaternion)
    // A VRM 0 model's normalized bones tip the other way about x and z.
    const flip = this.vrm.meta?.metaVersion === '0' ? -1 : 1
    b.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(x * flip, y, z * flip)))
  }

  // Before the clip moves on: the bones as the clip left them.
  restore() {
    this.saved.forEach((q, b) => b.quaternion.copy(q))
  }

  // After the clip. yaw is how far her head must turn from where her body
  // faces to look at the TV, 0 when she is not looking there.
  // `mood` shapes the layer to what the clip is already doing: drift is how
  // much of the head's slow wander is kept (less while a clip moves the head
  // itself, or while she lies), breath the speed of breathing (slower asleep)
  // and closed how shut her eyes are held.
  apply(dt: number, yaw: number, attending: boolean, mood: { drift: number; breath: number; closed: number } = { drift: 1, breath: 1, closed: 0 }, extra?: { head: V3; neck: V3 }) {
    this.t += dt
    const t = this.t
    this.drift = ease(this.drift, mood.drift, 3, dt)
    this.shut = ease(this.shut, mood.closed, 2.5, dt)
    this.phase += dt * 1.5 * mood.breath
    const k = this.calm * this.drift
    const breath = Math.sin(this.phase)
    this.turn('chest', breath * 0.014, 0, 0)
    this.turn('upperChest', breath * 0.01, 0, 0)

    // Nods now and then while she is listening to him.
    this.nextNod -= dt
    if (attending && this.drift > 0.6 && this.nextNod <= 0) {
      this.nodAt = t
      this.nextNod = rand(2.5, 6)
    }
    const into = (t - this.nodAt) / 0.7
    const nod = into >= 0 && into <= 1 ? Math.sin(into * Math.PI) * 0.09 * k : 0

    // The head turns to the TV a beat ahead of the body, which follows.
    const hy = spring(this.headYaw, yaw, 7, dt)
    const hp = spring(this.headPitch, attending ? 0.02 : 0, 5, dt)
    // A slow drift, never quite still.
    const driftY = (Math.sin(t * 0.37) * 0.04 + Math.sin(t * 0.91) * 0.015) * k
    const driftX = (Math.sin(t * 0.29 + 1) * 0.02) * k
    const driftZ = Math.sin(t * 0.45) * 0.025 * k
    const nk = extra?.neck
    const hd = extra?.head
    this.turn('neck', driftX * 0.4 + nod * 0.4 + hp + (nk?.x ?? 0), hy * 0.35 + driftY * 0.4 + (nk?.y ?? 0), driftZ * 0.4 + (nk?.z ?? 0))
    this.turn('head', driftX + nod * 0.6 + hp + (hd?.x ?? 0), hy * 0.65 + driftY + (hd?.y ?? 0), driftZ + (hd?.z ?? 0))

    const em = this.vrm.expressionManager
    if (em) {
      this.nextBlink -= dt
      if (this.nextBlink <= 0) {
        this.blink = 1
        // Sometimes twice, as people do.
        this.again = !this.again && Math.random() < 0.18
        this.nextBlink = this.again ? 0.22 : rand(2.4, 6)
      }
      this.blink = Math.max(0, this.blink - dt * 8)
      em.setValue('blink', Math.max(this.blink, this.shut))
    }
  }
}

// Eyes that make small jumps while resting on something, as living eyes do.
export class Saccades {
  x = 0
  y = 0
  private toX = 0
  private toY = 0
  private next = 0.4
  update(dt: number, working: boolean, calm: number) {
    this.next -= dt
    if (this.next <= 0) {
      this.toX = working ? rand(-0.06, 0.06) * calm : 0
      this.toY = working ? rand(-0.03, 0.03) * calm : 0
      this.next = rand(0.25, 0.9)
    }
    this.x = ease(this.x, this.toX, 18, dt)
    this.y = ease(this.y, this.toY, 18, dt)
  }
}
