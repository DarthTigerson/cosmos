import * as THREE from 'three'
import { seeded } from './textures'

// A tile of continuous density, with large banks and smaller curls. Baking it
// once keeps the sky shader to a handful of filtered samples per cloud layer.
export function cloudNoise() {
  const size = 256
  const random = seeded(9137)
  const lattice = Float32Array.from({ length: 128 * 128 }, random)
  function noise(x: number, y: number, cells: number) {
    const ix = Math.floor(x), iy = Math.floor(y), mask = cells - 1
    const sample = (a: number, b: number) => lattice[(a & mask) + 128 * (b & mask)]
    const fx = x - ix, fy = y - iy
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy)
    return THREE.MathUtils.lerp(THREE.MathUtils.lerp(sample(ix, iy), sample(ix + 1, iy), u),
      THREE.MathUtils.lerp(sample(ix, iy + 1), sample(ix + 1, iy + 1), u), v)
  }
  const pixels = new Uint8Array(size * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size
    const a = u + 0.065 * noise(u * 4, v * 4, 4)
    const b = v + 0.065 * noise(u * 4 + 2, v * 4 + 3, 4)
    let sum = 0, weight = 1, total = 0
    for (let cells = 4; cells <= 128; cells *= 2) {
      sum += weight * noise(a * cells + 1.7, b * cells + 3.2, cells)
      total += weight
      weight *= 0.55
    }
    pixels[y * size + x] = Math.round(255 * sum / total)
  }
  const texture = new THREE.DataTexture(pixels, size, size, THREE.RedFormat)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

export const skyVertex = `
varying vec3 sight;
void main() {
  sight = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}`

export const skyFragment = `
uniform sampler2D field;
uniform vec3 sunDir, moonDir, haze;
uniform vec2 drift;
uniform float day, warm, cover, mist, storm, snow, flash;
varying vec3 sight;

float sampleCloud(vec2 p) { return texture2D(field, p).r; }
float hash(vec3 p) {
  p = fract(p * .1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
void main() {
  vec3 ray = normalize(sight);
  float h = max(0., ray.y);
  float arc = smoothstep(0., .86, pow(h, .70));
  float facing = max(0., dot(ray, sunDir));
  vec3 horizon = pow(max(haze, vec3(0.)), vec3(1./2.2));
  vec3 zenith = mix(vec3(.026,.043,.095), vec3(.20,.46,.74), day);
  zenith = mix(zenith, vec3(.24,.23,.40), .44 * warm);
  zenith = mix(zenith, horizon * .82, cover * .55 + mist * .30);
  vec3 sky = mix(horizon, zenith, arc);
  vec3 sunlight = mix(vec3(1.,.96,.81), vec3(1.,.60,.32),warm);
  sky += sunlight * day * (1.-cover*.80) * (.13 * pow(facing,14.) + .42 * pow(facing,200.));
  sky = mix(sky, sunlight, smoothstep(.99989,.99997,facing) * day);

  // Stars are seeded on the sphere and anti-aliased at their projected size.
  vec3 cell = ray * 240.;
  float seed = hash(floor(cell));
  float distanceToStar = length(fract(cell)-.5);
  float star = (1.-smoothstep(.055,.20,distanceToStar)) * step(.84,seed);
  sky += vec3(.80,.86,1.) * star * (1.-smoothstep(.02,.38,day)) * smoothstep(.03,.24,h);
  float moon = dot(ray,moonDir);
  sky += vec3(.27,.34,.49) * pow(max(0.,moon),350.) * (1.-day);
  float lunarDisc = smoothstep(.99986,.99995,moon);
  float shadow = smoothstep(.99987,.99995,dot(ray,normalize(moonDir+vec3(.008,.002,.003))));
  sky = mix(sky,vec3(.90,.91,.85),lunarDisc * (1.-.91*shadow) * (1.-day));

  // Looking towards the horizon sees the cloud deck in perspective. A curved
  // horizon bounds the distance and blends the farthest banks into sea haze.
  vec2 ground = ray.xz / sqrt(h*h+.035);
  vec2 high = ground * vec2(.15,.43) + drift*.57;
  float veil = smoothstep(.48,.75,sampleCloud(high)+.12*sampleCloud(high*2.7));
  sky = mix(sky,mix(vec3(.14,.16,.23),vec3(.87,.90,.94),day), veil * (.09+.17*cover) * smoothstep(.02,.2,h));
  // The footprint of a bank and its fine erosion use different scales.
  // Offset samples towards the sun for self-shadowing and a sunlit rim.
  vec2 uv = ground * mix(.29,.215,storm) + drift;
  vec2 warp = vec2(sampleCloud(uv*.74+.31),sampleCloud(uv*.71-.24)) - .5;
  uv += warp*.09;
  float detail = sampleCloud(uv*3.13 + vec2(.37,.13));
  float mass = sampleCloud(uv) + (detail-.5)*.24;
  float threshold = mix(.70,.235,cover);
  float thickness = max(0.,mass-threshold);
  float alpha = (1.-exp(-thickness*15.)) * smoothstep(.015,.18,cover);
  vec2 toLight = sunDir.xz*.052 + vec2(.003);
  float ridge = mass - sampleCloud(uv + toLight);
  float lighting = clamp(.70 + ridge*3.3 - thickness*.92 + (detail-.5)*.24,0.,1.);
  vec3 base = mix(vec3(.065,.085,.14),mix(vec3(.50,.59,.70),vec3(.27,.32,.41),storm),day);
  vec3 light = mix(vec3(.22,.26,.36),mix(vec3(1.,.995,.96),vec3(.79,.82,.87),storm),day);
  light = mix(light,vec3(1.,.66,.47),warm*(.22+.60*pow(facing,3.)));
  light = mix(light,vec3(.94,.95,.97),snow*.48*day);
  vec3 cloud = mix(base,light,lighting);
  cloud += .16*sunlight*pow(facing,9.)*exp(-thickness*9.)*day;
  sky = mix(sky,cloud,alpha*smoothstep(-.012,.21,h));
  sky = mix(sky,horizon,mist*(.76+.22*(1.-h)));
  sky = mix(sky,vec3(.89,.92,1.),flash*.55);
  gl_FragColor = vec4(pow(max(sky,vec3(0.)),vec3(2.2)),1.);
  #include <colorspace_fragment>
}`
