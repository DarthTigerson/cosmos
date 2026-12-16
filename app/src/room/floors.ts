import * as THREE from 'three'
import { canvasTex } from './textures'
import type { RoomName } from './house'

// Each room's floor, drawn on a canvas. Wood in the rooms she lives in,
// patterned cement tiles in the hall and kitchen (as in an old Maltese
// house), worn boards in the workshop. A texture covers `tile` metres, and
// the repeat is set from the room's size so a plank or tile is the same
// size everywhere.

const clamp = (x: number) => Math.max(0, Math.min(100, x))

// Planks, staggered, each its own tone with grain and a dark seam.
function planks(rnd: () => number, hue: number, sat: number, light: number, rows: number, wear: number) {
  return canvasTex(1024, 1024, (g, w, h) => {
    const rh = h / rows
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * 400
      while (x < w) {
        const len = 340 + rnd() * 380
        g.fillStyle = `hsl(${hue + rnd() * 6 - 3}, ${sat}%, ${clamp(light + rnd() * 9 - 4.5)}%)`
        g.fillRect(x, r * rh, len, rh)
        for (let k = 0; k < 22; k++) {
          g.strokeStyle = `rgba(30, 16, 8, ${0.04 + rnd() * 0.08})`
          g.lineWidth = 1 + rnd() * 1.5
          const y = r * rh + rnd() * rh
          g.beginPath()
          g.moveTo(x, y)
          g.bezierCurveTo(x + len * 0.3, y + rnd() * 6 - 3, x + len * 0.7, y + rnd() * 6 - 3, x + len, y)
          g.stroke()
        }
        // A knot now and then.
        if (rnd() < 0.18) {
          g.strokeStyle = 'rgba(30, 16, 8, 0.28)'
          g.lineWidth = 1.5
          const kx = x + 40 + rnd() * (len - 80), ky = r * rh + rh * (0.3 + rnd() * 0.4)
          for (let i = 1; i < 4; i++) {
            g.beginPath()
            g.ellipse(kx, ky, 5 * i, 2.4 * i, 0, 0, Math.PI * 2)
            g.stroke()
          }
        }
        g.fillStyle = 'rgba(15, 8, 4, 0.7)'
        g.fillRect(x, r * rh, 3, rh)
        x += len
      }
      g.fillStyle = 'rgba(15, 8, 4, 0.75)'
      g.fillRect(0, r * rh, w, 3)
    }
    // Wear: pale scuffs along the grain.
    for (let i = 0; i < wear; i++) {
      g.fillStyle = `rgba(255, 240, 220, ${0.03 + rnd() * 0.05})`
      g.fillRect(rnd() * w, rnd() * h, 20 + rnd() * 80, 1 + rnd() * 2)
    }
  })
}

// Herringbone: short planks in a zigzag, each its own tone. On a grid of
// 32 px cells a plank is four cells long; the pattern repeats every eight
// cells along the diagonal, so 1024 px tiles without a seam.
function herringbone(rnd: () => number, hue: number, sat: number, light: number) {
  return canvasTex(1024, 1024, (g, w, h) => {
    const T = 32
    const n = 4
    const cells = w / T
    g.fillStyle = '#1a0e07'
    g.fillRect(0, 0, w, h)
    const tone = (c: number, r: number, v: number) => {
      // The same plank gets the same tone wherever the canvas wraps.
      const k = Math.sin(((((c % cells) + cells) % cells) * 12.9898 + (((r % cells) + cells) % cells) * 78.233 + v * 37.7)) * 43758.5453
      return k - Math.floor(k)
    }
    const plank = (c: number, r: number, horizontal: boolean) => {
      const x = c * T, y = r * T
      const pw = horizontal ? n * T : T, ph = horizontal ? T : n * T
      g.save()
      g.beginPath()
      g.rect(x + 1, y + 1, pw - 2, ph - 2)
      g.clip()
      g.fillStyle = `hsl(${hue + tone(c, r, 1) * 6 - 3}, ${sat}%, ${clamp(light + tone(c, r, 2) * 14 - 7)}%)`
      g.fillRect(x, y, pw, ph)
      for (let k = 0; k < 5; k++) {
        g.strokeStyle = `rgba(30, 16, 8, ${0.05 + rnd() * 0.08})`
        g.lineWidth = 1
        g.beginPath()
        if (horizontal) {
          const yy = y + rnd() * ph
          g.moveTo(x, yy)
          g.lineTo(x + pw, yy + rnd() * 3 - 1.5)
        } else {
          const xx = x + rnd() * pw
          g.moveTo(xx, y)
          g.lineTo(xx + rnd() * 3 - 1.5, y + ph)
        }
        g.stroke()
      }
      g.restore()
    }
    for (let m = -cells / n; m <= cells / n; m++) {
      for (let i = -n; i < cells + n; i++) {
        plank(i + 2 * n * m, i, true)
        plank(i + n + 2 * n * m, i - n + 1, false)
      }
    }
  })
}

// One Maltese cement tile, 256 px: a pale ground, a flower of eight petals
// round a centre, corner leaves and a thin border. `ink` is the main colour
// and `ground` the pale one; `accent` is the little one.
function cementTile(g: CanvasRenderingContext2D, x: number, y: number, s: number, ground: string, ink: string, accent: string, variant: number) {
  g.save()
  g.translate(x, y)
  g.beginPath()
  g.rect(0, 0, s, s)
  g.clip()
  g.fillStyle = ground
  g.fillRect(0, 0, s, s)
  const c = s / 2
  g.fillStyle = ink
  g.fillRect(0, 0, s, s * 0.045)
  g.fillRect(0, s * 0.955, s, s * 0.045)
  g.fillRect(0, 0, s * 0.045, s)
  g.fillRect(s * 0.955, 0, s * 0.045, s)
  // Corner leaves: a quarter disc with a bite.
  for (const [cx, cy] of [[0, 0], [s, 0], [0, s], [s, s]]) {
    g.fillStyle = variant ? accent : ink
    g.beginPath()
    g.arc(cx, cy, s * 0.26, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = ground
    g.beginPath()
    g.arc(cx, cy, s * 0.15, 0, Math.PI * 2)
    g.fill()
  }
  // The flower.
  g.translate(c, c)
  const petals = variant ? 12 : 8
  for (let i = 0; i < petals; i++) {
    g.save()
    g.rotate((i / petals) * Math.PI * 2)
    g.fillStyle = i % 2 ? accent : ink
    g.beginPath()
    g.moveTo(0, 0)
    g.quadraticCurveTo(s * 0.14, -s * 0.12, 0, -s * 0.34)
    g.quadraticCurveTo(-s * 0.14, -s * 0.12, 0, 0)
    g.fill()
    g.restore()
  }
  g.fillStyle = ground
  g.beginPath()
  g.arc(0, 0, s * 0.09, 0, Math.PI * 2)
  g.fill()
  g.fillStyle = ink
  g.beginPath()
  g.arc(0, 0, s * 0.055, 0, Math.PI * 2)
  g.fill()
  g.restore()
}

// 4 x 4 tiles of 0.2 m, a little uneven in tone, with grout lines.
function cement(rnd: () => number, ground: string, ink: string, accent: string, plain: string) {
  return canvasTex(1024, 1024, (g, w, h) => {
    const s = 256
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) {
        // Patterned tiles in a chequer, the rest plain: it keeps a big
        // floor from being busy.
        if ((i + j) % 2 === 0) cementTile(g, i * s, j * s, s, ground, ink, accent, 0)
        else {
          cementTile(g, i * s, j * s, s, plain, ink, accent, 1)
        }
        g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},${rnd() * 0.06})`
        g.fillRect(i * s, j * s, s, s)
      }
    }
    // Grout.
    g.fillStyle = 'rgba(70, 62, 52, 0.75)'
    for (let k = 0; k < 4; k++) {
      g.fillRect(k * s - 1.5, 0, 3, h)
      g.fillRect(0, k * s - 1.5, w, 3)
    }
    g.fillRect(w - 3, 0, 3, h)
    g.fillRect(0, h - 3, w, 3)
    for (let i = 0; i < 5000; i++) {
      g.fillStyle = `rgba(0,0,0,${rnd() * 0.05})`
      g.fillRect(rnd() * w, rnd() * h, 2, 2)
    }
  })
}

// Worn workshop boards: grey-brown, scuffed, with a few paint and oil marks.
function workshop(rnd: () => number) {
  const t = planks(rnd, 30, 10, 27, 5, 260)
  const g = (t.image as HTMLCanvasElement).getContext('2d')!
  for (let i = 0; i < 7; i++) {
    g.fillStyle = `rgba(${[190, 90, 60][i % 3]}, ${[60, 120, 70][i % 3]}, ${[50, 160, 40][i % 3]}, ${0.12 + rnd() * 0.15})`
    g.beginPath()
    g.ellipse(rnd() * 1024, rnd() * 1024, 8 + rnd() * 26, 5 + rnd() * 14, rnd() * 3, 0, Math.PI * 2)
    g.fill()
  }
  for (let i = 0; i < 4; i++) {
    g.fillStyle = 'rgba(10, 8, 6, 0.28)'
    g.beginPath()
    g.ellipse(rnd() * 1024, rnd() * 1024, 20 + rnd() * 30, 14 + rnd() * 18, rnd() * 3, 0, Math.PI * 2)
    g.fill()
  }
  t.needsUpdate = true
  return t
}

// The floor material of a room. `tile` is how many metres one copy of the
// canvas covers.
export function floorMaterial(room: RoomName, w: number, d: number, rnd: () => number, keep: <T extends THREE.Texture>(t: T) => T) {
  let tex: THREE.Texture
  let tile = 2
  let rough = 0.6
  switch (room) {
    case 'living':
      tex = herringbone(rnd, 27, 38, 36)
      tile = 2.4
      break
    case 'bedroom':
      tex = herringbone(rnd, 32, 30, 47)
      tile = 2.4
      break
    case 'study':
      tex = planks(rnd, 26, 42, 40, 7, 80)
      tile = 2.2
      break
    case 'hall':
      tex = cement(rnd, '#e6dcc4', '#9a4a3a', '#c9a45a', '#d8cdb3')
      tile = 0.8
      rough = 0.45
      break
    case 'kitchen':
      tex = cement(rnd, '#dfe0d2', '#3f6b73', '#c8b27a', '#cdd0c0')
      tile = 0.8
      rough = 0.45
      break
    case 'workshop':
      tex = workshop(rnd)
      tile = 2.6
      rough = 0.85
      break
    default:
      tex = planks(rnd, 28, 32, 30, 8, 60)
  }
  keep(tex)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(w / tile, d / tile)
  tex.anisotropy = 16
  return new THREE.MeshStandardMaterial({ color: 0xffffff, map: tex, roughness: rough })
}
