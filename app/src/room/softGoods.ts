import * as THREE from 'three'

// A sewn cushion pinches in around its seam and swells towards the centre of each face.
export function cushionGeometry(width: number, height: number, depth: number) {
  const geo = new THREE.SphereGeometry(1, 48, 24)
  const pos = geo.attributes.position
  const normals = geo.attributes.normal
  const curved = (v: number, exponent: number) => Math.sign(v) * Math.pow(Math.abs(v), exponent)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    const seam = 1 - 0.02 * Math.exp(-100 * y * y)
    pos.setXYZ(i, curved(x, 0.37) * width * seam / 2, curved(y, 0.68) * height / 2, curved(z, 0.37) * depth * seam / 2)
    // The gradient of the underlying superellipsoid also agrees across its UV seam.
    const n = new THREE.Vector3(curved(x, 1.63) / width, curved(y, 1.32) / height, curved(z, 1.63) / depth).normalize()
    normals.setXYZ(i, n.x, n.y, n.z)
  }
  return geo
}

// Gathers tighten near the tie and widen into a scalloped hem.
export function curtainGeometry(drop: number) {
  const geo = new THREE.PlaneGeometry(1, 1, 36, 16)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) + 0.5, v = 0.5 - pos.getY(i)
    const tie = Math.exp(-45 * (v - 0.53) ** 2)
    const fold = Math.cos(10 * Math.PI * u + 0.6 * Math.sin(Math.PI * v))
    pos.setXYZ(i, (u - 0.5) * (0.22 + 0.08 * v - 0.11 * tie),
      drop * (0.5 - v) + 0.012 * fold * v ** 6,
      (0.042 + 0.026 * fold + 0.055 * Math.sin(Math.PI * u)) * (1 - 0.58 * tie))
  }
  geo.computeVertexNormals()
  return geo
}
