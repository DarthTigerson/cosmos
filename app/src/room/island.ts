import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { cushionGeometry } from './softGoods'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { HOUSE, WING, inHouse } from './house'
import { canvasTex, seeded } from './textures'
import { makeRain, makeSnow, type Falling } from './weather'

// Her house stands on a small island in the sea: a lawn round the house and
// the garden behind it, a ring of sand, a few rocks and bushes, and water out
// to the horizon. It
// is built in the plan's frame (house.ts: x to the east, z from the garden
// to the street), as the house is, and turned with it to the room she is in.

// The garden (the plan's): 7 m deep behind the house, the whole width of it.
const GARDEN = { x0: 0, x1: WING.x1, z0: -7, z1: 0 }
// The middle of the house and garden, and how far the lawn and the sand
// reach from it.
const CX = WING.x1 / 2
const CZ = (GARDEN.z0 + HOUSE.d) / 2
// Wider than before: the workshop wing reaches 3 m further east.
const LAWN = { rx: 15.5, rz: 13.5 }
const SAND = { rx: 19, rz: 16.5 }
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
  const nearHouse = (x: number, z: number, m: number) => inHouse(x, z, m) || (x > -m && x < GARDEN.x1 + m && z > GARDEN.z0 - m && z < 0 + m)
  const onRing = (rx: number, rz: number, k: number) => {
    const a = rnd() * Math.PI * 2
    return { x: CX + Math.cos(a) * rx * k, z: CZ + Math.sin(a) * rz * k }
  }

  // Rocks along the shore.
  const rockMat = keep(new THREE.MeshStandardMaterial({ color: 0x7d7a74, roughness: 0.9 }))
  const rockGeo = keep(new THREE.IcosahedronGeometry(1, 2))
  const rockVertices = rockGeo.attributes.position
  for (let i = 0; i < rockVertices.count; i++) {
    const x = rockVertices.getX(i), y = rockVertices.getY(i), z = rockVertices.getZ(i)
    const r = 1 + 0.09 * Math.sin(4 * x + 3 * z) + 0.06 * Math.cos(5 * y - 2 * x)
    rockVertices.setXYZ(i, r * x, r * y, r * z)
  }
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

  // Bushes on the lawn, away from the walls. Each is a clump of lobes in
  // several greens; the clumps of every bush are one instanced mesh.
  const bushAt: { x: number; z: number; r: number }[] = []
  const bushSizes: number[] = []
  for (let tries = 0; tries < 80 && bushAt.length < 9; tries++) {
    const p = onRing(LAWN.rx, LAWN.rz, 0.72 + rnd() * 0.22)
    if (nearHouse(p.x, p.z, 2.6)) continue
    const s = 0.45 + rnd() * 0.5
    bushAt.push({ x: p.x, z: p.z, r: s * 0.9 })
    bushSizes.push(s)
  }
  // What the rest of the garden's planting draws on, apart from the draws
  // above so the bushes stay where they were.
  const prnd = seeded(401)
  const tint = (lo: number, hi: number) => new THREE.Color().setHSL(0.24 + prnd() * 0.06, 0.4 + prnd() * 0.15, lo + prnd() * (hi - lo))
  const lobe = keep(new THREE.IcosahedronGeometry(1, 1))
  const foliage = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 }))
  // A set of lobes drawn as one mesh: [x, y, z, radius, squash] in the group's frame.
  const clumps = (list: [number, number, number, number, number][], lo: number, hi: number) => {
    const mesh = new THREE.InstancedMesh(lobe, foliage, list.length)
    const m = new THREE.Matrix4()
    list.forEach(([x, y, z, r, sq], i) => {
      m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(prnd() * 3, prnd() * 3, prnd() * 3)), new THREE.Vector3(r, r * sq, r))
      mesh.setMatrixAt(i, m)
      // Lower lobes are darker, as the inside of a crown is.
      mesh.setColorAt(i, tint(lo, hi).multiplyScalar(0.75 + Math.min(1, y / 4) * 0.35))
    })
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }
  // Each bush is a low dome of many small leafy lobes round a dark core: lit
  // on top, shaded inside and at the foot, with single leaves standing out of
  // its skin so the outline is soft, and a few twigs where it meets the lawn.
  // Its own random stream, so the garden's other draws stay as they were.
  {
    const brnd = seeded(733)
    // A lobe with a lumpy skin, so it reads as a mass of leaves, not a ball.
    const ico = new THREE.IcosahedronGeometry(1, 3)
    ico.deleteAttribute('normal')
    ico.deleteAttribute('uv')
    const leafy = keep(mergeVertices(ico))
    ico.dispose()
    const lp = leafy.attributes.position
    for (let i = 0; i < lp.count; i++) {
      const x = lp.getX(i), y = lp.getY(i), z = lp.getZ(i)
      const r = 1 + 0.06 * Math.sin(7 * x + 3 * y) * Math.cos(6 * z - 2 * y) + 0.05 * Math.sin(15 * y + 11 * z + 4 * x)
      lp.setXYZ(i, x * r, y * r, z * r)
    }
    leafy.computeVertexNormals()
    const bushMat = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }))

    // A sprig of five leaves on a clear ground, drawn white so each card takes
    // its own green.
    const sprig = keep(canvasTex(64, 64, (g, w) => {
      g.clearRect(0, 0, w, w)
      for (const [x, y, a, l] of [[32, 34, 0, 20], [22, 30, -0.9, 15], [42, 30, 0.9, 15], [25, 44, -1.9, 13], [39, 44, 1.9, 13]]) {
        g.save()
        g.translate(x, y)
        g.rotate(a)
        g.fillStyle = '#ffffff'
        g.beginPath()
        g.ellipse(0, -l / 2, l * 0.32, l / 2, 0, 0, Math.PI * 2)
        g.fill()
        g.restore()
      }
    }))
    const cardMat = keep(new THREE.MeshStandardMaterial({ map: sprig, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85 }))
    const card = keep(new THREE.PlaneGeometry(1, 1))
    const twigMat = keep(new THREE.MeshStandardMaterial({ color: 0x4a3526, roughness: 1 }))

    type Lobe = { p: THREE.Vector3; r: number; sq: number; c: THREE.Color }
    const lobes: Lobe[] = []
    const cards: { p: THREE.Vector3; n: THREE.Vector3; s: number; c: THREE.Color }[] = []
    const twigs: THREE.BufferGeometry[] = []
    bushAt.forEach((b, i) => {
      const s = bushSizes[i]
      const R = s * 0.82, H = s * 0.95
      // Each bush its own green: some yellower, some bluer.
      const hue = 0.26 + (brnd() - 0.5) * 0.07, sat = 0.5 + brnd() * 0.15
      const green = (h: number, out: number) => new THREE.Color().setHSL(hue + (brnd() - 0.5) * 0.02, sat, 0.07 + 0.2 * h * out + brnd() * 0.04)
      // The dome, as a point on it for a direction round (a) and a height (u, 0 at the foot, 1 on top).
      const dome = (a: number, u: number, k: number) => {
        const phi = Math.acos(u) // from the top
        const lean = 1 + 0.12 * Math.sin(3 * a + i)
        return new THREE.Vector3(b.x + Math.cos(a) * Math.sin(phi) * R * k * lean, LAWN_Y + Math.cos(phi) * H * k, b.z + Math.sin(a) * Math.sin(phi) * R * k * lean)
      }
      lobes.push({ p: new THREE.Vector3(b.x, LAWN_Y + H * 0.35, b.z), r: s * 0.62, sq: 0.75, c: green(0, 0.4) })
      const n = Math.round(24 + 30 * s)
      for (let k = 0; k < n; k++) {
        const a = brnd() * Math.PI * 2
        const u = 0.08 + Math.sqrt(brnd()) * 0.92
        const depth = 0.62 + brnd() * 0.22
        const p = dome(a, u, depth)
        const r = s * (0.16 + brnd() * 0.1)
        p.y = Math.max(p.y, LAWN_Y + r * 0.55)
        lobes.push({ p, r, sq: 0.8 + brnd() * 0.25, c: green(u, depth) })
      }
      // Leaves out of the skin, mostly on the sunny upper half.
      const m = Math.round(200 + 260 * s)
      for (let k = 0; k < m; k++) {
        const a = brnd() * Math.PI * 2
        const u = 0.15 + Math.sqrt(brnd()) * 0.85
        const p = dome(a, u, 0.93 + brnd() * 0.12)
        const nrm = p.clone().sub(new THREE.Vector3(b.x, LAWN_Y, b.z)).normalize()
        cards.push({ p, n: nrm, s: s * (0.26 + brnd() * 0.12), c: green(u, 0.95) })
      }
      // Twigs splaying out of the lawn under the leaves.
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + brnd()
        const len = s * (0.35 + brnd() * 0.15)
        const t = new THREE.CylinderGeometry(0.008, 0.016, len, 5)
        t.translate(0, len / 2, 0)
        t.rotateZ(-0.55)
        t.rotateY(-a)
        t.translate(b.x + Math.cos(a) * s * 0.15, LAWN_Y, b.z + Math.sin(a) * s * 0.15)
        twigs.push(t)
      }
    })
    const lobeMesh = new THREE.InstancedMesh(leafy, bushMat, lobes.length)
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler()
    lobes.forEach((l, i) => {
      q.setFromEuler(e.set(brnd() * 6, brnd() * 6, brnd() * 6))
      lobeMesh.setMatrixAt(i, mtx.compose(l.p, q, new THREE.Vector3(l.r, l.r * l.sq, l.r)))
      lobeMesh.setColorAt(i, l.c)
    })
    lobeMesh.castShadow = lobeMesh.receiveShadow = true
    group.add(lobeMesh)
    const cardMesh = new THREE.InstancedMesh(card, cardMat, cards.length)
    const up = new THREE.Vector3(0, 0, 1)
    cards.forEach((c, i) => {
      // Facing out of the bush, tipped and turned a little at random.
      q.setFromUnitVectors(up, c.n).multiply(new THREE.Quaternion().setFromEuler(e.set((brnd() - 0.5) * 1.2, (brnd() - 0.5) * 1.2, brnd() * 6)))
      cardMesh.setMatrixAt(i, mtx.compose(c.p, q, new THREE.Vector3(c.s, c.s, c.s)))
      cardMesh.setColorAt(i, c.c)
    })
    // Cards take shadow but cast none: a cut-out's shadow would be its square.
    cardMesh.receiveShadow = true
    group.add(cardMesh)
    const twigMesh = new THREE.Mesh(keep(mergeGeometries(twigs)), twigMat)
    twigs.forEach((t) => t.dispose())
    twigMesh.castShadow = true
    group.add(twigMesh)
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
  // The tree, a reading chair under it: a trunk that tapers and forks, and
  // a crown of many lobes. Smaller trees (round and pine) stand about the lawn.
  const bark = M(0x5a3d2a, { roughness: 1 })
  const taper = (x: number, y: number, z: number, rTop: number, rBot: number, h: number, tiltX = 0, tiltZ = 0) => {
    const m = add(new THREE.Mesh(keep(new THREE.CylinderGeometry(rTop, rBot, h, 16)), bark), x, y, z)
    m.rotation.set(tiltX, 0, tiltZ)
    return m
  }
  {
    taper(4.4, LAWN_Y + 1.15, -5.4, 0.11, 0.26, 2.3)
    // The root flare, and three limbs going out to the crown.
    taper(4.4, LAWN_Y + 0.12, -5.4, 0.26, 0.34, 0.24)
    taper(4.0, LAWN_Y + 2.45, -5.25, 0.04, 0.09, 1.1, 0.12, 0.55)
    taper(4.8, LAWN_Y + 2.45, -5.6, 0.04, 0.09, 1.0, -0.15, -0.55)
    taper(4.5, LAWN_Y + 2.6, -5.05, 0.04, 0.08, 0.9, 0.5, -0.1)
    const list: [number, number, number, number, number][] = []
    // Layers of smaller lobes, wider in the middle, so the crown has an
    // outline and some depth rather than being a few balls.
    for (let i = 0; i < 34; i++) {
      const a = i * 2.4 + prnd() * 0.6
      const layer = i % 4
      const spread = (layer === 3 ? 0.3 : 0.7 + layer * 0.3) * (0.7 + prnd() * 0.5)
      list.push([4.4 + Math.cos(a) * spread * 1.5, LAWN_Y + 2.5 + layer * 0.5 + prnd() * 0.35, -5.4 + Math.sin(a) * spread * 1.4, 0.38 + prnd() * 0.28, 0.8])
    }
    clumps(list, 0.2, 0.34)
  }
  // A round tree and a pine, to a place: [x, z, size].
  const roundTree = (x: number, z: number, size: number) => {
    taper(x, LAWN_Y + size * 0.7, z, 0.05 * size, 0.11 * size, size * 1.4)
    const list: [number, number, number, number, number][] = []
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4
      const sp = i === 0 ? 0 : size * (0.35 + prnd() * 0.25)
      list.push([x + Math.cos(a) * sp, LAWN_Y + size * (1.7 + (i % 3) * 0.35), z + Math.sin(a) * sp, size * (0.55 + prnd() * 0.2), 0.85])
    }
    clumps(list, 0.2, 0.34)
    bushAt.push({ x, z, r: 0.25 * size })
  }
  // Offset each tier's tips and scallop the lower branches around the trunk.
  const pineTier = (radius: number, height: number, tier: number) => {
    const geo = new THREE.ConeGeometry(radius, height, 48, 5)
    const pos = geo.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      const reach = Math.hypot(x, z) / radius
      const a = Math.atan2(z, x) + tier
      const branch = Math.cos(9 * a + 0.55 * Math.sin(3 * a))
      const width = 1 - reach * (0.13 + 0.11 * branch)
      pos.setXYZ(i, x * width, y + height * 0.08 * branch * reach ** 2, z * width)
    }
    geo.computeVertexNormals()
    return geo
  }
  const pine = (x: number, z: number, size: number) => {
    taper(x, LAWN_Y + size * 0.35, z, 0.04 * size, 0.09 * size, size * 0.7)
    const needles = M(0x2f5a3a, { roughness: 1 })
    for (let i = 0; i < 4; i++) {
      const r = size * (0.85 - i * 0.18)
      add(new THREE.Mesh(keep(pineTier(r, size * 0.95, i)), needles), x, LAWN_Y + size * (0.9 + i * 0.6), z)
    }
    bushAt.push({ x, z, r: 0.25 * size })
  }
  {
    // On the lawn's edge and the back, clear of the house, path and bushes.
    let n = 0
    for (let tries = 0; tries < 120 && n < 6; tries++) {
      const a = prnd() * Math.PI * 2, k = 0.62 + prnd() * 0.25
      const x = CX + Math.cos(a) * LAWN.rx * k, z = CZ + Math.sin(a) * LAWN.rz * k
      if (nearHouse(x, z, 3.2) || bushAt.some((b) => Math.hypot(b.x - x, b.z - z) < 2.2)) continue
      if (n % 2) pine(x, z, 2.4 + prnd() * 1.4)
      else roundTree(x, z, 1.6 + prnd() * 0.8)
      n++
    }
  }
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
    put(new THREE.Mesh(keep(cushionGeometry(0.56, 0.08, 0.56)), seat), 0, 0.45, 0.02)
    const slat = keep(new RoundedBoxGeometry(0.104, 0.64, 0.038, 2, 0.014))
    for (let i = -2; i <= 2; i++) {
      const rail = put(new THREE.Mesh(slat, wood), i * 0.115, 0.69 - Math.abs(i) * 0.015, -0.29)
      rail.rotation.x = -0.22
    }
    const arm = keep(new RoundedBoxGeometry(0.055, 0.045, 0.52, 2, 0.012))
    for (const x of [-0.28, 0.28]) {
      put(new THREE.Mesh(arm, wood), x, 0.60, -0.018)
      put(new THREE.Mesh(keep(new THREE.CylinderGeometry(0.017, 0.022, 0.22, 16)), wood), x, 0.49, 0.19)
    }
    for (const [x, z] of [[-0.27, -0.27], [0.27, -0.27], [-0.27, 0.27], [0.27, 0.27]]) put(new THREE.Mesh(keep(new THREE.BoxGeometry(0.05, 0.38, 0.05)), wood), x, 0.19, z)
  }
  // A bench by the kitchen window.
  const benchSlat = keep(new RoundedBoxGeometry(1.5, 0.05, 0.093, 2, 0.009))
  for (let i = 0; i < 4; i++) add(new THREE.Mesh(benchSlat, wood), 7.8, LAWN_Y + 0.45, -1.56 + i * 0.106)
  for (let i = 0; i < 3; i++) add(new THREE.Mesh(benchSlat, wood), 7.8, LAWN_Y + 0.58 + i * 0.105, -1.18).rotation.x = Math.PI / 2
  for (const x of [7.15, 8.45]) block(0.04, 0.46, 0.045, wood, x, LAWN_Y + 0.60, -1.145)
  for (const x of [7.15, 8.45]) block(0.06, 0.45, 0.4, wood, x, LAWN_Y + 0.225, -1.4)
  // A paved terrace outside the workshop's glass doors.
  block(3.0, 0.06, 1.3, stoneMat, 12.1, LAWN_Y + 0.02, -0.75)
  // The flower bed at the back: earth in a low wooden edge, flowers in it.
  block(3.0, 0.16, 1.0, M(0x4a3426, { roughness: 1 }), 12.1, LAWN_Y + 0.06, -5.9)
  for (const [x, z, w, d] of [[12.1, -5.4, 3.1, 0.06], [12.1, -6.4, 3.1, 0.06], [10.57, -5.9, 0.06, 1.0], [13.63, -5.9, 0.06, 1.0]]) block(w, 0.2, d, wood, x, LAWN_Y + 0.08, z)
  // Flowers: a stalk with two blades at its foot, five petals and a yellow
  // heart, each kind one instanced mesh. The bed at the back is full of them
  // and there are patches by the path, the tree and the house.
  const petalGeo = (() => {
    const parts: THREE.BufferGeometry[] = []
    for (let i = 0; i < 5; i++) {
      const g = new THREE.SphereGeometry(1, 5, 3)
      g.scale(0.034, 0.008, 0.016)
      g.translate(0.03, 0, 0)
      g.rotateY((i / 5) * Math.PI * 2)
      parts.push(g)
    }
    const merged = mergeGeometries(parts)!
    parts.forEach((g) => g.dispose())
    return keep(merged)
  })()
  const stalk = keep(new THREE.CylinderGeometry(0.006, 0.008, 1, 4))
  const stem = M(0x3f6e3a)
  const heartGeo = keep(new THREE.SphereGeometry(0.014, 6, 4))
  const bladeGeo = keep(new THREE.ConeGeometry(0.012, 0.16, 3))
  bladeGeo.translate(0, 0.08, 0)
  const patches: [number, number, number, number, number][] = [
    // x, z, radius, flowers, ground height
    [12.1, -5.9, 1.3, 70, 0.14],
    [1.4, -1.4, 0.9, 26, 0],
    [5.6, -1.6, 0.8, 22, 0],
    [3.3, -3.0, 0.6, 14, 0],
    [9.4, -2.2, 0.9, 24, 0],
    [4.9, -6.6, 0.8, 18, 0],
    [7.0, -4.6, 0.7, 14, 0],
  ]
  const total = patches.reduce((a, p) => a + p[3], 0)
  const palette = [0xe86a8a, 0xf2c14a, 0xb48ae0, 0xf5f0e6, 0xe8804a, 0xd94a4a, 0x7aa8e8].map((c) => new THREE.Color(c))
  const petalMesh = new THREE.InstancedMesh(petalGeo, M(0xffffff, { roughness: 0.6, side: THREE.DoubleSide }), total)
  const heartMesh = new THREE.InstancedMesh(heartGeo, M(0xf0b429, { roughness: 0.7 }), total)
  const stalkMesh = new THREE.InstancedMesh(stalk, stem, total)
  const bladeMesh = new THREE.InstancedMesh(bladeGeo, stem, total * 2)
  {
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    let n = 0
    for (const [px, pz, pr, count, gy] of patches) {
      // A patch is mostly two or three colours, a few strays.
      const main = [prnd() * palette.length | 0, prnd() * palette.length | 0]
      for (let i = 0; i < count; i++) {
        const a = prnd() * Math.PI * 2, r = Math.sqrt(prnd()) * pr
        const x = px + Math.cos(a) * r * (gy ? 1.2 : 1), z = pz + Math.sin(a) * r * (gy ? 0.35 : 1)
        const h = 0.18 + prnd() * 0.22
        const y = LAWN_Y + gy
        m.compose(new THREE.Vector3(x, y + h / 2, z), q.identity(), new THREE.Vector3(1, h, 1))
        stalkMesh.setMatrixAt(n, m)
        e.set((prnd() - 0.5) * 0.5, prnd() * 6, (prnd() - 0.5) * 0.5)
        m.compose(new THREE.Vector3(x, y + h, z), q.setFromEuler(e), new THREE.Vector3(1, 1, 1))
        petalMesh.setMatrixAt(n, m)
        heartMesh.setMatrixAt(n, m)
        petalMesh.setColorAt(n, palette[prnd() < 0.8 ? main[i % 2] : (prnd() * palette.length) | 0].clone().multiplyScalar(0.85 + prnd() * 0.3))
        for (let k = 0; k < 2; k++) {
          e.set((prnd() - 0.5) * 0.6, prnd() * 6, 0.35 + prnd() * 0.4)
          m.compose(new THREE.Vector3(x, y, z), q.setFromEuler(e), new THREE.Vector3(1, 0.6 + prnd() * 0.7, 1))
          bladeMesh.setMatrixAt(n * 2 + k, m)
        }
        n++
      }
    }
  }
  for (const f of [petalMesh, heartMesh, stalkMesh, bladeMesh]) {
    f.castShadow = false
    f.receiveShadow = true
    group.add(f)
  }
  // A low hedge round the garden's far side, with a gap for the path.
  const hedge = M(0x3f6e3a, { flatShading: true })
  block(6.5, 0.7, 0.45, hedge, 3.0, LAWN_Y + 0.35, -7.2)
  block(6.5, 0.7, 0.45, hedge, 11.0, LAWN_Y + 0.35, -7.2)
  block(3.2, 0.7, 0.45, hedge, 15.9, LAWN_Y + 0.35, -7.2)

  // Rain or snow: four strips round the house, so none falls in a room.
  let falling: Falling[] = []
  const strips = [
    { x0: -10, x1: WING.x1 + 10, z0: -16, z1: -0.3 },
    { x0: -10, x1: HOUSE.w + 10, z0: HOUSE.d + 0.3, z1: HOUSE.d + 10 },
    { x0: -10, x1: -0.3, z0: -0.3, z1: HOUSE.d + 0.3 },
    // East of the main block: round the wing, and the corner south of it.
    { x0: WING.x1 + 0.3, x1: WING.x1 + 10, z0: -0.3, z1: WING.z1 + 0.3 },
    { x0: HOUSE.w + 0.3, x1: WING.x1 + 10, z0: WING.z1 + 0.3, z1: HOUSE.d + 0.3 },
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
      return ((x - CX) / WALK.rx) ** 2 + ((z - CZ) / WALK.rz) ** 2 < 1 && !inHouse(x, z, 0.02)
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
