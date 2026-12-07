import * as THREE from 'three'
import type { VRM } from '@pixiv/three-vrm'
import type { ClipBank, ClipName, Loaded } from './clips'
import type { Navigator, Pt } from './paths'

// Her body in the room: the mixer, the clip changes and where her root is.
// It does what it is told, a step at a time (behaviour.ts decides what).
//
//  * loop   a clip played on the spot, for a while or until told otherwise
//  * once   a clip played through, in place
//  * walk   along a planned path: walking speed eased in and out, the clip's
//           speed scaled to the ground speed so the feet do not slide, a
//           stepping turn on the spot before a sharp turn
//  * trans  a clip with root motion (sit down, stand up, lie down): her root
//           goes from one pose to another by how far the clip's hips have
//           travelled (clips.ts), swivelling as it goes; can be played backwards
//  * call   something to do between two steps
//
// Every change of clip is a crossfade. Her root height is the weight-mixed
// ground height of the clips playing, so a change from a sitting clip made
// for a floor chair to a lying one made for a bed blends without a pop.

export type Posture = 'stand' | 'chair' | 'bedsit' | 'lie'
export interface Root { x: number; z: number; yaw: number }

export type Step =
  | { k: 'loop'; clip: ClipName; secs?: number; speed?: number; ry?: number; yaw?: number; fade?: number }
  | { k: 'once'; clip: ClipName; secs?: number; speed?: number; ry?: number; yaw?: number; fade?: number }
  | { k: 'walk'; to: Pt; yaw?: number; ry?: number }
  | { k: 'trans'; clip: ClipName; from: Root; to: Root; reverse?: boolean; swivel?: [number, number]; ry: [number, number]; posture: Posture; fade?: number }
  | { k: 'call'; fn: () => void }

type Act = Exclude<Step, { k: 'call' }>

export const FADE = 0.45
const WALK_SPEED = 0.9
const ACCEL = 1.6
// Mixamo's walk, in centimetres a second of ground the feet cover.
const WALK_NATIVE_CM = 95

export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

interface Live {
  action: THREE.AnimationAction
  loaded: Loaded
  // Her root height while this clip plays, from how far along it is.
  ry: (time: number) => number
}

export class Body {
  readonly mixer: THREE.AnimationMixer
  x = 0
  z = 0
  y = 0
  yaw = 0
  posture: Posture = 'stand'
  clip: ClipName | '' = ''
  // The turn the body is asked to hold at her object while looking at another.
  lookYaw: number | null = null
  onChange: (clip: string, why: string) => void = () => {}
  private actions = new Map<ClipName, THREE.AnimationAction>()
  private live = new Map<THREE.AnimationAction, Live>()
  private queue: Step[] = []
  private cur: Act | null = null
  private curLive: Live | null = null
  private tail: { step: Extract<Step, { k: 'trans' }>; live: Live; until: number } | null = null
  private rest: Extract<Step, { k: 'loop' }> | null = null
  private elapsed = 0
  private waited = 0
  private yawV = 0
  private v = 0
  private path: Pt[] = []
  private cum: number[] = []
  private s = 0
  private pathVersion = -1
  private clock = 0
  private walkGoal: Pt | null = null

  constructor(private vrm: VRM, readonly bank: ClipBank, private nav: Navigator, private modelYaw: number) {
    this.mixer = new THREE.AnimationMixer(vrm.scene)
  }

  get busy() {
    return this.cur !== null && this.cur.k !== 'loop' ? true : this.queue.length > 0 || (this.cur?.k === 'loop' && this.cur.secs !== undefined)
  }

  get pending() {
    return this.queue.length
  }

  // True while a transition clip is playing that must not be cut short.
  get locked() {
    return this.cur?.k === 'trans'
  }

  get pos(): Pt {
    return { x: this.x, z: this.z }
  }

  get speed() {
    return this.v
  }

  place(x: number, z: number, yaw: number, posture: Posture = 'stand') {
    this.x = x
    this.z = z
    this.yaw = yaw
    this.posture = posture
    this.apply()
  }

  // Keeps her root on a seat or a mattress that has moved.
  snapRoot(p: Pt) {
    if (this.locked || this.tail || this.cur?.k === 'walk') return
    this.x = p.x
    this.z = p.z
  }

  // Replaces the plan. A transition clip in progress is finished first.
  run(steps: Step[]) {
    if (steps.length === 0) return
    this.queue = steps.slice()
    if (this.cur && !this.locked) this.advance('replaced')
  }

  // Adds to the end of the plan.
  append(steps: Step[]) {
    this.queue.push(...steps)
  }

  // ---- steps ----

  private advance(why: string) {
    const prev = this.cur
    if (prev?.k === 'trans' && this.curLive) {
      this.posture = prev.posture
      this.tail = { step: prev, live: this.curLive, until: this.clock + (prev.fade ?? FADE) + 0.05 }
    }
    this.cur = null
    this.curLive = null
    this.elapsed = 0
    this.waited = 0
    this.startNext(why)
  }

  private startNext(why: string) {
    let next: Act | undefined
    // A call is done on the spot and the plan moves on.
    for (;;) {
      const s = this.queue.shift()
      if (!s) break
      if (s.k === 'call') s.fn()
      else {
        next = s
        break
      }
    }
    if (!next) {
      // Nothing more: back to the last loop she was in.
      if (this.rest) next = { ...this.rest, secs: undefined }
      else return
    }
    this.cur = next
    this.begin(next, why)
  }

  private begin(step: Act, why: string) {
    this.elapsed = 0
    this.waited = 0
    if (step.k === 'loop') this.rest = { ...step, secs: undefined }
    if (step.k === 'walk') {
      this.walkGoal = step.to
      this.pathVersion = -1
      this.replan()
      const keep = step.ry ?? this.groundY()
      this.curLive = this.fadeTo('walk', { loop: true, fade: FADE, why, ry: () => keep, speed: 1 })
      return
    }
    this.v = 0
    if (step.k === 'trans') {
      const ld = this.bank.get(step.clip)
      if (!ld) return
      const r = (time: number) => {
        const p = ld.progress(time)
        return step.ry[0] + (step.ry[1] - step.ry[0]) * p
      }
      this.curLive = this.fadeTo(step.clip, { loop: false, fade: step.fade ?? FADE, why, ry: r, reverse: step.reverse === true, speed: 1 })
      return
    }
    const ry = step.ry ?? this.groundY()
    this.curLive = this.fadeTo(step.clip, { loop: step.k === 'loop', fade: step.fade ?? FADE, why, ry: () => ry, speed: step.speed ?? 1 })
  }

  private groundY() {
    return this.y
  }

  private ready(step: Act): boolean {
    const name = step.k === 'walk' ? 'walk' : step.clip
    if (this.bank.has(name)) return true
    void this.bank.want(name)
    return false
  }

  // Plays a clip with a crossfade from whatever is playing.
  private fadeTo(name: ClipName, o: { loop: boolean; fade: number; why: string; ry: (t: number) => number; reverse?: boolean; speed: number }): Live | null {
    const ld = this.bank.get(name)
    if (!ld) return null
    let action = this.actions.get(name)
    if (!action) {
      action = this.mixer.clipAction(ld.clip)
      this.actions.set(name, action)
    }
    const fresh = !(action.isRunning() && action.getEffectiveWeight() > 0.02 && o.loop)
    // Already playing at full strength: nothing to fade, only new settings.
    const same = !fresh && action.getEffectiveWeight() > 0.98
    for (const [other] of this.live) {
      if (other !== action) other.fadeOut(o.fade)
    }
    if (fresh) action.reset()
    action.setLoop(o.loop ? THREE.LoopRepeat : THREE.LoopOnce, o.loop ? Infinity : 1)
    action.clampWhenFinished = !o.loop
    action.timeScale = (o.reverse ? -1 : 1) * o.speed
    if (o.reverse && fresh) action.time = ld.clip.duration
    // A fade-out still scheduled from a moment ago would empty her pose:
    // cancel it, or she drops to the bare T-pose.
    if (same) action.stopFading().setEffectiveWeight(1).play()
    else action.fadeIn(o.fade).play()
    const live: Live = { action, loaded: ld, ry: o.ry }
    this.live.set(action, live)
    if (this.clip !== name) {
      this.clip = name
      this.onChange(name, o.why)
    }
    return live
  }

  // ---- the frame ----

  update(dt: number) {
    this.clock += dt
    if (!this.cur) {
      this.startNext('idle')
    } else if (!this.ready(this.cur) ) {
      // The clip is still loading: stay as she is, but never for long.
      this.waited += dt
      if (this.waited > 8) {
        console.warn(`Her room: gave up waiting for a clip, skipping the step`)
        this.advance('skipped')
      }
    } else if (!this.curLive) {
      // The step began before its clip was loaded.
      this.begin(this.cur, 'late')
    }

    const step = this.cur
    if (step && this.curLive) this.stepFrame(step, dt)
    this.mixer.update(dt)
    // A safety net: if every clip has faded out, hold the current one at
    // full strength rather than show the T-pose.
    if (this.curLive) {
      let sum = 0
      for (const [a] of this.live) if (a.isRunning() || a.clampWhenFinished) sum += a.getEffectiveWeight()
      if (sum < 0.3) this.curLive.action.stopFading().setEffectiveWeight(1).play()
    }
    this.settleRoot(step)
    this.apply()
  }

  private stepFrame(step: Act, dt: number) {
    const live = this.curLive
    if (step.k === 'loop' || step.k === 'once') {
      this.elapsed += dt
      this.turnTo(this.standingYaw(step.yaw), dt, 2.4)
      if (step.k === 'loop') {
        // A loop with no end gives way as soon as something is waiting.
        if ((step.secs !== undefined && this.elapsed >= step.secs) || (step.secs === undefined && this.queue.length > 0)) this.advance('loop ended')
      } else if (live) {
        const dur = live.loaded.clip.duration
        const fade = step.fade ?? FADE
        if ((step.secs !== undefined && this.elapsed >= step.secs) || live.action.time >= dur - fade) this.advance('once ended')
      }
    } else if (step.k === 'trans' && live) {
      const dur = live.loaded.clip.duration
      const fade = step.fade ?? FADE
      const t = live.action.time
      this.rootFrom(step, live.loaded.progress(t))
      if (step.reverse ? t <= fade : t >= dur - fade) this.advance('transition ended')
    } else if (step.k === 'walk') {
      this.walkFrame(step, dt)
    }
    // The tail of a transition keeps carrying her root to where it lands.
    if (this.tail && step?.k !== 'trans' && step?.k !== 'walk') {
      const tl = this.tail
      if (this.clock > tl.until) this.tail = null
      else this.rootFrom(tl.step, tl.live.loaded.progress(tl.live.action.time))
    } else if (this.tail && this.clock > this.tail.until) this.tail = null
  }

  // Where she faces standing: told, or at the thing she was asked to look at.
  private standingYaw(told?: number) {
    if (this.posture === 'stand' && this.lookYaw !== null) return this.lookYaw
    return told ?? this.yaw
  }

  private turnTo(want: number, dt: number, f: number) {
    const diff = wrap(want - this.yaw)
    this.yawV += (f * f * diff - 2 * f * this.yawV) * dt
    this.yaw = wrap(this.yaw + this.yawV * dt)
  }

  // Her root along a transition: from one pose to another by `p`, swivelling.
  private rootFrom(step: Extract<Step, { k: 'trans' }>, p: number) {
    const k = clamp(p, 0, 1)
    this.x = step.from.x + (step.to.x - step.from.x) * k
    this.z = step.from.z + (step.to.z - step.from.z) * k
    const [a, b] = step.swivel ?? [0, 0]
    const u = b > a ? clamp((k - a) / (b - a), 0, 1) : k >= 1 ? 1 : 0
    const e = u * u * (3 - 2 * u)
    this.yaw = wrap(step.from.yaw + wrap(step.to.yaw - step.from.yaw) * e)
    this.yawV = 0
  }

  // The height of her root: the clips' ground heights, by their weights.
  private settleRoot(step: Act | null) {
    let sum = 0
    let wsum = 0
    for (const [action, l] of this.live) {
      const w = action.getEffectiveWeight()
      if (!action.isRunning() && w < 0.01 || !action.enabled) {
        this.live.delete(action)
        continue
      }
      if (w <= 0) continue
      sum += w * l.ry(action.time)
      wsum += w
    }
    if (wsum > 0) this.y = sum / wsum
    else if (step && step.k !== 'trans' && step.ry !== undefined) this.y = step.ry
  }

  private apply() {
    const s = this.vrm.scene
    s.position.set(this.x, this.y, this.z)
    s.rotation.y = this.yaw + this.modelYaw
  }

  // ---- walking ----

  private replan() {
    const goal = this.walkGoal!
    const route = this.nav.plan(this.pos, goal) ?? [this.pos, goal]
    this.path = route
    this.cum = [0]
    for (let i = 1; i < route.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z))
    this.s = 0
    this.pathVersion = this.nav.version
  }

  private pointAt(s: number): Pt {
    const len = this.cum[this.cum.length - 1]
    const d = clamp(s, 0, len)
    let i = 1
    while (i < this.cum.length - 1 && this.cum[i] < d) i++
    const a = this.path[i - 1], b = this.path[i]
    const seg = this.cum[i] - this.cum[i - 1]
    const f = seg > 1e-6 ? (d - this.cum[i - 1]) / seg : 1
    return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f }
  }

  private walkFrame(step: Extract<Step, { k: 'walk' }>, dt: number) {
    if (this.pathVersion !== this.nav.version) this.replan()
    const len = this.cum[this.cum.length - 1]
    const remaining = len - this.s
    const walk = this.bank.get('walk')
    const native = walk ? WALK_NATIVE_CM * walk.scale : 0.78
    const act = this.actions.get('walk')
    const arrived = remaining < 0.03 && this.v < 0.25
    // The heading she wants: along the path ahead, and at the end the one asked.
    let want = this.yaw
    if (remaining > 0.05) {
      const ahead = this.pointAt(this.s + 0.3)
      want = Math.atan2(ahead.x - this.x, ahead.z - this.z)
    } else if (step.yaw !== undefined) want = step.yaw
    const err = wrap(want - this.yaw)

    if (arrived) {
      // Settle the last turn with small steps, then done.
      if (step.yaw !== undefined && Math.abs(wrap(step.yaw - this.yaw)) > 0.1) {
        this.stepTurn(wrap(step.yaw - this.yaw), dt, act)
        return
      }
      this.v = 0
      this.advance('arrived')
      return
    }
    if (remaining > 0.05 && Math.abs(err) > 0.6 && this.v < 0.2) {
      // A sharp turn: step round on the spot first.
      this.v = Math.max(0, this.v - ACCEL * dt)
      this.stepTurn(err, dt, act)
      return
    }
    const top = Math.min(WALK_SPEED, Math.sqrt(2 * ACCEL * Math.max(0, remaining - 0.02)) + 0.08)
    // Slower round a bend.
    const bend = 1 - 0.45 * clamp(Math.abs(err) / 1.2, 0, 1)
    const target = remaining > 0.03 ? Math.max(0.12, top * bend) : 0
    this.v += clamp(target - this.v, -ACCEL * 1.4 * dt, ACCEL * dt)
    this.s = Math.min(len, this.s + this.v * dt)
    const p = this.pointAt(this.s)
    this.x = p.x
    this.z = p.z
    this.turnTo(want, dt, 4.5)
    if (act) act.timeScale = clamp(this.v / native, 0.4, 1.6)
  }

  // Turning on the spot with the walk clip stepping slowly, at a limited rate.
  private stepTurn(err: number, dt: number, act: THREE.AnimationAction | undefined) {
    const rate = 3
    this.yaw = wrap(this.yaw + clamp(err, -rate * dt, rate * dt))
    this.yawV = 0
    if (act) act.timeScale = 0.55
  }

  dispose() {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.vrm.scene)
  }
}
