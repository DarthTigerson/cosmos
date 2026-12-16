import * as THREE from 'three'
import type { RoomView, Sun } from '../types'
import { canvasTex, seeded } from './textures'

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

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const css = (c: [number, number, number], a = 1) => `rgba(${c[0] | 0}, ${c[1] | 0}, ${c[2] | 0}, ${a})`

const W = 512
const H = 320

// Draws the sky behind the window. Night shows stars and a moon only when
// the sky is clear or broken; clouds, fog and weather cover them.
// For the dome (dome true) the sun, the moon and the hills are left out:
// the sun and moon hang in the dome on their own (SkyDome), and the island
// is real round it.
export function drawSky(g: CanvasRenderingContext2D, p: Phase, sky: SkyKind, cover = COVER[sky], dome = false) {
  const rnd = seeded(11)
  const foggy = sky === 'fog'
  let top = mix(rgb('#0a1230'), rgb('#6fa6d6'), p.day)
  let bottom = mix(rgb('#2a3260'), rgb('#cfe3f2'), p.day)
  // Sunrise and sunset warm the horizon and purple the top.
  top = mix(top, rgb('#5a4a8c'), p.warm * 0.55)
  bottom = mix(bottom, rgb('#f0a070'), p.warm * 0.75)
  // Cloud greys the whole sky; fog washes it pale and flat.
  const grey = mix(rgb('#161b2c'), rgb('#8f98a6'), p.day)
  top = mix(top, grey, cover * 0.75)
  bottom = mix(bottom, mix(grey, rgb('#b4bac4'), 0.35), cover * 0.7)
  if (foggy) {
    const pale = mix(rgb('#262b3b'), rgb('#c9ced6'), p.day)
    top = mix(top, pale, 0.8)
    bottom = mix(bottom, pale, 0.9)
  }
  const gr = g.createLinearGradient(0, 0, 0, H)
  gr.addColorStop(0, css(top))
  gr.addColorStop(1, css(bottom))
  g.fillStyle = gr
  g.fillRect(0, 0, W, H)

  const dark = 1 - p.day
  // Stars and moon, for a night that can be seen.
  if (dark > 0.05 && (sky === 'clear' || sky === 'cloudy')) {
    const veil = dark * (1 - cover * 0.8)
    for (let i = 0; i < 140; i++) {
      g.fillStyle = `rgba(255,255,255,${(0.3 + rnd() * 0.7) * veil})`
      g.fillRect(rnd() * W, rnd() * H * 0.8, 1.5, 1.5)
    }
    g.globalAlpha = dome ? 0 : veil
    g.fillStyle = '#f3ecd6'
    g.beginPath()
    g.arc(W * 0.72, H * 0.28, 22, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = css(top)
    g.beginPath()
    g.arc(W * 0.72 + 9, H * 0.28 - 5, 20, 0, Math.PI * 2)
    g.fill()
    g.globalAlpha = 1
  }
  // The sun, low and orange at the edges of the day, only when clear enough.
  if (!dome && p.day > 0.05 && cover < 0.7) {
    const k = Math.min(1, Math.max(0, (p.hour - (p.sun.rise - 1)) / (p.sun.set - p.sun.rise + 2.25)))
    const sx = W * (0.12 + k * 0.76)
    const sy = H * (0.62 - Math.sin(k * Math.PI) * 0.45)
    const glow = g.createRadialGradient(sx, sy, 2, sx, sy, 70)
    glow.addColorStop(0, `rgba(255, 244, 214, ${0.95 * (1 - cover)})`)
    glow.addColorStop(0.25, `rgba(255, 220, 160, ${0.45 * (1 - cover)})`)
    glow.addColorStop(1, 'rgba(255, 220, 160, 0)')
    g.fillStyle = glow
    g.fillRect(0, 0, W, H)
  }
  // Clouds: a few puffs for cloudy, a full lid for the heavy skies.
  if (cover > 0 && !foggy) {
    const puffs = Math.round(6 + cover * 22)
    const tone = mix(mix(rgb('#2a3048'), rgb('#ffffff'), p.day), grey, cover * 0.7)
    for (let i = 0; i < puffs; i++) {
      const cx = rnd() * W
      const cy = rnd() * H * (cover > 0.8 ? 0.7 : 0.5)
      g.fillStyle = css(tone, 0.28 + cover * 0.4)
      for (let k = 0; k < 5; k++) {
        g.beginPath()
        g.arc(cx + k * 20, cy + (k % 2) * 7, 22 + rnd() * 14, 0, Math.PI * 2)
        g.fill()
      }
    }
    if (cover > 0.8) {
      g.fillStyle = css(grey, 0.35)
      g.fillRect(0, 0, W, H * 0.6)
    }
  }
  if (dome) return
  // Hills, with the lights of the town on a dark evening; snow on top.
  const hill = mix(mix(rgb('#070b1c'), rgb('#3c5b4a'), p.day), grey, cover * 0.3)
  g.fillStyle = css(hill)
  g.beginPath()
  g.moveTo(0, H)
  for (let x = 0; x <= W; x += 32) g.lineTo(x, H - 40 - Math.sin(x * 0.02) * 18 - rnd() * 14)
  g.lineTo(W, H)
  g.fill()
  if (sky === 'snow') {
    g.fillStyle = 'rgba(235, 240, 248, 0.85)'
    g.fillRect(0, H - 30, W, 30)
  }
  if (dark > 0.35) {
    g.globalAlpha = Math.min(1, (dark - 0.35) * 2)
    for (let i = 0; i < 18; i++) {
      g.fillStyle = '#f2c46b'
      g.fillRect(rnd() * W, H - 30 + rnd() * 20, 3, 3)
    }
    g.globalAlpha = 1
  }
  // Fog also hides the far edge: a pale band over the hills.
  if (foggy) {
    const band = g.createLinearGradient(0, H * 0.45, 0, H)
    band.addColorStop(0, 'rgba(210, 215, 222, 0)')
    band.addColorStop(1, css(mix(rgb('#262b3b'), rgb('#cfd4db'), p.day), 0.85))
    g.fillStyle = band
    g.fillRect(0, H * 0.45, W, H * 0.55)
  }
}

export const skyTexture = () => canvasTex(W, H, () => {})

export function paintSky(tex: THREE.CanvasTexture, p: Phase, sky: SkyKind, cover?: number, dome = false) {
  const g = (tex.image as HTMLCanvasElement).getContext('2d')!
  drawSky(g, p, sky, cover, dome)
  tex.needsUpdate = true
}

// The sky all round: a dome that stays with the camera, so turning the view
// turns the sky with the world instead of the picture staying put. Its
// colours, stars and clouds are drawn like the window's sky, twice round;
// the sun and the moon are discs of their own, the sun crossing from the
// east (+x) over the south (-z, where the sunlight comes in from) to the
// west, the moon high in the south.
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
  private tex = skyTexture()
  private sun: THREE.Sprite
  private moon: THREE.Sprite
  private static R = 250

  constructor() {
    this.tex.wrapS = THREE.RepeatWrapping
    this.tex.repeat.x = 2
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(SkyDome.R, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: this.tex, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }),
    )
    const disc = (draw: (g: CanvasRenderingContext2D) => void, size: number) => {
      const t = canvasTex(128, 128, draw)
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, fog: false, depthWrite: false, transparent: true, toneMapped: false }))
      s.scale.setScalar(size)
      return s
    }
    this.sun = disc((g) => {
      const glow = g.createRadialGradient(64, 64, 4, 64, 64, 64)
      glow.addColorStop(0, 'rgba(255, 248, 225, 1)')
      glow.addColorStop(0.18, 'rgba(255, 236, 190, 0.95)')
      glow.addColorStop(0.4, 'rgba(255, 210, 150, 0.35)')
      glow.addColorStop(1, 'rgba(255, 210, 150, 0)')
      g.fillStyle = glow
      g.fillRect(0, 0, 128, 128)
    }, 60)
    this.moon = disc((g) => {
      g.fillStyle = '#f3ecd6'
      g.beginPath()
      g.arc(64, 64, 40, 0, Math.PI * 2)
      g.fill()
      g.globalCompositeOperation = 'destination-out'
      g.beginPath()
      g.arc(82, 52, 36, 0, Math.PI * 2)
      g.fill()
    }, 22)
    for (const o of [dome, this.sun, this.moon]) o.renderOrder = -1000
    this.group.add(dome, this.sun, this.moon)
    this.place(this.moon, MOON_DIR.x, MOON_DIR.y, MOON_DIR.z)
  }

  private place(o: THREE.Object3D, x: number, y: number, z: number) {
    o.position.set(x, y, z).normalize().multiplyScalar(SkyDome.R * 0.9)
  }

  paint(p: Phase, sky: SkyKind, cover: number) {
    paintSky(this.tex, p, sky, cover, true)
    const dark = 1 - p.day
    ;(this.moon.material as THREE.SpriteMaterial).opacity = dark > 0.05 && (sky === 'clear' || sky === 'cloudy') ? dark * (1 - cover * 0.8) : 0
    ;(this.sun.material as THREE.SpriteMaterial).opacity = p.day > 0.05 && cover < 0.7 ? 1 - cover : 0
    const d = sunAt(p)
    this.place(this.sun, d.x, d.y, d.z)
  }

  // Kept centred on the camera, so it is never reached.
  follow(camera: THREE.Camera) {
    this.group.position.copy(camera.position)
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) {
        o.geometry.dispose()
        ;(o.material as THREE.MeshBasicMaterial).map?.dispose()
        ;(o.material as THREE.Material).dispose()
      }
    })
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
