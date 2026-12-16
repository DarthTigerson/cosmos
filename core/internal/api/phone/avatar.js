// Her figure for a video call on the phone: her own 3D model, head and
// shoulders, in warm lamp light like her room. Kept light for a phone: no
// motion clips, no shadows, thirty frames a second at most, the pixel
// ratio held at 2, and nothing drawn while the page is hidden.
//
// Alive between words the way her desk portrait is (app/src/avatar/
// stage.ts), only simpler: breathing, blinks, a small sway, eyes that
// find the camera and drift, a head that moves with her voice. The mouth
// is given each frame by the call, from her voice's speech sounds.
import {
  ACESFilmicToneMapping, DirectionalLight, Euler, GLTFLoader, HemisphereLight, Object3D, PerspectiveCamera,
  Quaternion, Scene, SRGBColorSpace, Vector3, VRMLoaderPlugin, VRMUtils, WebGLRenderer,
} from './vendor/three-vrm-r169-3.4.0.js'

const FRAME = 1 / 30
const MOUTH = ['aa', 'ih', 'ou', 'ee', 'oh']
const ease = (cur, target, rate, dt) => cur + (target - cur) * Math.min(1, rate * dt)
const rand = (a, b) => a + Math.random() * (b - a)
// A critically damped spring, as a head moves.
const spring = (sp, target, freq, dt) => {
  sp.v += (freq * freq * (target - sp.x) - 2 * freq * sp.v) * dt
  sp.x += sp.v * dt
  return sp.x
}

// openFace draws her from the model's bytes into the canvas.
export async function openFace(canvas, bytes) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.outputColorSpace = SRGBColorSpace
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  const scene = new Scene()
  const camera = new PerspectiveCamera(30, 1, 0.1, 20)
  // A warm lamp from the front left, a soft room light, a cool edge from
  // the window behind: her room in the evening.
  scene.add(new HemisphereLight(0xffe2c2, 0x1a2033, 1.0))
  const key = new DirectionalLight(0xffc68a, 2.2)
  key.position.set(-1.3, 1.7, 2.0)
  const fill = new DirectionalLight(0xffe9d2, 0.6)
  fill.position.set(1.5, 1.2, 1.8)
  const rim = new DirectionalLight(0x8fb8e0, 1.1)
  rim.position.set(1.2, 1.4, -2)
  const gaze = new Object3D()
  scene.add(key, fill, rim, gaze)

  const loader = new GLTFLoader()
  loader.register((parser) => new VRMLoaderPlugin(parser))
  const gltf = await loader.parseAsync(bytes, '')
  const vrm = gltf.userData.vrm
  if (!vrm) throw new Error('her model has no VRM in it')
  if (VRMUtils.removeUnnecessaryVertices) VRMUtils.removeUnnecessaryVertices(gltf.scene)
  if (VRMUtils.combineSkeletons) VRMUtils.combineSkeletons(gltf.scene)
  VRMUtils.rotateVRM0(vrm)
  vrm.scene.traverse((o) => { o.frustumCulled = false })
  scene.add(vrm.scene)
  if (vrm.lookAt) vrm.lookAt.target = gaze

  const bone = (name) => (vrm.humanoid && vrm.humanoid.getNormalizedBoneNode(name)) || null
  // A VRM 0 model's normalized bones tip the other way about x and z.
  const flip = vrm.meta && vrm.meta.metaVersion === '0' ? -1 : 1
  const rest = new Map()
  const turn = (name, x, y, z) => {
    const b = bone(name)
    if (!b) return
    if (!rest.has(b)) rest.set(b, b.quaternion.clone())
    b.quaternion.copy(rest.get(b)).multiply(new Quaternion().setFromEuler(new Euler(x * flip, y, z * flip)))
  }

  // Head and shoulders: her head a little above the middle of the
  // picture, her shoulders across it, whatever the screen's shape.
  vrm.update(0)
  const headAt = bone('head') ? bone('head').getWorldPosition(new Vector3()) : new Vector3(0, 1.4, 0)
  function fit() {
    const box = canvas.getBoundingClientRect()
    if (box.width < 2 || box.height < 2) return
    renderer.setSize(box.width, box.height, false)
    const aspect = box.width / box.height
    camera.aspect = aspect
    const half = Math.tan((camera.fov * Math.PI) / 360)
    // As wide as her shoulders and a little more, and never so close on a
    // wide screen that her face is cut.
    const width = 0.5
    const dist = Math.max(width / (2 * half * aspect), 0.75)
    const tall = 2 * half * dist
    camera.position.set(0, headAt.y - 0.02, dist + headAt.z)
    camera.lookAt(0, headAt.y - tall * 0.14, headAt.z)
    camera.updateProjectionMatrix()
  }
  fit()
  const watch = new ResizeObserver(fit)
  watch.observe(canvas)

  const s = {
    t: 0, blink: 0, nextBlink: 1.5, again: false,
    toX: 0, toY: 0, lookX: 0, lookY: 0, nextLook: 2,
    loud: 0, nod: 0, speaking: false, thinking: false, thinkingFor: 0,
  }
  const headX = { x: 0, v: 0 }
  const headY = { x: 0, v: 0 }
  const want = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
  const shown = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }

  function update(dt) {
    s.t += dt
    const t = s.t
    // ----- eyes: on the camera, drifting now and then, up and away
    // while she thinks -----
    s.nextLook -= dt
    if (s.nextLook <= 0) {
      const away = Math.random() < (s.speaking ? 0.25 : 0.4)
      s.toX = away ? rand(-0.22, 0.22) : rand(-0.03, 0.03)
      s.toY = away ? rand(-0.08, 0.12) : rand(-0.02, 0.02)
      s.nextLook = away ? rand(0.5, 1.3) : rand(1.8, 4.5)
      if (away && Math.random() < 0.5) s.blink = 1
    }
    let gx = s.toX
    let gy = s.toY
    if (s.thinking) {
      s.thinkingFor += dt
      if (s.thinkingFor > 0.8) { gx = 0.3; gy = 0.25 }
    } else s.thinkingFor = 0
    s.lookX = ease(s.lookX, gx, 20, dt)
    s.lookY = ease(s.lookY, gy, 20, dt)
    const hx = spring(headX, gx, 6, dt)
    const hy = spring(headY, gy, 6, dt)
    const eye = bone('head') ? bone('head').getWorldPosition(new Vector3()) : headAt
    gaze.position.set(camera.position.x + s.lookX, eye.y + s.lookY, camera.position.z)

    // ----- mouth: opens fast, closes a little slower, as a jaw does -----
    let loud = 0
    for (const k of MOUTH) {
      shown[k] = ease(shown[k], want[k], want[k] > shown[k] ? 34 : 24, dt)
      loud = Math.max(loud, shown[k])
    }
    s.loud = ease(s.loud, loud, 6, dt)
    s.nod = ease(s.nod, s.speaking ? s.loud : 0, 5, dt)

    // ----- body: arms at her sides, breathing, a small sway -----
    const breath = Math.sin(t * 1.5)
    turn('leftUpperArm', 0, 0, -1.22)
    turn('rightUpperArm', 0, 0, 1.22)
    turn('leftLowerArm', 0, -0.25, 0)
    turn('rightLowerArm', 0, 0.25, 0)
    turn('chest', breath * 0.016, 0, 0)
    turn('upperChest', breath * 0.012, 0, 0)
    turn('spine', 0, Math.sin(t * 0.33) * 0.014, Math.sin(t * 0.27) * 0.01)
    turn('neck', -hy * 0.25 + s.nod * 0.03, hx * 0.35, 0)
    turn('head',
      -hy * 0.35 + s.nod * 0.06 * Math.sin(t * 5.2) + Math.sin(t * 0.7) * 0.01,
      hx * 0.5 + (s.speaking ? Math.sin(t * 1.3) * 0.03 * (0.4 + s.loud) : 0),
      Math.sin(t * 0.45) * 0.012 + (s.speaking ? Math.sin(t * 0.9) * 0.025 * s.loud : 0))

    // ----- face -----
    const em = vrm.expressionManager
    if (em) {
      s.nextBlink -= dt
      if (s.nextBlink <= 0) {
        s.blink = 1
        s.again = !s.again && Math.random() < 0.18
        s.nextBlink = s.again ? 0.22 : rand(2.4, 6)
      }
      s.blink = Math.max(0, s.blink - dt * 8)
      em.setValue('blink', s.blink)
      for (const k of MOUTH) em.setValue(k, shown[k])
    }
    vrm.update(dt)
  }

  let raf = 0
  let last = 0
  let paused = false
  let gone = false
  const tick = (now) => {
    if (gone) return
    raf = requestAnimationFrame(tick)
    const dt = Math.min(0.1, (now - last) / 1000)
    if (dt < FRAME) return
    last = now
    if (paused || document.hidden) return
    update(dt)
    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(tick)

  return {
    setMouth(m) { for (const k of MOUTH) want[k] = (m && m[k]) || 0 },
    setSpeaking(on) { s.speaking = on },
    setThinking(on) { s.thinking = on },
    pause(on) { paused = on },
    stop() {
      gone = true
      cancelAnimationFrame(raf)
      watch.disconnect()
      VRMUtils.deepDispose(vrm.scene)
      renderer.dispose()
    },
  }
}

// portrait draws her once, head and shoulders, in what she wears, and gives
// the picture back as a small JPEG address. It is her profile picture: made
// again only when her outfit changes, so the phone does this rarely.
export async function portrait(bytes, size = 192) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: true })
  renderer.setPixelRatio(1)
  renderer.setSize(size, size, false)
  renderer.outputColorSpace = SRGBColorSpace
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  const scene = new Scene()
  const camera = new PerspectiveCamera(30, 1, 0.1, 20)
  scene.add(new HemisphereLight(0xffe2c2, 0x1a2033, 1.0))
  const key = new DirectionalLight(0xffc68a, 2.2)
  key.position.set(-1.3, 1.7, 2.0)
  const fill = new DirectionalLight(0xffe9d2, 0.6)
  fill.position.set(1.5, 1.2, 1.8)
  const rim = new DirectionalLight(0x8fb8e0, 1.1)
  rim.position.set(1.2, 1.4, -2)
  const gaze = new Object3D()
  scene.add(key, fill, rim, gaze)
  let vrm = null
  try {
    const loader = new GLTFLoader()
    loader.register((parser) => new VRMLoaderPlugin(parser))
    const gltf = await loader.parseAsync(bytes, '')
    vrm = gltf.userData.vrm
    if (!vrm) throw new Error('her model has no VRM in it')
    if (VRMUtils.removeUnnecessaryVertices) VRMUtils.removeUnnecessaryVertices(gltf.scene)
    if (VRMUtils.combineSkeletons) VRMUtils.combineSkeletons(gltf.scene)
    VRMUtils.rotateVRM0(vrm)
    vrm.scene.traverse((o) => { o.frustumCulled = false })
    scene.add(vrm.scene)
    const flip = vrm.meta && vrm.meta.metaVersion === '0' ? -1 : 1
    // Arms down, as in the call.
    const arm = (name, z) => {
      const b = vrm.humanoid && vrm.humanoid.getNormalizedBoneNode(name)
      if (b) b.quaternion.multiply(new Quaternion().setFromEuler(new Euler(0, 0, z * flip)))
    }
    arm('leftUpperArm', -1.22)
    arm('rightUpperArm', 1.22)
    if (vrm.expressionManager) vrm.expressionManager.setValue('happy', 0.25)
    vrm.update(0)
    const head = vrm.humanoid && vrm.humanoid.getNormalizedBoneNode('head')
    const headAt = head ? head.getWorldPosition(new Vector3()) : new Vector3(0, 1.4, 0)
    // Her face fills the circle the picture is cut to, with a little
    // shoulder below it.
    const half = Math.tan((camera.fov * Math.PI) / 360)
    const dist = 0.36 / (2 * half)
    camera.position.set(0, headAt.y - 0.01, dist + headAt.z)
    camera.lookAt(0, headAt.y - 0.03, headAt.z)
    camera.updateProjectionMatrix()
    gaze.position.set(camera.position.x, headAt.y, camera.position.z)
    if (vrm.lookAt) vrm.lookAt.target = gaze
    vrm.update(0)
    renderer.render(scene, camera)
    // JPEG has no clear pixels: lay the picture on the colour of her badge.
    const flat = document.createElement('canvas')
    flat.width = flat.height = size
    const ctx = flat.getContext('2d')
    ctx.fillStyle = '#1a2033'
    ctx.fillRect(0, 0, size, size)
    ctx.drawImage(canvas, 0, 0)
    return flat.toDataURL('image/jpeg', 0.85)
  } finally {
    if (vrm) VRMUtils.deepDispose(vrm.scene)
    const lose = renderer.getContext().getExtension('WEBGL_lose_context')
    renderer.dispose()
    if (lose) lose.loseContext()
  }
}
