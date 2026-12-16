import * as THREE from 'three'
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js'

// Soft contact shadow in corners, under furniture and where things meet the
// floor: screen-space ambient occlusion, made cheap.
//
// The scene is drawn once into a render target that keeps its depth, and the
// occlusion is worked out from that depth alone, so there is no second pass
// over the scene's meshes (a normal pre-pass would draw every piece again,
// and would see the faded walls, the glass and the sky as solid). What does
// not write depth (the sky dome, faded walls, glass) leaves no trace in it.
// The occlusion is found at half size, blurred where the depth is alike, and
// laid over the picture on its way to the screen, where tone mapping and the
// colour space are applied as the renderer would have done. Her eye stills
// (roomStage takeEyes) draw into their own target and do not use this.

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

// Shared: from the depth texture to a position in view space.
const DEPTH = /* glsl */ `
#include <packing>
uniform sampler2D tDepth;
uniform float uNear, uFar;
uniform mat4 uProj;
float viewZ(vec2 uv) { return perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar); }
vec3 viewPos(vec2 uv, float z) {
  vec2 ndc = uv * 2.0 - 1.0;
  return vec3(ndc * (-z) / vec2(uProj[0][0], uProj[1][1]), z);
}`

const AO_FRAG = /* glsl */ `
varying vec2 vUv;
uniform vec2 uTexel; // of the full-size depth
uniform float uRadius, uGain;
${DEPTH}
const int N = 12;
// White noise per pixel (a regular pattern would leave bands after the blur).
float bayer(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float d = texture2D(tDepth, vUv).x;
  // A z of 1 marks the sky (real depths are negative).
  if (d >= 1.0) { gl_FragColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
  float z = viewZ(vUv);
  vec3 P = viewPos(vUv, z);
  // The surface's slope from the neighbour that lies nearer in depth on each axis.
  vec2 ox = vec2(uTexel.x, 0.0) * 2.0, oy = vec2(0.0, uTexel.y) * 2.0;
  float zl = viewZ(vUv - ox), zr = viewZ(vUv + ox), zu = viewZ(vUv + oy), zd = viewZ(vUv - oy);
  vec3 dx = abs(zr - z) < abs(z - zl) ? viewPos(vUv + ox, zr) - P : P - viewPos(vUv - ox, zl);
  vec3 dy = abs(zu - z) < abs(z - zd) ? viewPos(vUv + oy, zu) - P : P - viewPos(vUv - oy, zd);
  vec3 n = normalize(cross(dx, dy));
  if (dot(n, -P) < 0.0) n = -n;
  // How far the search reaches across the picture, round in the world.
  vec2 reach = uRadius * 0.5 * vec2(uProj[0][0], uProj[1][1]) / -z;
  reach = min(reach, vec2(0.12));
  float turn = bayer(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0;
  for (int i = 0; i < N; i++) {
    float f = (float(i) + 0.5) / float(N);
    float a = turn + float(i) * 2.399963;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * reach * (0.15 + 0.85 * f);
    if (texture2D(tDepth, uv).x >= 1.0) continue;
    vec3 v = viewPos(uv, viewZ(uv)) - P;
    float len2 = dot(v, v);
    // A thing above the surface blocks it; beyond the radius it stops counting.
    float fall = 1.0 - smoothstep(uRadius, uRadius * 2.0, sqrt(len2));
    occ += max(0.0, dot(n, v) - 0.04 - 0.012 * -z) / (len2 + 0.02) * fall;
  }
  // Far off the depth is too coarse to tell a corner from noise.
  occ = occ / float(N) * uRadius * 0.5 * uGain * (1.0 - smoothstep(6.0, 14.0, -z));
  gl_FragColor = vec4(clamp(1.0 - occ, 0.0, 1.0), z, 0.0, 1.0);
}`

// 5 x 5, each tap weighted by how near its depth is to the centre's.
const BLUR_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tAo;
uniform vec2 uTexel; // of the half-size target
void main() {
  vec2 c = texture2D(tAo, vUv).xy;
  if (c.y > 0.0) { gl_FragColor = vec4(1.0, c.y, 0.0, 1.0); return; }
  float sum = 0.0, wsum = 0.0;
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      vec2 s = texture2D(tAo, vUv + vec2(float(i), float(j)) * uTexel).xy;
      float w = s.y > 0.0 ? 0.0 : exp(-abs(s.y - c.y) / (0.03 * abs(c.y) + 0.02));
      sum += s.x * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(wsum > 0.0 ? sum / wsum : c.x, c.y, 0.0, 1.0);
}`

const OUT_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tColor, tAo;
uniform vec2 uHalf; // size of the half-size target
uniform float uStrength, uDebug;
${DEPTH}
void main() {
  vec4 col = texture2D(tColor, vUv);
  float d = texture2D(tDepth, vUv).x;
  // Where nothing was drawn it is the sky dome, which is not tone mapped.
  if (d >= 1.0) {
    gl_FragColor = vec4(col.rgb, 1.0);
    #include <colorspace_fragment>
    return;
  }
  float z = perspectiveDepthToViewZ(d, uNear, uFar);
  // The four half-size texels round this pixel, by position and by depth.
  vec2 p = vUv * uHalf - 0.5;
  vec2 i = floor(p), f = p - i;
  float sum = 0.0, wsum = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 o = vec2(float(k & 1), float(k >> 1));
    vec2 uv = (i + o + 0.5) / uHalf;
    vec2 s = texture2D(tAo, uv).xy;
    float w = (o.x == 0.0 ? 1.0 - f.x : f.x) * (o.y == 0.0 ? 1.0 - f.y : f.y);
    w *= s.y > 0.0 ? 0.0 : exp(-abs(s.y - z) / (0.03 * abs(z) + 0.02));
    sum += s.x * w;
    wsum += w;
  }
  float ao = wsum > 1e-4 ? sum / wsum : texture2D(tAo, vUv).x;
  gl_FragColor = vec4(uDebug > 0.5 ? vec3(ao) : col.rgb * mix(1.0, ao, uStrength), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export class AoPipeline {
  private beauty: THREE.WebGLRenderTarget
  private ao: THREE.WebGLRenderTarget
  private blur: THREE.WebGLRenderTarget
  private quad = new FullScreenQuad()
  private aoMat: THREE.ShaderMaterial
  private blurMat: THREE.ShaderMaterial
  private outMat: THREE.ShaderMaterial
  private size = new THREE.Vector2()
  // How dark the corners get, 0 to 1.
  strength = 0.85
  // Shows the occlusion alone (the lab uses it).
  debug = false

  constructor(private renderer: THREE.WebGLRenderer, samples = 4) {
    const depth = new THREE.DepthTexture(1, 1)
    depth.format = THREE.DepthStencilFormat
    depth.type = THREE.UnsignedInt248Type
    // The window's sky uses the stencil, and the lines of the room want
    // smoothing, which the canvas's own antialiasing no longer gives.
    this.beauty = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: true, depthTexture: depth, samples })
    const half = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter })
    this.ao = half()
    this.blur = half()
    const shared = () => ({ tDepth: { value: depth }, uNear: { value: 0.05 }, uFar: { value: 400 }, uProj: { value: new THREE.Matrix4() } })
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false })
    this.aoMat = make(AO_FRAG, { ...shared(), uTexel: { value: new THREE.Vector2() }, uRadius: { value: 0.6 }, uGain: { value: 4 } })
    this.blurMat = make(BLUR_FRAG, { tAo: { value: this.ao.texture }, uTexel: { value: new THREE.Vector2() } })
    this.outMat = make(OUT_FRAG, { ...shared(), tColor: { value: this.beauty.texture }, tAo: { value: this.blur.texture }, uHalf: { value: new THREE.Vector2() }, uStrength: { value: this.strength }, uDebug: { value: 0 } })
    this.outMat.toneMapped = true
  }

  private fit() {
    this.renderer.getDrawingBufferSize(this.size)
    const w = Math.max(2, this.size.x), h = Math.max(2, this.size.y)
    if (this.beauty.width === w && this.beauty.height === h) return
    this.beauty.setSize(w, h)
    const hw = Math.max(2, Math.round(w / 2)), hh = Math.max(2, Math.round(h / 2))
    this.ao.setSize(hw, hh)
    this.blur.setSize(hw, hh)
    ;(this.aoMat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h)
    ;(this.blurMat.uniforms.uTexel.value as THREE.Vector2).set(1 / hw, 1 / hh)
    ;(this.outMat.uniforms.uHalf.value as THREE.Vector2).set(hw, hh)
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const r = this.renderer
    this.fit()
    r.setRenderTarget(this.beauty)
    r.render(scene, camera)
    for (const m of [this.aoMat, this.outMat]) {
      m.uniforms.uNear.value = camera.near
      m.uniforms.uFar.value = camera.far
      ;(m.uniforms.uProj.value as THREE.Matrix4).copy(camera.projectionMatrix)
    }
    this.outMat.uniforms.uStrength.value = this.strength
    this.outMat.uniforms.uDebug.value = this.debug ? 1 : 0
    const pass = (mat: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) => {
      this.quad.material = mat
      r.setRenderTarget(to)
      this.quad.render(r)
    }
    const autoClear = r.autoClear
    r.autoClear = false
    pass(this.aoMat, this.ao)
    pass(this.blurMat, this.blur)
    pass(this.outMat, null)
    r.autoClear = autoClear
  }

  dispose() {
    this.beauty.depthTexture?.dispose()
    this.beauty.dispose()
    this.ao.dispose()
    this.blur.dispose()
    for (const m of [this.aoMat, this.blurMat, this.outMat]) m.dispose()
    this.quad.dispose()
  }
}
