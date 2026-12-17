import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { curtainGeometry, cushionGeometry } from './softGoods'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import { canvasTex, rugTexture, screenTexture, seeded, veneerTexture, weaveTexture, wallTexture } from './textures'
import { ARMCHAIR, type Place, sideOf } from './places'
import { Shelf } from './shelf'
import { floorMaterial } from './floors'
import { makePlant, type PlantKind } from './plants'
import { alignDoorPockets, buildAtlantisDoor, type AtlantisDoor } from './atlantisDoor'
import { buildAncientSeat } from './ancientChair'
import { buildIMac } from './imac'
import { BUILT, inHouse, PLAN, ROOMS, ROOM_H, toPlan, type Opening, type RoomDef, type RoomName } from './house'

// Everything in her home, built once (house.ts says what is where). Each room
// is a group of its own in its own frame: metres, x to the right, z toward
// the viewer, y up, the back wall along z = 0 and the left wall along x = 0.
// Only the room she is in is shown (enter). Each pickable thing is a group
// whose userData.id is its id. The movable ones are built with their back at
// local -z (see places.ts) and are put in their room only by their place;
// what belongs to an object is its child and travels with it.

// How far her desk (and what is on it) is lowered from a full-size one.
export const DESK_DROP = 0.14
// How high a doorway is.
export const DOOR_H = 2.1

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
  // What hangs in it (its window, curtains, doors), hidden with it.
  extras: THREE.Object3D[]
}

// What one room is made of, beyond its furniture.
export interface RoomBuilt {
  def: RoomDef
  group: THREE.Group
  walls: Wall[]
  // Its window, when it has one, and the curtains at it.
  window: THREE.Group | null
  // The second window or glass door, when the room has two.
  window2: THREE.Group | null
  curtains: THREE.Group[]
  // Where the room's own lamp light hangs.
  lamp: THREE.Vector3
  // Its doors, by the room each leads to: a slider that moves the leaf.
  doors: Partial<Record<RoomName, THREE.Group>>
  // What stands in the way on its floor besides the movable things.
  rounds: { x: number; z: number; r: number }[]
  blocks: { x0: number; x1: number; z0: number; z1: number }[]
  // Its ceiling: hidden in the cutaway, shown when she looks through her own
  // eyes, so looking up she sees the room's ceiling and not the sky.
  ceiling: THREE.Mesh | null
}

// The mind chair: a reclining seat on a round raised base, glowing palm pads on
// the armrests and a ring of light round the base. The seat assembly tips back
// about its hinge (mindchair.ts); the hologram floats above and in front of it.
export interface MindParts {
  // At the chair's place; local +z is the way it faces (east, into the workshop).
  group: THREE.Group
  // Tips back (rotation.x) about the hinge, in the group's frame.
  seat: THREE.Group
  headrest: THREE.Group
  footrest: THREE.Group
  hinge: THREE.Vector3
  // Where her palms go: the pads' middles in the seat's frame, left and right
  // as she sits (her left is local +x).
  pads: [THREE.Object3D, THREE.Object3D]
  padMats: THREE.MeshStandardMaterial[]
  ringMat: THREE.MeshStandardMaterial
  holo: THREE.Group
  // Where a pulse of light leaves from (above the pads).
  emitter: THREE.Object3D
  // The middle of the seat, in the group's frame (where her hips sit).
  seatAt: THREE.Vector3
}

export interface Built {
  // The walls, the curtains and the 'window' group are the current room's.
  walls: Wall[]
  groups: Record<string, THREE.Group>
  rooms: Record<RoomName, RoomBuilt>
  current: RoomName
  // Makes a room the current one: the house is drawn from its frame.
  enter: (room: RoomName) => void
  // Things the weather and the TV need to reach.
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
  // The hologram over the workshop's printer, turned and bobbed each frame.
  holo: THREE.Object3D
  // The wall of views in the workshop: a canvas the room draws her pictures on.
  views: THREE.CanvasTexture
  // Her mind chair (the workshop's): see MindParts.
  mind: MindParts
  // Built-in furniture that hides when it blocks the camera's view of her.
  decor: THREE.Group[]
  // The leaves of the glass doors to the garden, sliding like the hall's doors.
  automaticDoors: AtlantisDoor[]
}

export function buildRoom(scene: THREE.Scene, first: RoomName = 'study'): Built {
  const rnd = seeded(7)
  const textures: THREE.Texture[] = []
  const keep = <T extends THREE.Texture>(t: T) => (textures.push(t), t)
  const rugTex = keep(rugTexture(rnd))
  const wallTex = keep(wallTexture(rnd))
  const screenTex = keep(screenTexture(rnd))
  // Thomas's camera as it shows on her TV is set later with setFeed.
  // Matte: a picture, not a mirror, so lamps and the window leave no glare on it.
  const feedMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 1, metalness: 0, envMapIntensity: 0 })

  // The colour of each room's wallpaper.
  const PAINT: Partial<Record<RoomName, number>> = {
    hall: 0x4a4f63, // slate blue, as the whole house was
    study: 0x4b5e50, // deep sage green
    bedroom: 0x6a4e5d, // dusky plum
    living: 0x6f5a3c, // warm ochre
    kitchen: 0x5d6b6e, // sea grey
    workshop: 0x5a4a40, // umber
  }
  const M = (color: number, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...o })
  const grain = keep(veneerTexture())
  const weave = keep(weaveTexture())
  const mat = {
    wall: M(0xffffff, { map: wallTex, roughness: 0.95 }),
    trim: M(0xd9d2c2, { roughness: 0.5 }),
    ceiling: M(0xeee8dc, { roughness: 0.95 }),
    oak: M(0x8a5a35, { map: grain, roughness: 0.55 }),
    walnut: M(0x4a2f22, { map: grain, roughness: 0.5 }),
    paint: M(0x2c3550, { roughness: 0.6 }),
    metal: M(0x23252c, { metalness: 0.8, roughness: 0.35 }),
    brass: M(0xc79a55, { metalness: 0.9, roughness: 0.3 }),
    black: M(0x15171d, { roughness: 0.4 }),
    fabric: M(0xc4834a, { map: weave, roughness: 0.95 }),
    sofa: M(0x56688a, { map: weave, roughness: 1 }),
    sofaSoft: M(0x6f82a6, { map: weave, roughness: 1 }),
    linen: M(0xe8e0cf, { map: weave, roughness: 0.95 }),
    rug: M(0xffffff, { map: rugTex, roughness: 1 }),
    leaf: M(0x3f7a4d, { roughness: 0.8 }),
    pot: M(0xb9643c, { roughness: 0.7 }),
    // Matte, like the TV's picture: a glossy screen showed the monitor's own
    // light as a bright spot in the middle of what she reads.
    screen: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: screenTex, emissiveIntensity: 1.1, roughness: 1, metalness: 0, envMapIntensity: 0 }),
    tvGlass: M(0x07080c, { roughness: 0.55, metalness: 0.1, envMapIntensity: 0.2 }),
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
  // What is built goes into the room being built unless told otherwise.
  let here: THREE.Object3D = scene
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = here, cast = true) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = cast
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  const shaped = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  const easedBox = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) =>
    shaped(new RoundedBoxGeometry(w, h, d, 2, Math.min(0.022, w / 4, h / 4, d / 4)), m, x, y, z, parent)
  const cushion = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) =>
    shaped(cushionGeometry(w, h, d), m, x, y, z, parent)
  const cyl = (rt: number, rb: number, h: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = here, seg = 32) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  const object = (id: string, x: number, z: number, parent: THREE.Object3D = here) => {
    const g = new THREE.Group()
    g.position.set(x, 0, z)
    g.userData = { id }
    parent.add(g)
    groups[id] = g
    return g
  }
  // A movable object starts at its default place in its room; `inner` gives
  // an offset frame whose origin is the object's back, so the geometry can be
  // written from its own middle.
  const movable = (id: string) => {
    const room = BUILT.find((r) => id in ROOMS[r].objects)!
    const p = ROOMS[room].places[ROOMS[room].objects[id]]
    const g = object(id, p.x, p.z, rooms[room].group)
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

  const H = ROOM_H
  const curtainMat = M(0x7a3f3a, { map: weave, roughness: 1, side: THREE.DoubleSide })
  const flash = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })
  flash.stencilWrite = true
  flash.stencilRef = 1
  flash.stencilFunc = THREE.EqualStencilFunc
  flash.stencilFail = flash.stencilZFail = flash.stencilZPass = THREE.KeepStencilOp

  // ---------- a window in the back wall, with the sky behind it ----------
  const automaticDoors: AtlantisDoor[] = []
  // Every door with leaves, shut ones too: their clipping planes follow the house frame.
  const pocketed: AtlantisDoor[] = []
  const buildWindow = (room: RoomBuilt, win: NonNullable<RoomDef['window']>, first = true) => {
    const g = new THREE.Group()
    g.position.set((win.x0 + win.x1) / 2, 0, 0)
    g.userData = { id: 'window' }
    room.group.add(g)
    const w = win.x1 - win.x0, h = win.y1 - win.y0, cy = (win.y0 + win.y1) / 2
    // No backdrop: through the glass she sees the island and the sea.
    // The frame pieces sit 2 mm into the opening, so their faces never lie in
    // the same plane as the wall's reveal (that flickered as dark stripes).
    if (!win.glassDoor) box(w + 0.12, 0.064, 0.16, mat.trim, 0, win.y0 - 0.028, 0.02, g)
    box(w + 0.12, 0.064, 0.12, mat.trim, 0, win.y1 + 0.028, 0, g)
    box(0.064, h + 0.12, 0.12, mat.trim, -w / 2 - 0.028, cy, 0, g)
    box(0.064, h + 0.12, 0.12, mat.trim, w / 2 + 0.028, cy, 0, g)
    if (win.glassDoor) {
      const door = buildAtlantisDoor(w, h, true)
      door.frame.position.y = win.y0
      g.add(door.frame)
      automaticDoors.push(door)
      pocketed.push(door)
    } else {
      box(0.035, h, 0.05, mat.trim, 0, cy, -0.02, g)
      box(w, 0.035, 0.05, mat.trim, 0, cy + 0.12, -0.02, g)
      box(w + 0.3, 0.04, 0.24, mat.trim, 0, win.y0 - 0.06, 0.1, g) // sill
      if (room.def.name === 'study') surface('windowsill', 0.24, win.y0 - 0.04, 0.13, g)
      // A little plant on the sill.
      const sprig = makePlant('pilea', 3)
      sprig.position.set(0.45, win.y0 - 0.037, 0.1)
      g.add(sprig)
    }
    // Curtains, gathered at each side. Each hangs from a pivot at the rod,
    // so the wind can swing it. The folded cloth bulges into the
    // room; its edges (the back) stand 3 cm off the wall, clear of the picture
    // rail, and each hangs beside the frame and the sill, not in them. The wind
    // only ever swings it further into the room (roomStage).
    const back = 0.035
    // The kitchen's counter and its shelf stand under and beside the window,
    // so its curtains hang wider and stop just above the counter top.
    const kitchen = room.def.name === 'kitchen'
    const gather = kitchen ? 0.5 : 0.33
    const drop = kitchen ? H - 0.1 - 0.98 : H - 0.35
    for (const s of [-1, 1]) {
      const pivot = new THREE.Group()
      // Beside the sill (which runs 0.15 past the opening), and 3 cm off a side wall.
      const px = Math.min(room.def.w - 0.18, Math.max(0.18, g.position.x + s * (w / 2 + gather))) - g.position.x
      pivot.position.set(px, H - 0.1, back)
      const c = new THREE.Mesh(curtainGeometry(drop), curtainMat)
      c.position.y = -drop / 2
      c.castShadow = true
      pivot.add(c)
      g.add(pivot)
      room.curtains.push(pivot)
    }
    // The rod stops short of a side wall.
    const rod0 = Math.max(0.03, g.position.x - w / 2 - gather - 0.2), rod1 = Math.min(room.def.w - 0.03, g.position.x + w / 2 + gather + 0.2)
    cyl(0.015, 0.015, rod1 - rod0, mat.brass, (rod0 + rod1) / 2 - g.position.x, H - 0.08, back + 0.07, g).rotation.z = Math.PI / 2
    if (first) room.window = g
    else room.window2 = g
  }

  // The hall owns the moving panels shared by both rooms.
  const buildDoor = (room: RoomBuilt, o: Opening & { shut?: boolean }, id?: string) => {
    const { w, d } = room.def
    const g = new THREE.Group()
    const at = {
      back: [o.at, 0.02, -Math.PI / 2], front: [o.at, d - 0.02, Math.PI / 2],
      left: [0.02, o.at, 0], right: [w - 0.02, o.at, Math.PI],
    }[o.side] as [number, number, number]
    g.position.set(at[0], 0, at[1])
    g.rotation.y = at[2]
    if (id) {
      g.userData = { id }
      groups[id] = g
    }
    room.group.add(g)
    const frameOnly = room.def.name !== 'hall'
    const door = buildAtlantisDoor(o.width, DOOR_H, false, frameOnly)
    door.frame.position.x = frameOnly ? 0.057 : 0.011
    door.frame.rotation.y = Math.PI / 2
    g.add(door.frame)
    if (!frameOnly) {
      pocketed.push(door)
      if (!o.shut) automaticDoors.push(door)
    }
    return g
  }

  // An archway: only the trim round the opening, no door. Both rooms it joins
  // would trim it, so only the one on the left of the plan does.
  const buildArch = (room: RoomBuilt, o: Opening) => {
    if (o.side !== 'right') return
    const { w } = room.def
    const half = o.width / 2
    for (const z of [o.at - half - 0.03, o.at + half + 0.03]) box(0.14, DOOR_H + 0.08, 0.06, mat.trim, w, (DOOR_H + 0.08) / 2, z, room.group)
    box(0.14, 0.06, o.width + 0.12, mat.trim, w, DOOR_H + 0.05, o.at, room.group)
  }

  // ---------- a room's shell: floor, four walls with their openings, trim ----------
  const buildShell = (room: RoomBuilt) => {
    if (room.def.open) return
    const { w: W, d: D, window: win } = room.def
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMaterial(room.def.name, W, D, rnd, keep))
    floor.rotation.x = -Math.PI / 2
    floor.position.set(W / 2, 0, D / 2)
    floor.receiveShadow = true
    room.group.add(floor)
    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mat.ceiling)
    ceiling.rotation.x = Math.PI / 2
    ceiling.position.set(W / 2, ROOM_H, D / 2)
    // The roof keeps the sun out but at the windows.
    ceiling.castShadow = ceiling.receiveShadow = true
    ceiling.visible = false
    room.group.add(ceiling)
    room.ceiling = ceiling
    box(W, 0.12, D, mat.walnut, W / 2, -0.061, D / 2, room.group, false)
    // The holes in each wall, as [from, to, bottom, top] along it.
    const holes: Record<'back' | 'front' | 'left' | 'right', [number, number, number, number][]> = { back: [], front: [], left: [], right: [] }
    if (win) holes.back.push([win.x0, win.x1, win.y0, win.y1])
    if (room.def.window2) holes.back.push([room.def.window2.x0, room.def.window2.x1, room.def.window2.y0, room.def.window2.y1])
    const openings: Opening[] = [...room.def.doors.filter((d) => !d.glass), ...(room.def.frontDoor ? [room.def.frontDoor] : [])]
    for (const o of openings) holes[o.side].push([o.at - o.width / 2, o.at + o.width / 2, 0, DOOR_H])
    // Every room has its own wallpaper colour; the side walls a touch darker.
    const paint = mat.wall.clone()
    paint.color.setHex(PAINT[room.def.name] ?? 0x4a4f63)
    const shade = paint.clone()
    shade.color.multiplyScalar(0.88)
    // Each wall has its own materials so it can fade alone. A wall is
    // panels around its holes; its trim stops at a doorway.
    const sides = [
      ['back', 'z', 0, 1, W, paint], ['left', 'x', 0, 1, D, shade],
      ['front', 'z', D, -1, W, shade], ['right', 'x', W, -1, D, paint],
    ] as const
    // A wall on the outside of the house is a solid 10 cm thick; one shared
    // with the next room is only its face, so the two rooms' walls do not
    // stand in each other (and flicker where they meet).
    // The house is an L (the workshop wing): a wall is on the outside when a
    // point just across it, at either end or the middle, lies outside the house.
    const outer = (side: 'back' | 'front' | 'left' | 'right') => {
      const across = side === 'back' || side === 'front'
      const len = across ? W : D
      return [0.1, 0.5, 0.9].some((t) => {
        const a = t * len
        const x = across ? a : side === 'left' ? -0.06 : W + 0.06
        const z = across ? (side === 'back' ? -0.06 : D + 0.06) : a
        const q = toPlan(room.def.name, x, z)
        return !inHouse(q.x, q.z)
      })
    }
    const ext = { back: outer('back'), front: outer('front'), left: outer('left'), right: outer('right') }
    for (const [side, axis, at, inner, len, base] of sides) {
      const wall: Wall = { axis, at, inner, meshes: [], mats: [], show: 1, extras: [] }
      const solid = base.clone()
      const trim = mat.trim.clone()
      const render = M(0xe4dccb, { roughness: 0.95 })
      wall.mats.push(solid, trim, render)
      room.walls.push(wall)
      // A piece of this wall from a to b along it, y0 to y1 up, `t` thick,
      // `off` in from its inner face.
      const thin = !ext[side]
      const piece = (a: number, b: number, y0: number, y1: number, t: number, off: number, m: THREE.Material) => {
        if (b - a < 0.005 || y1 - y0 < 0.005) return
        const mid = (a + b) / 2, out = at + inner * (off - t / 2)
        if (thin && off === 0) {
          // Only the face, turned into the room.
          const face = new THREE.Mesh(new THREE.PlaneGeometry(b - a, y1 - y0), m)
          if (axis === 'z') face.position.set(mid, (y0 + y1) / 2, at)
          else face.position.set(at, (y0 + y1) / 2, mid)
          face.rotation.y = axis === 'z' ? (inner > 0 ? 0 : Math.PI) : inner > 0 ? Math.PI / 2 : -Math.PI / 2
          face.castShadow = face.receiveShadow = true
          room.group.add(face)
          wall.meshes.push(face)
          return
        }
        const mesh = axis === 'z' ? box(b - a, y1 - y0, t, m, mid, (y0 + y1) / 2, out, room.group) : box(t, y1 - y0, b - a, m, out, (y0 + y1) / 2, mid, room.group)
        wall.meshes.push(mesh)
        // An outside wall is rendered the same pale colour all round the
        // house, whatever the room's paint inside.
        if (off === 0 && m === solid) {
          const face = new THREE.Mesh(new THREE.PlaneGeometry(b - a, y1 - y0), render)
          const o = at - inner * (t + 0.003)
          if (axis === 'z') face.position.set(mid, (y0 + y1) / 2, o)
          else face.position.set(o, (y0 + y1) / 2, mid)
          face.rotation.y = axis === 'z' ? (inner > 0 ? Math.PI : 0) : inner > 0 ? -Math.PI / 2 : Math.PI / 2
          face.receiveShadow = true
          room.group.add(face)
          wall.meshes.push(face)
        }
      }
      // The back and front walls run over the corners of solid side walls.
      const from = axis === 'z' && ext.left ? -0.1 : 0, to = axis === 'z' && ext.right ? len + 0.1 : len
      const hs = [...holes[side]].sort((p, q) => p[0] - q[0])
      let cur = from
      for (const [a, b, y0, y1] of hs) {
        piece(cur, a, 0, H, 0.1, 0, solid)
        piece(a, b, 0, y0, 0.1, 0, solid)
        piece(a, b, y1, H, 0.1, 0, solid)
        cur = b
      }
      piece(cur, to, 0, H, 0.1, 0, solid)
      // Skirting boards between the doorways, a picture rail and a cornice.
      cur = 0
      for (const [a, b, y0] of hs) {
        if (y0 === 0) piece(cur, a, 0, 0.1, 0.02, 0.02, trim)
        if (y0 === 0) cur = b
      }
      piece(cur, len, 0, 0.1, 0.02, 0.02, trim)
      piece(0, len, 2.135, 2.165, 0.025, 0.025, trim)
      piece(0, len, H - 0.07, H, 0.07, 0.07, trim)
    }
    if (win) buildWindow(room, win)
    if (room.def.window2) buildWindow(room, room.def.window2, false)
    for (const d of room.def.doors) {
      if (d.glass) continue
      if (d.arch) buildArch(room, d)
      else room.doors[d.to] = buildDoor(room, d)
    }
    // The front door stays shut: she does not go out to the street.
    if (room.def.frontDoor) buildDoor(room, { ...room.def.frontDoor, shut: true }, 'door')
    // Everything new on the room's group since the walls went up hangs in
    // a wall: the window and its curtains in the back one, each door in its own.
    const wallOf: Record<string, Wall> = { back: room.walls[0], left: room.walls[1], front: room.walls[2], right: room.walls[3] }
    if (room.window) wallOf.back.extras.push(room.window)
    if (room.window2) wallOf.back.extras.push(room.window2)
    for (const c of room.curtains) wallOf.back.extras.push(topOf(c, room.group))
    for (const d of room.def.doors) {
      const leaf = room.doors[d.to]
      if (leaf) wallOf[d.side].extras.push(topOf(leaf, room.group))
    }
    if (room.def.frontDoor) wallOf[room.def.frontDoor.side].extras.push(topOf(groups.door, room.group))
  }
  // The child of `root` that holds `o`.
  const topOf = (o: THREE.Object3D, root: THREE.Object3D) => {
    let x = o
    while (x.parent && x.parent !== root) x = x.parent
    return x
  }

  const rooms = {} as Record<RoomName, RoomBuilt>
  for (const name of BUILT) {
    const def = ROOMS[name]
    const group = new THREE.Group()
    group.name = name
    group.visible = false
    scene.add(group)
    rooms[name] = { def, group, walls: [], window: null, window2: null, curtains: [], lamp: new THREE.Vector3(0.32, 1.55, 0.34), doors: {}, rounds: [], blocks: [], ceiling: null }
    here = group
    buildShell(rooms[name])
  }
  here = scene

  // ---------- desk + computer ----------
  let chairGroup: THREE.Group
  let deskLamp: THREE.SpotLight
  let monitorLight: THREE.PointLight
  let deskScreen: THREE.Mesh
  const deskBooks = new THREE.Group()
  {
    const g = inner(movable('computer'), 0.34)
    // Her desk is lowered to her size: she is a small figure, and the clips'
    // typing hands (about 0.6 m up when she sits) have to meet the keys.
    const d = new THREE.Group()
    d.position.y = -DESK_DROP
    g.add(d)
    easedBox(1.3, 0.04, 0.62, mat.oak, 0, 0.74, 0, d)
    for (const [x, z] of [[-0.6, -0.26], [0.6, -0.26], [-0.6, 0.26], [0.6, 0.26]]) box(0.04, 0.72, 0.04, mat.metal, x, 0.36, z, d)
    easedBox(0.4, 0.16, 0.5, mat.oak, 0.42, 0.64, -0.02, d) // drawer
    box(0.12, 0.012, 0.012, mat.brass, 0.42, 0.64, 0.235, d)
    // Her iMac (imac.ts) round the screen, and its keyboard and mouse.
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.34), mat.screen)
    screen.position.set(0, 1.08, -0.142)
    d.add(screen)
    deskScreen = screen
    buildIMac(d)
    surface('desk', -0.36, 0.76, 0.19, d) // her mug's place, by the keyboard, in reach of her left hand
    surface('claude', 0.36, 0.76, -0.06, d) // Claude's light, beside the monitor
    // A stack of books and a little desk lamp.
    // The notebooks are her newest books, put in by shelf.ts.
    deskBooks.position.set(-0.43, 0.76, -0.14)
    d.add(deskBooks)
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
      cyl(0.03, 0.03, 0.027, mat.black, Math.cos(a) * 0.25, 0.03, Math.sin(a) * 0.25, chair).rotation.set(Math.PI / 2, 0, -a)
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
    for (const x of [-0.42, 0, 0.42]) easedBox(0.4, 0.3, 0.01, mat.oak, x, 0.25, 0.215, g)
    for (const x of [-0.55, 0.55]) cyl(0.015, 0.01, 0.06, mat.brass, x, 0.0, 0.15, g)
    easedBox(1.12, 0.66, 0.04, mat.black, 0, 0.92, -0.12, g)
    tvGlass = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 0.62), mat.tvGlass)
    tvGlass.position.set(0, 0.92, -0.098)
    g.add(tvGlass)
    tvLight = new THREE.PointLight(0xc8b0ff, 0, 2.4, 2)
    tvLight.position.set(0, 0.92, 0.3)
    g.add(tvLight)
    easedBox(0.064, 0.13, 0.035, mat.black, 0, 0.53, -0.12, g)
    easedBox(0.2, 0.02, 0.14, mat.metal, 0, 0.46, -0.1, g)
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
    cushion(0.54, 0.14, 0.62, mat.sofaSoft, 0, ARMCHAIR.seat - 0.07, 0.04, a) // the seat cushion
    for (const s of [-1, 1]) rounded(0.13, 0.36, 0.7, 0.05, mat.sofa, s * 0.325, 0.12, -0.02, a) // the arms
    rounded(0.78, 0.52, 0.14, 0.06, mat.sofa, 0, 0.3, -0.34, a).rotation.x = -0.1 // the back
    cushion(0.44, 0.34, 0.14, mat.fabric, -0.05, 0.61, -0.24, a).rotation.x = -0.25 // a cushion against it
  }

  // ---------- bookshelf ----------
  let shelf: Shelf
  {
    // Built in its own frame: width along x, depth along z, back at z = 0.
    const g = inner(movable('bookshelf'), 0.025)
    const hgt = 1.9, d = 0.34, len = 1.4
    easedBox(len, 0.03, d, mat.oak, 0, hgt, d / 2, g)
    surface('bookshelf', 0.45, hgt + 0.015, d / 2 + 0.02, g)
    for (const x of [-len / 2, len / 2]) box(0.03, hgt, d, mat.oak, x, hgt / 2, d / 2, g)
    box(len, hgt, 0.02, mat.oak, 0, hgt / 2, 0.01, g)
    for (let s = 0; s < 5; s++) box(len - 0.04, 0.025, d - 0.02, mat.oak, 0, 0.06 + s * 0.38, d / 2 + 0.01, g)
    // Her books are put on by shelf.ts; until it knows them the old seeded
    // ones stand there.
    shelf = new Shelf(g)
    shelf.useFallback(() => seeded(11))
    shelf.setDesk(deskBooks)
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
    grille.material.map = weave
    r.add(grille)
    for (let i = -3; i <= 3; i++) {
      const y = i * 0.013
      const length = 2 * Math.sqrt(0.054 ** 2 - y ** 2)
      box(length, 0.003, 0.004, mat.walnut, -0.07, 0.1 + y, 0.09, r)
    }
    const dial = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.045), mat.glow)
    dial.position.set(0.07, 0.12, 0.087)
    r.add(dial)
    for (let i = 0; i < 9; i++) box(0.0015, i % 2 ? 0.009 : 0.015, 0.001, mat.walnut, 0.03 + i * 0.01, 0.126, 0.088, r)
    box(0.0018, 0.031, 0.001, mat.black, 0.086, 0.12, 0.089, r)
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

  // ---------- wardrobe: her clothes ----------
  {
    // Built from its back against the wall (z 0) to its doors (z 0.58).
    // rounded() bevels 2 cm past the size it is given, so the body's front
    // is at F and the doors stand on that, not on D: on D they were in the
    // same plane as the body and flickered.
    const g = movable('wardrobe')
    const W = 1.1, H = 2.02, D = 0.58, F = D + 0.02
    rounded(W, H, D, 0.02, mat.walnut, 0, 0, D / 2, g)
    rounded(W + 0.06, 0.06, D + 0.04, 0.02, mat.walnut, 0, H, D / 2, g) // cornice
    const door = M(0x6e4a2e, { map: grain, roughness: 0.7 })
    for (const s of [-1, 1]) {
      easedBox(W / 2 - 0.03, H - 0.16, 0.02, door, s * (W / 4), 0.08 + (H - 0.16) / 2, F + 0.01, g)
      box(0.018, 0.22, 0.03, mat.brass, s * 0.05, 1.05, F + 0.035, g)
    }
    box(0.01, H - 0.16, 0.025, mat.walnut, 0, 0.08 + (H - 0.16) / 2, F + 0.012, g)
  }

  // ---------- bed, nightstand, fairy lights ----------
  const shadesBed: THREE.MeshStandardMaterial[] = []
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
    rounded(1.42, 0.06, 0.25, 0.08, M(0xe0a458, { map: weave, roughness: 1 }), 0, 0.5, c + 0.92, g) // blanket at the foot
    for (const x of [-0.35, 0.35]) {
      const p = cushion(0.60, 0.16, 0.39, mat.linen, x, 0.56, 0.42, g)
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
    easedBox(0.38, 0.17, 0.022, mat.walnut, 0, 0.39, 0.213, n)
    easedBox(0.12, 0.012, 0.02, mat.brass, 0, 0.39, 0.23, n)
    // The mug stands on the bed's side of the lamp (arrange keeps it there).
    surface('nightstand', -0.1, 0.54, 0.13, n)
    const ceramic = [[0.04, 0], [0.064, 0.015], [0.078, 0.055], [0.08, 0.095], [0.067, 0.14], [0.038, 0.177], [0.03, 0.195], [0.03, 0.23]]
    shaped(new THREE.LatheGeometry(ceramic.map(([r, y]) => new THREE.Vector2(r, y)), 40), M(0xd8cfc0, { roughness: 0.32 }), 0, 0.54, 0, n)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.6, roughness: 1, side: THREE.DoubleSide })
    shadesBed.push(shadeMat)
    cyl(0.11, 0.16, 0.18, shadeMat, 0, 0.86, 0, n).castShadow = false
    bedLamp = new THREE.PointLight(0xffb56b, 3.8, 6, 2)
    bedLamp.position.set(0, 0.86, 0)
    bedLamp.castShadow = true
    bedLamp.shadow.mapSize.set(1024, 1024)
    bedLamp.shadow.bias = -0.004
    bedLamp.shadow.normalBias = 0.02
    n.add(bedLamp)
    // A string of fairy lights along the wall above the bed.
    bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.018, 8, 6), mat.glow, 30)
    const tmp = new THREE.Object3D()
    for (let i = 0; i < 30; i++) {
      const t = i / 29
      tmp.position.set(0.08, 2.15 - Math.sin(t * Math.PI * 3) * 0.08 - Math.sin(t * Math.PI) * 0.12, 1.3 + t * 2.2)
      tmp.updateMatrix()
      bulbs.setMatrixAt(i, tmp.matrix)
    }
    rooms.bedroom.group.add(bulbs)
  }

  // ---------- what else is in each room ----------
  const shades: THREE.MeshStandardMaterial[] = shadesBed
  // A floor lamp; the room's lamp light hangs in its shade (enter).
  const floorLampAt = (room: RoomBuilt, x: number, z: number) => {
    const lamp = new THREE.Group()
    lamp.position.set(x, 0, z)
    room.group.add(lamp)
    cyl(0.14, 0.16, 0.03, mat.metal, 0, 0.015, 0, lamp)
    cyl(0.012, 0.012, 1.55, mat.brass, 0, 0.8, 0, lamp)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.5, roughness: 1, side: THREE.DoubleSide })
    shades.push(shadeMat)
    cyl(0.16, 0.24, 0.28, shadeMat, 0, 1.62, 0, lamp).castShadow = false
    room.lamp.set(x, 1.55, z)
    room.rounds.push({ x, z, r: 0.16 })
  }
  const plant = (room: RoomBuilt, x: number, z: number, kind: PlantKind) => {
    room.rounds.push({ x, z, r: 0.2 })
    const p = makePlant(kind, Math.round(x * 10 + z * 100))
    p.position.set(x, 0, z)
    p.rotation.y = x * 7 + z * 3
    room.group.add(p)
  }
  const rugAt = (room: RoomBuilt, w: number, d: number, x: number, z: number) => {
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat.rug)
    rug.rotation.x = -Math.PI / 2
    rug.position.set(x, 0.006, z)
    rug.receiveShadow = true
    room.group.add(rug)
  }
  // Study: a lamp in the corner, a rug, a plant, a pinboard on the right wall.
  floorLampAt(rooms.study, 0.34, 4.64)
  rugAt(rooms.study, 2.2, 1.6, 3.0, 2.5)
  plant(rooms.study, 5.6, 4.6, 'fiddle')
  // Things hung on a wall stand 1.5 cm off it: the wall's face is shared
  // with the room behind, and a back flush with it shows through there.
  box(0.03, 0.8, 1.3, M(0xb08a5a, { roughness: 1 }), 5.97, 1.45, 3.2, rooms.study.group)
  for (let i = 0; i < 6; i++) box(0.006, 0.14 + (i % 3) * 0.04, 0.18, M([0xf2e8c8, 0xd8e6f2, 0xf2d0c8][i % 3], { roughness: 1 }), 5.949, 1.3 + Math.floor(i / 3) * 0.34, 2.8 + (i % 3) * 0.4, rooms.study.group)
  // Living room: a lamp, a big rug, a plant by the glass doors.
  floorLampAt(rooms.living, 0.34, 0.36)
  rugAt(rooms.living, 2.6, 1.9, 3.1, 2.8)
  plant(rooms.living, 5.7, 1.0, 'monstera')
  // Bedroom: a lamp in the far corner and a small rug by the bed.
  floorLampAt(rooms.bedroom, 3.62, 3.62)
  rugAt(rooms.bedroom, 1.2, 1.6, 2.3, 2.2)
  // Hall: a runner, the coat hook with her scarf by the front door, a console
  // with a plant, and two framed pictures, Thomas's: a cockpit over the Earth
  // and a desk by the sea in Malta. They are 16:9, so the frames are too.
  {
    const hall = rooms.hall
    rugAt(hall, 1.1, 4.6, 2.0, 3.3)
    box(0.2, 0.03, 0.03, mat.brass, 3.2, 1.75, 0.02, hall.group)
    const scarf = M(0xe0a458, { map: weave, roughness: 1, side: THREE.DoubleSide })
    const tail = shaped(curtainGeometry(0.48), scarf, 3.18, 1.51, 0.045, hall.group)
    tail.scale.set(0.38, 1, 0.36)
    const fold = shaped(curtainGeometry(0.32), scarf, 3.22, 1.59, 0.079, hall.group)
    fold.scale.set(0.34, 1, 0.30)
    fold.rotation.z = 0.13
    easedBox(0.36, 0.05, 1.1, mat.oak, 0.2, 0.82, 3.6, hall.group)
    hall.blocks.push({ x0: 0, x1: 0.38, z0: 3.05, z1: 4.15 })
    for (const z of [3.1, 4.1]) box(0.04, 0.8, 0.04, mat.walnut, 0.2, 0.4, z, hall.group)
    plant(hall, 0.22, 3.25, 'snake')
    hall.lamp.set(2.0, 2.2, 3.0)
    const pictures = new THREE.TextureLoader()
    for (const [z, file] of [[3.55, './room/cockpit.jpg'], [4.25, './room/malta.jpg']] as const) {
      const w = 0.6
      const h = 0.36
      box(0.03, h, w, mat.walnut, 3.97, 1.6, z, hall.group)
      const tex = pictures.load(file)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = 8
      textures.push(tex)
      const pic = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.05, h - 0.05), M(0xffffff, { map: tex, roughness: 0.55 }))
      pic.position.set(3.951, 1.6, z)
      pic.rotation.y = -Math.PI / 2
      hall.group.add(pic)
    }
  }

  // Furniture built into a room that steps aside when it is between the
  // camera and her, as the movable things do (roomStage's occlusion).
  const decorList: THREE.Group[] = []
  const decor = (room: RoomBuilt) => {
    const d = new THREE.Group()
    room.group.add(d)
    decorList.push(d)
    return d
  }
  // Kitchen: the counter under the garden window with the sink and her
  // coffee machine, the fridge with its note board, a round table with two
  // chairs under a pendant lamp.
  {
    const k = rooms.kitchen
    const stone = M(0xd9d4c8, { roughness: 0.4 })
    const cupboard = M(0x46597a, { roughness: 0.6 })
    {
      const d = decor(k)
      // The carcass is open under the bowl. The worktop has a matching cutout.
      box(1.9, 0.86, 0.04, cupboard, 1.05, 0.43, 0.57, d)
      for (const x of [0.12, 1.98]) box(0.04, 0.86, 0.58, cupboard, x, 0.43, 0.3, d)
      const counter = new THREE.Shape()
      counter.moveTo(-0.98, -0.32)
      counter.lineTo(-0.98, 0.32)
      counter.lineTo(0.98, 0.32)
      counter.lineTo(0.98, -0.32)
      counter.closePath()
      const opening = new THREE.Path()
      opening.absellipse(0.05, 0.02, 0.244, 0.164, 0, Math.PI * 2, false, 0)
      counter.holes.push(opening)
      const slab = new THREE.ExtrudeGeometry(counter, { depth: 0.04, bevelEnabled: false, curveSegments: 32 })
      slab.rotateX(-Math.PI / 2)
      shaped(slab, stone, 1.05, 0.86, 0.32, d)
      for (const x of [0.33, 0.8, 1.28, 1.75]) {
        easedBox(0.44, 0.7, 0.01, cupboard, x, 0.45, 0.595, d)
        box(0.12, 0.012, 0.015, mat.brass, x, 0.74, 0.605, d)
      }
      // The sink under the window and its tap.
      const steelSink = M(0xb7c1c6, { metalness: 0.64, roughness: 0.31, side: THREE.DoubleSide })
      const profile = [[0.001, -0.139], [0.40, -0.136], [0.72, -0.12], [0.86, -0.09], [0.96, -0.015], [0.98, 0.004], [1.035, 0.006], [1.05, 0.001]]
      const basin = shaped(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 64), steelSink, 1.1, 0.90, 0.3, d)
      basin.scale.set(0.245, 1, 0.165)
      cyl(0.021, 0.021, 0.003, mat.metal, 1.1, 0.764, 0.3, d)
      const spout = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.18, 0),
        new THREE.Vector3(0, 0.245, 0.06), new THREE.Vector3(0, 0.235, 0.13), new THREE.Vector3(0, 0.18, 0.15),
      ])
      shaped(new THREE.TubeGeometry(spout, 32, 0.012, 12, false), mat.brass, 1.1, 0.90, 0.1, d)
      cyl(0.023, 0.029, 0.035, mat.brass, 1.1, 0.916, 0.1, d)
      // Her coffee machine, a little red light on its front.
      easedBox(0.26, 0.36, 0.19, mat.black, 1.75, 1.08, 0.185, d)
      easedBox(0.26, 0.115, 0.30, mat.black, 1.75, 1.2025, 0.24, d)
      cyl(0.043, 0.034, 0.028, mat.metal, 1.75, 1.132, 0.343, d)
      cyl(0.018, 0.012, 0.025, mat.brass, 1.75, 1.106, 0.343, d)
      box(0.2, 0.05, 0.12, mat.metal, 1.75, 0.94, 0.38, d)
      box(0.03, 0.03, 0.01, M(0x220000, { emissive: 0xff3020, emissiveIntensity: 2 }), 1.68, 1.18, 0.395, d)
      // A shelf with jars over the counter's end.
      box(0.5, 0.03, 0.22, mat.oak, 1.75, 1.55, 0.11, d)
      for (let i = 0; i < 3; i++) {
        cyl(0.047, 0.047, 0.015, mat.walnut, 1.6 + i * 0.15, 1.718, 0.11, d)
        cyl(0.045, 0.045, 0.14, M([0xc9a06a, 0x8a6b4a, 0xe8e0cf][i], { roughness: 0.4 }), 1.6 + i * 0.15, 1.64, 0.11, d)
      }
      k.blocks.push({ x0: 0, x1: 2.05, z0: 0, z1: 0.66 })
    }
    {
      const d = decor(k)
      // The fridge, and her lists pinned on its door.
      const enamel = M(0xdfe3e6, { roughness: 0.35, metalness: 0.2 })
      easedBox(0.65, 1.8, 0.55, enamel, 3.52, 0.9, 0.385, d)
      easedBox(0.646, 1.237, 0.078, enamel, 3.52, 0.62, 0.691, d)
      easedBox(0.646, 0.55, 0.078, enamel, 3.52, 1.525, 0.691, d)
      box(0.02, 0.36, 0.03, mat.metal, 3.25, 1.45, 0.745, d)
      box(0.02, 0.36, 0.03, mat.metal, 3.25, 0.95, 0.745, d)
      for (let i = 0; i < 4; i++) box(0.1 + (i % 2) * 0.03, 0.13, 0.004, M([0xf2e8c8, 0xd8e6f2, 0xf2d0c8, 0xe0f0d0][i], { roughness: 1 }), 3.45 + (i % 2) * 0.17, 1.6 - Math.floor(i / 2) * 0.17, 0.733, d)
      k.blocks.push({ x0: 3.15, x1: 4, z0: 0, z1: 0.8 })
    }
    {
      const d = decor(k)
      // The table and its chairs.
      cyl(0.45, 0.45, 0.04, mat.oak, 2.2, 0.74, 2.4, d, 32)
      cyl(0.04, 0.04, 0.72, mat.metal, 2.2, 0.36, 2.4, d)
      cyl(0.22, 0.25, 0.03, mat.metal, 2.2, 0.015, 2.4, d)
      for (let i = 0; i < 3; i++) {
        const a = i * 2.1
        const fruit = new THREE.Mesh(new THREE.SphereGeometry(0.04, 24, 16), M([0xd9542e, 0xe8b13a, 0x7fae3e][i], { roughness: 0.5 }))
        fruit.position.set(2.2 + Math.cos(a) * 0.05, 0.8, 2.4 + Math.sin(a) * 0.05)
        fruit.scale.y = 0.92
        cyl(0.002, 0.003, 0.017, mat.walnut, fruit.position.x, 0.84, fruit.position.z, d).rotation.z = 0.17
        d.add(fruit)
      }
      k.rounds.push({ x: 2.2, z: 2.4, r: 0.47 })
      for (const [x, yaw] of [[1.55, Math.PI / 2], [2.85, -Math.PI / 2]] as const) {
        const c = new THREE.Group()
        c.position.set(x, 0, 2.4)
        c.rotation.y = yaw
        d.add(c)
        easedBox(0.4, 0.04, 0.4, mat.oak, 0, 0.45, 0, c)
        easedBox(0.40, 0.10, 0.035, mat.oak, 0, 0.84, -0.19, c)
        for (const sx of [-0.16, -0.08, 0, 0.08, 0.16]) cyl(0.011, 0.014, 0.35, mat.walnut, sx, 0.63, -0.19, c)
        for (const [lx, lz] of [[-0.17, -0.17], [0.17, -0.17], [-0.17, 0.17], [0.17, 0.17]]) box(0.03, 0.44, 0.03, mat.walnut, lx, 0.22, lz, c)
        k.rounds.push({ x, z: 2.4, r: 0.24 })
      }
    }
    // The pendant over the table: the room's lamp light hangs in it.
    const pendant = decor(k)
    cyl(0.005, 0.005, 0.6, mat.black, 2.2, ROOM_H - 0.3, 2.4, pendant)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.5, roughness: 1, side: THREE.DoubleSide })
    shades.push(shadeMat)
    cyl(0.06, 0.2, 0.18, shadeMat, 2.2, ROOM_H - 0.68, 2.4, pendant).castShadow = false
    k.lamp.set(2.2, ROOM_H - 0.8, 2.4)
    rugAt(k, 1.4, 1.0, 2.0, 3.4)
  }

  // Workshop: the hologram printer in the middle, the workbench and its
  // pegboard along the right wall, the projection wall with five views of
  // the model on the left, the shelf of finished builds across the front.
  let holo: THREE.Group
  let viewsTex: THREE.CanvasTexture
  let mindParts: MindParts
  {
    const w = rooms.workshop
    const g = w.group
    const steel = M(0x5b6470, { metalness: 0.6, roughness: 0.4 })
    const cyan = new THREE.MeshBasicMaterial({ color: 0x5fe3f2, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
    // The printer: a round base, a glowing ring, and the model it is making
    // turning in the light above it.
    cyl(0.5, 0.55, 0.72, M(0x2a2f3a, { metalness: 0.5, roughness: 0.35 }), 4.0, 0.36, 2.9, g, 40)
    cyl(0.46, 0.46, 0.03, M(0x0a1a20, { emissive: 0x2fc3d9, emissiveIntensity: 1.6 }), 4.0, 0.735, 2.9, g, 40)
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.012, 8, 48), M(0x0a1a20, { emissive: 0x5fe3f2, emissiveIntensity: 2.4 }))
    ring.rotation.x = -Math.PI / 2
    ring.position.set(4.0, 0.75, 2.9)
    g.add(ring)
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.9, 32, 1, true), new THREE.MeshBasicMaterial({ color: 0x2fc3d9, transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }))
    beam.position.set(4.0, 1.2, 2.9)
    beam.raycast = () => {}
    g.add(beam)
    holo = new THREE.Group()
    holo.position.set(4.0, 1.3, 2.9)
    g.add(holo)
    const shape = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.24, 1)), new THREE.LineBasicMaterial({ color: 0x8ff0ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }))
    holo.add(shape)
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 1), cyan)
    holo.add(core)
    for (const o of [beam, shape, core]) o.castShadow = false
    w.rounds.push({ x: 4.0, z: 2.9, r: 0.58 })
    {
      const d = decor(w)
      // The workbench, the pegboard over it with tools, a vice and a part.
      easedBox(0.7, 0.05, 3.7, mat.oak, 6.6, 0.88, 2.65, d)
      for (const [x, z] of [[6.3, 0.85], [6.9, 0.85], [6.3, 4.45], [6.9, 4.45]]) box(0.05, 0.86, 0.05, steel, x, 0.43, z, d)
      box(0.62, 0.03, 3.6, mat.walnut, 6.6, 0.25, 2.65, d)
      const pegPattern = keep(canvasTex(32, 32, (c) => {
        c.fillStyle = '#e9dfd0'
        c.fillRect(0, 0, 32, 32)
        c.fillStyle = '#594c41'
        c.beginPath()
        c.arc(16, 16, 3.2, 0, Math.PI * 2)
        c.fill()
      }, [72, 20]))
      const board = M(0xb08a5a, { map: pegPattern, roughness: 1 })
      box(0.02, 1.0, 3.6, board, 6.975, 1.55, 2.65, d)
      const tools = [0x23252c, 0xc0503f, 0x3a6fb0, 0xc79a55, 0x23252c, 0x1f8f86]
      // Two rows of six; the second sits between the first's, not on them.
      for (let i = 0; i < 12; i++) {
        const z = 1.0 + (i % 6) * 0.55 + (i < 6 ? 0 : 0.24)
        const y = i < 6 ? 1.34 : 1.77
        const grip = M(tools[i % tools.length], { roughness: 0.63 })
        cyl(0.019, 0.017, 0.13, grip, 6.937, y - 0.055, z, d)
        cyl(0.009, 0.009, 0.11, steel, 6.937, y + 0.058, z, d)
        if (i % 3 === 0) easedBox(0.034, 0.038, 0.128, steel, 6.937, y + 0.125, z, d)
        if (i % 3 === 1) easedBox(0.012, 0.085, 0.032, steel, 6.937, y + 0.13, z, d)
        if (i % 3 === 2) cyl(0.004, 0.007, 0.07, steel, 6.937, y + 0.146, z, d)
      }
      easedBox(0.16, 0.1, 0.12, steel, 6.45, 0.96, 1.2, d)
      for (const x of [6.395, 6.49]) easedBox(0.036, 0.058, 0.16, steel, x, 1.027, 1.2, d)
      cyl(0.012, 0.012, 0.13, mat.metal, 6.35, 0.974, 1.2, d).rotation.z = Math.PI / 2
      cyl(0.005, 0.005, 0.105, mat.brass, 6.29, 0.974, 1.2, d).rotation.x = 0.35
      box(0.12, 0.12, 0.12, M(0xe0a458, { roughness: 0.6 }), 6.55, 0.97, 3.4, d)
      cyl(0.05, 0.05, 0.1, M(0x3a6fb0, { roughness: 0.6 }), 6.6, 0.96, 3.8, d)
      w.blocks.push({ x0: 6.2, x1: 7, z0: 0.75, z1: 4.55 })
    }
    // A stool by the bench.
    cyl(0.17, 0.17, 0.04, mat.walnut, 5.75, 0.62, 3.6, g)
    cyl(0.025, 0.025, 0.6, steel, 5.75, 0.31, 3.6, g)
    cyl(0.16, 0.18, 0.02, steel, 5.75, 0.01, 3.6, g)
    w.rounds.push({ x: 5.75, z: 3.6, r: 0.2 })
    // The projection wall: five views of the model, as her builds are looked at.
    const views = canvasTex(1024, 256, (c, cw, ch) => {
      c.fillStyle = '#071319'
      c.fillRect(0, 0, cw, ch)
      for (let i = 0; i < 5; i++) {
        const x0 = 14 + i * 202, y0 = 24, pw = 186, ph = 208
        c.strokeStyle = 'rgba(95, 227, 242, 0.35)'
        c.lineWidth = 2
        c.strokeRect(x0, y0, pw, ph)
        // A box seen from five angles, drawn as its edges.
        const a = (i - 2) * 0.55, tilt = i === 4 ? 1.2 : 0.35
        const pts: [number, number][] = []
        for (const [x, y, z] of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) {
          const rx = x * Math.cos(a) - z * Math.sin(a), rz = x * Math.sin(a) + z * Math.cos(a)
          const ry = y * Math.cos(tilt) - rz * Math.sin(tilt)
          pts.push([x0 + pw / 2 + rx * 42, y0 + ph / 2 - ry * 42])
        }
        c.strokeStyle = '#8ff0ff'
        c.lineWidth = 3
        c.beginPath()
        for (const [p, q] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) {
          c.moveTo(...pts[p])
          c.lineTo(...pts[q])
        }
        c.stroke()
      }
    })
    textures.push(views)
    viewsTex = views
    box(0.04, 1.06, 3.06, mat.black, 0.02, 1.5, 2.1, g)
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(3, 0.75), new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: views, emissiveIntensity: 0.9, roughness: 1 }))
    wall.position.set(0.045, 1.5, 2.1)
    wall.rotation.y = Math.PI / 2
    g.add(wall)
    {
      const d = decor(w)
      // The shelf of finished builds.
      for (const y of [0.05, 0.55, 1.05, 1.55]) box(6.3, 0.03, 0.38, mat.oak, 3.65, y, 5.79, d)
      for (const x of [0.5, 3.65, 6.8]) box(0.03, 1.6, 0.38, mat.oak, x, 0.8, 5.79, d)
      const made = [0xe0a458, 0x3a6fb0, 0xc0503f, 0x1f8f86, 0xd9d4c8, 0x8c6bb8]
      for (let i = 0; i < 15; i++) {
        const m = M(made[i % made.length], { roughness: 0.5 })
        const x = 0.95 + (i % 5) * 1.25 + (i % 2) * 0.2, y = 0.57 + Math.floor(i / 5) * 0.5
        const kind = i % 4
        const geo = kind === 0 ? new THREE.BoxGeometry(0.16, 0.16, 0.16) : kind === 1 ? new THREE.ConeGeometry(0.09, 0.2, 16) : kind === 2 ? new THREE.TorusGeometry(0.07, 0.025, 10, 24) : new THREE.SphereGeometry(0.08, 16, 10)
        const o = new THREE.Mesh(geo, m)
        o.position.set(x, y + (kind === 2 ? 0.1 : kind === 0 ? 0.08 : 0.1), 5.78)
        o.castShadow = true
        d.add(o)
      }
      w.blocks.push({ x0: 0.45, x1: 6.85, z0: 5.55, z1: 6 })
    }
    // Her mind chair, before the wall of views and turned into the room: a
    // reclining seat on a round raised base with palm pads on the armrests, in
    // steel and dark leather, lit in the printer's cyan.
    {
      const d = decor(w)
      const dark = M(0x1c212b, { metalness: 0.5, roughness: 0.4 })
      const glow = (i: number) => M(0x0a1a20, { emissive: 0x5fe3f2, emissiveIntensity: i })
      const ringMat = glow(0)
      const grp = new THREE.Group()
      grp.position.set(1.6, 0, 2.0)
      grp.rotation.y = Math.PI / 2
      d.add(grp)
      // The raised base: a wide disc, a step, the ring of light, the column.
      cyl(0.78, 0.82, 0.12, dark, 0, 0.06, 0, grp, 48)
      cyl(0.6, 0.64, 0.05, steel, 0, 0.145, 0, grp, 40)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.014, 8, 64), ringMat)
      ring.rotation.x = Math.PI / 2
      ring.position.y = 0.122
      grp.add(ring)
      cyl(0.1, 0.16, 0.34, steel, 0, 0.33, 0, grp, 24)
      // The seat assembly tips back about a hinge just under her hips.
      const seat = new THREE.Group()
      const hinge = new THREE.Vector3(0, 0.5, -0.08)
      seat.position.copy(hinge)
      grp.add(seat)
      const moving = buildAncientSeat(seat)
      // The hologram floats above her and in front of her; pulses leave from the emitter.
      const holoG = new THREE.Group()
      holoG.position.set(0, 1.55, 0.85)
      grp.add(holoG)
      const emitter = new THREE.Object3D()
      emitter.position.set(0, 1.45, 0.45)
      grp.add(emitter)
      w.rounds.push({ x: 1.6, z: 2.0, r: 0.8 })
      mindParts = { group: grp, seat, hinge, ...moving, ringMat, holo: holoG, emitter, seatAt: new THREE.Vector3(0, 0.58, 0) }
    }
    // An industrial lamp hanging over the printer: the room's light.
    const pendant = decor(w)
    cyl(0.005, 0.005, 0.5, mat.black, 4.0, ROOM_H - 0.25, 2.2, pendant)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.5, roughness: 1, side: THREE.DoubleSide })
    shades.push(shadeMat)
    cyl(0.05, 0.22, 0.16, M(0x1f8f86, { roughness: 0.5, side: THREE.DoubleSide }), 4.0, ROOM_H - 0.56, 2.2, pendant)
    cyl(0.05, 0.05, 0.02, shadeMat, 4.0, ROOM_H - 0.64, 2.2, pendant).castShadow = false
    w.lamp.set(4.0, ROOM_H - 0.75, 2.2)
    plant(w, 6.55, 5.4, 'snake')
  }

  // Garden: what she walks round out there (island.ts draws it, in the
  // plan's frame; the garden's own frame is the plan's moved 7 m), and a
  // lantern by the bench, where its light hangs.
  {
    const gd = rooms.garden
    gd.rounds.push({ x: 4.4, z: 1.6, r: 0.3 }, { x: 3.2, z: 2.4, r: 0.45 })
    gd.blocks.push({ x0: 7.0, x1: 8.6, z0: 5.35, z1: 5.85 }, { x0: 10.5, x1: 13.7, z0: 0.55, z1: 1.65 }, { x0: 0, x1: 17, z0: 0, z1: 0.1 })
    const lantern = decor(gd)
    cyl(0.04, 0.05, 1.5, mat.black, 6.7, 0.75, 5.6, lantern)
    const shadeMat = M(0xf2e2c4, { emissive: 0xffb86a, emissiveIntensity: 0.5, roughness: 1 })
    shades.push(shadeMat)
    box(0.16, 0.22, 0.16, shadeMat, 6.7, 1.6, 5.6, lantern).castShadow = false
    box(0.2, 0.03, 0.2, mat.black, 6.7, 1.725, 5.6, lantern)
    gd.rounds.push({ x: 6.7, z: 5.6, r: 0.12 })
    gd.lamp.set(6.7, 1.6, 5.6)
  }

  // ---------- light ----------
  // The ground colour stands for the light thrown back by the floor.
  const hemi = new THREE.HemisphereLight(0x9fb4e8, 0x7a6858, 0.35)
  scene.add(hemi)
  // The sun comes in at the current room's window (enter puts it there).
  const sun = new THREE.DirectionalLight(0x9db8ff, 1.1)
  scene.add(sun, sun.target)
  sun.castShadow = true
  // The shadow camera is fitted to the house each time the sun moves (roomStage
  // lightRig); the window's patch of light depends on the walls casting.
  sun.shadow.mapSize.set(3072, 3072)
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.02
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.5, far: 14 })
  // One lamp light, hung in the current room's lamp.
  const floorLamp = new THREE.PointLight(0xffb870, 4.2, 7, 2)
  floorLamp.castShadow = true
  floorLamp.shadow.mapSize.set(1024, 1024)
  floorLamp.shadow.bias = -0.004
  floorLamp.shadow.normalBias = 0.02

  const built: Built = {
    walls: [], groups, rooms, current: first,
    enter: (name) => {
      // The whole house is drawn, each room where it is on the plan, seen
      // from the frame of the room she is in (which stays put).
      const into = houseFrame(name).invert()
      for (const r of BUILT) {
        rooms[r].group.visible = true
        into.clone().multiply(houseFrame(r)).decompose(rooms[r].group.position, rooms[r].group.quaternion, rooms[r].group.scale)
        rooms[r].group.updateMatrixWorld(true)
      }
      for (const door of pocketed) alignDoorPockets(door)
      const room = rooms[name]
      built.current = name
      built.walls = room.walls
      built.curtains = room.curtains
      if (room.window) groups.window = room.window
      else delete groups.window
      room.group.add(floorLamp)
      floorLamp.position.copy(room.lamp)
      const win = room.def.window
      const cx = win ? (win.x0 + win.x1) / 2 : room.def.w / 2
      // Until the stage points it, from the south at the window.
      sun.position.set(cx + 0.75, 4, -4)
      sun.target.position.set(cx - 0.85, 0, room.def.d / 2 + 0.2)
    },
    deskScreen, flash, curtains: [], glow: mat.glow, feedMat,
    tvGlassMat: mat.tvGlass, tvGlass, tvLight, shades,
    lights: { floor: floorLamp, bed: bedLamp, desk: deskLamp, monitor: monitorLight, sun, hemi },
    textures, reflector, bulbs,
    // Only the bed has anything that changes with where it stands.
    arrange: (id, place) => {
      if (id === 'bed') {
        const side = sideOf(place, ROOMS.bedroom)
        nightstand.position.x = side * 1.05
        surfaces.nightstand.position.x = -side * 0.1
      }
    },
    screenMats: new Set<THREE.Material>([mat.screen, mat.glow, feedMat, flash]),
    holo: holo!,
    views: viewsTex!,
    mind: mindParts!,
    decor: decorList,
    automaticDoors,
    chair: chairGroup!,
    armchair: armchair!,
    shelf,
    surfaces,
  }
  built.enter(first)
  return built
}

// Where a room sits in the house: from its own frame to the plan's.
export function houseFrame(room: RoomName): THREE.Matrix4 {
  const p = PLAN[room]
  const street = p.faces === 'street'
  return new THREE.Matrix4().makeRotationY(street ? Math.PI : 0).setPosition(street ? p.x + p.w : p.x, 0, street ? p.z + p.d : p.z)
}

// What takes a point in one room's frame to the same place in another's.
export function frameShift(from: RoomName, to: RoomName): THREE.Matrix4 {
  return houseFrame(to).invert().multiply(houseFrame(from))
}
