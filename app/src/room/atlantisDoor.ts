import * as THREE from 'three'

export interface AtlantisDoor {
  frame: THREE.Group
  leaves: THREE.Group[]
  limits: THREE.Plane[]
  width: number
  travel: number
}

// Local x spans the opening. Clip the sliding panels at the jamb on both sides
// of the wall, including where the house has no wall cavity behind the trim.
export function alignDoorPockets(door: AtlantisDoor) {
  door.frame.updateWorldMatrix(true, false)
  door.limits.forEach((plane, i) => {
    plane.normal.set(i === 0 ? 1 : -1, 0, 0)
    plane.constant = door.width / 2
    plane.applyMatrix4(door.frame.matrixWorld)
  })
}

export function poseDoor(door: AtlantisDoor, travel: number) {
  door.travel = travel
  const eased = travel * travel * (3 - 2 * travel)
  door.leaves.forEach((leaf, i) => {
    leaf.position.x = (i === 0 ? -1 : 1) * (door.width / 2 + 0.008) * eased
    leaf.visible = travel < 1
  })
}

export function buildAtlantisDoor(width: number, height: number, glazed: boolean, frameOnly = false): AtlantisDoor {
  const frame = new THREE.Group()
  const door: AtlantisDoor = { frame, width, travel: 0, leaves: [], limits: [] }
  const half = width / 2
  const bronze = new THREE.MeshStandardMaterial({ color: 0x99745b, roughness: 0.43, metalness: 0.48 })
  const iron = new THREE.MeshStandardMaterial({ color: 0x374850, roughness: 0.53, metalness: 0.38 })
  function block(parent: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z = 0) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  block(frame, width + 0.13, 0.075, 0.105, iron, 0, height + 0.038)
  for (const sign of [-1, 1]) {
    block(frame, 0.064, height, 0.104, iron, sign * (half + 0.032), height / 2)
    block(frame, 0.014, height, 0.115, bronze, sign * (half + 0.016), height / 2)
  }
  const crystal = new THREE.MeshStandardMaterial({ color: 0xc3dad9, emissive: 0x6abac8, emissiveIntensity: 0.55 })
  block(frame, 0.078, 0.235, 0.04, bronze, half + 0.133, 1.14, 0.047)
  for (let i = 0; i < 3; i++) block(frame, 0.044, 0.022, 0.008, crystal, half + 0.133, 1.09 + i * 0.047, 0.071)
  if (frameOnly) return door
  for (const sign of [-1, 1]) {
    const leaf = new THREE.Group()
    frame.add(leaf)
    door.leaves.push(leaf)
    const limit = new THREE.Plane()
    door.limits.push(limit)
    const casing = bronze.clone()
    casing.clippingPlanes = [limit]
    casing.clipShadows = true
    const backing = iron.clone()
    backing.clippingPlanes = [limit]
    backing.clipShadows = true
    if (glazed) {
      backing.transparent = true
      backing.opacity = 0.15
      backing.depthWrite = false
    }
    block(leaf, half - 0.004, height - 0.012, 0.034, backing, sign * half / 2, height / 2)
    for (const x of [0.016, half - 0.016]) block(leaf, 0.028, height - 0.014, 0.047, casing, sign * x, height / 2)
    for (const y of [0.065, height - 0.065]) block(leaf, half - 0.032, 0.11, 0.047, casing, sign * half / 2, y)
    // Both sides see the same leaded panes. Dark gaps delineate the diagonal
    // bands and the narrow vertical divisions visible on the transporter doors.
    const positions: number[] = [], colors: number[] = []
    const palette = glazed ? [0x9abdc5, 0x9ab7af, 0xc39c71, 0x849ca8] : [0xc9814e, 0x9d553b, 0x758785, 0xdaa467]
    const columns = [0.08, 0.33, 0.48, 0.82, 0.93]
    const bands = [0, 0.12, 0.34, 0.43, 0.68, 0.78, 1]
    for (let col = 0; col < columns.length - 1; col++) {
      for (let row = 0; row < bands.length - 1; row++) {
        const lo = half * columns[col] + 0.004, hi = half * columns[col + 1] - 0.004
        const base = glazed ? height * 0.49 : height * 0.29
        const span = height * (glazed ? 0.24 : 0.44)
        const y0 = base + bands[row] * span + 0.005, y1 = base + bands[row + 1] * span - 0.005
        const tint = new THREE.Color(palette[(col * 5 + row * 3) % palette.length])
        for (const face of [-1, 1]) {
          for (const [x, y] of [[lo,y0], [hi,y0], [hi,y1], [lo,y0], [hi,y1], [lo,y1]]) {
            positions.push(sign * x, y + x * 0.57, face * 0.022)
            colors.push(tint.r, tint.g, tint.b)
          }
        }
      }
    }
    const panels = new THREE.BufferGeometry()
    panels.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    panels.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    panels.computeVertexNormals()
    const inlay = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.28, metalness: 0.16, clippingPlanes: [limit], transparent: glazed, opacity: glazed ? 0.57 : 1 })
    leaf.add(new THREE.Mesh(panels, inlay))
  }
  return door
}
