import * as THREE from 'three'
import type { VRM } from '@pixiv/three-vrm'
import { hipsScaleOf, loadMixamoAnimation } from '../avatar/mixamo'

// Her Mixamo clips, loaded when wanted and kept. The clips are retargeted by
// avatar/mixamo.ts, which keeps the hips' position track scaled to her
// height. What is done here with that track is the heart of seating her:
//
//  * Horizontal hips travel is never left in a clip. In a loop (walk, idle,
//    talk, sit, lie) it is dropped: hips x/z become 0, so the pelvis sits over
//    her root. In a transition (sit-down, stand-up, lie-down) the travel is
//    root motion: the clip's hips displacement is taken out of the track and
//    turned into `progress`, a 0..1 curve of how far along its travel the
//    hips are at each moment. The body then moves her root from where she
//    stands to where she lands by that fraction, so the feet do not slide
//    and she lands exactly on the seat or the mattress, wherever she began.
//  * The hips' height is kept (it is what lowers and raises the body), scaled
//    to her hip height by hipsPositionScale, as in three-vrm's example. Standing
//    and chair clips keep the height they were made with. Clips of lying on
//    a bed were recorded on tables of different heights (hips at 113 cm in
//    lie-idle, 80 cm at the end of lie-down, 14 cm in lie-read), so each is
//    shifted until its lying pose has the hips LIE_CM above the surface she
//    lies on; then they all agree and she lies on the mattress at the height
//    the body gives its root.

export const LIE_CM = 14

export interface ClipSpec {
  file: string
  loop: boolean
  // 'abs' keeps the hips' height as recorded; otherwise it is shifted so the
  // frame named has the hips at LIE_CM.
  y?: 'first' | 'last'
  // The hips' horizontal travel is root motion (see above).
  motion?: boolean
  // Seated: the hips and legs come from this clip, the rest from file.
  seat?: 'sit-idle'
  // Hips' height above the surface in cm, where the pose is not flat on the
  // back (measured by the room self test: the lowest part of her against
  // the bed's surface, labTest.ts); LIE_CM when not given.
  cm?: number
}

export const SPECS = {
  idle: { file: 'idle', loop: true },
  'idle-female': { file: 'idle-female', loop: true },
  'happy-idle': { file: 'happy-idle', loop: true },
  thinking: { file: 'thinking', loop: true },
  'sit-think': { file: 'thinking', loop: true, seat: 'sit-idle' },
  'look-around': { file: 'look-around', loop: false },
  gaze: { file: 'gaze', loop: true },
  nod: { file: 'nod', loop: false },
  wave: { file: 'wave', loop: false },
  yawn: { file: 'yawn', loop: false },
  stretch: { file: 'stretch', loop: false },
  'neck-stretch': { file: 'neck-stretch', loop: false },
  'talk-1': { file: 'talk-1', loop: true },
  'talk-2': { file: 'talk-2', loop: true },
  'talk-3': { file: 'talk-3', loop: true },
  walk: { file: 'walk', loop: true },
  'sit-down': { file: 'sit-down', loop: false, motion: true },
  'stand-up': { file: 'stand-up', loop: false, motion: true },
  'sit-idle': { file: 'sit-idle', loop: true },
  'sit-to-type': { file: 'sit-to-type', loop: false },
  typing: { file: 'typing', loop: true },
  'type-to-sit': { file: 'type-to-sit', loop: false },
  'sit-talk': { file: 'sit-talk', loop: true },
  'lie-down': { file: 'lie-down', loop: false, motion: true, y: 'last' },
  'lie-idle': { file: 'lie-idle', loop: true, y: 'first', cm: 6 },
  'lie-nod': { file: 'lie-nod', loop: false, y: 'first' },
  'lie-talk': { file: 'lie-talk', loop: true, y: 'first', cm: 15.5 },
  'lie-read': { file: 'lie-read', loop: true, y: 'first', cm: 6.5 },
  sleep: { file: 'sleep', loop: true, y: 'first' },
} satisfies Record<string, ClipSpec>

export type ClipName = keyof typeof SPECS

export interface Loaded {
  clip: THREE.AnimationClip
  spec: ClipSpec
  // How far through its hips travel the clip is at time t, 0..1.
  progress: (t: number) => number
  // Metres her hips travel in the clip, along the way she faces.
  travel: number
  // Metres per Mixamo centimetre of hips height.
  scale: number
  // The hips' height in metres at the first and the last frame, as played.
  y0: number
  y1: number
}

function build(clip: THREE.AnimationClip, spec: ClipSpec): Loaded {
  const scale = (hipsScaleOf.get(clip) ?? 0.00827)
  const tr = clip.tracks.find((t) => t.name.endsWith('.position')) as THREE.VectorKeyframeTrack | undefined
  let progress = (t: number) => Math.min(1, Math.max(0, t / Math.max(clip.duration, 1e-3)))
  let travel = 0
  if (tr) {
    const v = tr.values
    const n = tr.times.length
    const dx = v[(n - 1) * 3] - v[0]
    const dz = v[(n - 1) * 3 + 2] - v[2]
    const len = Math.hypot(dx, dz)
    if (spec.motion && len > 0.05) {
      travel = len
      const p = new Float32Array(n)
      let top = 0
      for (let i = 0; i < n; i++) {
        const k = ((v[i * 3] - v[0]) * dx + (v[i * 3 + 2] - v[2]) * dz) / (len * len)
        top = Math.max(top, Math.min(1, Math.max(0, k)))
        p[i] = top
      }
      const times = tr.times
      progress = (t: number) => {
        if (t <= times[0]) return 0
        if (t >= times[n - 1]) return 1
        let lo = 0, hi = n - 1
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1
          if (times[mid] <= t) lo = mid
          else hi = mid
        }
        const f = (t - times[lo]) / (times[hi] - times[lo])
        return p[lo] + (p[hi] - p[lo]) * f
      }
    }
    // Height: kept, or shifted so the lying frame has the hips at LIE_CM.
    const ref = spec.y === 'last' ? (n - 1) * 3 + 1 : 1
    const shift = spec.y ? (spec.cm ?? LIE_CM) * scale - v[ref] : 0
    for (let i = 0; i < n; i++) {
      v[i * 3] = 0
      v[i * 3 + 1] += shift
      v[i * 3 + 2] = 0
    }
  }
  const t2 = clip.tracks.find((t) => t.name.endsWith('.position'))
  const vv = t2?.values
  const y0 = vv ? vv[1] : 0
  const y1 = vv ? vv[vv.length - 2] : 0
  return { clip, spec, progress, travel, scale, y0, y1 }
}

// Clips are asked for by name; the ones for what she is doing now are asked
// for first with `want`, the rest in the background with `warm`. Every load
// is logged when it fails and never throws: a clip that is missing is simply
// not played.
export class ClipBank {
  private done = new Map<ClipName, Loaded>()
  private pending = new Map<ClipName, Promise<Loaded | null>>()
  onFail: (name: ClipName, why: string) => void = (name, why) => console.warn(`Her room: clip ${name} failed to load: ${why}`)

  constructor(private vrm: VRM, private base = './animations/') {}

  get(name: ClipName): Loaded | null {
    return this.done.get(name) ?? null
  }

  has(name: ClipName) {
    return this.done.has(name)
  }

  want(name: ClipName): Promise<Loaded | null> {
    const have = this.done.get(name)
    if (have) return Promise.resolve(have)
    let p = this.pending.get(name)
    if (!p) {
      const spec: ClipSpec = SPECS[name]
      p = loadMixamoAnimation(`${this.base}${spec.file}.fbx`, this.vrm)
        .then(async (clip) => {
          if (clip.tracks.length === 0) throw new Error('no tracks fit her model')
          if (spec.seat) clip = await this.seated(clip, spec.seat)
          const l = build(clip, spec)
          this.done.set(name, l)
          return l
        })
        .catch((e: Error) => {
          this.onFail(name, e.message)
          return null
        })
      this.pending.set(name, p)
    }
    return p
  }

  // seated keeps a standing clip's upper body and sits it down: the hips
  // and legs are the seat clip's, so she stays in the chair while her
  // arms and head do what the clip does.
  private async seated(clip: THREE.AnimationClip, seat: ClipName): Promise<THREE.AnimationClip> {
    const base = await this.want(seat)
    if (!base) throw new Error(`it needs ${seat}, which did not load`)
    const lower = new Set<string>()
    for (const bone of ['hips', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'] as const) {
      const node = this.vrm.humanoid?.getNormalizedBoneNode(bone)
      if (node) lower.add(node.name)
    }
    const of = (t: THREE.KeyframeTrack) => t.name.split('.')[0]
    const tracks = [
      ...clip.tracks.filter((t) => !lower.has(of(t))),
      ...base.clip.tracks.filter((t) => lower.has(of(t))).map((t) => t.clone()),
    ]
    const out = new THREE.AnimationClip(clip.name, clip.duration, tracks)
    // build() reads the hips' scale from the clip it was loaded as.
    const s = hipsScaleOf.get(base.clip)
    if (s !== undefined) hipsScaleOf.set(out, s)
    return out
  }

  // Loaded one after another so the background does not starve the frame.
  async warm(names: ClipName[]) {
    for (const n of names) await this.want(n)
  }
}
