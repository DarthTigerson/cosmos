// node workshop-three/snapshot.mjs ./prop.mjs 0 idle
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { OBJExporter } from './OBJExporter.mjs'
const [file, travel = '0', name = 'preview'] = process.argv.slice(2)
if (!file || !/^[\w-]+$/.test(name) || !Number.isFinite(Number(travel))) {
  throw new Error('Expected a prop module, numeric travel, and a simple output name')
}
const { makeProp } = await import(pathToFileURL(resolve(file)).href)
const { root, pose } = makeProp()
pose(Number(travel))
root.updateMatrixWorld(true)
const materials = new Map()
root.traverse(mesh => {
  if (!mesh.isMesh) return
  const m = mesh.material
  if (Array.isArray(m) || !m.color) throw new Error('Use one colour material per mesh for OBJ snapshots')
  const hex = m.color.getHex()
  m.name = 'paint_' + hex.toString(16).padStart(6, '0')
  const rgb = [16, 8, 0].map(shift => ((hex >> shift) & 255) / 255)
  materials.set(m.name, 'newmtl ' + m.name + '\nKd ' + rgb.join(' ') + '\n')
})
await writeFile(name + '.mtl', [...materials.values()].join('\n'))
await writeFile(name + '.obj', 'mtllib ' + name + '.mtl\n' + new OBJExporter().parse(root))
