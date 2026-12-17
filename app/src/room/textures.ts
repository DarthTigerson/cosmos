import * as THREE from 'three'

// The room's surfaces are all drawn here on small canvases, so nothing is
// fetched and nothing needs shipping. A seeded random keeps every launch
// looking the same: the same planks, the same books.

export function seeded(seed: number) {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, repeat?: [number, number]) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  draw(c.getContext('2d')!, w, h)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.repeat.set(repeat[0], repeat[1])
  }
  return t
}

// Oak planks, staggered, each a slightly different tone.
export function woodTexture(rnd: () => number) {
  return canvasTex(1024, 1024, (g, w, h) => {
    const rows = 8
    const rh = h / rows
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * 300
      while (x < w) {
        const len = 260 + rnd() * 260
        const l = 30 + rnd() * 8
        g.fillStyle = `hsl(28, 32%, ${l}%)`
        g.fillRect(x, r * rh, len, rh)
        for (let k = 0; k < 14; k++) {
          g.strokeStyle = `rgba(40, 22, 10, ${0.06 + rnd() * 0.08})`
          g.lineWidth = 1 + rnd() * 2
          const y = r * rh + rnd() * rh
          g.beginPath()
          g.moveTo(x, y)
          g.bezierCurveTo(x + len * 0.3, y + rnd() * 8 - 4, x + len * 0.7, y + rnd() * 8 - 4, x + len, y)
          g.stroke()
        }
        g.fillStyle = 'rgba(15, 8, 4, 0.7)'
        g.fillRect(x, r * rh, 3, rh)
        x += len
      }
      g.fillStyle = 'rgba(15, 8, 4, 0.75)'
      g.fillRect(0, r * rh, w, 3)
    }
  }, [3, 2.3])
}

// A soft wool rug: a deep blue field with an amber border.
export function rugTexture(rnd: () => number) {
  return canvasTex(512, 384, (g, w, h) => {
    g.fillStyle = '#2b3557'
    g.fillRect(0, 0, w, h)
    g.strokeStyle = '#c98a45'
    g.lineWidth = 14
    g.strokeRect(22, 22, w - 44, h - 44)
    g.strokeStyle = '#e8d8b8'
    g.lineWidth = 3
    g.strokeRect(46, 46, w - 92, h - 92)
    g.fillStyle = 'rgba(232, 216, 184, 0.5)'
    g.save()
    g.translate(w / 2, h / 2)
    g.rotate(Math.PI / 4)
    g.fillRect(-18, -18, 36, 36)
    g.restore()
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = `rgba(255,255,255,${rnd() * 0.04})`
      g.fillRect(rnd() * w, rnd() * h, 2, 2)
    }
  })
}

// Painted plaster with the faintest vertical stripe, in white: each room
// tints it with its own paint (furniture.ts).
export function wallTexture(rnd: () => number) {
  return canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, w, h)
    for (let x = 0; x < w; x += 32) {
      g.fillStyle = 'rgba(255,255,255,0.025)'
      g.fillRect(x, 0, 16, h)
    }
    for (let i = 0; i < 6000; i++) {
      g.fillStyle = `rgba(0,0,0,${rnd() * 0.05})`
      g.fillRect(rnd() * w, rnd() * h, 2, 2)
    }
  }, [4, 2])
}

// Her monitor: a story draft in a dark editor.
export function screenTexture(rnd: () => number) {
  return canvasTex(512, 300, (g, w) => {
    g.fillStyle = '#0f1424'
    g.fillRect(0, 0, w, 300)
    g.fillStyle = '#1a2033'
    g.fillRect(0, 0, w, 26)
    g.fillStyle = '#e0a458'
    g.font = '500 14px monospace'
    g.fillText('lighthouse.md  · draft 3', 14, 18)
    g.fillStyle = '#ece7dc'
    g.font = '600 20px sans-serif'
    g.fillText('The lighthouse keeper', 24, 64)
    for (let i = 0; i < 9; i++) {
      g.fillStyle = 'rgba(236,231,220,0.55)'
      g.fillRect(24, 88 + i * 20, 200 + rnd() * 260, 6)
    }
    g.fillStyle = '#e0a458'
    g.fillRect(24 + 180, 88 + 8 * 20 - 6, 3, 16)
  })
}

// A neutral veneer tile so the same grain can take an oak or walnut stain.
export function veneerTexture() {
  const random = seeded(193)
  return canvasTex(512, 256, (g, w, h) => {
    g.fillStyle = '#f1ede7'
    g.fillRect(0, 0, w, h)
    for (let i = 0; i < 250; i++) {
      const y = random() * h, bow = random() * 6
      g.strokeStyle = `rgba(79,52,33,${0.05 + random() * 0.16})`
      g.lineWidth = 0.4 + random() * 1.1
      g.beginPath()
      g.moveTo(0, y)
      for (let x = 4; x <= w; x += 4) {
        const a = 2 * Math.PI * x / w
        g.lineTo(x, y + bow * Math.sin(a) + 1.8 * Math.sin(2 * a + y * 0.03))
      }
      g.stroke()
    }
  }, [1, 1])
}

export function weaveTexture() {
  return canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#eceae6'
    g.fillRect(0, 0, w, h)
    for (let y = 0; y < h; y += 4) {
      g.fillStyle = '#cdc9c4'
      g.fillRect(0, y, w, 1)
      g.fillStyle = '#fffefa'
      for (let x = (y % 8); x < w; x += 8) g.fillRect(x, y + 1, 3, 2)
    }
  }, [5, 5])
}
