import * as THREE from 'three'
import type { RoomActivity } from '../types'
import type { RoomStage, RoomId } from './roomStage'
import { tuning } from './body'
import { SPECS, type ClipName } from './clips'

// An automated test of her motion (ROOM-12, 13, 14). It plays a long script
// of what the room is told, in simulated time at 30 frames a second (the
// stage is ticked by hand, nothing waits for the screen), and looks at her
// every frame:
//
//   weights   the clips playing add up to 1: less shows the bare T-pose
//   t-pose    both upper arms still in their rest pose, outside the clips
//             that hold them out
//   lying     hips 0.08 to 0.25 m above the surface of the bed under them,
//             and the lowest part of her not sunk into it
//   seated    hips 0.05 to 0.2 m above the chair's seat
//   jumps     her root never moves more than 8 cm, or turns more than 0.35
//             rad, in a frame
//   feet      the walk clip's speed follows the ground speed; the planted
//             foot is not dragged
//   camera    never moves more than 0.3 m in a frame, except on a cut
//   floor     standing or walking, her toes within 5 cm of the floor
//   walls     a grid of rays at the back and left walls: every one outside the
//             window's opening hits a wall (or something in front of it)
//   view      no opaque wall between the camera and her head
//   lights    a few seconds after she is told to sleep every lamp, the fairy
//             lights and screen glow are off; a few seconds after, back on
//   bodies    few actions alive; none left running that she has let go
//
// Run it from the lab (the Self test button, or __lab.selfTest()), or
// headless with `npm run room-test` (scripts/roomTest.cjs).

export interface Drive {
  set: (p: Partial<{ activity: RoomActivity; attending: boolean; typing: boolean; replying: boolean; speaking: boolean; building: boolean; looking: RoomId | null }>) => void
  move: (id: string, place: string) => void
  at: (id: RoomId) => void
}

export interface Options {
  seed?: number
  // Scales the length of every scene (1 is about seven minutes).
  scale?: number
  render?: boolean
  onProgress?: (msg: string) => void
  // Stops early, at this many simulated seconds (to look into a failure).
  until?: number
}

interface Bucket { count: number; samples: string[] }
export interface Report {
  pass: boolean
  seed: number
  frames: number
  simSeconds: number
  issues: Record<string, Bucket>
  stats: Record<string, number | string>
  clips: Record<string, number>
  // The lowest of her against the bed's surface in each lying clip, in cm.
  lowest: Record<string, { n: number; mean: number; min: number; max: number }>
}

const OBJECTS: RoomId[] = ['computer', 'tv', 'bookshelf', 'radio', 'window', 'mirror', 'bed', 'door', 'wardrobe']
const STEP_MS = 1000 / 30 + 0.05
// Clips in which her arms may be out to the sides.
const ARMS_OUT = new Set<string>(['stretch', 'wave', 'neck-stretch', 'yawn', 'look-around'])
const LIE_CLIPS = new Set<string>(['lie-idle', 'lie-nod', 'lie-talk', 'lie-read', 'sleep'])
const SIT_CLIPS = new Set<string>(['sit-idle', 'typing', 'sit-talk'])

// A small seeded random, so a run can be repeated.
function mulberry(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export async function runSelfTest(stage: RoomStage, drive: Drive, opts: Options = {}): Promise<Report> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const S = stage as any
  const seed = opts.seed ?? 1
  const scale = opts.scale ?? 1
  const rnd = mulberry(seed)
  const range = (a: number, b: number) => a + rnd() * (b - a)
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length) % xs.length]
  const say = opts.onProgress ?? (() => {})

  // Wait for her and every clip.
  const t0 = performance.now()
  while (!S.body || !S.vrm) {
    if (performance.now() - t0 > 60000) throw new Error('her model did not load')
    await new Promise((r) => setTimeout(r, 100))
  }
  await S.body.bank.warm(Object.keys(SPECS) as ClipName[])

  // Take over the clock, the random numbers and the screen.
  const realRaf = window.requestAnimationFrame
  const realCancel = window.cancelAnimationFrame
  const realTimeout = window.setTimeout
  const realClear = window.clearTimeout
  const realRandom = Math.random
  const realHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
  const realRender = S.renderer.render
  const realLabels = S.labels.render
  let now = performance.now() + 1000
  const timers: { id: number; at: number; fn: () => void }[] = []
  let timerId = 1
  let simT = 0
  cancelAnimationFrame(S.raf)
  window.requestAnimationFrame = (() => 0) as typeof window.requestAnimationFrame
  window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame
  window.setTimeout = ((fn: () => void, ms = 0) => {
    const id = timerId++
    timers.push({ id, at: simT + ms / 1000, fn })
    return id
  }) as unknown as typeof window.setTimeout
  window.clearTimeout = ((id: number) => {
    const i = timers.findIndex((x) => x.id === id)
    if (i >= 0) timers.splice(i, 1)
  }) as typeof window.clearTimeout
  Math.random = rnd
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  if (!opts.render) {
    S.renderer.render = () => {}
    S.labels.render = () => {}
  }

  const issues: Record<string, Bucket> = {}
  // Every clip is scaled to her by the same hip height (read at rest, whatever she was doing when the clip came in).
  const flag = (kind: string, msg: string) => {
    const b = (issues[kind] ??= { count: 0, samples: [] })
    b.count++
    if (b.samples.length < 8) b.samples.push(`${simT.toFixed(2)}s ${msg}`)
  }
  const clipFrames: Record<string, number> = {}
  const lowest: Record<string, { n: number; sum: number; min: number; max: number }> = {}
  const stats: Record<string, number | string> = {
    minWeightSum: 9, maxWeightSum: 0, maxLive: 0, maxRootStep: 0, maxYawStep: 0, maxCamStep: 0, maxCamTurn: 0, cuts: 0,
    minLieAbove: 9, maxLieAbove: -9, minSitAbove: 9, maxSitAbove: -9, minLowestVsSurface: 9, maxLowestVsSurface: -9,
    skyMargin: 0, minToeY: 9, maxToeY: -9, walkFrames: 0, plantedFootMean: 0, maxSpeedErr: 0, shotChanges: 0, minShotDwell: 99, lightsOffMax: 0, lightsOnMin: 9,
  }

  const body = S.body
  {
    const scales = (Object.keys(SPECS) as ClipName[]).map((n) => [n, body.bank.get(n)?.scale as number] as const)
    const ref = scales[0][1]
    for (const [n, sc] of scales) if (Math.abs(sc - ref) > ref * 0.01) flag('clip scaled wrong', `${n} scale ${sc} against ${ref}`)
  }
  const vrm = S.vrm
  const beh = S.behaviour
  const bed = S.built.groups.bed as THREE.Object3D
  const chair = S.built.chair as THREE.Object3D
  const cam = S.camera as THREE.PerspectiveCamera
  const hum = vrm.humanoid
  const node = (n: string) => hum.getNormalizedBoneNode(n) as THREE.Object3D
  const hips = node('hips')
  const head = node('head')
  const lUp = node('leftUpperArm'), rUp = node('rightUpperArm'), lLow = node('leftLowerArm'), rLow = node('rightLowerArm')
  const lFoot = node('leftFoot'), rFoot = node('rightFoot')
  const skinned: THREE.SkinnedMesh[] = []
  vrm.scene.traverse((o: THREE.Object3D) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh) })
  const ray = new THREE.Raycaster()
  const wallRay = new THREE.Raycaster()
  const dirV = new THREE.Vector3()
  const down = new THREE.Vector3(0, -1, 0)
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3()
  const q1 = new THREE.Quaternion()

  // Everything on the bed she can lie on: not the pillows, nightstand or headboard.
  const bedMeshes: THREE.Object3D[] = []
  bed.traverse((o) => {
    const m = o as THREE.Mesh
    if (m.isMesh && Math.abs(m.rotation.x) < 0.01 && !(m.parent && m.parent !== bed)) bedMeshes.push(m)
  })
  const surfaceAt = (x: number, z: number): number | null => {
    ray.set(v3.set(x, 3, z), down)
    ray.far = 10
    const h = ray.intersectObjects(bedMeshes, false)
    return h.length ? h[0].point.y : null
  }

  // The sky behind the window must cover the opening from wherever the camera is.
  const skyMesh = S.built.groups.window.getObjectByName('sky') as THREE.Mesh
  skyMesh.updateWorldMatrix(true, false)
  const skyBox = new THREE.Box3().setFromObject(skyMesh)
  const skyZ = skyMesh.getWorldPosition(new THREE.Vector3()).z
  const opening: number[][] = []
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) opening.push([3.15 + (1.4 * i) / 4, 0.95 + (1.1 * j) / 4])
  let skyWorst = 0
  const checkSky = () => {
    const c = cam.position
    if (c.z <= 0.05) return
    cam.updateMatrixWorld()
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert()
    for (const [ox, oy] of opening) {
      // Only what the camera can see of the opening counts.
      const inCam = v3.set(ox, oy, 0).applyMatrix4(cam.matrixWorldInverse)
      if (inCam.z > -0.05) continue
      const ndc = v3.set(ox, oy, 0).project(cam)
      if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) continue
      // The ray from the camera through this point of the opening, to the sky.
      const k = (c.z - skyZ) / c.z
      const x = c.x + (ox - c.x) * k
      const y = c.y + (oy - c.y) * k
      const out = Math.max(skyBox.min.x - x, x - skyBox.max.x, skyBox.min.y - y, y - skyBox.max.y)
      skyWorst = Math.max(skyWorst, out)
      if (out > -0.2) flag('sky edge visible', `camera ${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)} shot ${S.smart.shot} facing ${cam.getWorldDirection(v2).toArray().map((n) => n.toFixed(2))} sees the sky end ${out.toFixed(2)} m from the opening`)
    }
  }

  // The walls have no holes: rays from inside the room, none of which may
  // get through but those through the window's opening.
  {
    const rc = new THREE.Raycaster()
    const dir = new THREE.Vector3()
    const gap = (from: THREE.Vector3, d: [number, number, number], depthOf: (p: THREE.Vector3) => number, what: string) => {
      rc.set(from, dir.set(...d))
      const hit = rc.intersectObjects(S.scene.children, true).find((h) => {
        const o = h.object as THREE.Mesh
        return o.isMesh && o.name !== 'sky' && !(o as THREE.Object3D & { isSkinnedMesh?: boolean }).isSkinnedMesh && o.visible && (o.material as THREE.Material).colorWrite !== false
      })
      if (!hit || depthOf(hit.point) < -0.02) flag('wall gap', `${what} at ${from.x.toFixed(2)},${from.y.toFixed(2)},${from.z.toFixed(2)} passes through`)
    }
    S.scene.updateMatrixWorld(true)
    for (let x = 0.05; x < 5.9; x += 0.1) {
      for (let y = 0.05; y < 2.5; y += 0.1) {
        if (x > 3.15 && x < 4.55 && y > 0.95 && y < 2.05) continue
        gap(new THREE.Vector3(x, y, 1.5), [0, 0, -1], (p) => p.z, 'back wall')
      }
    }
    for (let z = 0.05; z < 4.4; z += 0.1) {
      for (let y = 0.05; y < 2.5; y += 0.1) {
        gap(new THREE.Vector3(1.5, y, z), [-1, 0, 0], (p) => p.x, 'left wall')
        gap(new THREE.Vector3(3.0, y, z), [1, 0, 0], (p) => 6 - p.x + 0.02 - 0.02, 'right wall')
      }
    }
    for (let x = 0.05; x < 5.9; x += 0.1) for (let y = 0.05; y < 2.5; y += 0.1) gap(new THREE.Vector3(x, y, 3.0), [0, 0, 1], (p) => 4.6 - p.z + 0.02 - 0.02, 'front wall')
  }
  const toeL = hum.getNormalizedBoneNode('leftToes') as THREE.Object3D | null
  const toeR = hum.getNormalizedBoneNode('rightToes') as THREE.Object3D | null

  let prev: { x: number; y: number; z: number; yaw: number; cam: THREE.Vector3; camQ: THREE.Quaternion; hx: number; hz: number } | null = null
  const slid = { bed: 0, computer: 0, bedYaw: 0, computerYaw: 0 }
  const groupPrev: Record<string, { x: number; z: number; yaw: number } | undefined> = {}
  let lastSlide = -99
  let screenWatchFrames = 0
  let lightsAsleep = false
  let lightsSince = 0
  let cutUntil = -1
  let prevRoom = S.built.current
  let roomUntil = -1
  let lastShot = ''
  let shotSince = 0
  let armsOut = 0
  let armsOutRaw = 0
  let lowestEvery = 0
  let plantedSum = 0
  let plantedN = 0
  let prevFeet: [number, number, number, number] | null = null

  const frame = () => {
    simT += STEP_MS / 1000
    now += STEP_MS
    // Timers due (the smart camera's cut).
    for (let i = timers.length - 1; i >= 0; i--) {
      if (timers[i].at <= simT) {
        const [t] = timers.splice(i, 1)
        t.fn()
      }
    }
    S.tick(now)
    S.scene.updateMatrixWorld(true)
    measure()
  }

  const measure = () => {
    const clip = body.clip as string
    clipFrames[clip] = (clipFrames[clip] ?? 0) + 1
    checkSky()
    // No opaque wall between the camera and her head.
    {
      const head = S.vrm.humanoid.getNormalizedBoneNode('head') as THREE.Object3D
      head.getWorldPosition(v1)
      dirV.copy(v1).sub(cam.position)
      const len = dirV.length()
      wallRay.set(cam.position, dirV.normalize())
      wallRay.far = len
      for (const w of S.built.walls as { meshes: THREE.Mesh[] }[]) {
        for (const h of wallRay.intersectObjects(w.meshes, false)) {
          const m = h.object as THREE.Mesh
          if (m.visible && (m.material as THREE.Material).opacity > 0.5) flag('wall blocks the view', `${(m.material as THREE.Material).name || 'a wall'} at ${h.point.x.toFixed(2)},${h.point.z.toFixed(2)} (shot ${S.smart.shot})`)
        }
      }
    }
    // The room's lights follow her sleep (ROOM-21): off a few seconds after
    // she is told to sleep, back a few seconds after anything else.
    {
      const asleepNow = S.inputs.activity === 'asleep'
      if (asleepNow !== lightsAsleep) { lightsAsleep = asleepNow; lightsSince = simT }
      const L = S.built.lights
      const bright = [L.floor.intensity, L.desk.intensity, L.monitor.intensity, S.built.glow.emissiveIntensity]
      const settled = simT - lightsSince > 5
      if (asleepNow && settled) {
        stats.lightsOffMax = Math.max(stats.lightsOffMax as number, L.floor.intensity, L.desk.intensity, L.monitor.intensity, L.bed.intensity, S.built.tvLight.intensity, S.built.glow.emissiveIntensity)
        if (Math.max(...bright, L.bed.intensity) > 0.03) flag('lights on while asleep', `floor ${bright[0].toFixed(2)} desk ${bright[1].toFixed(2)} monitor ${bright[2].toFixed(2)} glow ${bright[3].toFixed(2)} bed ${L.bed.intensity.toFixed(2)}`)
      } else if (!asleepNow && settled) {
        stats.lightsOnMin = Math.min(stats.lightsOnMin as number, L.floor.intensity, L.desk.intensity)
        if (L.floor.intensity < 0.5 || L.desk.intensity < 0.7 || L.monitor.intensity < 0.7 || bright[3] < 1.5) flag('lights not restored', `floor ${bright[0].toFixed(2)} desk ${bright[1].toFixed(2)} monitor ${bright[2].toFixed(2)} glow ${bright[3].toFixed(2)}`)
      }
    }
    const where = `${beh.state} yaw ${body.yaw.toFixed(2)}`

    // Weights of everything the mixer is running.
    let sum = 0
    let alive = 0
    for (const [name, a] of body.actions as Map<string, THREE.AnimationAction>) {
      if (a.isScheduled() && a.enabled) {
        sum += a.getEffectiveWeight()
        alive++
        if (!body.live.has(a)) flag('stale action', `${name} scheduled, weight ${a.getEffectiveWeight().toFixed(2)}, not tracked`)
      }
    }
    stats.minWeightSum = Math.min(stats.minWeightSum as number, sum)
    stats.maxWeightSum = Math.max(stats.maxWeightSum as number, sum)
    stats.maxLive = Math.max(stats.maxLive as number, body.live.size)
    if (sum < 0.9) flag('T-POSE RISK', `weights add up to ${sum.toFixed(2)} (${clip}, ${where})`)
    if (body.live.size > 5) flag('live map grows', `${body.live.size} actions held`)
    if (alive > 6) flag('actions left running', `${alive} scheduled`)

    // The T-pose: both upper arms at rest (identity) or held out level.
    const angL = lUp.quaternion.angleTo(q1.identity())
    const angR = rUp.quaternion.angleTo(q1.identity())
    const rest = angL < 0.35 && angR < 0.35
    armsOutRaw = rest ? armsOutRaw + 1 : 0
    // The brief's geometry: both arms level (|y| of their direction small)
    // along the body's side (hips frame).
    hips.getWorldQuaternion(q1)
    q1.invert()
    const lat = (u: THREE.Object3D, l: THREE.Object3D) => {
      const d = v1.setFromMatrixPosition(l.matrixWorld).sub(v2.setFromMatrixPosition(u.matrixWorld)).normalize()
      return { y: Math.abs(d.y), side: Math.abs(d.applyQuaternion(q1).x) }
    }
    const a = lat(lUp, lLow)
    const b = lat(rUp, rLow)
    const level = a.y < 0.3 && b.y < 0.3 && a.side > 0.85 && b.side > 0.85
    if (rest || level) armsOut++
    else armsOut = 0
    if (armsOut > 3 && !ARMS_OUT.has(clip)) flag('T-POSE', `arms out ${armsOut} frames in ${clip} (rest ${rest}, level ${level}; ${where})`)

    // How far the bed and the desk slid this frame.
    for (const id of ['bed', 'computer'] as const) {
      const g = S.built.groups[id] as THREE.Object3D
      const was = groupPrev[id]
      slid[id] = was ? Math.hypot(g.position.x - was.x, g.position.z - was.z) : 0
      slid[id === 'bed' ? 'bedYaw' : 'computerYaw'] = was ? Math.abs(g.rotation.y - was.yaw) : 0
      if (slid[id] > 0.0005) lastSlide = simT
      groupPrev[id] = { x: g.position.x, z: g.position.z, yaw: g.rotation.y }
    }
    // Root steps. Going through a door into another room puts her and the
    // camera somewhere else while the picture is dimmed: not a jump.
    const p = body.vrm.scene.position as THREE.Vector3
    hips.getWorldPosition(v1)
    if (S.built.current !== prevRoom) {
      prevRoom = S.built.current
      roomUntil = simT + 0.6
    }
    if (prev && simT >= roomUntil) {
      const step = Math.hypot(p.x - prev.x, p.z - prev.z)
      const dy = Math.abs(p.y - prev.y)
      const dyaw = Math.abs(Math.atan2(Math.sin(body.yaw - prev.yaw), Math.cos(body.yaw - prev.yaw)))
      stats.maxRootStep = Math.max(stats.maxRootStep as number, step, dy)
      stats.maxYawStep = Math.max(stats.maxYawStep as number, dyaw)
      // Carried along by a bed or desk that is sliding to a new place is not a jump.
      const carried = Math.max(slid.bed, slid.computer)
      if ((step > 0.08 + 1.6 * carried || dy > 0.08)) flag('root jump', `${step.toFixed(3)} m across, ${dy.toFixed(3)} m up from ${prev.x.toFixed(2)},${prev.z.toFixed(2)} to ${p.x.toFixed(2)},${p.z.toFixed(2)} (${clip}, step ${body.cur?.k}, tail ${!!body.tail}, ${where})`)
      if (dyaw > 0.35 + 3 * Math.max(slid.bedYaw, slid.computerYaw)) flag('yaw jump', `${dyaw.toFixed(2)} rad (${clip}, ${where})`)
      // The camera.
      const cs = cam.position.distanceTo(prev.cam)
      const ct = cam.quaternion.angleTo(prev.camQ)
      if (simT < cutUntil) { stats.cuts = (stats.cuts as number) + 0 }
      else {
        stats.maxCamStep = Math.max(stats.maxCamStep as number, cs)
        stats.maxCamTurn = Math.max(stats.maxCamTurn as number, ct)
        if (cs > 0.3) flag('camera jump', `${cs.toFixed(2)} m (shot ${S.smart.shot}, ${where})`)
        if (ct > 0.3) flag('camera spin', `${ct.toFixed(2)} rad (shot ${S.smart.shot}, ${where}) cam ${cam.position.x.toFixed(2)},${cam.position.y.toFixed(2)},${cam.position.z.toFixed(2)} was ${prev.cam.x.toFixed(2)},${prev.cam.y.toFixed(2)},${prev.cam.z.toFixed(2)} target ${S.controls.target.x.toFixed(2)},${S.controls.target.y.toFixed(2)},${S.controls.target.z.toFixed(2)} dist ${cam.position.distanceTo(S.controls.target).toFixed(2)}`)
      }
    }
    if (S.smart.cutTimer && simT >= roomUntil) {
      if (cutUntil < simT) stats.cuts = (stats.cuts as number) + 1
      cutUntil = simT + 0.5
    }
    prev = { x: p.x, y: p.y, z: p.z, yaw: body.yaw, cam: cam.position.clone(), camQ: cam.quaternion.clone(), hx: v1.x, hz: v1.z }

    // The smart camera's shot, and how long each lasts.
    const shot = S.smart.shot as string
    if (shot !== lastShot) {
      if (lastShot) {
        stats.shotChanges = (stats.shotChanges as number) + 1
        const dwell = simT - shotSince
        stats.minShotDwell = Math.min(stats.minShotDwell as number, dwell)
        if (dwell < 0.5) flag('shot flicker', `${lastShot} -> ${shot} after ${dwell.toFixed(2)} s`)
      }
      lastShot = shot
      shotSince = simT
    }

    // Steady states: hips against what is under them.
    const target = body.target
    const steady = target && target.w > 0.99 && body.live.size === 1 && !body.locked
    if (steady && body.posture === 'lie' && LIE_CLIPS.has(clip)) {
      const sf = surfaceAt(v1.x, v1.z)
      if (sf !== null) {
        const above = v1.y - sf
        stats.minLieAbove = Math.min(stats.minLieAbove as number, above)
        stats.maxLieAbove = Math.max(stats.maxLieAbove as number, above)
        if (above < 0.08 || above > 0.25) flag('lying height', `hips ${above.toFixed(3)} m above the bed (${clip})`)
      } else flag('lying off the bed', `no bed under her hips (${clip})`)
      if (++lowestEvery % 10 === 0) {
        // The lowest of her, over the length of the bed from the hips down.
        let worst = 9
        for (const m of skinned) {
          const n = m.geometry.attributes.position.count
          for (let i = 0; i < n; i += 9) {
            m.getVertexPosition(i, v2)
            v2.applyMatrix4(m.matrixWorld)
            bed.worldToLocal(v3.copy(v2))
            if (v3.z < 0.75 || v3.z > 1.9 || Math.abs(v3.x) > 0.65) continue
            const s = surfaceAt(v2.x, v2.z)
            if (s !== null) worst = Math.min(worst, v2.y - s)
          }
        }
        if (worst < 9) {
          const lc = (lowest[clip] ??= { n: 0, sum: 0, min: 9, max: -9 })
          lc.n++
          lc.sum += worst
          lc.min = Math.min(lc.min, worst)
          lc.max = Math.max(lc.max, worst)
          stats.minLowestVsSurface = Math.min(stats.minLowestVsSurface as number, worst)
          stats.maxLowestVsSurface = Math.max(stats.maxLowestVsSurface as number, worst)
          if (worst < -0.08) flag('sunk into the bed', `${(-worst * 100).toFixed(1)} cm (${clip})`)
          if (worst > 0.13) flag('floating over the bed', `${(worst * 100).toFixed(1)} cm (${clip})`)
        }
      }
    }
    if (steady && body.posture === 'chair' && SIT_CLIPS.has(clip)) {
      const seat = new THREE.Box3().setFromObject(chair.children[0]).max.y
      const above = v1.y - seat
      stats.minSitAbove = Math.min(stats.minSitAbove as number, above)
      stats.maxSitAbove = Math.max(stats.maxSitAbove as number, above)
      if (above < 0.05 || above > 0.2) flag('seated height', `hips ${above.toFixed(3)} m above the seat (${clip})`)
    }

    // Standing or walking, her feet are on the floor.
    if (body.posture === 'stand' && !body.locked && body.live.size <= 2) {
      // (No toe bones: the ankle minus 8 cm stands in, so the upper bound is loose.)
      let low: number
      if (toeL && toeR) low = Math.min(toeL.getWorldPosition(v1).y, toeR.getWorldPosition(v2).y)
      else low = Math.min(lFoot.getWorldPosition(v1).y, rFoot.getWorldPosition(v2).y) - 0.08
      stats.minToeY = Math.min(stats.minToeY as number, low)
      stats.maxToeY = Math.max(stats.maxToeY as number, low)
      if (low < -0.03 || low > 0.09) if (!ARMS_OUT.has(clip)) flag('feet off the floor', `lowest foot ${low.toFixed(3)} m (${clip}, root y ${body.y.toFixed(3)}, ${where})`)
      if (body.y < -0.02) flag('root below the floor', `root y ${body.y.toFixed(3)} (${clip}, ${where})`)
    }

    // At the desk in the room view: her eyes are on the monitor (but for a
    // glance at him), and the camera is behind her, not in front.
    if (body.posture === 'chair' && !body.locked && S.view === 'room' && S.at === 'computer' && !S.looking && !S.glance) {
      const sinceGlance = S.t - S.glanceUntil
      const screenPos = S.built.deskScreen.getWorldPosition(v2)
      const g = S.gaze.position as THREE.Vector3
      const off = g.distanceTo(screenPos)
      const glanceTv = beh.glanceTv && !(S.inputs.typing || S.inputs.replying || S.inputs.building)
      if (sinceGlance > 1 && !glanceTv && (screenWatchFrames = off < 0.6 ? 0 : screenWatchFrames + 1) > 20) flag('not looking at the monitor', `eyes ${off.toFixed(2)} m from the screen (${clip})`)
      if (S.smart.shot === 'desk' && simT - shotSince > 1.5) {
        head.getWorldPosition(v1)
        const f = v3.set(Math.sin(body.yaw), 0, Math.cos(body.yaw))
        const along = (cam.position.x - v1.x) * f.x + (cam.position.z - v1.z) * f.z
        if (along > -0.3) flag('desk camera not behind her', `camera ${along.toFixed(2)} m ahead of her (${clip})`)
      }
    }

    // The bed shot: her head in the middle of the picture, not her hips.
    if (S.smart.shot === 'bed' && simT - shotSince > 4 && simT - lastSlide > 4 && body.posture === 'lie' && LIE_CLIPS.has(clip) && body.live.size === 1) {
      cam.updateMatrixWorld()
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert()
      const hd = head.getWorldPosition(v1).project(cam)
      const hp = hips.getWorldPosition(v2).project(cam)
      if (Math.abs(hd.x) > 0.6 || Math.abs(hd.y) > 0.6) flag('head out of the bed shot', `head at ${hd.x.toFixed(2)},${hd.y.toFixed(2)} of the frame (${clip})`)
      // Lying on her side, seen from the bed's side, head and hips sit at about the same height: the head must be in the upper part and not below the hips.
      if (hd.y < hp.y - 0.1 || hd.y < 0.15) flag('bed shot aimed at the hips', `hips ${hp.x.toFixed(2)},${hp.y.toFixed(2)} head ${hd.x.toFixed(2)},${hd.y.toFixed(2)}: the face should be in the upper part, not below the hips`)
    }

    // Walking: the clip's speed against the ground speed, the planted foot.
    const cur = body.cur
    const walk = body.actions.get('walk') as THREE.AnimationAction | undefined
    lFoot.getWorldPosition(v1)
    rFoot.getWorldPosition(v2)
    const feet: [number, number, number, number] = [v1.x, v1.z, v2.x, v2.z]
    if (cur?.k === 'walk' && walk && body.live.get(walk)?.w > 0.99 && body.speed > 0.3) {
      const w = body.bank.get('walk')
      const native = w ? tuning.walkNativeCm * w.scale : 1.02
      const clipSpeed = walk.timeScale * native
      const err = Math.abs(clipSpeed - body.speed)
      const clamped = walk.timeScale <= 0.401 || walk.timeScale >= 1.599
      stats.walkFrames = (stats.walkFrames as number) + 1
      if (!clamped) {
        stats.maxSpeedErr = Math.max(stats.maxSpeedErr as number, err)
        if (err > 0.12 * body.speed + 0.03) flag('walk speed', `clip ${clipSpeed.toFixed(2)} m/s on the ground at ${body.speed.toFixed(2)}`)
      }
      if (prevFeet) {
        const sl = Math.hypot(feet[0] - prevFeet[0], feet[1] - prevFeet[1]) * 30
        const sr = Math.hypot(feet[2] - prevFeet[2], feet[3] - prevFeet[3]) * 30
        plantedSum += Math.min(sl, sr)
        plantedN++
      }
    }
    prevFeet = feet
  }

  // ---- the script ----
  const toggles = (keys: ('typing' | 'replying' | 'speaking' | 'building')[], lo = 0.2, hi = 1) => {
    let next = 0
    return (t: number) => {
      if (t < next) return
      next = t + range(lo, hi)
      const k = pick(keys)
      drive.set({ [k]: !drive_state[k] })
      drive_state[k] = !drive_state[k]
    }
  }
  const drive_state = { typing: false, replying: false, speaking: false, building: false }
  const setAll = (p: Parameters<Drive['set']>[0]) => {
    Object.assign(drive_state, p)
    drive.set(p)
  }

  const scene = async (name: string, secs: number, start: () => void, each?: (t: number, dt: number) => void) => {
    say(`scene ${name} (${(secs * scale).toFixed(0)} s)`)
    start()
    const n = Math.round(secs * scale * 30)
    const sceneStart = simT
    for (let i = 0; i < n; i++) {
      if (opts.until && simT >= opts.until) return
      each?.(simT - sceneStart, 1 / 30)
      frame()
      if (i % 240 === 239) await new Promise((r) => realTimeout.call(window, r, 0))
    }
  }
  const forceOuting = () => {
    if (body.posture === 'stand' && !body.locked && beh.activity() === 'idle') beh.nextOuting = 0
  }

  try {
    await scene('settle', 15, () => setAll({ activity: 'idle', attending: false, typing: false, replying: false, speaking: false, looking: null }))
    // Standing about: every outing, and the object she is at changes.
    await scene('idle outings', 150, () => {}, (t) => {
      if (Math.floor(t) % 14 === 0 && Math.floor(t * 30) % 30 === 0) forceOuting()
      if (Math.floor(t * 30) % (30 * 25) === 0 && t > 1) drive.at(pick(OBJECTS.filter((o) => o !== 'bed' && o !== 'door')))
    })
    let tg = toggles(['typing', 'replying', 'speaking', 'building'])
    await scene('talking, rapid toggles', 45, () => setAll({ activity: 'talking', attending: true }), (t) => tg(t))
    await scene('talking, look at things', 30, () => {}, (t) => {
      if (Math.floor(t * 30) % 90 === 0) drive.set({ looking: pick([...OBJECTS, null]) })
      tg(t)
    })
    drive.set({ looking: null })
    // Moving furniture while she walks, and activity changes while she walks.
    await scene('idle, furniture moved mid-walk', 70, () => setAll({ activity: 'idle', attending: false, typing: false, replying: false, speaking: false, building: false }), (t) => {
      const f = Math.floor(t * 30)
      if (f % (30 * 7) === 0) drive.at(pick(['window', 'mirror', 'radio', 'tv', 'computer'] as RoomId[]))
      if (f % (30 * 7) === 45) drive.move('mirror', pick(['back-left', 'back-right']))
      if (f % (30 * 7) === 70) drive.move('radio', pick(['front-left', 'front-middle', 'right-side']))
      if (f % (30 * 7) === 100) drive.move('computer', pick(['back-right', 'front-middle']))
    })
    drive.move('computer', 'front-middle')
    drive.move('mirror', 'back-right')
    await scene('to the desk and straight to sleep', 40, () => setAll({ activity: 'talking', attending: true }), (t) => {
      if (Math.abs(t - 14) < 0.02) setAll({ activity: 'asleep', attending: false, typing: false, replying: false, speaking: false, building: false })
    })
    await scene('asleep', 20, () => {})
    tg = toggles(['typing', 'replying', 'speaking', 'building'])
    await scene('resting, rapid toggles', 50, () => setAll({ activity: 'resting', attending: true }), (t) => tg(t))
    await scene('resting quiet', 30, () => setAll({ activity: 'resting', attending: false, typing: false, replying: false, speaking: false, building: false }))
    await scene('reading', 90, () => setAll({ activity: 'reading', attending: false, typing: false, replying: false, speaking: false, building: false }), (t) => {
      if (t > 60) tg(t)
    })
    await scene('get up from the bed to the desk', 35, () => setAll({ activity: 'talking', attending: true }), (t) => tg(t))
    await scene('desk to bed with the bed moved', 40, () => setAll({ activity: 'resting', attending: false }), (t) => {
      if (Math.abs(t - 3) < 0.02) drive.move('mirror', 'back-left')
      if (Math.abs(t - 14) < 0.02) drive.move('mirror', 'back-right')
    })
    // Chaos: the activity changes every half second to few seconds, inputs flip.
    const acts: RoomActivity[] = ['idle', 'talking', 'reading', 'resting', 'asleep']
    let nextChange = 0
    tg = toggles(['typing', 'replying', 'speaking', 'building'], 0.2, 0.7)
    await scene('chaos', 150, () => {}, (t) => {
      if (t >= nextChange) {
        nextChange = t + (rnd() < 0.5 ? range(0.3, 1.5) : range(2, 8))
        setAll({ activity: pick(acts), attending: rnd() < 0.5 })
      }
      tg(t)
      if (rnd() < 0.004) drive.set({ looking: pick([...OBJECTS, null]) })
    })
    drive.set({ looking: null })
    await scene('settle at the end', 25, () => setAll({ activity: 'idle', attending: false, typing: false, replying: false, speaking: false, building: false }))
  } finally {
    window.requestAnimationFrame = realRaf
    window.cancelAnimationFrame = realCancel
    window.setTimeout = realTimeout
    window.clearTimeout = realClear
    Math.random = realRandom
    if (realHidden) Object.defineProperty(document, 'hidden', realHidden)
    else delete (document as unknown as Record<string, unknown>).hidden
    S.renderer.render = realRender
    S.labels.render = realLabels
    S.last = performance.now()
    S.raf = requestAnimationFrame(S.tick)
  }

  stats.skyMargin = -skyWorst
  stats.plantedFootMean = plantedN ? plantedSum / plantedN : 0
  if (plantedN > 60 && (stats.plantedFootMean as number) > 0.22) flag('feet slide', `the planted foot drags at ${(stats.plantedFootMean as number).toFixed(2)} m/s on average`)
  for (const k of Object.keys(stats)) if (typeof stats[k] === 'number') stats[k] = Math.round((stats[k] as number) * 1000) / 1000
  const frames = Math.round(simT * 30)
  void armsOutRaw
  // Each lying clip on average: her lowest point within 3 cm below to 5 cm above the surface.
  for (const [k, v] of Object.entries(lowest)) {
    const mean = v.sum / v.n
    if (v.n >= 20 && (mean < -0.03 || mean > 0.05)) flag('lying height (mean)', `${k} lies ${(mean * 100).toFixed(1)} cm from the surface on average`)
  }
  const cm = (v: number) => Math.round(v * 1000) / 10
  const low = Object.fromEntries(Object.entries(lowest).map(([k, v]) => [k, { n: v.n, mean: cm(v.sum / v.n), min: cm(v.min), max: cm(v.max) }]))
  return { pass: Object.keys(issues).length === 0, seed, frames, simSeconds: Math.round(simT), issues, stats, clips: clipFrames, lowest: low }
}

// Plays the room forward by hand, drawing every frame, for stills: the clock
// is the stage's own and the screen is drawn as it goes.
export async function advance(stage: RoomStage, secs: number) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const S = stage as any
  while (!S.body) await new Promise((r) => setTimeout(r, 100))
  await S.body.bank.warm(Object.keys(SPECS) as ClipName[])
  const realRaf = window.requestAnimationFrame
  const realHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
  cancelAnimationFrame(S.raf)
  window.requestAnimationFrame = (() => 0) as typeof window.requestAnimationFrame
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  let now = performance.now() + 1000
  try {
    for (let i = 0; i < Math.round(secs * 30); i++) {
      now += STEP_MS
      S.tick(now)
      if (i % 240 === 239) await new Promise((r) => setTimeout(r, 0))
    }
  } finally {
    window.requestAnimationFrame = realRaf
    if (realHidden) Object.defineProperty(document, 'hidden', realHidden)
    else delete (document as unknown as Record<string, unknown>).hidden
    S.last = performance.now()
    S.raf = requestAnimationFrame(S.tick)
  }
}
