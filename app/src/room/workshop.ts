import * as THREE from 'three'
import type { Model3D } from '../types'
import { buildModel } from './items'

// What her workshop shows of what she makes (the core's workshop view): her
// real 3D model turns in the hologram printer's light, and its newest pictures
// hang on the wall of views. Without a model the printer keeps its stand-in.

const SPHERE = 0.25 // the printer's model fits in a ball this big (0.5 m across)
const EDGE = 0x8ff0ff

// The model as a hologram: its edges and a faint additive fill, in the
// printer's cyan. While she makes it a scanline sweeps up and the model
// forms below it, then it starts over; when she is done it is whole.
export class Hologram {
  private model: THREE.Group | null = null
  private owned: { dispose(): void }[] = []
  private fillMat = new THREE.MeshBasicMaterial({ color: 0x2fc3d9, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  private edgeMat = new THREE.LineBasicMaterial({ color: EDGE, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })
  private plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)
  private line: THREE.Mesh
  private active = false
  private t = 0
  private asked = 0

  constructor(private holo: THREE.Object3D, private standIn: THREE.Object3D[], private size = SPHERE) {
    this.line = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.004, 6, 48), new THREE.MeshBasicMaterial({ color: 0xc8fbff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }))
    this.line.rotation.x = Math.PI / 2
    this.line.visible = false
    this.line.raycast = () => {}
    holo.parent?.add(this.line)
    this.owned.push(this.fillMat, this.edgeMat, this.line.geometry, this.line.material as THREE.Material)
  }

  // Shows the model of picture `id` (null: the stand-in again). `load` is how
  // the model's triangles are fetched; a failed fetch leaves things as they are.
  set(id: number | null, load: ((id: number) => Promise<Model3D>) | null) {
    const ask = ++this.asked
    if (id === null || !load) return this.clear()
    load(id)
      .then((m) => {
        if (ask === this.asked) this.show(m)
      })
      .catch((e) => console.warn(`Her workshop: could not load the model: ${(e as Error).message}`))
  }

  // For the lab: a model already in hand.
  show(m: Model3D) {
    this.clear(false)
    const b = buildModel(m, 1)
    const wrap = b.group
    const geos: THREE.BufferGeometry[] = []
    wrap.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      ;(mesh.material as THREE.Material).dispose()
      mesh.material = this.fillMat
      mesh.castShadow = mesh.receiveShadow = false
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 25), this.edgeMat)
      geos.push(edges.geometry)
      mesh.add(edges)
    })
    // Fitted in the ball, its middle at the middle of the light.
    wrap.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(wrap)
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const k = sphere.radius > 1e-6 ? this.size / sphere.radius : 1
    const holder = new THREE.Group()
    wrap.position.sub(sphere.center)
    holder.add(wrap)
    holder.scale.setScalar(k)
    holder.traverse((o) => { o.raycast = () => {} })
    this.holo.add(holder)
    this.model = holder
    this.owned.push(...b.owned.filter((x) => !(x instanceof THREE.MeshStandardMaterial)), ...geos)
    for (const o of this.standIn) o.visible = false
    this.applyClip()
  }

  // The model's holder is shown or not (the chair shows it only while she builds).
  setHolder(on: boolean) {
    if (this.model) this.model.visible = on
  }

  private clear(back = true) {
    if (this.model) this.holo.remove(this.model)
    this.model = null
    if (back) for (const o of this.standIn) o.visible = true
    this.line.visible = false
  }

  // She is making it (or not): it forms in front of her.
  setActive(on: boolean) {
    this.active = on
    this.applyClip()
  }

  private applyClip() {
    const on = this.active && !!this.model
    this.fillMat.clippingPlanes = this.edgeMat.clippingPlanes = on ? [this.plane] : null
    this.fillMat.needsUpdate = this.edgeMat.needsUpdate = true
    if (!on) this.line.visible = false
  }

  update(dt: number, reduced: boolean) {
    this.t += dt
    if (!this.model || !this.active) return
    // The sweep climbs the 0.5 m ball in about 3 s, holds a moment, restarts.
    const cycle = 4
    const k = reduced ? 0.7 : Math.min(1, (this.t % cycle) / 3)
    const y = this.holo.getWorldPosition(new THREE.Vector3()).y - this.size * 1.05 + k * this.size * 2.1
    this.plane.constant = y
    this.line.visible = true
    this.line.position.set(this.holo.position.x, this.holo.position.y - this.size * 1.05 + k * this.size * 2.1, this.holo.position.z)
    this.line.scale.setScalar(this.size / SPHERE)
    ;(this.line.material as THREE.MeshBasicMaterial).opacity = k >= 1 ? 0 : 0.9
    // A little flicker while it forms.
    this.edgeMat.opacity = reduced ? 0.8 : 0.7 + Math.random() * 0.25
  }

  dispose() {
    this.clear(false)
    this.line.removeFromParent()
    this.owned.forEach((o) => o.dispose())
  }
}

// The wall of views: five panels, each her newest picture of the build; panels
// with no picture keep the drawn placeholder box.
export class ViewsWall {
  private base: HTMLCanvasElement
  private asked = 0

  constructor(private tex: THREE.CanvasTexture) {
    const c = tex.image as HTMLCanvasElement
    this.base = document.createElement('canvas')
    this.base.width = c.width
    this.base.height = c.height
    this.base.getContext('2d')!.drawImage(c, 0, 0)
  }

  // ids: picture ids, oldest first. `url` turns one into an address an <img>
  // can load without tainting the canvas (a blob URL), or null.
  set(ids: number[], url: ((id: number) => Promise<string | null>) | null) {
    const ask = ++this.asked
    const draw = (imgs: (HTMLImageElement | null)[]) => {
      const c = this.tex.image as HTMLCanvasElement
      const g = c.getContext('2d')!
      g.drawImage(this.base, 0, 0)
      imgs.forEach((img, i) => {
        if (!img) return
        const x0 = 14 + i * 202, y0 = 24, pw = 186, ph = 208
        g.fillStyle = '#071319'
        g.fillRect(x0, y0, pw, ph)
        const s = Math.min(pw / img.width, ph / img.height)
        g.drawImage(img, x0 + (pw - img.width * s) / 2, y0 + (ph - img.height * s) / 2, img.width * s, img.height * s)
        g.strokeStyle = 'rgba(95, 227, 242, 0.55)'
        g.lineWidth = 2
        g.strokeRect(x0, y0, pw, ph)
      })
      this.tex.needsUpdate = true
    }
    const newest = ids.slice(-5)
    if (!newest.length || !url) return draw([])
    const imgs: (HTMLImageElement | null)[] = newest.map(() => null)
    newest.forEach((id, i) => {
      void url(id)
        .then((u) => {
          if (!u) return
          const img = new Image()
          img.onload = () => {
            if (ask !== this.asked) return
            imgs[i] = img
            draw(imgs)
          }
          img.src = u
        })
        .catch(() => {})
    })
  }
}
