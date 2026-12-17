// A folding reading light. Y is up, distances are metres, angles are radians.
import * as THREE from './three.mjs'

export function makeProp() {
  const root = new THREE.Group()
  const frame = new THREE.MeshStandardMaterial({ color: 0x677585, metalness: 0.55, roughness: 0.42 })
  const lens = new THREE.MeshStandardMaterial({ color: 0x96a8b5, emissive: 0x80ceff, emissiveIntensity: 0 })
  function part(parent, name, geometry, material, x, y, z) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  part(root, 'plinth', new THREE.CylinderGeometry(0.13, 0.15, 0.045, 32), frame, 0, 0.0225, 0)
  // Trace the side of one cheek plate. Leave a gap for the arm between the pair.
  const cheek = new THREE.Shape()
  cheek.moveTo(-0.06, 0)
  cheek.lineTo(0.06, 0)
  cheek.lineTo(0.035, 0.10)
  cheek.quadraticCurveTo(0, 0.14, -0.035, 0.10)
  cheek.closePath()
  const plate = new THREE.ExtrudeGeometry(cheek, { depth: 0.012, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 2 })
  for (const z of [-0.037, 0.025]) part(root, 'cheek', plate, frame, 0, 0.045, z)

  const hinge = new THREE.Group()
  hinge.position.y = 0.14
  root.add(hinge)
  part(hinge, 'arm', new THREE.BoxGeometry(0.034, 0.30, 0.04), frame, 0, 0.15, 0)
  part(hinge, 'shade', new THREE.BoxGeometry(0.16, 0.034, 0.10), frame, 0.062, 0.30, 0)
  part(hinge, 'lens', new THREE.BoxGeometry(0.105, 0.006, 0.082), lens, 0.082, 0.28, 0)
  function pose(travel) {
    const t = THREE.MathUtils.clamp(travel, 0, 1)
    const eased = t * t * (3 - 2 * t)
    hinge.rotation.z = -1.32 + 1.10 * eased
    lens.emissiveIntensity = 2 * eased
  }
  pose(0)
  return { root, pose }
}
