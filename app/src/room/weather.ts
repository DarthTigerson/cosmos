import * as THREE from 'three'
import type { RoomView, Sun } from '../types'
import { cloudNoise, skyFragment, skyVertex } from './skyShader'
import { seeded } from './textures'

// What is outside her window: the hour and the weather decide the colour of
// the sky, what falls through it and how the light comes into the room.

export type Outside = NonNullable<RoomView['outside']>
export type SkyKind = Outside['sky']

// How much cloud there is, 0 to 1: it dims the sun and greys the sky.
const COVER: Record<SkyKind, number> = { clear: 0, cloudy: 0.45, overcast: 1, fog: 0.9, drizzle: 0.85, rain: 1, snow: 0.95, storm: 1 }
// The real cloud cover, where it is known, for the skies that are only
// cloud; rain, snow, fog and storm keep their own.
export const coverOf = (sky: SkyKind, pct?: number) =>
  pct !== undefined && (sky === 'clear' || sky === 'cloudy' || sky === 'overcast') ? Math.min(1, Math.max(0, pct / 100)) : COVER[sky]

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export interface Phase {
  // 0 is full night, 1 is full day. Dawn and dusk are the ramps between.
  day: number
  // 0 to 1: how much of a low, warm sunrise or sunset glow there is.
  warm: number
  hour: number
  // When the sun rises and sets that day, as local hours.
  sun: Sun
}

// Before the real times are known: a mild day.
const NO_SUN: Sun = { rise: 7, set: 19.25 }

// Dawn is the hour round sunrise and dusk the hours round sunset, at the
// times they really are where the user lives; the ramps blend, nothing
// snaps.
export function phaseAt(hour: number, sun: Sun = NO_SUN): Phase {
  const h = ((hour % 24) + 24) % 24
  const [d0, d1, n0, n1] = [sun.rise - 1, sun.rise + 1, sun.set - 1.25, sun.set + 1.25]
  const day = sun.set - sun.rise >= 23.9 ? 1 : sun.set <= sun.rise ? 0 : Math.min(smooth(d0, d1, h), 1 - smooth(n0, n1, h))
  const warm = h >= d0 && h <= d1 ? Math.sin((Math.PI * (h - d0)) / (d1 - d0)) : h >= n0 && h <= n1 ? Math.sin((Math.PI * (h - n0)) / (n1 - n0)) : 0
  return { day, warm, hour: h, sun }
}

// Where the sun is in the sky at this hour, as a unit vector from the room
// (+x east, -z south, y up): the dome draws the disc here and the room's
// light comes from here, so the two agree. The moon stands high in the south.
export function sunAt(p: Phase, out = new THREE.Vector3()): THREE.Vector3 {
  const k = Math.min(1, Math.max(0, (p.hour - (p.sun.rise - 1)) / (p.sun.set - p.sun.rise + 2.25)))
  return out.set(Math.cos(Math.PI * k), 0.05 + Math.sin(Math.PI * k) * 0.75, -Math.sin(Math.PI * k) * 0.8).normalize()
}
export const MOON_DIR = new THREE.Vector3(0.35, 0.6, -0.72).normalize()

export class SkyDome {
  readonly group = new THREE.Group()
  private field = cloudNoise()
  private geometry = new THREE.SphereGeometry(250, 48, 24)
  private material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, toneMapped: false,
    vertexShader: skyVertex, fragmentShader: skyFragment,
    uniforms: {
      field: { value: this.field }, drift: { value: new THREE.Vector2() },
      sunDir: { value: new THREE.Vector3() }, moonDir: { value: MOON_DIR },
      haze: { value: new THREE.Color(0xcfe3f2) }, day: { value: 1 }, warm: { value: 0 },
      cover: { value: 0 }, mist: { value: 0 }, storm: { value: 0 }, snow: { value: 0 }, flash: { value: 0 },
    },
  })

  constructor() {
    const dome = new THREE.Mesh(this.geometry, this.material)
    dome.renderOrder = 999
    dome.raycast = () => {}
    this.group.add(dome)
  }

  paint(p: Phase, sky: SkyKind, cover: number) {
    const u = this.material.uniforms
    u.day.value = p.day
    u.warm.value = p.warm
    u.cover.value = cover
    u.mist.value = sky === 'fog' ? 1 : 0
    u.storm.value = sky === 'storm' ? 1 : sky === 'rain' ? 0.65 : sky === 'drizzle' ? 0.35 : 0
    u.snow.value = sky === 'snow' ? 1 : 0
    sunAt(p, u.sunDir.value)
  }

  update(dt: number, wind: number, bearing: number, haze: THREE.Color, flash: number) {
    const u = this.material.uniforms
    const speed = dt * (0.00015 + Math.min(wind, 100) * 0.000035)
    const angle = THREE.MathUtils.degToRad(bearing)
    u.drift.value.x += speed * Math.sin(angle)
    u.drift.value.y += speed * Math.cos(angle)
    u.haze.value.copy(haze)
    u.flash.value = flash
  }

  follow(camera: THREE.Camera) {
    this.group.position.copy(camera.position)
  }

  dispose() {
    this.field.dispose()
    this.geometry.dispose()
    this.material.dispose()
  }
}

// What falls past the window: rain as short streaks, snow as drifting
// flakes. All of it lives in a small box just outside the glass, so the
// whole system is a few hundred points.
export interface Falling {
  object: THREE.Object3D
  update(dt: number, t: number): void
  dispose(): void
}

export interface Box {
  x0: number
  x1: number
  y0: number
  y1: number
  z0: number
  z1: number
}

export function makeRain(box: Box, count: number, wind: number, slow: number, len = 0.07): Falling {
  const pos = new Float32Array(count * 6)
  const drops: { x: number; y: number; z: number; v: number }[] = []
  const rnd = seeded(31)
  for (let i = 0; i < count; i++) drops.push({ x: box.x0 + rnd() * (box.x1 - box.x0), y: box.y0 + rnd() * (box.y1 - box.y0), z: box.z1 - rnd() * (box.z1 - box.z0), v: 2.4 + rnd() * 1.4 })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  const mat = new THREE.LineBasicMaterial({ color: 0xaec4e0, transparent: true, opacity: 0.55 })
  const lines = new THREE.LineSegments(geo, mat)
  lines.frustumCulled = false
  // The wind leans the rain over, toward +x.
  const lean = Math.min(1.2, wind / 45)
  const update = (dt: number) => {
    for (let i = 0; i < count; i++) {
      const d = drops[i]
      d.y -= d.v * dt * slow
      d.x += d.v * lean * 0.5 * dt * slow
      if (d.y < box.y0) {
        d.y = box.y1
        d.x = box.x0 + rnd() * (box.x1 - box.x0)
      }
      if (d.x > box.x1) d.x = box.x0
      pos.set([d.x, d.y, d.z, d.x - lean * len * 0.5, d.y + len, d.z], i * 6)
    }
    geo.attributes.position.needsUpdate = true
  }
  update(0)
  return { object: lines, update, dispose: () => { geo.dispose(); mat.dispose() } }
}

export function makeSnow(box: Box, count: number, slow: number, size = 0.022): Falling {
  const pos = new Float32Array(count * 3)
  const rnd = seeded(43)
  const seedX: number[] = []
  const y: number[] = []
  for (let i = 0; i < count; i++) {
    seedX.push(box.x0 + rnd() * (box.x1 - box.x0))
    y.push(box.y0 + rnd() * (box.y1 - box.y0))
    pos[i * 3 + 2] = box.z1 - rnd() * (box.z1 - box.z0)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  const mat = new THREE.PointsMaterial({ color: 0xffffff, size, transparent: true, opacity: 0.9, sizeAttenuation: true })
  const points = new THREE.Points(geo, mat)
  points.frustumCulled = false
  const update = (dt: number, t: number) => {
    for (let i = 0; i < count; i++) {
      y[i] -= (0.16 + (i % 5) * 0.02) * dt * slow
      if (y[i] < box.y0) y[i] = box.y1
      pos[i * 3] = seedX[i] + Math.sin(t * 0.6 * slow + i) * 0.04
      pos[i * 3 + 1] = y[i]
    }
    geo.attributes.position.needsUpdate = true
  }
  update(0, 0)
  return { object: points, update, dispose: () => { geo.dispose(); mat.dispose() } }
}
