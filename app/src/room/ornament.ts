import * as THREE from 'three'

// Claude's light (the approved mockup): a little sunburst of clay-coloured
// glass on a stem and a walnut base, on her desk by the monitor. Unlit it is
// only an ornament; while Claude writes to her a bulb inside lights it, it
// breathes slowly and throws a warm pool on the desk; while she writes back
// it keeps a faint glow, and when the talk is over it goes dark.
//
// Its origin is the middle of its base; the rays face local +z, into the room.

const CLAY = 0xd97757
const WARM = 0xffb07a
const GLOW = 0xe8653a // the glass lit: still clay, only brighter
const WALNUT = 0x5a3c28
const RAYS = [1, 0.78, 0.92, 0.7, 1, 0.82, 0.95, 0.74, 0.98, 0.8, 0.9, 0.72]
const S = 0.045 // the longest ray
const BASE_H = 0.014
const STEM = 0.05
const CENTRE = BASE_H + STEM + S * 0.9

// Who is writing in her talk with Claude, from the core.
export type ClaudeWriting = '' | 'claude' | 'her'

export class OrnamentProp {
  readonly group = new THREE.Group()
  private glass: THREE.MeshStandardMaterial
  private bulb: THREE.MeshStandardMaterial
  private light: THREE.PointLight
  private owned: { dispose(): void }[] = []
  private want = 0
  private level = 0
  private t = 0

  constructor(surface: THREE.Object3D | undefined, private reduced: boolean) {
    const walnut = new THREE.MeshStandardMaterial({ color: WALNUT, roughness: 0.55 })
    const metal = new THREE.MeshStandardMaterial({ color: 0x9aa3b5, roughness: 0.35, metalness: 0.8 })
    this.glass = new THREE.MeshStandardMaterial({ color: CLAY, roughness: 0.35, transparent: true, opacity: 0.88, emissive: GLOW, emissiveIntensity: 0 })
    this.bulb = new THREE.MeshStandardMaterial({ color: 0xfff1e0, emissive: 0xffe2c4, emissiveIntensity: 0, roughness: 0.2 })
    this.owned.push(walnut, metal, this.glass, this.bulb)
    const add = (geo: THREE.BufferGeometry, m: THREE.Material) => {
      this.owned.push(geo)
      const mesh = new THREE.Mesh(geo, m)
      mesh.castShadow = true
      mesh.receiveShadow = true
      this.group.add(mesh)
      return mesh
    }
    add(new THREE.CylinderGeometry(0.03, 0.034, BASE_H, 32), walnut).position.y = BASE_H / 2
    add(new THREE.CylinderGeometry(0.0025, 0.0025, STEM + S * 0.2, 12), metal).position.y = BASE_H + (STEM + S * 0.2) / 2
    // The rays: rounded glass rods out from the middle, in a plane facing the room.
    RAYS.forEach((k, i) => {
      const a = (i / RAYS.length) * Math.PI * 2 + 0.13
      const len = S * (k - 0.18)
      const ray = add(new THREE.CapsuleGeometry(0.0045, len, 4, 10), this.glass)
      const mid = S * 0.18 + len / 2
      ray.position.set(Math.cos(a) * mid, CENTRE + Math.sin(a) * mid, 0)
      ray.rotation.z = a - Math.PI / 2
    })
    add(new THREE.SphereGeometry(0.009, 16, 12), this.bulb).position.y = CENTRE
    this.light = new THREE.PointLight(WARM, 0, 0.7, 2)
    // Low and in front of the glass, so it lights the desk rather than
    // shining on the monitor's glossy screen.
    this.light.position.set(0, BASE_H + 0.005, 0.1)
    this.group.add(this.light)
    // Turned a little toward the middle of the room.
    this.group.rotation.y = -0.35
    this.group.traverse((o) => { o.raycast = () => {} })
    surface?.add(this.group)
  }

  set(writing: ClaudeWriting) {
    this.want = writing === 'claude' ? 1 : writing === 'her' ? 0.3 : 0
  }

  update(dt: number) {
    this.t += dt
    this.level += (this.want - this.level) * Math.min(1, dt * 2.5)
    const pulse = this.want === 1 && !this.reduced ? 0.85 + 0.15 * Math.sin(this.t * 1.6) : 1
    const on = this.level * pulse
    this.glass.emissiveIntensity = on * 0.7
    this.bulb.emissiveIntensity = on * 2
    // Left in the scene at nothing rather than hidden: a light coming and
    // going makes every material compile again.
    this.light.intensity = on * 0.3
  }

  dispose() {
    this.group.removeFromParent()
    for (const o of this.owned) o.dispose()
  }
}
