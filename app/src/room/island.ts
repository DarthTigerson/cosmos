import * as THREE from 'three'
import { HOUSE } from './house'
import { canvasTex, seeded } from './textures'
import { makeRain, makeSnow, type Falling } from './weather'

// Her house stands on a small island in the sea: a lawn round the house and
// the garden behind it, a ring of sand, a few rocks and bushes, and water out
// to the horizon. It
// is built in the plan's frame (house.ts: x to the east, z from the garden
// to the street), as the house is, and turned with it to the room she is in.

// The garden (the plan's): 7 m deep behind the house, the whole width of it.
const GARDEN = { x0: 0, x1: HOUSE.w, z0: -7, z1: 0 }
// The middle of the house and garden, and how far the lawn and the sand
// reach from it.
const CX = HOUSE.w / 2
const CZ = (GARDEN.z0 + HOUSE.d) / 2
const LAWN = { rx: 14, rz: 13.5 }
const SAND = { rx: 17.5, rz: 16.5 }
// The lawn is just under the floors; the sea a little below the sand.
const LAWN_Y = -0.01
const SEA_Y = -0.45

export interface Island {
  group: THREE.Group
  // The water and the haze over it take the sky's colour (applyWeather).
  sea: THREE.MeshStandardMaterial
  update(dt: number, t: number): void
  // Where she can walk out of doors, on the plan: the island's ground short
  // of the water, less its bushes and the house.
  ground(x: number, z: number): boolean
  bushes: { x: number; z: number; r: number }[]
  // The walkable bounds on the plan.
  bounds: { x0: number; x1: number; z0: number; z1: number }
  // Rain or snow over the island, kept off the house.
  fall(kind: 'rain' | 'snow' | '', count: number, wind: number, slow: number): void
  // The wind at home: the sea gets rougher and its ripples run with it.
  wind(kph: number, gustKph: number, fromDeg: number): void
  dispose(): void
}

export function buildIsland(): Island {
  const group = new THREE.Group()
  group.matrixAutoUpdate = false
  const owned: { dispose(): void }[] = []
  const keep = <T extends { dispose(): void }>(x: T) => (owned.push(x), x)
  const rnd = seeded(77)

  // Ripples: a soft normal map, scrolled slowly.
  const ripples = keep(canvasTex(256, 256, (g, w, h) => {
    const img = g.createImageData(w, h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = Math.sin((x / w) * Math.PI * 8 + Math.sin((y / h) * Math.PI * 4) * 1.5)
        const b = Math.sin((y / h) * Math.PI * 6 + Math.sin((x / w) * Math.PI * 6) * 1.2)
        const i = (y * w + x) * 4
        img.data[i] = 128 + a * 40
        img.data[i + 1] = 128 + b * 40
        img.data[i + 2] = 255
        img.data[i + 3] = 255
      }
    }
    g.putImageData(img, 0, 0)
  }, [160, 160]))
  ripples.colorSpace = THREE.NoColorSpace
  let windK = 0
  let gustK = 0
  let dirX = 0.8
  let dirZ = 0.6
  let flow = 0
  const sea = keep(new THREE.MeshStandardMaterial({ color: 0x1d5a6d, roughness: 0.4, metalness: 0.1, normalMap: ripples, normalScale: new THREE.Vector2(0.12, 0.12) }))
  const water = new THREE.Mesh(keep(new THREE.PlaneGeometry(700, 700)), sea)
  water.rotation.x = -Math.PI / 2
  water.position.set(CX, SEA_Y, CZ)
  water.receiveShadow = true
  group.add(water)

  // The sand: a low mound that runs down under the water.
  const sandMat = keep(new THREE.MeshStandardMaterial({ color: 0xd8c39a, roughness: 0.95 }))
  const sand = new THREE.Mesh(keep(new THREE.CylinderGeometry(1, 1.12, 1, 64)), sandMat)
  sand.scale.set(SAND.rx, 0.8, SAND.rz)
  sand.position.set(CX, LAWN_Y - 0.06 - 0.4, CZ)
  sand.receiveShadow = true
  group.add(sand)

  // The lawn round the house.
  const lawnMat = keep(new THREE.MeshStandardMaterial({ color: 0x5f8a4a, roughness: 1 }))
  const lawn = new THREE.Mesh(keep(new THREE.CylinderGeometry(1, 1.04, 0.1, 64)), lawnMat)
  lawn.scale.set(LAWN.rx, 1, LAWN.rz)
  lawn.position.set(CX, LAWN_Y - 0.05, CZ)
  lawn.receiveShadow = true
  group.add(lawn)

  // Clear of the house and its garden (and a step round them).
  const nearHouse = (x: number, z: number, m: number) => x > -m && x < HOUSE.w + m && z > GARDEN.z0 - m && z < HOUSE.d + m
  const onRing = (rx: number, rz: number, k: number) => {
    const a = rnd() * Math.PI * 2
    return { x: CX + Math.cos(a) * rx * k, z: CZ + Math.sin(a) * rz * k }
  }

  // Rocks along the shore.
  const rockMat = keep(new THREE.MeshStandardMaterial({ color: 0x7d7a74, roughness: 0.9, flatShading: true }))
  const rockGeo = keep(new THREE.DodecahedronGeometry(1, 0))
  for (let i = 0; i < 14; i++) {
    const p = onRing(SAND.rx, SAND.rz, 0.93 + rnd() * 0.1)
    const r = new THREE.Mesh(rockGeo, rockMat)
    const s = 0.35 + rnd() * 0.7
    r.scale.set(s * (1 + rnd() * 0.6), s * 0.6, s)
    r.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3)
    r.position.set(p.x, SEA_Y + s * 0.25, p.z)
    r.castShadow = r.receiveShadow = true
    group.add(r)
  }

  // Bushes on the lawn, away from the walls.
  const leafMat = keep(new THREE.MeshStandardMaterial({ color: 0x3f6e3a, roughness: 0.95, flatShading: true }))
  const bushGeo = keep(new THREE.IcosahedronGeometry(1, 0))
  let bushes = 0
  const bushAt: { x: number; z: number; r: number }[] = []
  for (let tries = 0; tries < 80 && bushes < 9; tries++) {
    const p = onRing(LAWN.rx, LAWN.rz, 0.72 + rnd() * 0.22)
    if (nearHouse(p.x, p.z, 2.6)) continue
    const b = new THREE.Mesh(bushGeo, leafMat)
    const s = 0.45 + rnd() * 0.5
    b.scale.set(s, s * 0.8, s)
    b.position.set(p.x, LAWN_Y + s * 0.6, p.z)
    b.castShadow = b.receiveShadow = true
    group.add(b)
    bushAt.push({ x: p.x, z: p.z, r: s * 0.9 })
    bushes++
  }

  // ---------- the garden ----------
  const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => keep(new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...o }))
  const wood = M(0x7a5236, { roughness: 0.7 })
  const stoneMat = M(0xcfc6b4, { roughness: 0.95 })
  const add = <T extends THREE.Mesh>(m: T, x: number, y: number, z: number) => {
    m.position.set(x, y, z)
    m.castShadow = m.receiveShadow = true
    group.add(m)
    return m
  }
  const block = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) => add(new THREE.Mesh(keep(new THREE.BoxGeometry(w, h, d)), m), x, y, z)
  // A path of stepping stones from the living room's glass doors to the tree.
  const stone = keep(new THREE.CylinderGeometry(1, 1, 0.04, 10))
  for (let i = 0; i < 9; i++) {
    const t = i / 8
    const x = 2.8 + Math.sin(t * 2.4) * 0.6 - t * 0.2
    const z = -0.5 - t * 3.9
    const s = add(new THREE.Mesh(stone, stoneMat), x, LAWN_Y + 0.01, z)
    s.scale.set(0.26 + (i % 2) * 0.05, 1, 0.22)
  }
  // The tree, a reading chair under it.
  const bark = M(0x5a3d2a)
  add(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.16, 0.24, 2.2, 10)), bark), 4.4, LAWN_Y + 1.1, -5.4)
  const crown = M(0x4d7f3f, { flatShading: true })
  const ball = keep(new THREE.IcosahedronGeometry(1, 1))
  for (const [x, y, z, r] of [[4.4, 2.9, -5.4, 1.3], [3.7, 2.5, -5.0, 0.9], [5.1, 2.6, -5.8, 0.95], [4.6, 3.5, -5.1, 0.8]]) add(new THREE.Mesh(ball, crown), x, LAWN_Y + y, z).scale.setScalar(r)
  {
    const c = new THREE.Group()
    c.position.set(3.2, LAWN_Y, -4.6)
    c.rotation.y = Math.PI * 0.85
    group.add(c)
    const seat = M(0xe8e0cf, { roughness: 1 })
    const put = (m: THREE.Mesh, x: number, y: number, z: number) => {
      m.position.set(x, y, z)
      m.castShadow = true
      c.add(m)
      return m
    }
    put(new THREE.Mesh(keep(new THREE.BoxGeometry(0.6, 0.06, 0.6)), wood), 0, 0.38, 0)
    put(new THREE.Mesh(keep(new THREE.BoxGeometry(0.56, 0.08, 0.56)), seat), 0, 0.45, 0.02)
    put(new THREE.Mesh(keep(new THREE.BoxGeometry(0.6, 0.6, 0.06)), wood), 0, 0.7, -0.3).rotation.x = -0.25
    for (const [x, z] of [[-0.27, -0.27], [0.27, -0.27], [-0.27, 0.27], [0.27, 0.27]]) put(new THREE.Mesh(keep(new THREE.BoxGeometry(0.05, 0.38, 0.05)), wood), x, 0.19, z)
  }
  // A bench by the kitchen window.
  block(1.5, 0.05, 0.42, wood, 7.8, LAWN_Y + 0.45, -1.4)
  block(1.5, 0.35, 0.05, wood, 7.8, LAWN_Y + 0.7, -1.18)
  for (const x of [7.15, 8.45]) block(0.06, 0.45, 0.4, wood, x, LAWN_Y + 0.225, -1.4)
  // A paved terrace outside the workshop's glass doors.
  block(3.0, 0.06, 1.3, stoneMat, 12.1, LAWN_Y + 0.02, -0.75)
  // The flower bed at the back: earth in a low wooden edge, flowers in it.
  block(3.0, 0.16, 1.0, M(0x4a3426, { roughness: 1 }), 12.1, LAWN_Y + 0.06, -5.9)
  for (const [x, z, w, d] of [[12.1, -5.4, 3.1, 0.06], [12.1, -6.4, 3.1, 0.06], [10.57, -5.9, 0.06, 1.0], [13.63, -5.9, 0.06, 1.0]]) block(w, 0.2, d, wood, x, LAWN_Y + 0.08, z)
  const petals = [0xe86a8a, 0xf2c14a, 0xb48ae0, 0xf5f0e6, 0xe8804a]
  const bloom = keep(new THREE.IcosahedronGeometry(0.06, 0))
  const stalk = keep(new THREE.CylinderGeometry(0.008, 0.008, 1, 4))
  const stem = M(0x3f6e3a)
  const petalMats = petals.map((c) => M(c, { roughness: 0.6 }))
  for (let i = 0; i < 40; i++) {
    const x = 10.75 + rnd() * 2.7, z = -6.25 + rnd() * 0.7, h = 0.2 + rnd() * 0.25
    const st = add(new THREE.Mesh(stalk, stem), x, LAWN_Y + 0.14 + h / 2, z)
    st.scale.y = h
    st.castShadow = false
    add(new THREE.Mesh(bloom, petalMats[i % petalMats.length]), x, LAWN_Y + 0.14 + h, z)
  }
  // A low hedge round the garden's far side, with a gap for the path.
  const hedge = M(0x3f6e3a, { flatShading: true })
  block(6.5, 0.7, 0.45, hedge, 3.0, LAWN_Y + 0.35, -7.2)
  block(6.5, 0.7, 0.45, hedge, 11.0, LAWN_Y + 0.35, -7.2)

  // Rain or snow: four strips round the house, so none falls in a room.
  let falling: Falling[] = []
  const strips = [
    { x0: -10, x1: HOUSE.w + 10, z0: -16, z1: -0.3 },
    { x0: -10, x1: HOUSE.w + 10, z0: HOUSE.d + 0.3, z1: HOUSE.d + 10 },
    { x0: -10, x1: -0.3, z0: -0.3, z1: HOUSE.d + 0.3 },
    { x0: HOUSE.w + 0.3, x1: HOUSE.w + 10, z0: -0.3, z1: HOUSE.d + 0.3 },
  ]
  const area = strips.reduce((a, s) => a + (s.x1 - s.x0) * (s.z1 - s.z0), 0)
  const fall = (kind: 'rain' | 'snow' | '', count: number, wind: number, slow: number) => {
    for (const f of falling) {
      group.remove(f.object)
      f.dispose()
    }
    falling = []
    if (!kind) return
    for (const s of strips) {
      const n = Math.max(10, Math.round((count * (s.x1 - s.x0) * (s.z1 - s.z0)) / area))
      const box = { ...s, y0: LAWN_Y, y1: 7 }
      // Seen from further off than through a window: longer streaks, bigger flakes.
      const f = kind === 'rain' ? makeRain(box, n, wind, slow, 0.3) : makeSnow(box, n, slow, 0.07)
      group.add(f.object)
      falling.push(f)
    }
  }

  // She keeps to the sand above the water line (a little in from its edge).
  const WALK = { rx: SAND.rx - 1.6, rz: SAND.rz - 1.6 }
  return {
    group,
    sea,
    bushes: bushAt,
    bounds: { x0: CX - WALK.rx, x1: CX + WALK.rx, z0: CZ - WALK.rz, z1: CZ + WALK.rz },
    ground(x, z) {
      return ((x - CX) / WALK.rx) ** 2 + ((z - CZ) / WALK.rz) ** 2 < 1 && !(x > -0.02 && x < HOUSE.w + 0.02 && z > -0.02 && z < HOUSE.d + 0.02)
    },
    update(dt, t) {
      // Ripples drift downwind, faster and rougher as it blows, rougher
      // still in the gusts.
      const gust = gustK > windK ? (gustK - windK) * Math.max(0, Math.sin(t * 0.9) * Math.sin(t * 0.37)) : 0
      const k = Math.min(1, (windK + gust) / 45)
      flow += dt * (0.003 + k * 0.03)
      ripples.offset.set(flow * dirX + t * 0.0015, flow * dirZ + t * 0.001)
      sea.normalScale.setScalar(0.08 + k * 0.5)
      sea.roughness = 0.35 + k * 0.3
      for (const f of falling) f.update(dt, t)
    },
    wind(kph, gustKph, fromDeg) {
      windK = kph
      gustK = gustKph
      // Blowing from fromDeg, it carries the water the other way (north is
      // -z on the plan).
      const to = ((fromDeg + 180) * Math.PI) / 180
      dirX = Math.sin(to)
      dirZ = -Math.cos(to)
    },
    fall,
    dispose() {
      fall('', 0, 0, 1)
      owned.forEach((o) => o.dispose())
    },
  }
}
