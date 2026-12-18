import type { Place } from './places'

// Her home: a few rooms off an entrance hall (HOME board; the plan is the
// "Clarke's Mind Palace" artifact). Only the room she is in is drawn, so each
// room is built in a frame of its own, the same as her single room was: x to
// the right and z toward the viewer, the back wall along z = 0, the left wall
// along x = 0, the floor from (0, 0) to (w, d). The camera looks from the
// front, so each room is turned so that its main window is in its back wall.
// How the rooms join is in their doors: a door names the room it leads to,
// and that room has the matching door back.

export type RoomName = 'study' | 'bedroom' | 'living' | 'hall' | 'kitchen' | 'workshop' | 'garden'
export type Side = 'back' | 'front' | 'left' | 'right'

// An opening in a wall. `at` is the middle of it along the wall: x on the back
// and front walls, z on the left and right walls.
export interface Opening {
  side: Side
  at: number
  width: number
  // Which way along the wall its sliding door opens: toward the far end of
  // the wall (1, the default) or its start (-1), wherever the wall is clear.
  slide?: 1 | -1
}

export interface Doorway extends Opening {
  to: RoomName
  // An open archway: no door in it.
  arch?: boolean
  // Through the room's glass doors (its window): no opening of its own.
  glass?: boolean
  // A door that stays shut: the room behind it is not built yet.
  shut?: boolean
}

// The main window, always in the back wall, with its sill and its top.
export interface WindowDef {
  x0: number
  x1: number
  y0: number
  y1: number
  // Glass doors to the garden rather than a window: no sill, no curtains
  // gathered over the opening.
  glassDoor?: boolean
}

export interface RoomDef {
  name: RoomName
  title: string
  w: number
  d: number
  window: WindowDef | null
  // A second window or glass door in the same wall, when it has two.
  window2?: WindowDef
  doors: Doorway[]
  // Where the movable things in this room can stand.
  places: Record<string, Place>
  // Where a flat thing she made can hang (core house.go homeWalls): the
  // middle of its back on the wall, `low` the lowest its bottom may come
  // (above what stands below it).
  walls?: Record<string, Place & { low: number }>
  // The movable things that live here, each at its starting place.
  objects: Record<string, string>
  // The front door of the house: the 'door' object, where he steps in.
  frontDoor?: Opening
  // Out of doors: no floor, walls or ceiling of its own (the garden).
  open?: boolean
}

export const ROOM_H = 2.5

export const ROOMS: Record<RoomName, RoomDef> = {
  // A wide street window, and her desk against the inner wall across from
  // it, her back to the window as on the plan; the hall through the left wall.
  study: {
    name: 'study',
    title: 'Study',
    w: 6,
    d: 5,
    window: { x0: 1.5, x1: 4.5, y0: 0.95, y1: 2.05 },
    doors: [{ side: 'left', at: 2.55, width: 0.92, to: 'hall' }],
    places: {
      'back-left': { x: 0.75, z: 0, yaw: 0 },
      'under-window': { x: 3.0, z: 0, yaw: 0 },
      'back-right': { x: 5.3, z: 0, yaw: 0 },
      'right-side': { x: 6, z: 1.3, yaw: -Math.PI / 2 },
      'front-middle': { x: 3.55, z: 5, yaw: Math.PI },
    },
    objects: { computer: 'front-middle' },
  },
  // Bed against the left wall, the street window behind; the hall through
  // the right wall.
  bedroom: {
    name: 'bedroom',
    title: 'Bedroom',
    w: 4,
    d: 4,
    window: { x0: 1.5, x1: 2.7, y0: 0.95, y1: 2.05 },
    doors: [{ side: 'right', at: 2.0, width: 0.92, to: 'hall' }],
    places: {
      'left-wall': { x: 0, z: 2.2, yaw: Math.PI / 2 },
      'back-left': { x: 0.75, z: 0, yaw: 0 },
      // The mirror is 0.72 wide: 3.58 leaves it clear of the curtain beside the
      // window (to 3.18) and of the right wall.
      'back-right': { x: 3.58, z: 0, yaw: 0 },
      'front-middle': { x: 2.2, z: 3.96, yaw: Math.PI },
    },
    objects: { bed: 'left-wall', mirror: 'back-right', wardrobe: 'front-middle' },
  },
  // Glass doors to the garden behind, the TV and armchair to one side, her
  // shelves along the left wall; the hall through the right wall.
  living: {
    name: 'living',
    title: 'Living room',
    w: 6,
    d: 5,
    window: { x0: 2.0, x1: 3.6, y0: 0.06, y1: 2.15, glassDoor: true },
    doors: [
      { side: 'right', at: 4.5, width: 0.92, to: 'hall' },
      { side: 'right', at: 2.25, width: 1.5, to: 'kitchen', arch: true },
      { side: 'back', at: 2.8, width: 1.4, to: 'garden', glass: true },
    ],
    places: {
      'back-left': { x: 1.1, z: 0, yaw: 0 },
      'back-right': { x: 4.8, z: 0, yaw: 0 },
      'left-wall': { x: 0, z: 2.1, yaw: Math.PI / 2 },
      'front-left': { x: 0, z: 4.0, yaw: Math.PI / 2 },
      'front-middle': { x: 3.0, z: 4.96, yaw: Math.PI },
    },
    objects: { tv: 'back-right', bookshelf: 'left-wall', radio: 'front-left' },
  },
  // The front door in the back wall, every room's door along the sides.
  hall: {
    name: 'hall',
    title: 'Entrance hall',
    w: 4,
    d: 6,
    window: null,
    frontDoor: { side: 'back', at: 2.0, width: 0.92 },
    doors: [
      { side: 'right', at: 2.55, width: 0.92, to: 'study' },
      { side: 'right', at: 5.5, width: 0.92, to: 'living', slide: -1 },
      { side: 'left', at: 2.0, width: 0.92, to: 'bedroom', slide: -1 },
      { side: 'left', at: 5.0, width: 0.92, to: 'workshop', slide: -1 },
      { side: 'front', at: 2.0, width: 0.92, to: 'kitchen' },
    ],
    places: {},
    walls: {
      'wall-left': { x: 0, z: 3.6, yaw: Math.PI / 2, low: 1.05 },
      'wall-back-left': { x: 0.78, z: 0, yaw: 0, low: 0.9 },
      'wall-front-left': { x: 0.85, z: 6, yaw: Math.PI, low: 0.9 },
      'wall-front-right': { x: 3.15, z: 6, yaw: Math.PI, low: 0.9 },
    },
    objects: {},
  },
  // The counter with her coffee machine under the garden window, the fridge
  // in the corner, a little table with two chairs; the living room through
  // an archway in the left wall, the hall through the front.
  kitchen: {
    name: 'kitchen',
    title: 'Kitchen',
    w: 4,
    d: 4,
    window: { x0: 0.5, x1: 1.7, y0: 1.05, y1: 2.05 },
    doors: [
      { side: 'left', at: 2.25, width: 1.5, to: 'living', arch: true },
      { side: 'front', at: 2.0, width: 0.92, to: 'hall' },
    ],
    places: {},
    objects: {},
  },
  // Wide glass doors to the garden, the hologram printer in the middle, the
  // workbench along the right wall, the projection wall on the left and the
  // shelf of finished builds across the front; the hall through the left wall.
  workshop: {
    name: 'workshop',
    title: 'Workshop',
    w: 7,
    d: 6,
    // Two glass doors to the garden in the back wall (the wing sticks out
    // east of the main block, so its back wall faces the garden's east end).
    window: { x0: 1.1, x1: 3.1, y0: 0.06, y1: 2.15, glassDoor: true },
    window2: { x0: 4.4, x1: 6.4, y0: 0.06, y1: 2.15, glassDoor: true },
    doors: [
      { side: 'left', at: 5.0, width: 0.92, to: 'hall' },
      { side: 'back', at: 2.1, width: 2.0, to: 'garden', glass: true },
      { side: 'back', at: 5.4, width: 2.0, to: 'garden', glass: true },
    ],
    places: {},
    objects: {},
  },
  // Behind the house, out through the living room's and the workshop's
  // glass doors: its front edge is the house's back wall.
  garden: {
    name: 'garden',
    title: 'Garden',
    w: 17,
    d: 7,
    window: null,
    open: true,
    doors: [
      { side: 'front', at: 2.8, width: 1.4, to: 'living', glass: true },
      { side: 'front', at: 12.1, width: 2.0, to: 'workshop', glass: true },
      { side: 'front', at: 15.4, width: 2.0, to: 'workshop', glass: true },
    ],
    places: {},
    objects: {},
  },
}

// Fixed things she goes to that are built in, not moved about: where she
// stands (in the room's frame) and the point she looks at.
export const FIXED: Record<string, { room: RoomName; stand: [number, number]; look: [number, number, number] }> = {
  coffee: { room: 'kitchen', stand: [1.75, 0.95], look: [1.75, 1.05, 0.3] },
  fridge: { room: 'kitchen', stand: [3.45, 1.45], look: [3.45, 1.3, 0.75] },
  printer: { room: 'workshop', stand: [4.0, 3.85], look: [4.0, 1.35, 2.9] },
  workbench: { room: 'workshop', stand: [5.7, 2.65], look: [6.6, 0.95, 2.65] },
  builds: { room: 'workshop', stand: [3.65, 4.9], look: [3.65, 1.2, 5.75] },
  // Her mind chair (chair.ts): she stands beside it, as at any spot, and sits in it for the activity 'chair'.
  chair: { room: 'workshop', stand: [2.55, 2.0], look: [1.6, 0.9, 2.0] },
  pictures: { room: 'hall', stand: [3.1, 3.9], look: [3.98, 1.6, 3.9] },
  tree: { room: 'garden', stand: [5.1, 1.5], look: [6.5, 1.4, -6] },
  flowers: { room: 'garden', stand: [12.1, 2.25], look: [12.1, 0.3, 1.1] },
  sea: { room: 'garden', stand: [8.9, 0.9], look: [9.5, 1.2, -9] },
  // Round the island, out of the garden (the garden's frame runs on past
  // it): the beach in front of the house and the shore to either side.
  beach: { room: 'garden', stand: [7, 21.4], look: [7, 1.0, 30] },
  east: { room: 'garden', stand: [19.3, 8.5], look: [27, 1.0, 8.5] },
  west: { room: 'garden', stand: [-5.3, 8.5], look: [-13, 1.0, 8.5] },
}

// The rooms that are built and can be walked into.
export const BUILT: RoomName[] = ['study', 'bedroom', 'living', 'hall', 'kitchen', 'workshop', 'garden']

// The room each movable thing lives in, and where it starts.
export function homeOf(id: string): RoomName | undefined {
  return BUILT.find((r) => id in ROOMS[r].objects)
}
export const DEFAULT_PLACE: Record<string, string> = Object.assign({}, ...BUILT.map((r) => ROOMS[r].objects))

// Which room each thing is in. The window is in whichever room she is in;
// the door is the front door, in the hall.
export function roomOf(id: string, current: RoomName): RoomName {
  if (id === 'window') return ROOMS[current].window ? current : 'study'
  if (id === 'door') return 'hall'
  return FIXED[id]?.room ?? homeOf(id) ?? current
}

// The way from one room to another, as the rooms passed through after the
// first, ending with `to`. Every built room opens onto the hall, so it is
// one step or two; a search keeps it right if that ever changes.
export function route(from: RoomName, to: RoomName): RoomName[] {
  if (from === to) return []
  const prev = new Map<RoomName, RoomName>([[from, from]])
  const queue: RoomName[] = [from]
  while (queue.length) {
    const r = queue.shift()!
    for (const d of ROOMS[r].doors) {
      if (d.shut || prev.has(d.to)) continue
      prev.set(d.to, r)
      if (d.to === to) {
        const path: RoomName[] = [to]
        for (let at = r; at !== from; at = prev.get(at)!) path.unshift(at)
        return path
      }
      queue.push(d.to)
    }
  }
  return []
}

// The doorway in `room` that leads to `to`.
export function doorTo(room: RoomName, to: RoomName): Doorway | undefined {
  return ROOMS[room].doors.find((d) => d.to === to && !d.shut)
}

// A point just inside a doorway, `inset` metres into the room, and the
// heading that walks into the room through it.
export function insideDoor(room: RoomDef, o: Opening, inset = 0.55): { x: number; z: number; yaw: number } {
  switch (o.side) {
    case 'back': return { x: o.at, z: inset, yaw: 0 }
    case 'front': return { x: o.at, z: room.d - inset, yaw: Math.PI }
    case 'left': return { x: inset, z: o.at, yaw: Math.PI / 2 }
    default: return { x: room.w - inset, z: o.at, yaw: -Math.PI / 2 }
  }
}

// The floor plan of the whole house (the "Clarke's Mind Palace" plan), in
// metres: x to the east, z from the garden (0) to the street (10). Each room
// has its rectangle on it and faces either the street or the garden; its
// own frame is stretched onto the rectangle, so the minimap shows the rooms
// fitting together even where a room is a little bigger inside than on the
// plan.
export const HOUSE = { w: 14, d: 10 }
// The house is not one rectangle: the main block (HOUSE) and, east of it, the
// workshop wing, 3 m further east and 6 m deep along the garden side.
export const WING = { x0: HOUSE.w, x1: 17, z0: 0, z1: 6 }
export const FOOT: { x0: number; x1: number; z0: number; z1: number }[] = [
  { x0: 0, x1: HOUSE.w, z0: 0, z1: HOUSE.d },
  WING,
]
// Whether a point on the plan is inside the house (grown by m).
export const inHouse = (x: number, z: number, m = 0) => FOOT.some((r) => x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m)
export const PLAN: Record<RoomName, { x: number; z: number; w: number; d: number; faces: 'street' | 'garden' }> = {
  living: { x: 0, z: 0, w: 6, d: 5, faces: 'garden' },
  kitchen: { x: 6, z: 0, w: 4, d: 4, faces: 'garden' },
  workshop: { x: 10, z: 0, w: 7, d: 6, faces: 'garden' },
  hall: { x: 6, z: 4, w: 4, d: 6, faces: 'street' },
  study: { x: 0, z: 5, w: 6, d: 5, faces: 'street' },
  bedroom: { x: 10, z: 6, w: 4, d: 4, faces: 'street' },
  garden: { x: 0, z: -7, w: 17, d: 7, faces: 'garden' },
}

// A point of a room's own frame on the plan, and a heading on the plan
// (yaw measured the same way: 0 toward +z).
export function toPlan(room: RoomName, x: number, z: number): { x: number; z: number } {
  const p = PLAN[room]
  const r = ROOMS[room]
  const u = x / r.w
  const v = z / r.d
  return p.faces === 'garden' ? { x: p.x + u * p.w, z: p.z + v * p.d } : { x: p.x + p.w - u * p.w, z: p.z + p.d - v * p.d }
}
export function yawOnPlan(room: RoomName, yaw: number): number {
  return PLAN[room].faces === 'garden' ? yaw : yaw + Math.PI
}
