import * as THREE from 'three'
import type { MindParts } from './furniture'
import { Hologram } from './workshop'

// Her mind chair alive. Sitting, the seat tips back about 30 degrees over a
// second and a half, the palm pads and the ring on the base light, and what she
// thinks shows above her: the model of the build turning (forming while it is
// made) and the step she is on as glowing words; with no build, slow rings and
// points of thought. A thing she reaches for by thought is answered by a pulse
// of light from the chair to it.

export const RECLINE = 0.52 // radians, about 30 degrees
const CYAN = 0x8ff0ff

const smooth = (k: number) => {
  const x = Math.max(0, Math.min(1, k))
  return x * x * (3 - 2 * x)
}

// A soft round glow, drawn once.
function glowTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  r.addColorStop(0, 'rgba(220,255,255,1)')
  r.addColorStop(0.3, 'rgba(95,227,242,0.6)')
  r.addColorStop(1, 'rgba(95,227,242,0)')
  g.fillStyle = r
  g.fillRect(0, 0, 64, 64)
  return new THREE.CanvasTexture(c)
}

export class MindChair {
  // 0 upright, 1 tipped back.
  tilt = 0
  // How lit the pads, the ring and the hologram are, 0 to 1.
  lit = 0
  readonly model: Hologram
  private abstract = new THREE.Group()
  private points: THREE.Points
  private rings: THREE.Mesh[] = []
  private text: THREE.Sprite
  private textTex: THREE.CanvasTexture
  private shown = ''
  private t = 0
  private owned: { dispose(): void }[] = []
  private glow = glowTexture()
  private pulses: { line: THREE.Line; dot: THREE.Sprite; flare: THREE.Sprite; age: number; from: THREE.Vector3; to: THREE.Vector3 }[] = []
  private building = false

  constructor(private m: MindParts, private scene: THREE.Scene, public reduced: boolean) {
    this.model = new Hologram(m.holo, [], 0.3)
    // The abstract shape of her thinking: three rings and a swarm of points.
    const ringMat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
    this.owned.push(ringMat)
    for (let i = 0; i < 3; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.16 + i * 0.07, 0.003, 6, 56), ringMat)
      r.rotation.set(i * 1.05, i * 0.7, 0)
      this.owned.push(r.geometry)
      this.rings.push(r)
      this.abstract.add(r)
    }
    const n = 46
    const pos = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      const a = i * 2.399963, b = Math.acos(1 - (2 * (i + 0.5)) / n), r = 0.14 + ((i * 7) % 11) * 0.02
      pos.set([Math.cos(a) * Math.sin(b) * r, Math.cos(b) * r, Math.sin(a) * Math.sin(b) * r], i * 3)
    }
    const pg = new THREE.BufferGeometry()
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    const pm = new THREE.PointsMaterial({ color: CYAN, size: 0.02, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
    this.points = new THREE.Points(pg, pm)
    this.owned.push(pg, pm)
    this.abstract.add(this.points)
    m.holo.add(this.abstract)
    // The step she is on, as words in the air above the hologram.
    const c = document.createElement('canvas')
    c.width = 768
    c.height = 256
    this.textTex = new THREE.CanvasTexture(c)
    this.textTex.colorSpace = THREE.SRGBColorSpace
    this.text = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.textTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    this.text.scale.set(1.05, 0.35, 1)
    this.text.position.set(0, 0.5, 0)
    this.text.visible = false
    m.holo.add(this.text)
    this.owned.push(this.textTex, this.text.material, this.glow)
    // Light is not something to pick or to block a ray.
    m.holo.traverse((o) => { o.raycast = () => {} })
    m.holo.visible = false
  }

  // Told whether a build is running (the model shows) or not (the shape).
  setBuilding(on: boolean) {
    this.building = on
  }

  // The step she is on, drawn as glowing wrapped words in 2 or 3 lines.
  setThought(text: string) {
    if (text === this.shown) return
    this.shown = text
    const c = this.textTex.image as HTMLCanvasElement
    const g = c.getContext('2d')!
    g.clearRect(0, 0, c.width, c.height)
    this.text.visible = !!text
    if (!text) return
    g.font = '600 34px ui-sans-serif, system-ui, sans-serif'
    g.textAlign = 'center'
    g.fillStyle = '#c8fbff'
    g.shadowColor = '#2fc3d9'
    g.shadowBlur = 14
    const words = text.replace(/\s+/g, ' ').trim().split(' ')
    const lines: string[] = []
    let cur = ''
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w
      if (g.measureText(next).width > c.width - 60 && cur) {
        lines.push(cur)
        cur = w
      } else cur = next
    }
    if (cur) lines.push(cur)
    // Three lines at most: the rest is cut with a dash of dots.
    const keep = lines.slice(0, 3)
    if (lines.length > 3) keep[2] = keep[2].replace(/\s*\S*$/, '') + ' ...'
    const y0 = c.height / 2 - ((keep.length - 1) * 44) / 2 + 12
    keep.forEach((l, i) => g.fillText(l, c.width / 2, y0 + i * 44))
    this.textTex.needsUpdate = true
  }

  // A pulse of light from the chair to a point in the world (a thing she
  // reached for), about a second, and a flare on the thing itself.
  pulse(to: THREE.Vector3) {
    const from = this.m.emitter.getWorldPosition(new THREE.Vector3())
    const geo = new THREE.BufferGeometry().setFromPoints([from, to])
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: CYAN, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }))
    const mk = (size: number) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }))
      s.scale.setScalar(size)
      return s
    }
    const dot = mk(0.22), flare = mk(0.5)
    line.renderOrder = dot.renderOrder = flare.renderOrder = 999
    line.raycast = dot.raycast = flare.raycast = () => {}
    this.scene.add(line, dot, flare)
    this.pulses.push({ line, dot, flare, age: 0, from, to: to.clone() })
  }

  update(dt: number, seated: boolean, thinking: boolean) {
    this.t += dt
    const fade = this.reduced ? 3 : 1
    // The seat tips back over about 1.5 s with her on it, and comes upright again.
    const rate = dt / 1.5
    this.tilt = seated ? Math.min(1, this.tilt + rate) : Math.max(0, this.tilt - rate)
    const travel = smooth(this.tilt)
    this.m.seat.rotation.x = -RECLINE * travel
    this.m.footrest.rotation.x = -0.60 * travel
    this.m.headrest.position.y = 0.69 + 0.065 * travel
    // The light comes up in about a second once she sits, and goes when she gets up.
    this.lit = seated ? Math.min(1, this.lit + dt * fade) : Math.max(0, this.lit - dt * fade)
    const pulse = this.reduced || !thinking ? 0 : 0.5 + 0.5 * Math.sin(this.t * 2.2)
    const pads = this.lit * (1.6 + pulse * 1.2)
    for (const mat of this.m.padMats) mat.emissiveIntensity = pads
    this.m.ringMat.emissiveIntensity = this.lit * 2.2
    // The hologram.
    this.m.holo.visible = this.lit > 0.02
    this.m.holo.scale.setScalar(smooth(this.lit))
    this.m.holo.position.y = 1.55 + (this.reduced ? 0 : Math.sin(this.t * 1.1) * 0.025)
    this.abstract.visible = !this.building && this.lit > 0.02
    if (this.abstract.visible && !this.reduced) {
      this.rings.forEach((r, i) => {
        r.rotation.x += dt * (0.25 + i * 0.12)
        r.rotation.y += dt * (0.18 - i * 0.07)
      })
      this.points.rotation.y += dt * 0.2
      this.points.rotation.x += dt * 0.05
    }
    if (this.building) this.model.update(dt, this.reduced)
    this.model.setHolder(this.building)
    // Pulses.
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i]
      p.age += dt
      const k = p.age / 1.1
      if (k >= 1) {
        this.scene.remove(p.line, p.dot, p.flare)
        p.line.geometry.dispose()
        ;(p.line.material as THREE.Material).dispose()
        ;(p.dot.material as THREE.Material).dispose()
        ;(p.flare.material as THREE.Material).dispose()
        this.pulses.splice(i, 1)
        continue
      }
      const out = this.reduced ? 1 : smooth(k / 0.7)
      p.dot.position.lerpVectors(p.from, p.to, out)
      ;(p.line.material as THREE.LineBasicMaterial).opacity = 0.7 * Math.sin(Math.PI * k)
      ;(p.dot.material as THREE.SpriteMaterial).opacity = this.reduced ? 0 : Math.min(1, 1 - Math.max(0, (k - 0.7) / 0.3))
      p.flare.position.copy(p.to)
      ;(p.flare.material as THREE.SpriteMaterial).opacity = Math.max(0, Math.sin(Math.PI * Math.max(0, (k - 0.5) / 0.5)))
    }
  }

  dispose() {
    for (const p of this.pulses) {
      this.scene.remove(p.line, p.dot, p.flare)
      p.line.geometry.dispose()
    }
    this.model.dispose()
    this.owned.forEach((o) => o.dispose())
  }
}
