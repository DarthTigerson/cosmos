import * as THREE from 'three'
import type { ShelfBook } from '../types'

// The books on her bookshelf: the real ones. Read books stand as spines on
// the three middle shelves (a spine is a canvas with title and author on a
// colour taken from the cover, or from the id when there is no cover), the
// few most recent face out on the top shelf showing their covers, and the
// ones not yet read lie in a stack on the shelf below it. The book she is
// reading is in her hand, not here. What is not filled is left empty, so the
// shelf fills as she reads: SHELF_CAPACITY spines fit on the three shelves.
//
// Everything is built in the frame of the bookshelf group (x along it, z out
// of its back, y up): plates are at y = 0.06 + 0.38 s, 0.0125 thick.

export const SHELF_CAPACITY = 60
const PLATE_TOP = (s: number) => 0.06 + s * 0.38 + 0.0125
const Z_FACE = 0.3 // the front of a spine
const SPINE_ROWS = [2, 1, 0]
const PER_ROW = 21
const PITCH = 0.062
const X0 = -0.66
const FACE_OUT = 4
const FACE_COUNT = 3

// The book list fetches covers from here: a URL that serves the image.
export type CoverUrl = (id: number) => Promise<string | null>

interface Cover {
  tex: THREE.Texture | null
  // The average colour of the cover, if there is one.
  hue: THREE.Color | null
}

const hash = (n: number) => {
  let h = (n * 2654435761) >>> 0
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

// A colour made from the id alone: muted, book-like.
export function colourOf(id: number): THREE.Color {
  return new THREE.Color().setHSL(hash(id + 1), 0.3 + hash(id + 7) * 0.25, 0.28 + hash(id + 13) * 0.18)
}

export class Shelf {
  private root = new THREE.Group()
  private covers = new Map<number, Cover>()
  private asking = new Map<number, Promise<Cover>>()
  private books: ShelfBook[] | null = null
  private owned: { dispose(): void }[] = []
  private fallbackRnd: (() => () => number) | null = null
  // The little stack of books on her desk, drawn into a group the desk gives.
  private desk: THREE.Group | null = null
  private palette = [0x9c3d35, 0x2f5f7a, 0xd3b06a, 0x4f6b46, 0x6d4a7a, 0xc8bba4, 0x34394a, 0xb36b3e, 0x8c2f3a]
  // Called when a cover turns up after the shelf was built, so what shows
  // (including her book in hand) can be refreshed.
  onCover: (id: number) => void = () => {}
  coverUrl: CoverUrl = async () => null

  constructor(parent: THREE.Object3D) {
    parent.add(this.root)
  }

  // Seeded books, for when there is no list from the core.
  useFallback(make: () => () => number) {
    this.fallbackRnd = make
    if (!this.books) this.build()
  }

  // Where the desk stack goes: a group on her desk top, its origin on the
  // desk (y 0 is the surface). The newest books on the shelf lie in it.
  setDesk(group: THREE.Group) {
    this.desk = group
    this.buildDesk()
  }

  set(books: ShelfBook[] | null) {
    this.books = books
    this.build()
    if (books) for (const b of books) if (b.has_cover) void this.ensure(b.id)
  }

  cover(id: number): Cover | null {
    return this.covers.get(id) ?? null
  }

  // Loads a cover once; resolves to what there is (a missing one is an
  // empty cover, not an error).
  ensure(id: number): Promise<Cover> {
    const have = this.covers.get(id)
    if (have) return Promise.resolve(have)
    let p = this.asking.get(id)
    if (!p) {
      p = this.coverUrl(id)
        .then(async (url) => {
          if (!url) return { tex: null, hue: null }
          const img = await new Promise<HTMLImageElement>((ok, no) => {
            const i = new Image()
            i.onload = () => {
              if (url.startsWith('blob:')) URL.revokeObjectURL(url)
              ok(i)
            }
            i.onerror = () => no(new Error('the cover image did not load'))
            i.src = url
          })
          const tex = new THREE.Texture(img)
          tex.colorSpace = THREE.SRGBColorSpace
          tex.anisotropy = 4
          tex.needsUpdate = true
          return { tex, hue: averageOf(img) }
        })
        .catch((e: Error) => {
          console.warn(`Her room: the cover of book ${id} could not be loaded: ${e.message}`)
          return { tex: null, hue: null }
        })
        .then((c) => {
          this.covers.set(id, c)
          this.build()
          this.onCover(id)
          return c
        })
      this.asking.set(id, p)
    }
    return p
  }

  private clear() {
    for (const o of this.owned) o.dispose()
    this.owned = []
    this.root.clear()
    this.desk?.clear()
  }

  private mat(color: THREE.ColorRepresentation, map: THREE.Texture | null = null) {
    const m = new THREE.MeshStandardMaterial({ color, map, roughness: 0.7 })
    this.owned.push(m)
    return m
  }

  private box(w: number, h: number, d: number, mats: THREE.Material | THREE.Material[], x: number, y: number, z: number) {
    const geo = new THREE.BoxGeometry(w, h, d)
    this.owned.push(geo)
    const mesh = new THREE.Mesh(geo, mats)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    this.root.add(mesh)
    return mesh
  }

  // The label on a spine, a canvas texture.
  private spineTexture(book: ShelfBook, base: THREE.Color) {
    const c = document.createElement('canvas')
    c.width = 96
    c.height = 384
    const g = c.getContext('2d')!
    g.fillStyle = `#${base.getHexString()}`
    g.fillRect(0, 0, 96, 384)
    const light = base.r * 0.3 + base.g * 0.59 + base.b * 0.11 > 0.5
    const ink = light ? '#1b1712' : '#f4ecdc'
    g.fillStyle = ink
    g.globalAlpha = 0.55
    g.fillRect(0, 22, 96, 3)
    g.fillRect(0, 359, 96, 3)
    g.globalAlpha = 1
    g.translate(48, 192)
    g.rotate(Math.PI / 2)
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    const fit = (text: string, px: number, weight: string, max: number) => {
      g.font = `${weight} ${px}px "Inter Variable", Inter, system-ui, sans-serif`
      let t = text
      while (t.length > 3 && g.measureText(t).width > max) t = t.slice(0, -2)
      return t === text ? t : `${t.trimEnd()}…`
    }
    g.fillText(fit(book.title, 34, '700', 320), 0, book.author ? -13 : 0)
    if (book.author) {
      g.globalAlpha = 0.8
      g.fillText(fit(book.author, 24, '400', 320), 0, 20)
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    this.owned.push(tex)
    return tex
  }

  // A cover as a texture: the real one, or a generated plate with the title.
  private face(book: ShelfBook, base: THREE.Color): THREE.Texture {
    const real = this.covers.get(book.id)?.tex
    if (real) return real
    const c = document.createElement('canvas')
    c.width = 256
    c.height = 384
    const g = c.getContext('2d')!
    g.fillStyle = `#${base.getHexString()}`
    g.fillRect(0, 0, 256, 384)
    g.strokeStyle = 'rgba(255,255,255,0.35)'
    g.lineWidth = 4
    g.strokeRect(14, 14, 228, 356)
    g.fillStyle = '#f4ecdc'
    g.textAlign = 'center'
    g.font = '700 26px "Inter Variable", Inter, system-ui, sans-serif'
    const words = book.title.split(/\s+/)
    let line = ''
    let y = 130
    for (const w of words) {
      if (g.measureText(`${line} ${w}`).width > 200 && line) {
        g.fillText(line, 128, y)
        y += 32
        line = w
      } else line = line ? `${line} ${w}` : w
    }
    g.fillText(line, 128, y)
    g.font = '400 18px "Inter Variable", Inter, system-ui, sans-serif'
    g.fillText(book.author.slice(0, 28), 128, 330)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    this.owned.push(tex)
    return tex
  }

  // A book lying face up with its spine to the left: pages on three edges,
  // the cover on top (a real one if it is loaded), the spine's colour.
  private lying(book: ShelfBook | null, color: number, w: number, d: number, t: number, y: number, yaw: number, x = 0) {
    const base = book ? this.covers.get(book.id)?.hue ?? colourOf(book.id) : new THREE.Color(color)
    const cloth = this.mat(base)
    const pages = this.mat(0xe8dfc8)
    const top = book ? this.mat(0xffffff, this.face(book, base)) : cloth
    // +x, -x (the spine), +y, -y, +z, -z
    const mesh = this.box(w, t, d, [pages, cloth, top, cloth, pages, pages], x, y + t / 2, 0)
    mesh.rotation.y = yaw
    this.desk!.add(mesh)
    return mesh
  }

  // The books she took to her desk (room.book); plain ones only when she
  // has no books at all (the lab).
  private buildDesk() {
    if (!this.desk) return
    this.desk.clear()
    const mine = (this.books ?? []).filter((b) => b.on_desk && !b.reading).slice(0, 3)
    const plain = [0x9c3d35, 0x2f5f7a, 0xd3b06a]
    const n = mine.length || this.books?.length ? mine.length : 2
    // A hair above the desk and above each other: nothing shares a plane.
    let y = 0.002
    for (let i = 0; i < n; i++) {
      const b = mine[i] ?? null
      const seed = b ? b.id : i + 3
      const t = 0.026 + hash(seed + 21) * 0.012
      const w = 0.14 + hash(seed + 23) * 0.025
      const d = 0.2 + hash(seed + 25) * 0.04
      this.lying(b, plain[i], w, d, t, y, 0.2 - i * 0.17 + (hash(seed + 27) - 0.5) * 0.1, (hash(seed + 29) - 0.5) * 0.015)
      y += t + 0.002
    }
  }

  private build() {
    this.clear()
    this.buildDesk()
    if (!this.books) {
      if (this.fallbackRnd) this.buildFallback(this.fallbackRnd())
      return
    }
    // What is on her desk or in her hands is not on the shelf.
    const mine = this.books.filter((b) => !b.reading && !b.on_desk)
    const read = mine.filter((b) => b.status === 'done')
    const waiting = mine.filter((b) => b.status !== 'done')
    const out = read.slice(-FACE_COUNT)
    const spines = read.slice(0, read.length - out.length)

    spines.slice(0, PER_ROW * SPINE_ROWS.length).forEach((b, i) => {
      const row = SPINE_ROWS[Math.floor(i / PER_ROW)]
      const col = i % PER_ROW
      const base = this.covers.get(b.id)?.hue ?? colourOf(b.id)
      const t = 0.04 + hash(b.id + 3) * 0.018
      const h = 0.21 + hash(b.id + 5) * 0.08
      const d = 0.2 + hash(b.id + 9) * 0.05
      const plain = this.mat(base)
      const label = this.mat(0xffffff, this.spineTexture(b, base))
      // +x, -x, +y, -y, +z (the spine, toward the room), -z
      const m = [plain, plain, plain, plain, label, plain]
      const x = X0 + col * PITCH + t / 2
      const mesh = this.box(t, h, d, m, x, PLATE_TOP(row) + h / 2, Z_FACE - d / 2)
      if (hash(b.id + 11) < 0.07) mesh.rotation.z = -0.12
    })

    // The newest read ones face out, leaning on the back.
    out.forEach((b, i) => {
      const base = this.covers.get(b.id)?.hue ?? colourOf(b.id)
      const plain = this.mat(base)
      const front = this.mat(0xffffff, this.face(b, base))
      const w = 0.12, h = 0.18
      const m = [plain, plain, plain, plain, front, plain]
      const mesh = this.box(w, h, 0.02, m, -0.4 + i * 0.2, PLATE_TOP(FACE_OUT) + h / 2 - 0.012, 0.2)
      mesh.rotation.x = -0.16
      mesh.rotation.y = (hash(b.id + 2) - 0.5) * 0.18
    })

    // Not yet read: flat stacks at the left of the shelf below.
    waiting.slice(0, 18).forEach((b, i) => {
      const stack = Math.floor(i / 6)
      const level = i % 6
      const base = this.covers.get(b.id)?.hue ?? colourOf(b.id)
      const plain = this.mat(base)
      const top = this.mat(0xffffff, this.face(b, base))
      const m = [plain, plain, top, plain, plain, plain]
      const w = 0.15, d = 0.21, t = 0.03
      const mesh = this.box(w, t, d, m, -0.56 + stack * 0.2 + (hash(b.id + 4) - 0.5) * 0.015, PLATE_TOP(3) + t / 2 + level * t, 0.17)
      mesh.rotation.y = (hash(b.id + 6) - 0.5) * 0.22
    })
  }

  // The seeded books the shelf had before it knew her own.
  private buildFallback(rnd: () => number) {
    const solid = (c: number) => this.mat(c)
    for (let s = 0; s < 5; s++) {
      const y = PLATE_TOP(s)
      let x = -0.7 + 0.05
      while (x < 0.7 - 0.08) {
        if (rnd() < 0.08) { x += 0.12; continue }
        const t = 0.025 + rnd() * 0.035, bh = 0.2 + rnd() * 0.1, bd = 0.18 + rnd() * 0.06
        const mesh = this.box(t, bh, bd, solid(this.palette[Math.floor(rnd() * this.palette.length)]), x + t / 2, y + bh / 2, 0.19)
        if (rnd() < 0.06) { mesh.rotation.z = -0.25; x += 0.05 }
        x += t + 0.003
      }
    }
  }

  dispose() {
    this.clear()
    this.covers.forEach((c) => c.tex?.dispose())
    this.root.removeFromParent()
  }
}

// The mean colour of a picture, darkened a little so a spine reads as cloth.
function averageOf(img: HTMLImageElement): THREE.Color {
  const c = document.createElement('canvas')
  c.width = c.height = 8
  const g = c.getContext('2d')!
  g.drawImage(img, 0, 0, 8, 8)
  const d = g.getImageData(0, 0, 8, 8).data
  let r = 0, gr = 0, b = 0
  for (let i = 0; i < d.length; i += 4) {
    r += d[i]; gr += d[i + 1]; b += d[i + 2]
  }
  const n = d.length / 4
  const col = new THREE.Color().setRGB(r / n / 255, gr / n / 255, b / n / 255, THREE.SRGBColorSpace)
  const hsl = { h: 0, s: 0, l: 0 }
  col.getHSL(hsl)
  return col.setHSL(hsl.h, Math.min(0.65, hsl.s), Math.min(0.55, Math.max(0.2, hsl.l * 0.85)))
}
