import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

// The moving parts share a frame at the hip hinge. Local +z faces the footrest.
export function buildAncientSeat(seat: THREE.Group) {
  const metal = (color: number, roughness: number) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.48 })
  const frame = metal(0x424957, 0.6)
  const relief = metal(0x87919e, 0.43)
  const recess = metal(0x222836, 0.7)
  const hide = new THREE.MeshStandardMaterial({ color: 0x484456, roughness: 0.84 })
  const glass = new THREE.MeshStandardMaterial({ color: 0x385c83, emissive: 0x319df5, emissiveIntensity: 0, roughness: 0.26 })
  const palm = new THREE.MeshStandardMaterial({ color: 0x747d83, emissive: 0x70d9ff, emissiveIntensity: 0, roughness: 0.34 })

  function mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number) {
    const part = new THREE.Mesh(geometry, material)
    part.position.set(x, y, z)
    part.castShadow = part.receiveShadow = true
    parent.add(part)
    return part
  }
  function cushion(parent: THREE.Group, width: number, height: number, depth: number, mat: THREE.Material, x: number, y: number, z: number) {
    return mesh(parent, new RoundedBoxGeometry(width, height, depth, 2, Math.min(height / 3, 0.03)), mat, x, y, z)
  }
  type Outline = [number, number][]
  function plate(parent: THREE.Group, outline: Outline, thickness: number, mat: THREE.Material, x = 0, y = 0, z = 0) {
    const shape = new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b)))
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelSegments: 1, bevelSize: 0.006, bevelThickness: 0.006 })
    return mesh(parent, geometry, mat, x, y, z)
  }

  cushion(seat, 0.58, 0.10, 0.67, frame, 0, -0.015, 0.065)
  cushion(seat, 0.55, 0.066, 0.62, hide, 0, 0.047, 0.08)
  const back = new THREE.Group()
  back.position.set(0, 0.05, -0.205)
  back.rotation.x = -0.21
  seat.add(back)
  plate(back, [[-0.24, 0], [-0.31, 0.63], [-0.285, 0.82], [0.285, 0.82], [0.31, 0.63], [0.24, 0]], 0.065, frame, 0, 0, -0.075)
  cushion(back, 0.49, 0.72, 0.05, hide, 0, 0.38, 0.005)

  const headrest = new THREE.Group()
  back.add(headrest)
  headrest.position.y = 0.69
  const crown: Outline = [[-0.245, 0], [-0.30, 0.235], [-0.265, 0.31], [0, 0.405], [0.265, 0.31], [0.30, 0.235], [0.245, 0]]
  plate(headrest, crown, 0.074, relief, 0, 0, -0.085)
  // Separate panes leave silver mullions radiating from the base of the crown.
  const pane: Outline = [[0.013, 0.032], [0.012, 0.375], [0.136, 0.326], [0.096, 0.164]]
  const outer: Outline = [[0.033, 0.024], [0.119, 0.154], [0.157, 0.323], [0.25, 0.288], [0.274, 0.223], [0.223, 0.046]]
  const pads: THREE.Object3D[] = []
  for (const sign of [1, -1]) {
    const mirror = (points: Outline): Outline => points.map(([x, y]) => [sign * x, y])
    for (const panel of [pane, outer]) plate(headrest, mirror(panel), 0.009, glass, 0, 0, -0.004)
    // Raised, branching metalwork continues from the back into the crown.
    for (const y of [0.09, 0.35]) {
      plate(back, mirror([[0.012, y], [0.036, y + 0.19], [0.245, y + 0.25], [0.257, y + 0.205], [0.085, y + 0.145], [0.06, y + 0.04]]), 0.012, relief, 0, 0, 0.033)
    }
    const side = new THREE.Group()
    side.position.x = sign * 0.37
    side.rotation.y = -sign * Math.PI / 2
    seat.add(side)
    const shell: Outline = [[-0.30, 0.16], [-0.24, -0.24], [-0.12, -0.31], [0.32, -0.31], [0.34, -0.22], [0.28, -0.17], [0.29, 0.15], [0.20, 0.21], [-0.20, 0.21]]
    // Side profiles are drawn in chair depth/height, then turned outwards.
    const profile = (p: Outline): Outline => p.map(([z, y]) => [z * sign, y])
    plate(side, profile(shell), 0.10, frame, 0, 0, -0.05)
    plate(side, profile([[-0.24, 0.115], [-0.17, -0.17], [-0.09, -0.235], [0.235, -0.235], [0.20, -0.17], [0.04, -0.105], [-0.10, 0.105]]), 0.009, recess, 0, 0, -0.065)
    plate(side, profile([[-0.22, 0.09], [-0.14, 0.08], [-0.025, -0.09], [0.20, -0.19], [0.08, -0.17], [-0.075, -0.11]]), 0.01, relief, 0, 0, -0.079)
    cushion(seat, 0.175, 0.065, 0.60, frame, sign * 0.37, 0.209, -0.01)
    const pad = mesh(seat, new THREE.SphereGeometry(1, 24, 12), palm, sign * 0.37, 0.249, 0.14)
    pad.scale.set(0.074, 0.014, 0.116)
    const contact = new THREE.Object3D()
    contact.position.set(sign * 0.37, 0.263, 0.14)
    seat.add(contact)
    pads.push(contact)
  }
  // The calf panel swings out from the seat lip, carrying the toe plate with it.
  const footrest = new THREE.Group()
  footrest.position.set(0, 0.01, 0.35)
  seat.add(footrest)
  plate(footrest, [[-0.25, 0], [-0.215, -0.30], [-0.17, -0.34], [0.17, -0.34], [0.215, -0.30], [0.25, 0]], 0.045, frame)
  cushion(footrest, 0.36, 0.28, 0.032, hide, 0, -0.14, 0.054)
  cushion(footrest, 0.43, 0.048, 0.19, relief, 0, -0.316, 0.11)
  return { headrest, footrest, pads: [pads[0], pads[1]] as [THREE.Object3D, THREE.Object3D], padMats: [glass, palm] }
}
