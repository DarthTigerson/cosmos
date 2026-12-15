import * as THREE from 'three'
import { HOUSE } from './house'
import { canvasTex, seeded } from './textures'
import { makeRain, makeSnow, type Falling } from './weather'

// Her house stands on a small island in the sea: a lawn round the house,
// a ring of sand, a few rocks and bushes, and water out to the horizon. It
// is built in the plan's frame (house.ts: x to the east, z from the garden
// to the street), as the house is, and turned with it to the room she is in.

// The middle of the house, and how far the lawn and the sand reach from it.
const CX = HOUSE.w / 2
const CZ = HOUSE.d / 2
const LAWN = { rx: 13, rz: 10.5 }
const SAND = { rx: 16, rz: 13 }
// The lawn is just under the floors; the sea a little below the sand.
const LAWN_Y = -0.07
const SEA_Y = -0.45

export interface Island {
  group: THREE.Group
  // The water and the haze over it take the sky's colour (applyWeather).
  sea: THREE.MeshStandardMaterial
  update(dt: number, t: number): void
  // Rain or snow over the island, kept off the house.
  fall(kind: 'rain' | 'snow' | '', count: number, wind: number, slow: number): void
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

  // Clear of the house (and a step round it) and of the doors' paths.
  const nearHouse = (x: number, z: number, m: number) => x > -m && x < HOUSE.w + m && z > -m && z < HOUSE.d + m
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
  for (let tries = 0; tries < 80 && bushes < 9; tries++) {
    const p = onRing(LAWN.rx, LAWN.rz, 0.72 + rnd() * 0.22)
    if (nearHouse(p.x, p.z, 2.6)) continue
    const b = new THREE.Mesh(bushGeo, leafMat)
    const s = 0.45 + rnd() * 0.5
    b.scale.set(s, s * 0.8, s)
    b.position.set(p.x, LAWN_Y + s * 0.6, p.z)
    b.castShadow = b.receiveShadow = true
    group.add(b)
    bushes++
  }

  // Rain or snow: four strips round the house, so none falls in a room.
  let falling: Falling[] = []
  const strips = [
    { x0: -10, x1: HOUSE.w + 10, z0: -10, z1: -0.3 },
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

  return {
    group,
    sea,
    update(dt, t) {
      ripples.offset.set(t * 0.004, t * 0.003)
      for (const f of falling) f.update(dt, t)
    },
    fall,
    dispose() {
      fall('', 0, 0, 1)
      owned.forEach((o) => o.dispose())
    },
  }
}
