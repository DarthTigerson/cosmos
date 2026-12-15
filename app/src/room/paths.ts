// Finding her way about the room (ROOM-13). The floor is a coarse grid; a
// cell is blocked when it is inside the footprint of a piece of furniture or
// a decor item, grown by her own radius, or too near a wall. A* finds the way
// over free cells, string pulling straightens it, and a few rounds of corner
// cutting (only where the cut stays free) take the sharp turns out.

export const CELL = 0.12
// How wide she is, from her middle: walls and furniture are kept this far off.
export const RADIUS = 0.2

export interface Rect { x0: number; x1: number; z0: number; z1: number }
export interface Pt { x: number; z: number }

export class Navigator {
  // The room's floor, x by z metres, and the grid over it.
  private X = 6
  private Z = 4.6
  private W = Math.ceil(this.X / CELL)
  private H = Math.ceil(this.Z / CELL)
  private blocked = new Uint8Array(this.W * this.H)
  // A changing signature of the layout, so a walk can tell it changed.
  version = 0

  // Rebuilds the grid for a room x by z from the furniture's rectangles (not
  // yet grown) and round things (a lamp, a plant).
  set(rects: Rect[], rounds: { x: number; z: number; r: number }[], x: number, z: number) {
    if (x !== this.X || z !== this.Z) {
      this.X = x
      this.Z = z
      this.W = Math.ceil(x / CELL)
      this.H = Math.ceil(z / CELL)
      this.blocked = new Uint8Array(this.W * this.H)
    }
    this.blocked.fill(0)
    for (let j = 0; j < this.H; j++) {
      for (let i = 0; i < this.W; i++) {
        const x = (i + 0.5) * CELL
        const z = (j + 0.5) * CELL
        let b = x < RADIUS || x > this.X - RADIUS || z < RADIUS || z > this.Z - RADIUS
        if (!b) {
          for (const r of rects) {
            if (x > r.x0 - RADIUS && x < r.x1 + RADIUS && z > r.z0 - RADIUS && z < r.z1 + RADIUS) { b = true; break }
          }
        }
        if (!b) {
          for (const c of rounds) {
            if (Math.hypot(x - c.x, z - c.z) < c.r + RADIUS) { b = true; break }
          }
        }
        if (b) this.blocked[j * this.W + i] = 1
      }
    }
    this.version++
  }

  private cell(p: Pt) {
    return [Math.min(this.W - 1, Math.max(0, Math.floor(p.x / CELL))), Math.min(this.H - 1, Math.max(0, Math.floor(p.z / CELL)))] as const
  }

  isFree(p: Pt) {
    const [i, j] = this.cell(p)
    return !this.blocked[j * this.W + i]
  }

  // The nearest free point to p, p itself when it is free.
  nearestFree(p: Pt, within = 1.2): Pt | null {
    if (this.isFree(p)) return p
    const [ci, cj] = this.cell(p)
    const reach = Math.ceil(within / CELL)
    let best: Pt | null = null
    let bd = Infinity
    for (let dj = -reach; dj <= reach; dj++) {
      for (let di = -reach; di <= reach; di++) {
        const i = ci + di, j = cj + dj
        if (i < 0 || j < 0 || i >= this.W || j >= this.H || this.blocked[j * this.W + i]) continue
        const q = { x: (i + 0.5) * CELL, z: (j + 0.5) * CELL }
        const d = Math.hypot(q.x - p.x, q.z - p.z)
        if (d < bd) { bd = d; best = q }
      }
    }
    return best
  }

  // A straight line between two points crosses only free cells.
  clear(a: Pt, b: Pt) {
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    const steps = Math.max(1, Math.ceil(len / (CELL * 0.4)))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      if (!this.isFree({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t })) return false
    }
    return true
  }

  // The way from a to b as a smooth polyline, or null when there is none.
  // A start or goal inside blocked space (the seat of a chair, a spot at the
  // desk) is joined to the nearest free ground by a short straight line.
  plan(a: Pt, b: Pt): Pt[] | null {
    const sa = this.nearestFree(a)
    const sb = this.nearestFree(b)
    if (!sa || !sb) return null
    const core = this.astar(sa, sb)
    if (!core) return null
    const pts: Pt[] = []
    if (sa !== a) pts.push(a)
    pts.push(...core)
    if (sb !== b) pts.push(b)
    return this.smooth(this.pull(pts))
  }

  private astar(a: Pt, b: Pt): Pt[] | null {
    const [si, sj] = this.cell(a)
    const [gi, gj] = this.cell(b)
    const start = sj * this.W + si
    const goal = gj * this.W + gi
    if (start === goal) return [a, b]
    const g = new Float32Array(this.W * this.H).fill(Infinity)
    const from = new Int32Array(this.W * this.H).fill(-1)
    const closed = new Uint8Array(this.W * this.H)
    const open: number[] = [start]
    const f = new Float32Array(this.W * this.H).fill(Infinity)
    g[start] = 0
    const h = (i: number, j: number) => Math.hypot(i - gi, j - gj)
    f[start] = h(si, sj)
    while (open.length) {
      let bi = 0
      for (let k = 1; k < open.length; k++) if (f[open[k]] < f[open[bi]]) bi = k
      const cur = open.splice(bi, 1)[0]
      if (cur === goal) break
      closed[cur] = 1
      const ci = cur % this.W, cj = (cur / this.W) | 0
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue
          const i = ci + di, j = cj + dj
          if (i < 0 || j < 0 || i >= this.W || j >= this.H) continue
          const n = j * this.W + i
          if (this.blocked[n] || closed[n]) continue
          // No cutting a corner of a blocked cell.
          if (di && dj && (this.blocked[cj * this.W + i] || this.blocked[j * this.W + ci])) continue
          const ng = g[cur] + (di && dj ? 1.414 : 1)
          if (ng < g[n]) {
            g[n] = ng
            from[n] = cur
            f[n] = ng + h(i, j)
            if (!open.includes(n)) open.push(n)
          }
        }
      }
    }
    if (from[goal] < 0) return null
    const out: Pt[] = [b]
    for (let n = from[goal]; n >= 0 && n !== start; n = from[n]) out.push({ x: ((n % this.W) + 0.5) * CELL, z: (((n / this.W) | 0) + 0.5) * CELL })
    out.push(a)
    return out.reverse()
  }

  // String pulling: from each point, jump to the furthest one in sight.
  private pull(pts: Pt[]): Pt[] {
    if (pts.length < 3) return pts
    const out = [pts[0]]
    let i = 0
    while (i < pts.length - 1) {
      let j = pts.length - 1
      while (j > i + 1 && !this.clear(pts[i], pts[j])) j--
      out.push(pts[j])
      i = j
    }
    return out
  }

  // Corner cutting, kept only where the new corner is in free space.
  private smooth(pts: Pt[]): Pt[] {
    let cur = pts
    for (let round = 0; round < 3 && cur.length > 2; round++) {
      const next: Pt[] = [cur[0]]
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i], b = cur[i + 1]
        const q = { x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 }
        const r = { x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 }
        if (i > 0 && this.clear(next[next.length - 1], q)) next.push(q)
        if (i < cur.length - 2 && this.clear(q, r)) next.push(r)
      }
      next.push(cur[cur.length - 1])
      // Keep only a result that is still wholly in the clear.
      let ok = true
      for (let i = 0; i < next.length - 1 && ok; i++) ok = this.clear(next[i], next[i + 1])
      if (!ok) break
      cur = next
    }
    return cur
  }
}

export function pathLength(p: Pt[]) {
  let l = 0
  for (let i = 1; i < p.length; i++) l += Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z)
  return l
}
