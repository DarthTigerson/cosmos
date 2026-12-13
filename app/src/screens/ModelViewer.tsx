import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js'
import { api, useAsset } from '../api'

// A 3D model she showed, as a screenshot with a "View in 3D" badge. A click
// opens the model itself, fetched from the core, to turn around and look at.

interface ModelPart {
  name: string
  color: string
  roughness?: number
  metalness?: number
  positions: number[]
  indices: number[]
}
interface ModelData {
  name: string
  file: string
  up: 'y' | 'z'
  parts: ModelPart[]
}

type View = '3D' | 'Front' | 'Side' | 'Top'
const views: View[] = ['3D', 'Front', 'Side', 'Top']

// The picture of the model (drawn 4:3), with the badge. The whole picture
// opens it.
export function ModelPicture({ id, size, alt }: { id: number; size: number; alt: string }) {
  const url = useAsset(`/api/images/${id}`)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="face-pic model-pic" style={{ width: Math.round((size * 4) / 3), height: size }} aria-label={`View in 3D: ${alt}`} disabled={!url} onClick={() => setOpen(true)}>
        {url && <img src={url} alt={alt} width={Math.round((size * 4) / 3)} height={size} />}
        <span className="model-badge">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2 3 7v10l9 5 9-5V7z" />
            <path d="M3 7l9 5 9-5M12 12v10" />
          </svg>
          View in 3D
        </span>
      </button>
      {open && <ModelViewer id={id} onClose={() => setOpen(false)} />}
    </>
  )
}

function ModelViewer({ id, onClose }: { id: number; onClose: () => void }) {
  const [model, setModel] = useState<ModelData | null>(null)
  const [problem, setProblem] = useState('')
  const [turntable, setTurntable] = useState(false)
  const [wire, setWire] = useState(false)
  const [picked, setPicked] = useState(-1)
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<{ setView: (v: View) => void; meshes: THREE.Mesh[]; group: THREE.Group; controls: OrbitControls } | null>(null)
  const [view, setView] = useState<View>('3D')

  useEffect(() => {
    let live = true
    api<ModelData>(`/api/images/${id}/model`)
      .then((m) => live && setModel(m))
      .catch((e: Error) => live && setProblem(e.message))
    return () => {
      live = false
    }
  }, [id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Build the scene once the model is here; dispose everything on close.
  useEffect(() => {
    const el = host.current
    if (!model || !el) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    el.appendChild(renderer.domElement)
    const sc = new THREE.Scene()
    sc.add(new THREE.HemisphereLight(0xdfe6ff, 0x30323c, 1.4))
    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(3, 5, 4)
    sc.add(key)
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000)
    const group = new THREE.Group()
    if (model.up === 'z') group.rotation.x = -Math.PI / 2
    const meshes = model.parts.map((p) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.positions, 3))
      g.setIndex(p.indices)
      const flat = g.toNonIndexed()
      g.dispose()
      flat.computeVertexNormals()
      const m = new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color: p.color, roughness: p.roughness ?? 0.5, metalness: p.metalness ?? 0, side: THREE.DoubleSide }))
      m.name = p.name
      group.add(m)
      return m
    })
    sc.add(group)
    const box = new THREE.Box3().setFromObject(group)
    const centre = box.getCenter(new THREE.Vector3())
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3)
    const dist = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.05
    camera.near = dist / 100
    camera.far = dist * 20
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.autoRotateSpeed = 1.2
    const setViewTo = (v: View) => {
      const dir = v === 'Front' ? [0, 0, 1] : v === 'Side' ? [1, 0, 0] : v === 'Top' ? [0, 1, 0.0001] : [0.7, 0.5, 0.9]
      const d = new THREE.Vector3(...dir).normalize().multiplyScalar(dist)
      camera.position.copy(centre).add(d)
      controls.target.copy(centre)
      controls.update()
    }
    setViewTo('3D')
    scene.current = { setView: setViewTo, meshes, group, controls }

    const resize = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      renderer.setSize(w, h)
      camera.aspect = w / Math.max(h, 1)
      camera.updateProjectionMatrix()
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      controls.update()
      renderer.render(sc, camera)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      for (const m of meshes) {
        m.geometry.dispose()
        ;(m.material as THREE.Material).dispose()
      }
      renderer.dispose()
      renderer.domElement.remove()
      scene.current = null
    }
  }, [model])

  useEffect(() => {
    if (scene.current) scene.current.controls.autoRotate = turntable
  }, [turntable, model])
  useEffect(() => {
    for (const m of scene.current?.meshes ?? []) (m.material as THREE.MeshStandardMaterial).wireframe = wire
  }, [wire, model])
  useEffect(() => {
    scene.current?.meshes.forEach((m, i) => {
      const mat = m.material as THREE.MeshStandardMaterial
      mat.emissive.set(i === picked ? 0xe0a458 : 0x000000)
      mat.emissiveIntensity = i === picked ? 0.55 : 0
    })
  }, [picked, model])

  const choose = (v: View) => {
    setView(v)
    scene.current?.setView(v)
  }
  const save = () => {
    if (!model || !scene.current) return
    const obj = new OBJExporter().parse(scene.current.group)
    const a = document.createElement('a')
    const blob = new Blob([obj], { type: 'text/plain' })
    a.href = URL.createObjectURL(blob)
    a.download = model.file.replace(/\.[^.]+$/, '') + '.obj'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div className="mv-backdrop" onClick={onClose}>
      <div className="mv-panel" role="dialog" aria-label="3D model" onClick={(e) => e.stopPropagation()}>
        <div className="mv-head">
          <div className="mv-title">
            <strong>{model?.name ?? 'Model'}</strong>
            {model && <span>{model.file}</span>}
          </div>
          <div className="mv-seg" role="group" aria-label="View">
            {views.map((v) => (
              <button key={v} type="button" className={v === view ? 'on' : ''} onClick={() => choose(v)}>
                {v}
              </button>
            ))}
          </div>
          <button type="button" className="mv-btn" disabled={!model} onClick={save}>
            Save
          </button>
          <button type="button" className="mv-x" aria-label="Close" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="mv-body">
          <div className="mv-stage">
            <div className="mv-canvas" ref={host} />
            {!model && <div className="mv-note">{problem || 'Loading the model...'}</div>}
            <div className="mv-hint">Drag to turn · Scroll to zoom</div>
            <div className="mv-toggles">
              <button type="button" className={turntable ? 'on' : ''} onClick={() => setTurntable((t) => !t)}>
                Turntable
              </button>
              <button type="button" className={wire ? 'on' : ''} onClick={() => setWire((w) => !w)}>
                Wireframe
              </button>
            </div>
          </div>
          <div className="mv-parts">
            <div className="mv-cap">PARTS · {model?.parts.length ?? 0}</div>
            {model?.parts.map((p, i) => (
              <button key={i} type="button" className={`mv-part${i === picked ? ' on' : ''}`} onClick={() => setPicked(i === picked ? -1 : i)}>
                <i style={{ background: p.color }} />
                {p.name}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
