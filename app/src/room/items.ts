import * as THREE from 'three'
import type { HomeItem, Model3D } from '../types'
import type { Built } from './furniture'
import { ROOMS, ROOM_H, type RoomName } from './house'

// The things she made in her workshop and put in her home (core items.go).
// Each is a 3D model the core keeps; the app fetches its triangles, stands
// the model on its up axis, scales it to metres and puts it down: on a
// surface (the spots the mug uses, so it goes where the furniture goes) or on
// a place of the room's floor, as a piece of furniture would be, or hung flat
// on a wall spot with its back to the wall. A model is
// fetched once however often the view repeats it; a failed fetch leaves the
// room as it was.

interface Entry {
  item: HomeItem
  // Where it stands (moved to its spot) and the model inside it, centred
  // and with its bottom on the ground.
  group: THREE.Group
  width: number
  height: number
  depth: number
  owned: { dispose(): void }[]
}

// How high the middle of a hung thing is: eye height, as she planned hers.
const WALL_MID = 1.52

export type ModelLoader = (id: number) => Promise<Model3D>

// The model's own triangles as one group, up along +y, in metres.
export function buildModel(m: Model3D, scale: number) {
  const owned: { dispose(): void }[] = []
  const inner = new THREE.Group()
  for (const p of m.parts) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(p.positions, 3))
    g.setIndex(p.indices)
    const flat = g.toNonIndexed()
    g.dispose()
    flat.computeVertexNormals()
    const mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: p.roughness ?? 0.5, metalness: p.metalness ?? 0, side: THREE.DoubleSide })
    owned.push(flat, mat)
    const mesh = new THREE.Mesh(flat, mat)
    mesh.castShadow = mesh.receiveShadow = true
    inner.add(mesh)
  }
  // Z up (CAD, 3D printing) is turned onto +y.
  if (m.up === 'z') inner.rotation.x = -Math.PI / 2
  inner.scale.setScalar(scale)
  const wrap = new THREE.Group()
  wrap.add(inner)
  wrap.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(wrap)
  const size = box.getSize(new THREE.Vector3())
  // Middle of its footprint at the origin, bottom on the floor.
  const c = box.getCenter(new THREE.Vector3())
  inner.position.set(-c.x, -box.min.y, -c.z)
  return { group: wrap, width: size.x, height: size.y, depth: size.z, owned }
}

export class HomeItems {
  private made = new Map<number, Entry>()
  private loading = new Map<number, Promise<void>>()
  private want: HomeItem[] = []
  private mugSpot = ''
  private gone = false

  // Told when what stands on the floor changes, so her paths are made again.
  onFloor: () => void = () => {}

  constructor(private built: Built, private load: () => ModelLoader | null) {}

  // The things in her home now.
  set(items: HomeItem[]) {
    const before = this.floorKey()
    this.want = items
    const ids = new Set(items.map((i) => i.model))
    for (const [id, e] of this.made) {
      if (!ids.has(id)) this.drop(id, e)
    }
    for (const it of items) {
      const e = this.made.get(it.model)
      if (e) {
        e.item = it
        this.place(e)
      } else void this.fetch(it)
    }
    if (this.floorKey() !== before) this.onFloor()
  }

  private floorKey() {
    return this.want.filter((i) => !i.surface && !i.wall).map((i) => `${i.model}|${i.room}|${i.spot}|${i.size_m}`).join(';')
  }

  // What the things on a room's floor cover, in the room's frame (sizes from
  // the core, so they count before their models have come): she walks round them.
  rects(room: string): { x0: number; x1: number; z0: number; z1: number }[] {
    const out = []
    for (const it of this.want) {
      const p = it.surface || it.wall || it.room !== room ? undefined : ROOMS[room as RoomName]?.places[it.spot]
      if (!p) continue
      const [w, , d] = it.size_m
      const f = d / 2 + 0.03
      const cx = p.x + Math.sin(p.yaw) * f, cz = p.z + Math.cos(p.yaw) * f
      const c = Math.abs(Math.cos(p.yaw)), s = Math.abs(Math.sin(p.yaw))
      const hx = (c * w + s * d) / 2, hz = (s * w + c * d) / 2
      out.push({ x0: cx - hx, x1: cx + hx, z0: cz - hz, z1: cz + hz })
    }
    return out
  }

  // Where the mug stands, so a thing on the same surface stands beside it.
  mugAt(spot: string) {
    if (spot === this.mugSpot) return
    this.mugSpot = spot
    for (const e of this.made.values()) this.place(e)
  }

  // For the lab: a model that is already here.
  inject(it: HomeItem, m: Model3D) {
    const b = buildModel(m, it.scale)
    this.adopt(it, b)
  }

  private async fetch(it: HomeItem) {
    if (this.loading.has(it.model)) return
    const load = this.load()
    if (!load) return
    const job = load(it.model)
      .then((m) => {
        const now = this.want.find((w) => w.model === it.model)
        if (this.gone || !now || this.made.has(it.model)) return
        this.adopt(now, buildModel(m, now.scale))
      })
      .catch((e) => console.warn(`Her home: could not load her ${it.name}: ${(e as Error).message}`))
      .finally(() => this.loading.delete(it.model))
    this.loading.set(it.model, job)
  }

  private adopt(item: HomeItem, b: ReturnType<typeof buildModel>) {
    const group = new THREE.Group()
    group.name = `item:${item.name}`
    group.add(b.group)
    const e: Entry = { item, group, width: b.width, height: b.height, depth: b.depth, owned: b.owned }
    this.made.set(item.model, e)
    this.place(e)
  }

  private place(e: Entry) {
    const { item, group } = e
    if (item.surface) {
      const s = this.built.surfaces[item.spot]
      if (!s) return group.removeFromParent()
      if (group.parent !== s) s.add(group)
      // Beside the mug when it stands there too.
      const x = this.mugSpot === item.spot ? 0.08 + e.width / 2 : 0
      group.position.set(x, 0, 0)
      group.rotation.set(0, Math.PI, 0)
      return
    }
    const room = this.built.rooms[item.room as RoomName]
    if (item.wall) {
      const w = ROOMS[item.room as RoomName]?.walls?.[item.spot]
      if (!room || !w) return group.removeFromParent()
      if (group.parent !== room.group) room.group.add(group)
      // Its middle at eye height, its bottom clear of what stands below and
      // its top under the ceiling; its back a finger's width off the wall.
      const mid = Math.max(w.low + e.height / 2, Math.min(WALL_MID, ROOM_H - 0.08 - e.height / 2))
      const f = e.depth / 2 + 0.01
      group.position.set(w.x + Math.sin(w.yaw) * f, mid - e.height / 2, w.z + Math.cos(w.yaw) * f)
      group.rotation.set(0, w.yaw, 0)
      return
    }
    const p = ROOMS[item.room as RoomName]?.places[item.spot]
    if (!room || !p) return group.removeFromParent()
    if (group.parent !== room.group) room.group.add(group)
    // A place is the middle of the back of what stands there: it stands
    // with its back to the wall, a hand's width off.
    const f = e.depth / 2 + 0.03
    group.position.set(p.x + Math.sin(p.yaw) * f, 0, p.z + Math.cos(p.yaw) * f)
    group.rotation.set(0, p.yaw, 0)
  }

  private drop(id: number, e: Entry) {
    e.group.removeFromParent()
    e.owned.forEach((o) => o.dispose())
    this.made.delete(id)
  }

  dispose() {
    this.gone = true
    for (const [id, e] of this.made) this.drop(id, e)
  }
}
