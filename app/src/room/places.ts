import * as THREE from 'three'

// Where things can stand in her room, and where she stands to use them.
//
// Frame of an object: its group origin is the middle of its BACK, on the
// floor; local -z is behind it (against the wall), local +z is its front,
// local +x its right as seen from the front. The group is placed by a place
// alone: position (x, 0, z) and rotation.y = yaw.
// Each room has its own places (house.ts).
//
// Yaw convention for the whole room (objects and her): a heading `yaw` points
// along (sin yaw, 0, cos yaw), so yaw 0 faces +z (toward the viewer) and
// atan2(dx, dz) gives the heading toward a point. An object's front faces its
// heading, so a place's yaw is the way the object looks into the room: 0 on
// the back wall, PI/2 on the left wall, -PI/2 on the right wall, PI on the
// front edge. The backend sends the place id; this table is its geometry.

export interface Place {
  x: number
  z: number
  yaw: number
}

// Which way the bed's nightstand and her standing spot lie, in the bed's own
// x: +1 or -1, whichever side is toward the middle of its room.
export function sideOf(p: Place, room: { w: number; d: number }): 1 | -1 {
  const dot = Math.cos(p.yaw) * (room.w / 2 - p.x) - Math.sin(p.yaw) * (room.d / 2 - p.z)
  return dot < 0 ? -1 : 1
}

export function frameOf(p: Place): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(p.x, 0, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw), new THREE.Vector3(1, 1, 1))
}

// Where she stands for each thing and the point she looks at, in the
// object's own frame. The window and the door are fixed in the walls and use
// the frame they were built in (the door's is the world's axes).
export interface Spot {
  stand: [number, number]
  look: [number, number, number]
}

export function spotOf(id: string, side: number): Spot {
  switch (id) {
    case 'computer': return { stand: [0, 1.22], look: [0, 1.05, 0.34] }
    case 'tv': return { stand: [0.2, 1.4], look: [0, 0.95, 0.24] }
    case 'bookshelf': return { stand: [0, 0.95], look: [0, 1.3, 0.19] }
    case 'radio': return { stand: [0, 1.2], look: [0, 0.7, 0.55] }
    case 'mirror': return { stand: [-0.3, 1.2], look: [0, 1.45, 0.15] }
    case 'wardrobe': return { stand: [0, 1.15], look: [0, 1.3, 0.6] }
    case 'bed': return { stand: [side * 1.4, 1.37], look: [0, 0.4, 1.12] }
    case 'window': return { stand: [0, 0.9], look: [0, 1.5, 0] }
    default: return { stand: [0.88, 0], look: [0, 1.3, 0] } // door
  }
}

// The armchair that stands in front of the TV, in the TV's own frame: how far
// out from the TV's back the middle of its seat is (the screen is about 0.14
// in), and how high the top of its cushion is. It faces the TV and goes with it.
export const ARMCHAIR = { z: 1.8, seat: 0.42 }
