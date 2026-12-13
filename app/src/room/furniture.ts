import * as THREE from 'three'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import { rugTexture, screenTexture, seeded, wallTexture, woodTexture } from './textures'
import { skyTexture } from './weather'
import { ARMCHAIR, DEFAULT_PLACE, PLACES, type Place, sideOf } from './places'
import { Shelf } from './shelf'

// Everything in her room, built once. Units are metres, x to the right, z
// toward the viewer, y up. The back wall is along z = 0 and the left wall
// along x = 0. Each pickable thing is a group whose userData.id is its id.
// The movable ones are built with their back at local -z (see places.ts) and
// are put in the room only by their place; what belongs to an object is its
// child and travels with it.

export const ROOM_W = 6
export const ROOM_D = 4.6
export const ROOM_H = 2.5
// How far her desk (and what is on it) is lowered from a full-size one.
export const DESK_DROP = 0.14
export const WINDOW = { x0: 3.15, x1: 4.55, y0: 0.95, y1: 2.05 }

// A wall of the room: it fades out when the camera is on its outer side, so
// it never stands between the camera and her. `at` is where its inner face is
// along `axis`, `inner` which way the room lies from it.
export interface Wall {
  axis: 'x' | 'z'
  at: number
  inner: 1 | -1
  meshes: THREE.Mesh[]
  mats: THREE.Material[]
  // 1 solid, 0 gone.
  show: number
}

export interface Built {
  walls: Wall[]
  groups: Record<string, THREE.Group>
  // Things the weather and the TV need to reach.
  skyTex: THREE.CanvasTexture
  skyMat: THREE.MeshBasicMaterial
  flash: THREE.MeshBasicMaterial
  curtains: THREE.Group[]
  glow: THREE.MeshStandardMaterial
  feedMat: THREE.MeshStandardMaterial
  tvGlassMat: THREE.MeshStandardMaterial
  tvGlass: THREE.Mesh
  // The monitor on her desk.
  deskScreen: THREE.Mesh
  tvLight: THREE.PointLight
  shades: THREE.MeshStandardMaterial[]
  lights: { floor: THREE.PointLight; bed: THREE.PointLight; desk: THREE.SpotLight; monitor: THREE.PointLight; sun: THREE.DirectionalLight; hemi: THREE.HemisphereLight }
  // Textures and the mirror, which the stage must dispose itself.
  textures: THREE.Texture[]
  reflector: Reflector
  bulbs: THREE.InstancedMesh
  // A movable object has been given a new place (before it slides there).
  arrange: (id: string, place: Place) => void
  screenMats: Set<THREE.Material>
  // Her desk chair, the armchair in front of the TV, and the books on her shelf.
  chair: THREE.Group
  armchair: THREE.Group
  shelf: Shelf
  // Where her mug can stand (mug.ts): a point on top of each surface, the
  // mug's base on it, riding with its furniture.
  surfaces: Record<string, THREE.Object3D>
}

export function buildRoom(scene: THREE.Scene): Built {
  const rnd = seeded(7)
  const textures: THREE.Texture[] = []
  const keep = <T extends THREE.Texture>(t: T) => (textures.push(t), t)
  const woodTex = keep(woodTexture(rnd))
  const rugTex = keep(rugTexture(rnd))
  const wallTex = keep(wallTexture(rnd))
  const screenTex = keep(screenTexture(rnd))
  const skyTex = keep(skyTexture())
  // Thomas's camera as it shows on her TV is set later with setFeed.
  // Matte: a picture, not a mirror, so lamps and the window leave no glare on it.
  const feedMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 1, metalness: 0, envMapIntensity: 0 })

  const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...o })
  const mat = {
    floor: M(0xffffff, { map: woodTex, roughness: 0.62 }),
    wall: M(0xffffff, { map: wallTex, roughness: 0.95 }),
    wall2: M(0xdfe2ef, { map: wallTex, roughness: 0.95 }),
    trim: M(0xd9d2c2, { roughness: 0.5 }),
    oak: M(0x8a5a35, { roughness: 0.55 }),
    walnut: M(0x4a2f22, { roughness: 0.5 }),
    paint: M(0x2c3550, { roughness: 0.6 }),
    metal: M(0x23252c, { metalness: 0.8, roughness: 0.35 }),
    brass: M(0xc79a55, { metalness: 0.9, roughness: 0.3 }),
    black: M(0x15171d, { roughness: 0.4 }),
    fabric: M(0xc4834a, { roughness: 0.95 }),
    sofa: M(0x56688a, { roughness: 1 }),
    sofaSoft: M(0x6f82a6, { roughness: 1 }),
    linen: M(0xe8e0cf, { roughness: 0.95 }),
    rug: M(0xffffff, { map: rugTex, roughness: 1 }),
    leaf: M(0x3f7a4d, { roughness: 0.8 }),
    pot: M(0xb9643c, { roughness: 0.7 }),
    // Matte, like the TV's picture: a glossy screen showed the monitor's own
    // light as a bright spot in the middle of what she reads.
    screen: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: screenTex, emissiveIntensity: 1.1, roughness: 1, metalness: 0, envMapIntensity: 0 }),
    tvGlass: M(0x07080c, { roughness: 0.55, metalness: 0.1, envMapIntensity: 0.2 }),
    sky: new THREE.MeshBasicMaterial({ map: skyTex }),
    glow: new THREE.MeshStandardMaterial({ color: 0xffe0a8, emissive: 0xffc070, emissiveIntensity: 2.2 }),
  }

  const groups: Record<string, THREE.Group> = {}
  const surfaces: Record<string, THREE.Object3D> = {}
  const surface = (id: string, x: number, y: number, z: number, parent: THREE.Object3D) => {
    const a = new THREE.Object3D()
    a.position.set(x, y, z)
    parent.add(a)
    surfaces[id] = a
  }
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = scene, cast = true) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = cast
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  const cyl = (rt: number, rb: number, h: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = scene, seg = 20) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  const object = (id: string, x: number, z: number) => {
    const g = new THREE.Group()
    g.position.set(x, 0, z)
    g.userData = { id }
    scene.add(g)
    groups[id] = g
    return g
  }
  // A movable object starts at its default place; `inner` gives an offset
  // frame whose origin is the object's back, so the geometry can be written
  // from its own middle.
  const movable = (id: string) => {
    const p = PLACES[DEFAULT_PLACE[id]]
    const g = object(id, p.x, p.z)
    g.rotation.y = p.yaw
    return g
  }
  const inner = (g: THREE.Group, z: number) => {
    const i = new THREE.Group()
    i.position.set(0, 0, z)
    g.add(i)
    return i
  }
  const rounded = (w: number, h: number, d: number, r: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) => {
    const s = new THREE.Shape()
    s.moveTo(-w / 2 + r, -d / 2)
    s.lineTo(w / 2 - r, -d / 2)
    s.quadraticCurveTo(w / 2, -d / 2, w / 2, -d / 2 + r)
    s.lineTo(w / 2, d / 2 - r)
    s.quadraticCurveTo(w / 2, d / 2, w / 2 - r, d / 2)
    s.lineTo(-w / 2 + r, d / 2)
    s.quadraticCurveTo(-w / 2, d / 2, -w / 2, d / 2 - r)
    s.lineTo(-w / 2, -d / 2 + r)
    s.quadraticCurveTo(-w / 2, -d / 2, -w / 2 + r, -d / 2)
    const geo = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 3 })
    geo.rotateX(-Math.PI / 2)
    const mesh = new THREE.Mesh(geo, m)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }

  const W = ROOM_W, D = ROOM_D, H = ROOM_H
  const win = WINDOW

  // ---------- shell: floor, walls, trim ----------
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mat.floor)
  floor.rotation.x = -Math.PI / 2
  floor.position.set(W / 2, 0, D / 2)
  floor.receiveShadow = true
  scene.add(floor)
  box(W, 0.12, D, mat.walnut, W / 2, -0.061, D / 2, scene, false)
  // The four walls, each with its own materials so it can fade alone. The
  // back wall has a real hole for the window: four panels around it.
  const walls: Wall[] = []
  const makeWall = (axis: 'x' | 'z', at: number, inner: 1 | -1, base: THREE.Material) => {
    const wall: Wall = { axis, at, inner, meshes: [], mats: [], show: 1 }
    const solid = base.clone()
    const trim = mat.trim.clone()
    wall.mats.push(solid, trim)
    walls.push(wall)
    return {
      wall,
      panel: (w: number, h: number, d: number, x: number, y: number, z: number) => wall.meshes.push(box(w, h, d, solid, x, y, z)),
      trim: (w: number, h: number, d: number, x: number, y: number, z: number) => wall.meshes.push(box(w, h, d, trim, x, y, z)),
    }
  }
  const back = makeWall('z', 0, 1, mat.wall)
  back.panel(win.x0, H, 0.1, win.x0 / 2, H / 2, -0.05)
  back.panel(W - win.x1, H, 0.1, (win.x1 + W) / 2, H / 2, -0.05)
  back.panel(win.x1 - win.x0, win.y0, 0.1, (win.x0 + win.x1) / 2, win.y0 / 2, -0.05)
  back.panel(win.x1 - win.x0, H - win.y1, 0.1, (win.x0 + win.x1) / 2, (win.y1 + H) / 2, -0.05)
  const left = makeWall('x', 0, 1, mat.wall2)
  left.panel(0.1, H, D + 0.1, -0.05, H / 2, D / 2 - 0.05)
  // The front and the right wall: they fade whenever the camera leaves the room.
  const front = makeWall('z', D, -1, mat.wall2)
  front.panel(W + 0.1, H, 0.1, W / 2 + 0.05, H / 2, D + 0.05)
  const right = makeWall('x', W, -1, mat.wall)
  right.panel(0.1, H, D, W + 0.05, H / 2, D / 2)
  // Skirting boards, a picture rail and a cornice along the top of each.
  back.trim(W, 0.1, 0.02, W / 2, 0.05, 0.01)
  left.trim(0.02, 0.1, D, 0.01, 0.05, D / 2)
  back.trim(W, 0.03, 0.025, W / 2, 2.15, 0.012)
  left.trim(0.025, 0.03, D, 0.012, 2.15, D / 2)
  front.trim(W, 0.1, 0.02, W / 2, 0.05, D - 0.01)
  right.trim(0.02, 0.1, D, W - 0.01, 0.05, D / 2)
  front.trim(W, 0.03, 0.025, W / 2, 2.15, D - 0.012)
  right.trim(0.025, 0.03, D, W - 0.012, 2.15, D / 2)
  back.trim(W, 0.07, 0.07, W / 2, H - 0.035, 0.035)
  left.trim(0.07, 0.07, D, 0.035, H - 0.035, D / 2)
  front.trim(W, 0.07, 0.07, W / 2, H - 0.035, D - 0.035)
  right.trim(0.07, 0.07, D, W - 0.035, H - 0.035, D / 2)
  // Rug in the middle of the room.
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.9), mat.rug)
  rug.rotation.x = -Math.PI / 2
  rug.position.set(2.9, 0.006, 2.35)
  rug.receiveShadow = true
  scene.add(rug)

  // ---------- window ----------
  const curtains: THREE.Group[] = []
  const flash = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })
  {
    const g = object('window', (win.x0 + win.x1) / 2, 0)
    const w = win.x1 - win.x0, h = win.y1 - win.y0, cy = (win.y0 + win.y1) / 2
    // The sky is set well back so rain and snow can fall between it and the
    // glass. It is far larger than the opening (the texture is clamped at its
    // edges, so only the middle shows the picture) so no view through the
    // window, however oblique, ever sees past its edge.
    const SKY_W = 40, SKY_H = 16
    const skyGeo = new THREE.PlaneGeometry(SKY_W, SKY_H)
    const uv = skyGeo.attributes.uv as THREE.BufferAttribute
    const pos = skyGeo.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) + (w + 1.2) / 2) / (w + 1.2), (pos.getY(i) + (h + 0.9) / 2) / (h + 0.9))
    const sky = new THREE.Mesh(skyGeo, mat.sky)
    sky.position.set(0, cy, -0.7)
    sky.name = 'sky'
    // Only the part that was always there can be clicked, not the whole backdrop.
    const base = THREE.Mesh.prototype.raycast
    sky.raycast = function (rc, hits) {
      const n = hits.length
      base.call(this, rc, hits)
      for (let i = hits.length - 1; i >= n; i--) {
        const l = this.worldToLocal(hits[i].point.clone())
        if (Math.abs(l.x) > (w + 1.2) / 2 || Math.abs(l.y) > (h + 0.9) / 2) hits.splice(i, 1)
      }
    }
    // The backdrop shows only through the opening: a mask in the hole writes
    // the stencil (and nothing else), the sky and the flash draw only where
    // it did. Seen from outside the room it is therefore never there.
    const mask = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp }))
    mask.position.set(0, cy, -0.05)
    mask.renderOrder = 1
    mask.raycast = () => {}
    g.add(mask)
    for (const m of [mat.sky, flash]) {
      m.stencilWrite = true
      m.stencilRef = 1
      m.stencilFunc = THREE.EqualStencilFunc
      m.stencilFail = m.stencilZFail = m.stencilZPass = THREE.KeepStencilOp
    }
    sky.renderOrder = 2
    g.add(sky)
    const lightning = new THREE.Mesh(new THREE.PlaneGeometry(SKY_W, SKY_H), flash)
    lightning.position.set(0, cy, -0.69)
    lightning.raycast = () => {}
    lightning.renderOrder = 3
    g.add(lightning)
    // The frame pieces sit 2 mm into the opening, so their faces never lie in
    // the same plane as the wall's reveal (that flickered as dark stripes).
    box(w + 0.12, 0.064, 0.16, mat.trim, 0, win.y0 - 0.028, 0.02, g)
    box(w + 0.12, 0.064, 0.12, mat.trim, 0, win.y1 + 0.028, 0, g)
    box(0.064, h + 0.12, 0.12, mat.trim, -w / 2 - 0.028, cy, 0, g)
    box(0.064, h + 0.12, 0.12, mat.trim, w / 2 + 0.028, cy, 0, g)
    box(0.035, h, 0.05, mat.trim, 0, cy, -0.02, g)
    box(w, 0.035, 0.05, mat.trim, 0, cy + 0.12, -0.02, g)
    box(w + 0.3, 0.04, 0.24, mat.trim, 0, win.y0 - 0.06, 0.1, g) // sill
    surface('windowsill', 0.24, win.y0 - 0.04, 0.13, g)
    // Curtains, gathered at each side. Each hangs from a pivot at the rod,
    // so the wind can swing it.
    for (const s of [-1, 1]) {
      const pivot = new THREE.Group()
      pivot.position.set(s * (w / 2 + 0.2), H - 0.1, 0.1)
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, H - 0.35, 14, 1, true, 0, Math.PI), M(0x7a3f3a, { roughness: 1, side: THREE.DoubleSide }))
      c.rotation.y = Math.PI / 2
      c.position.y = -(H - 0.35) / 2
      c.castShadow = true
      pivot.add(c)
      g.add(pivot)
      curtains.push(pivot)
    }
    cyl(0.015, 0.015, w + 0.8, mat.brass, 0, H - 0.08, 0.12, g).rotation.z = Math.PI / 2
    // A little plant on the sill.
    cyl(0.07, 0.055, 0.12, mat.pot, 0.45, win.y0 + 0.02, 0.1, g)
    for (let i = 0; i < 7; i++) {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mat.leaf)
      l.scale.set(1, 1.8, 0.5)
      l.position.set(0.45 + Math.sin(i) * 0.05, win.y0 + 0.14 + (i % 3) * 0.03, 0.1 + Math.cos(i) * 0.04)
      l.rotation.z = Math.sin(i * 2) * 0.6
      g.add(l)
    }
  }

  // ---------- desk + computer ----------
  let chairGroup: THREE.Group
  let deskLamp: THREE.SpotLight
  let monitorLight: THREE.PointLight
  let deskScreen: THREE.Mesh
  {
    const g = inner(movable('computer'), 0.34)
    // Her desk is lowered to her size: she is a small figure, and the clips'
    // typing hands (about 0.6 m up when she sits) have to meet the keys.
    const d = new THREE.Group()
    d.position.y = -DESK_DROP
    g.add(d)
    box(1.3, 0.04, 0.62, mat.oak, 0, 0.74, 0, d)
    for (const [x, z] of [[-0.6, -0.26], [0.6, -0.26], [-0.6, 0.26], [0.6, 0.26]]) box(0.04, 0.72, 0.04, mat.metal, x, 0.36, z, d)
    box(0.4, 0.16, 0.5, mat.oak, 0.42, 0.64, -0.02, d) // drawer
    box(0.12, 0.012, 0.012, mat.brass, 0.42, 0.64, 0.235, d)
    // Monitor on a stand.
    box(0.62, 0.38, 0.03, mat.black, 0, 1.08, -0.16, d)
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.34), mat.screen)
    screen.position.set(0, 1.08, -0.144)
    d.add(screen)
    deskScreen = screen
    box(0.05, 0.2, 0.04, mat.metal, 0, 0.86, -0.19, d)
    box(0.22, 0.015, 0.14, mat.metal, 0, 0.765, -0.17, d)
    box(0.42, 0.018, 0.13, M(0x2b2f3b), 0, 0.77, 0.08, d) // keyboard
    box(0.07, 0.02, 0.1, M(0x2b2f3b), 0.3, 0.77, 0.09, d) // mouse
    surface('desk', -0.36, 0.76, 0.19, d) // her mug's place, by the keyboard, in reach of her left hand
    surface('claude', 0.36, 0.76, -0.06, d) // Claude's light, beside the monitor
    // Notebooks and a little desk lamp.
    box(0.2, 0.02, 0.26, M(0x9c3d35), -0.42, 0.77, -0.15, d).rotation.y = 0.2
    box(0.19, 0.02, 0.25, M(0x2f5f7a), -0.41, 0.79, -0.14, d).rotation.y = 0.1
    cyl(0.06, 0.07, 0.02, mat.black, 0.5, 0.77, -0.18, d)
    const arm = cyl(0.01, 0.01, 0.36, mat.black, 0.5, 0.95, -0.18, d)
    arm.rotation.z = 0.25
    const shade = cyl(0.03, 0.08, 0.1, mat.black, 0.44, 1.12, -0.12, d)
    shade.rotation.x = 0.6
    // Her desk lamp and the monitor's glow travel with the desk.
    deskLamp = new THREE.SpotLight(0xffd29a, 6, 2.5, 0.75, 0.6, 1.4)
    deskLamp.position.set(0.44, 1.1, -0.12)
    deskLamp.target.position.set(0.15, 0.74, 0.11)
    monitorLight = new THREE.PointLight(0x9fb4ff, 0.8, 1.6, 2)
    monitorLight.position.set(0, 1.08, 0.01)
    d.add(deskLamp, deskLamp.target, monitorLight)
    // Chair, pulled out a little.
    const chair = new THREE.Group()
    chair.position.set(-0.05, 0, 0.5)
    chair.rotation.y = 0.08
    chairGroup = chair
    g.add(chair)
    rounded(0.46, 0.06, 0.44, 0.06, mat.fabric, 0, 0.32, 0, chair)
    rounded(0.44, 0.04, 0.5, 0.06, mat.fabric, 0, 0.44, 0.24, chair).rotation.x = -Math.PI / 2 + 0.1
    cyl(0.025, 0.025, 0.28, mat.metal, 0, 0.17, 0, chair)
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2
      box(0.28, 0.025, 0.03, mat.metal, Math.cos(a) * 0.14, 0.04, Math.sin(a) * 0.14, chair).rotation.y = -a
    }
  }

  // ---------- TV on a media unit ----------
  let tvGlass: THREE.Mesh
  let tvLight: THREE.PointLight
  let armchair: THREE.Group
  {
    const tvGroup = movable('tv')
    const g = inner(tvGroup, 0.24)
    rounded(1.3, 0.42, 0.42, 0.03, mat.walnut, 0, 0.02, 0, g)
    for (const x of [-0.42, 0, 0.42]) box(0.4, 0.3, 0.01, mat.oak, x, 0.25, 0.215, g)
    for (const x of [-0.55, 0.55]) cyl(0.015, 0.01, 0.06, mat.brass, x, 0.0, 0.15, g)
    box(1.12, 0.66, 0.04, mat.black, 0, 0.92, -0.12, g)
    tvGlass = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 0.62), mat.tvGlass)
    tvGlass.position.set(0, 0.92, -0.098)
    g.add(tvGlass)
    tvLight = new THREE.PointLight(0xc8b0ff, 0, 2.4, 2)
    tvLight.position.set(0, 0.92, 0.3)
    g.add(tvLight)
    box(0.2, 0.02, 0.14, mat.metal, 0, 0.46, -0.1, g)
    box(0.06, 0.06, 0.06, mat.black, -0.5, 0.48, 0.05, g) // speaker
    box(0.06, 0.06, 0.06, mat.black, 0.5, 0.48, 0.05, g)
    surface('tv', 0.34, 0.46, 0.08, g)
    // Her armchair, facing the TV from about 1.7 m: a child of the TV, so it
    // goes where the TV goes. Its own origin is the middle of the seat on the
    // floor (where her hips sit), its front toward +z, turned to face the TV.
    // The top of the cushion is ARMCHAIR.seat high.
    armchair = new THREE.Group()
    armchair.position.set(0, 0, ARMCHAIR.z)
    armchair.rotation.y = Math.PI
    tvGroup.add(armchair)
    const a = armchair
    for (const x of [-0.32, 0.32]) for (const z of [-0.3, 0.28]) cyl(0.025, 0.02, 0.14, mat.walnut, x, 0.07, z, a)
    rounded(0.78, 0.16, 0.74, 0.06, mat.sofa, 0, 0.12, -0.02, a) // the base
    rounded(0.5, 0.1, 0.58, 0.07, mat.sofaSoft, 0, ARMCHAIR.seat - 0.1 - 0.02, 0.04, a) // the seat cushion
    for (const s of [-1, 1]) rounded(0.13, 0.36, 0.7, 0.05, mat.sofa, s * 0.325, 0.12, -0.02, a) // the arms
    rounded(0.78, 0.52, 0.14, 0.06, mat.sofa, 0, 0.3, -0.34, a).rotation.x = -0.1 // the back
    rounded(0.4, 0.3, 0.1, 0.07, mat.fabric, -0.05, 0.46, -0.24, a).rotation.x = -0.25 // a cushion against it
  }

  // ---------- bookshelf ----------
  let shelf: Shelf
  {
    // Built in its own frame: width along x, depth along z, back at z = 0.
    const g = inner(movable('bookshelf'), 0.025)
    const hgt = 1.9, d = 0.34, len = 1.4
    box(len, 0.03, d, mat.oak, 0, hgt, d / 2, g)
    surface('bookshelf', 0.45, hgt + 0.015, d / 2 + 0.02, g)
    for (const x of [-len / 2, len / 2]) box(0.03, hgt, d, mat.oak, x, hgt / 2, d / 2, g)
    box(len, hgt, 0.02, mat.oak, 0, hgt / 2, 0.01, g)
    for (let s = 0; s < 5; s++) box(len - 0.04, 0.025, d - 0.02, mat.oak, 0, 0.06 + s * 0.38, d / 2 + 0.01, g)
    // Her books are put on by shelf.ts; until it knows them the old seeded
    // ones stand there.
    shelf = new Shelf(g)
    shelf.useFallback(() => seeded(11))
  }

  // ---------- radio on a side table ----------
  {
    const g = inner(movable('radio'), 0.55)
    cyl(0.24, 0.24, 0.03, mat.oak, 0, 0.55, 0, g, 32)
    surface('radio', -0.05, 0.565, 0.15, g)
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2
      const leg = cyl(0.015, 0.012, 0.55, mat.walnut, Math.cos(a) * 0.17, 0.275, Math.sin(a) * 0.17, g)
      leg.rotation.set(Math.sin(a) * 0.1, 0, -Math.cos(a) * 0.1)
    }
    const r = new THREE.Group()
    r.position.set(0, 0.57, 0)
    r.rotation.y = -0.4
    g.add(r)
    rounded(0.32, 0.18, 0.13, 0.04, M(0x7a4a2c, { roughness: 0.45 }), 0, 0, 0, r)
    const grille = new THREE.Mesh(new THREE.CircleGeometry(0.055, 24), M(0xd9ccb0, { roughness: 1 }))
    grille.position.set(-0.07, 0.1, 0.087)
    r.add(grille)
    const dial = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.045), mat.glow)
    dial.position.set(0.07, 0.12, 0.087)
    r.add(dial)
    for (const x of [0.04, 0.1]) cyl(0.014, 0.014, 0.02, mat.brass, x, 0.06, 0.09, r).rotation.x = Math.PI / 2
    const ant = cyl(0.003, 0.003, 0.3, mat.metal, 0.12, 0.3, -0.03, r)
    ant.rotation.z = -0.4
  }

  // ---------- mirror: a real reflection ----------
  let reflector: Reflector
  {
    // It leans on whatever is behind it: the pivot is on the floor, a little
    // in front of the back, and the top tips toward it.
    const g = inner(movable('mirror'), 0.24)
    g.rotation.x = -0.12
    const glassShape = new THREE.Shape()
    glassShape.absellipse(0, 0, 0.3, 0.68, 0, Math.PI * 2, false, 0)
    const frame = new THREE.Mesh(new THREE.ExtrudeGeometry(glassShape, { depth: 0.04, bevelEnabled: true, bevelSize: 0.035, bevelThickness: 0.02, bevelSegments: 4 }), mat.brass)
    frame.position.set(0, 0.9, -0.03)
    frame.castShadow = true
    g.add(frame)
    reflector = new Reflector(new THREE.ShapeGeometry(glassShape, 48), { textureWidth: 512, textureHeight: 1024, color: 0xb8bcc6, clipBias: 0.003 })
    reflector.position.set(0, 0.9, 0.035)
    g.add(reflector)
    for (const s of [-1, 1]) cyl(0.012, 0.012, 0.26, mat.brass, s * 0.24, 0.13, 0, g)
  }

  // ---------- bed, nightstand, fairy lights ----------
  const shades: THREE.MeshStandardMaterial[] = []
  let bedLamp: THREE.PointLight
  let bulbs: THREE.InstancedMesh
  let nightstand: THREE.Group
  {
    // Built from the head of the bed: the headboard stands at the back (z 0
    // to 0.12), the pillows lie against it and the foot is toward +z.
    const g = movable('bed')
    const c = 1.12 // the middle of the mattress, along z
    rounded(1.45, 0.24, 2.0, 0.05, mat.walnut, 0, 0.06, c, g)
    rounded(1.37, 0.18, 1.92, 0.08, mat.linen, 0, 0.3, c, g)
    rounded(1.42, 0.08, 1.3, 0.1, mat.fabric, 0, 0.47, c + 0.32, g) // duvet
    rounded(1.42, 0.06, 0.25, 0.08, M(0xe0a458, { roughness: 1 }), 0, 0.5, c + 0.92, g) // blanket at the foot
    for (const x of [-0.35, 0.35]) {
      const p = rounded(0.5, 0.12, 0.32, 0.1, mat.linen, x, 0.5, 0.42, g)
      p.rotation.x = -0.15
    }
    // The headboard stands upright: about 0.95 m tall and 0.08 m thick.
    rounded(1.5, 0.95, 0.08, 0.04, mat.walnut, 0, 0, 0.06, g)
    // Nightstand with a lamp: the warmest light in the room. It belongs to
    // the bed and sits on the side toward the room.
    nightstand = new THREE.Group()
    nightstand.position.set(1.05, 0, 0.32)
    g.add(nightstand)
    const n = nightstand
    rounded(0.42, 0.5, 0.38, 0.03, mat.oak, 0, 0.02, 0, n)
    box(0.36, 0.01, 0.01, mat.brass, 0, 0.36, 0.195, n)
    // The mug stands on the bed's side of the lamp (arrange keeps it there).
    surface('nightstand', -0.1, 0.54, 0.13, n)
    cyl(0.05, 0.07, 0.24, M(0xd8cfc0), 0, 0.66, 0, n)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.6, roughness: 1, side: THREE.DoubleSide })
    shades.push(shadeMat)
    cyl(0.11, 0.16, 0.18, shadeMat, 0, 0.86, 0, n).castShadow = false
    bedLamp = new THREE.PointLight(0xffb56b, 3.2, 5, 1.6)
    bedLamp.position.set(0, 0.86, 0)
    bedLamp.castShadow = true
    bedLamp.shadow.mapSize.set(1024, 1024)
    bedLamp.shadow.bias = -0.004
    bedLamp.shadow.normalBias = 0.02
    n.add(bedLamp)
    // A string of fairy lights across the corner above the bed.
    bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.018, 8, 6), mat.glow, 30)
    const tmp = new THREE.Object3D()
    for (let i = 0; i < 30; i++) {
      const t = i / 29
      tmp.position.set(3.6 + t * 2.3, 2.15 - Math.sin(t * Math.PI * 3) * 0.08 - Math.sin(t * Math.PI) * 0.12, 0.08)
      tmp.updateMatrix()
      bulbs.setMatrixAt(i, tmp.matrix)
    }
    scene.add(bulbs)
  }

  // ---------- door ----------
  {
    const g = object('door', 0.02, 3.75)
    box(0.06, 2.12, 0.92, mat.paint, 0.02, 1.06, 0, g)
    for (const [y, h] of [[1.5, 0.7], [0.55, 0.7]]) box(0.015, h, 0.62, M(0x343e5e), 0.058, y, 0, g)
    box(0.08, 2.2, 0.06, mat.trim, 0.02, 1.1, -0.49, g)
    box(0.08, 2.2, 0.06, mat.trim, 0.02, 1.1, 0.49, g)
    box(0.08, 0.06, 1.04, mat.trim, 0.02, 2.2, 0, g)
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), mat.brass)
    knob.position.set(0.09, 1.0, 0.34)
    g.add(knob)
    // Coat hook with her scarf.
    box(0.03, 0.03, 0.2, mat.brass, 0.02, 1.75, 4.45, scene)
    box(0.04, 0.5, 0.12, M(0xe0a458, { roughness: 1 }), 0.05, 1.5, 4.45, scene)
  }

  // ---------- floor lamp + plant + pictures ----------
  {
    const lamp = new THREE.Group()
    lamp.position.set(0.32, 0, 0.34)
    scene.add(lamp)
    cyl(0.14, 0.16, 0.03, mat.metal, 0, 0.015, 0, lamp)
    cyl(0.012, 0.012, 1.55, mat.brass, 0, 0.8, 0, lamp)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.5, roughness: 1, side: THREE.DoubleSide })
    shades.push(shadeMat)
    cyl(0.16, 0.24, 0.28, shadeMat, 0, 1.62, 0, lamp).castShadow = false
    cyl(0.17, 0.13, 0.32, mat.pot, 1.8, 0.16, 4.2)
    for (let i = 0; i < 14; i++) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 6), mat.leaf)
      const a = i * 2.4, r = 0.08 + (i % 4) * 0.04
      leaf.scale.set(0.6, 1.9, 0.25)
      leaf.position.set(1.8 + Math.cos(a) * r, 0.5 + (i % 5) * 0.12, 4.2 + Math.sin(a) * r)
      leaf.rotation.set(Math.sin(a) * 0.6, a, Math.cos(a) * 0.6)
      leaf.castShadow = true
      scene.add(leaf)
    }
    // Two framed pictures above the TV, Thomas's: a cockpit over the Earth
    // and a desk by the sea in Malta. They are 16:9, so the frames are too.
    const pictures = new THREE.TextureLoader()
    for (const [x, file] of [[0.84, './room/cockpit.jpg'], [1.5, './room/malta.jpg']] as const) {
      const w = 0.6
      const h = 0.36
      box(w, h, 0.03, mat.walnut, x, 1.85, 0.015)
      const tex = pictures.load(file)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = 8
      textures.push(tex)
      box(w - 0.05, h - 0.05, 0.01, M(0xffffff, { map: tex, roughness: 0.55 }), x, 1.85, 0.034, scene, false)
    }
  }

  // ---------- light ----------
  const hemi = new THREE.HemisphereLight(0x9fb4e8, 0x2a1d14, 0.35)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight(0x9db8ff, 1.1)
  sun.position.set(3.9, 4, -4)
  sun.target.position.set(3, 0, 2.5)
  scene.add(sun, sun.target)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.bias = -0.0008
  sun.shadow.normalBias = 0.03
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.5, far: 14 })
  const floorLamp = new THREE.PointLight(0xffb870, 3.4, 6, 1.5)
  floorLamp.position.set(0.32, 1.55, 0.34)
  floorLamp.castShadow = true
  floorLamp.shadow.mapSize.set(1024, 1024)
  floorLamp.shadow.bias = -0.004
  floorLamp.shadow.normalBias = 0.02
  scene.add(floorLamp)

  return {
    walls, groups, deskScreen, skyTex, skyMat: mat.sky, flash, curtains, glow: mat.glow, feedMat,
    tvGlassMat: mat.tvGlass, tvGlass, tvLight, shades,
    lights: { floor: floorLamp, bed: bedLamp, desk: deskLamp, monitor: monitorLight, sun, hemi },
    textures, reflector, bulbs,
    // Only the bed has anything that changes with where it stands.
    arrange: (id, place) => {
      if (id === 'bed') {
        nightstand.position.x = sideOf(place) * 1.05
        surfaces.nightstand.position.x = -sideOf(place) * 0.1
      }
    },
    screenMats: new Set<THREE.Material>([mat.screen, mat.glow, feedMat, mat.sky, flash]),
    chair: chairGroup!,
    armchair: armchair!,
    shelf,
    surfaces,
  }
}
