import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { canvasTex, seeded } from './textures'

// Indoor plants, built from real leaf shapes: a leaf is a bent, folded strip
// whose outline is the species' own, with its veins (and a monstera's slits)
// drawn on a canvas. Each plant merges its leaves into one mesh and its
// stems into another, so a whole plant costs four draw calls.

export type PlantKind = 'monstera' | 'fiddle' | 'snake' | 'pilea'

// Half the width of a leaf, 0..1, at t along it (0 the stalk, 1 the tip).
const OUTLINE: Record<PlantKind, (t: number) => number> = {
  // Heart-shaped at the base, pointed at the tip.
  monstera: (t) => Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.8),
  // Wide above the middle, like a violin.
  fiddle: (t) => Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 0.85) * (0.75 + 0.25 * t),
  // A sword: quickly full, then tapering to a point.
  snake: (t) => Math.min(1, 0.45 + t * 5) * Math.pow(Math.max(0, 1 - Math.pow(t, 2.6)), 0.7),
  pilea: (t) => Math.pow(Math.sin(Math.PI * t), 0.55),
}

// A leaf of length 1 and half-width `half`: stalk end at the origin, tip
// along +y, face toward +z. It bends down along its length and its sides
// droop from the midrib.
function leafGeometry(kind: PlantKind, half: number, bend: number) {
  const ROWS = 16
  const COLS = [-1, -0.5, 0, 0.5, 1]
  const pos: number[] = []
  const uv: number[] = []
  const index: number[] = []
  for (let r = 0; r <= ROWS; r++) {
    const t = r / ROWS
    const w = OUTLINE[kind](t) * half
    for (let c = 0; c < COLS.length; c++) {
      const s = COLS[c]
      pos.push(s * w, t, -bend * t * t - Math.abs(s) * w * 0.35)
      uv.push((s + 1) / 2, t)
    }
  }
  const n = COLS.length
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c
      index.push(a, a + 1, a + n, a + 1, a + n + 1, a + n)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setIndex(index)
  geo.computeVertexNormals()
  return geo
}

const mats = new Map<string, THREE.Material>()
const share = <T extends THREE.Material>(key: string, make: () => T) => {
  let m = mats.get(key)
  if (!m) mats.set(key, (m = make()))
  return m as T
}

// What a leaf looks like on its face: colour, midrib and side veins; the
// monstera has slits cut in from its edge (transparent, alpha-tested).
function leafMaterial(kind: PlantKind) {
  return share('leaf-' + kind, () => {
    const dark = { monstera: '#2c6a3a', fiddle: '#3c7a35', snake: '#2f5a3a', pilea: '#5a9a45' }[kind]
    const light = { monstera: '#4c9650', fiddle: '#6aa648', snake: '#5d8a58', pilea: '#86bf5a' }[kind]
    const rnd = seeded(5)
    const tex = canvasTex(128, 256, (g, w, h) => {
      const grad = g.createLinearGradient(0, 0, w, 0)
      grad.addColorStop(0, dark)
      grad.addColorStop(0.5, light)
      grad.addColorStop(1, dark)
      g.fillStyle = grad
      g.fillRect(0, 0, w, h)
      g.lineCap = 'round'
      if (kind === 'snake') {
        // Dark cross-bands, and a pale yellow edge.
        for (let i = 0; i < 26; i++) {
          g.fillStyle = `rgba(20, 50, 30, ${0.12 + rnd() * 0.18})`
          g.fillRect(0, rnd() * h, w, 2 + rnd() * 5)
        }
        g.fillStyle = '#c9c36a'
        g.fillRect(0, 0, 7, h)
        g.fillRect(w - 7, 0, 7, h)
      } else {
        g.strokeStyle = 'rgba(210, 235, 170, 0.75)'
        g.lineWidth = 4
        g.beginPath()
        g.moveTo(w / 2, h)
        g.lineTo(w / 2, 0)
        g.stroke()
        g.lineWidth = 1.6
        g.strokeStyle = 'rgba(200, 230, 160, 0.4)'
        const veins = kind === 'pilea' ? 4 : 9
        for (let i = 0; i < veins; i++) {
          const y = h - ((i + 0.7) / (veins + 0.5)) * h
          for (const s of [-1, 1]) {
            g.beginPath()
            g.moveTo(w / 2, y)
            g.quadraticCurveTo(w / 2 + s * w * 0.25, y - h * 0.03, w / 2 + s * w * 0.5, y - h * 0.09)
            g.stroke()
          }
        }
      }
      if (kind === 'monstera') {
        // Slits in from the edge, the way a monstera's leaf is cut.
        g.globalCompositeOperation = 'destination-out'
        g.fillStyle = '#000'
        for (const y of [0.2, 0.34, 0.48, 0.62, 0.76]) {
          for (const s of [-1, 1]) {
            const x0 = s < 0 ? -2 : w + 2
            const y0 = (1 - y) * h
            g.beginPath()
            g.moveTo(x0, y0 - 8)
            g.lineTo(w / 2 + s * w * 0.3, y0 + 6)
            g.lineTo(x0, y0 + 10)
            g.closePath()
            g.fill()
          }
        }
        g.globalCompositeOperation = 'source-over'
      }
    })
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side: THREE.DoubleSide, alphaTest: kind === 'monstera' ? 0.5 : 0 })
  })
}

const stemMat = () => share('stem', () => new THREE.MeshStandardMaterial({ color: 0x5a7a3a, roughness: 0.7 }))
const trunkMat = () => share('trunk', () => new THREE.MeshStandardMaterial({ color: 0x8a6c4a, roughness: 0.8 }))
const soilMat = () => share('soil', () => new THREE.MeshStandardMaterial({ color: 0x2e2018, roughness: 1 }))
const potMat = (kind: PlantKind) => {
  const color = { monstera: 0xd9d2c2, fiddle: 0xb9643c, snake: 0x3e4651, pilea: 0xe8e0cf }[kind]
  return share('pot-' + kind, () => new THREE.MeshStandardMaterial({ color, roughness: 0.6 }))
}

// A pot as a lathe: a rim, and the inside going down to the soil.
function potGeometry(r: number, h: number) {
  const pts = [
    [0.001, 0], [r * 0.7, 0], [r * 0.74, 0.012], [r * 0.9, h * 0.5], [r, h - 0.012], [r * 1.04, h], [r * 0.93, h], [r * 0.92, h - 0.02], [r * 0.9, h - 0.05], [0.001, h - 0.05],
  ].map(([x, y]) => new THREE.Vector2(x, y))
  return new THREE.LatheGeometry(pts, 40)
}

// A thin curved stalk from a to b, bowing out and up, as a tube.
function stalk(a: THREE.Vector3, b: THREE.Vector3, bow: THREE.Vector3, radius: number) {
  const mid = a.clone().lerp(b, 0.5).add(bow)
  const curve = new THREE.CatmullRomCurve3([a, mid, b])
  const geo = new THREE.TubeGeometry(curve, 6, radius, 5, false)
  return geo
}

const frame = (dir: THREE.Vector3) => {
  // A leaf's own axes: y along `dir`, its face up as far as it can be.
  const y = dir.clone().normalize()
  const up = new THREE.Vector3(0, 1, 0)
  const z = up.clone().sub(y.clone().multiplyScalar(up.dot(y)))
  if (z.lengthSq() < 1e-4) z.set(0, 0, 1)
  z.normalize()
  const x = new THREE.Vector3().crossVectors(y, z)
  return new THREE.Matrix4().makeBasis(x, y, z)
}

// A plant standing on the floor (or a sill) at the group's origin, in a pot
// of its own. `size` scales everything.
export function makePlant(kind: PlantKind, seed: number, size = 1): THREE.Group {
  const rnd = seeded(seed * 97 + 13)
  const group = new THREE.Group()
  const potR = kind === 'pilea' ? 0.07 : kind === 'fiddle' ? 0.19 : kind === 'snake' ? 0.14 : 0.17
  const potH = kind === 'pilea' ? 0.12 : kind === 'fiddle' ? 0.34 : kind === 'snake' ? 0.26 : 0.3
  const pot = new THREE.Mesh(potGeometry(potR, potH), potMat(kind))
  pot.castShadow = pot.receiveShadow = true
  group.add(pot)
  // Soil sits a little below the rim, clear of the pot's own floor.
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(potR * 0.9, potR * 0.9, 0.012, 20), soilMat())
  soil.position.y = potH - 0.032
  soil.receiveShadow = true
  group.add(soil)
  const top = potH - 0.026

  const leaves: THREE.BufferGeometry[] = []
  const stems: THREE.BufferGeometry[] = []
  const trunks: THREE.BufferGeometry[] = []
  const addLeaf = (at: THREE.Vector3, dir: THREE.Vector3, len: number, half: number, bend: number, twist = 0) => {
    const g = leafGeometry(kind, half, bend)
    g.scale(len, len, len)
    if (twist) g.rotateY(twist)
    g.applyMatrix4(frame(dir).setPosition(at))
    leaves.push(g)
  }
  const polar = (a: number, elev: number) => new THREE.Vector3(Math.cos(a) * Math.cos(elev), Math.sin(elev), Math.sin(a) * Math.cos(elev))

  if (kind === 'monstera') {
    const count = 9
    for (let i = 0; i < count; i++) {
      const a = i * 2.4 + rnd() * 0.5
      const reach = 0.08 + (i % 3) * 0.06 + rnd() * 0.05
      const height = 0.3 + (i / count) * 0.3 + rnd() * 0.08
      const base = new THREE.Vector3(Math.cos(a) * 0.02, top, Math.sin(a) * 0.02)
      const tip = new THREE.Vector3(Math.cos(a) * reach, top + height, Math.sin(a) * reach)
      stems.push(stalk(base, tip, new THREE.Vector3(-Math.cos(a) * 0.01, 0, -Math.sin(a) * 0.01), 0.006))
      // The leaf hangs out from the tip of its stalk, drooping.
      const len = 0.24 + rnd() * 0.08
      addLeaf(tip, polar(a + (rnd() - 0.5) * 0.4, 0.2 + rnd() * 0.3), len, 0.55, 0.45)
    }
  } else if (kind === 'fiddle') {
    const trunkH = 0.85
    const base = new THREE.Vector3(0, top, 0)
    const tip = new THREE.Vector3(0.03, top + trunkH, -0.02)
    trunks.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([base, new THREE.Vector3(0.025, top + trunkH * 0.5, 0.01), tip]), 8, 0.017, 6, false))
    for (let i = 0; i < 26; i++) {
      const t = 0.28 + (i / 25) * 0.72
      const a = i * 2.4 + rnd() * 0.4
      const at = new THREE.Vector3(0.03 * t, top + trunkH * t, -0.02 * t)
      const len = (0.34 - t * 0.12) * (0.85 + rnd() * 0.3)
      addLeaf(at, polar(a, 0.3 + (1 - t) * 0.3 + rnd() * 0.2), len, 0.62, 0.4)
    }
    // A leaf crowning the top.
    addLeaf(tip, new THREE.Vector3(0.1, 1, 0), 0.2, 0.5, 0.2)
  } else if (kind === 'snake') {
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4 + rnd()
      const r = 0.015 + (i % 3) * 0.025
      const len = 0.42 + (i % 4) * 0.12 + rnd() * 0.08
      const at = new THREE.Vector3(Math.cos(a) * r, top - 0.01, Math.sin(a) * r)
      const lean = polar(a, 1.25 + rnd() * 0.25)
      addLeaf(at, lean, len, 0.14, 0.05, (rnd() - 0.5) * 0.6)
    }
  } else {
    for (let i = 0; i < 11; i++) {
      const a = i * 2.4 + rnd() * 0.4
      const reach = 0.02 + (i % 3) * 0.025
      const height = 0.07 + (i % 4) * 0.025 + rnd() * 0.02
      const base = new THREE.Vector3(Math.cos(a) * 0.01, top, Math.sin(a) * 0.01)
      const tip = new THREE.Vector3(Math.cos(a) * reach, top + height, Math.sin(a) * reach)
      stems.push(stalk(base, tip, new THREE.Vector3(0, 0, 0), 0.0025))
      addLeaf(tip, polar(a, 0.9), 0.05 + rnd() * 0.02, 0.95, 0.1)
    }
  }

  const add = (geos: THREE.BufferGeometry[], m: THREE.Material, cast: boolean) => {
    if (!geos.length) return
    const mesh = new THREE.Mesh(mergeGeometries(geos)!, m)
    mesh.castShadow = cast
    mesh.receiveShadow = true
    group.add(mesh)
    geos.forEach((g) => g.dispose())
  }
  add(stems, stemMat(), false)
  add(trunks, trunkMat(), true)
  add(leaves, leafMaterial(kind), true)
  group.scale.setScalar(size)
  return group
}
