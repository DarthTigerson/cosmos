import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

// Her desk computer: a yellow 24-inch iMac (the thin flat one), with its
// matching keyboard and mouse. The screen itself is made by furniture.ts (a
// plane 0.58 x 0.34 at y 1.08, z -0.142 in the desk's frame): the body is
// built round and behind it, every part a few millimetres clear of the next.
// The desk's top is at y 0.76.

const yellow = 0xf2b705
const back = 0xf0cc4a
const white = 0xf4f1e8

export function buildIMac(d: THREE.Group) {
  const std = (color: number, roughness = 0.45) => new THREE.MeshStandardMaterial({ color, roughness })
  const front = std(yellow)
  const rear = std(back, 0.5)
  const bezel = std(white, 0.4)
  const put = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geo, m)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    d.add(mesh)
    return mesh
  }
  const slab = (w: number, h: number, dp: number, m: THREE.Material, x: number, y: number, z: number) => put(new THREE.BoxGeometry(w, h, dp), m, x, y, z)

  // The body: 0.63 wide, from 0.82 to 1.272, 1 cm thin. The screen is at
  // z -0.142; the white bezel's face (z -0.1465) is 4.5 mm behind it.
  slab(0.63, 0.452, 0.01, rear, 0, 1.046, -0.1535)
  const zb = -0.148 // the middle of the 3 mm bezel
  slab(0.63, 0.022, 0.003, bezel, 0, 1.261, zb) // top
  slab(0.025, 0.34, 0.003, bezel, -0.3025, 1.08, zb) // left
  slab(0.025, 0.34, 0.003, bezel, 0.3025, 1.08, zb) // right
  // The chin, in yellow, with a small round mark in the middle of it.
  slab(0.63, 0.09, 0.003, front, 0, 0.865, zb)
  const mark = put(new THREE.CircleGeometry(0.0085, 20), bezel, 0, 0.865, zb + 0.0045)
  mark.castShadow = false
  // The camera dot above the screen.
  const dot = put(new THREE.CircleGeometry(0.0022, 10), std(0x1b1d22), 0, 1.261, zb + 0.0045)
  dot.castShadow = false
  // The stand: a flat foot and a narrow arm up behind the body.
  slab(0.2, 0.012, 0.17, front, 0, 0.7675, -0.19)
  slab(0.06, 0.24, 0.027, front, 0, 0.885, -0.171)

  // The keyboard, its top at y 0.779 where her hands land: a thin cream-
  // yellow body and white keys, 5 rows of 14.
  put(new RoundedBoxGeometry(0.42, 0.014, 0.13, 2, 0.006), std(0xe9cb68), 0, 0.768, 0.16)
  const key = new THREE.BoxGeometry(1, 1, 1)
  const keys = new THREE.InstancedMesh(key, std(0xfbf9f2, 0.5), 14 * 5)
  keys.castShadow = true
  const m = new THREE.Matrix4()
  let n = 0
  const place = (x: number, z: number, w: number) => {
    m.compose(new THREE.Vector3(x, 0.7775, 0.16 + z), new THREE.Quaternion(), new THREE.Vector3(w, 0.003, 0.0175))
    keys.setMatrixAt(n++, m)
  }
  for (let r = 0; r < 5; r++) {
    if (r < 4) {
      for (let c = 0; c < 14; c++) place(-0.1995 + c * 0.0285 + 0.0142, -0.05 + r * 0.0215, 0.0245)
    } else {
      // The bottom row: a few small keys either side of the space bar.
      for (const c of [0, 1, 2, 11, 12, 13]) place(-0.1995 + c * 0.0285 + 0.0142, -0.05 + r * 0.0215, 0.0245)
      place(0, -0.05 + r * 0.0215, 0.19)
    }
  }
  keys.count = n
  keys.position.y = 0
  d.add(keys)

  // The mouse: a low cream shell with a flat base, where her right hand rests.
  const shell = new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2)
  const mouse = put(shell, std(0xf3ecd0, 0.35), 0.3, 0.7625, 0.17)
  mouse.scale.set(0.029, 0.0105, 0.057)
}
