import type { Grip, RoomActivity } from '../types'
import type { RoomId } from './roomStage'
import { type Body, FADE, type Posture, type Root, type Step, wrap } from './body'
import type { ClipName } from './clips'
import { type Navigator, type Pt } from './paths'
import type { RoomName } from './house'
import { ARMCHAIR } from './places'

// What she does in her room, and why (ROOM-12). The core says what she is up
// to (`activity`), the user's presence adds who is typing, replying or being
// spoken to; this module turns that into a plan of steps for body.ts.
//
//   activity    where she is           what she does there
//   ---------   --------------------   --------------------------------------
//   talking     desk chair             sit-idle; sit-think while a reply is
//                                      being made, typing only while her words
//                                      come out; sit-talk while she speaks
//   reading     shelf, then bed        stands at the shelf, takes a book, lies
//                                      down and reads (lie-read), now and then
//                                      a lie-idle or lie-nod
//   asleep      bed                    sleep, eyes closed, slow breath
//   resting     bed, awake             lie-idle; lie-nod while he types or she
//                                      replies; lie-talk while she speaks
//   watching    armchair facing the   something plays on her TV (ROOM-22): she sits in
//               TV, else the bed edge the armchair in front of it and keeps her eyes on
//                                     the screen; where the armchair has no room
//                                     (see roomStage.ts) she sits on the edge of the
//                                     bed turned to it. No outings
//   idle        standing near her      idle variants; every 30-90 s a gesture
//               object                 (stretch, yawn, look around), never the
//                                      same one twice in a row. Where she goes
//                                      is hers: the core moves `at`
//
// Between them she goes through the postures (stand, chair, armchair, bedsit,
// lie) by the transition clips: to sit she steps in beside the desk chair and
// sits down into it, turning to the desk (the armchair she stands in front of,
// facing the TV, and sits back into); to lie down she sits on the edge of the bed
// and lies back, turning along it; to get up it is the same backwards.

export interface Inputs {
  activity: RoomActivity
  // The user is typing, or a message was just sent or answered.
  attending: boolean
  typing: boolean
  // A reply is being made, but none of her words are out yet.
  thinking?: boolean
  // Her words are being written.
  replying: boolean
  // A workshop build is running: she works at the workshop's bench, or at
  // her desk while she is talking.
  building?: boolean
  speaking: boolean
  looking: RoomId | null
  at: RoomId
}

export interface World {
  nav: Navigator
  chair: (travel: number) => { seat: Pt; yaw: number; stand: Pt; out: number }
  bedNow: (sitTravel: number) => { stand: Pt; sit: Pt; lie: Pt; out: number; yaw: number; readYaw: number }
  chairNow: (travel: number) => { seat: Pt; yaw: number; stand: Pt; out: number }
  bed: (sitTravel: number) => { stand: Pt; sit: Pt; lie: Pt; out: number; yaw: number; readYaw: number }
  spot: (id: RoomId) => { pos: Pt; face: number }
  hour: () => number
  // Whether it is a time and weather to be out in the garden.
  outdoors: () => boolean
  // Where the seat and the mattress are this moment (they slide when moved).
  seatNow: () => Pt
  // The armchair in front of the TV: where it will stand (null when it has no
  // room there and she watches from the bed instead) and where it is this moment.
  armchair: (travel: number) => { seat: Pt; yaw: number; stand: Pt; out: number } | null
  armchairNow: (travel: number) => { seat: Pt; yaw: number; stand: Pt; out: number }
  // Her mind chair in the workshop (furniture.ts): where its seat is, which way it faces,
  // where she stands to step in and the way she faces going out.
  mind: (travel: number) => { seat: Pt; yaw: number; stand: Pt; out: number }
  lieNow: () => Pt
  // Her home (house.ts): the room she is in, the room a thing is in, the
  // next room on the way to another, where she stands to go through the door
  // to it, and going through: the room shows and she is just inside its door.
  room: () => RoomName
  roomOf: (id: RoomId) => RoomName
  nextRoom: (to: RoomName) => RoomName | null
  door: (next: RoomName) => { pos: Pt; face: number }
  dim: (on: boolean) => void
  enter: (next: RoomName) => { pos: Pt; face: number }
  // Walking on into the next room from where she is in the doorway: the same
  // spot and heading in its frame, and a point a little way in.
  through: (next: RoomName, at: Pt, yaw: number) => { pos: Pt; face: number; inside: Pt }
  // Into the entrance hall, just inside the front door.
  arrive: () => { pos: Pt; face: number }
}

// How high the mattress surface is, and how far above it the hips are sitting.
export const BED_TOP = 0.68
const SIT_HIP = 0.11
// The top of the armchair's seat cushion (furniture.ts builds it to this).
export const ARMCHAIR_SEAT = ARMCHAIR.seat
// The top of the mind chair's seat (furniture.ts mindChair builds it to this).
export const MIND_SEAT = 0.58
const rand = (a: number, b: number) => a + Math.random() * (b - a)

export class Behaviour {
  private inp: Inputs = { activity: 'idle', attending: false, typing: false, replying: false, speaking: false, looking: null, at: 'computer' }
  private goalKey = ''
  private rest: ClipName | '' = ''
  private dwell = 0
  private speakingFor = 0
  private lastActive = -1e9
  private clockT = 0
  private wavePending = false
  private nextOuting = rand(20, 50)
  private lastOuting = ''
  private lastIdle: ClipName = 'idle-female'
  private nextVariation = rand(20, 40)
  private started = false
  private onOuting = false
  private lastAt: RoomId | '' = ''
  private shelfVisited = false
  // On her way to another room.
  private crossing = false
  private wroteUntil = 0
  // Idle, she goes off now and then to something in another room (a coffee
  // in the kitchen, the printer, the pictures in the hall) and stays a while.
  private glanceFor = 0
  private nextGlance = rand(8, 20)
  // Her book, told when she takes and puts it down.
  onBook: (on: boolean) => void = () => {}
  onReach: () => void = () => {}
  // An errand under way (her mug, carried somewhere): how it ends, run once
  // when she gets there or straight away when something cuts it short.
  private errandEnd: (() => void) | null = null
  // What she is doing, for the lab and for the life layer.
  state = 'idle'
  // Looks at the TV for a moment now and then while sitting.
  glanceTv = false
  asleep = false

  constructor(private body: Body, private world: World) {}

  get inputs() {
    return this.inp
  }

  set(i: Partial<Inputs>) {
    const was = this.activity()
    Object.assign(this.inp, i)
    const now = this.activity()
    if (now !== 'reading') {
      this.shelfVisited = false
      this.onBook(false)
    }
    if (now === 'talking' && was !== 'talking' && this.clockT - this.lastActive > 600) this.wavePending = true
    if (now === 'talking') this.lastActive = this.clockT
    else if (was === 'talking') this.lastActive = this.clockT
  }

  // The activity as acted on: when the core does not say, being spoken to
  // means talking.
  activity(): RoomActivity {
    return this.inp.activity ?? (this.inp.attending ? 'talking' : 'idle')
  }

  private goal(): { key: string; posture: Posture } {
    const a = this.activity()
    if (a === 'talking') return { key: 'chair', posture: 'chair' }
    // In her mind chair she stays, upright to begin with and then tipped back,
    // until the activity changes.
    if (a === 'chair') return { key: 'mindchair', posture: 'armchair' }
    if (a === 'watching') return this.world.armchair(0.4) ? { key: 'watchchair', posture: 'armchair' } : { key: 'watchbed', posture: 'bedsit' }
    if (a === 'asleep' || a === 'resting') return { key: 'bed', posture: 'lie' }
    if (a === 'reading') return { key: this.shelfVisited ? 'bed' : 'shelf', posture: this.shelfVisited ? 'lie' : 'stand' }
    // Making a 3D model: she stands at her hologram printer (the core puts her
    // there), not at the bench.
    if (a === 'building') return { key: 'stand', posture: 'stand' }
    // She thinks anywhere, but writes at her computer: to it for a reply, and
    // a while after, for the next.
    if (this.inp.replying || this.clockT < this.wroteUntil) return { key: 'chair', posture: 'chair' }
    if (this.inp.building) return { key: 'work', posture: 'stand' }
    return { key: 'stand', posture: 'stand' }
  }

  // Where she stands about: at the bench while a build runs, or else at the
  // thing the core puts her by.
  private anchor(): RoomId {
    const k = this.goal().key
    if (k === 'work') return 'workbench'
    return this.inp.at
  }

  // She has changed into another body (her wardrobe): it takes her place,
  // and she is put straight where what she is doing has her.
  rebody(body: Body) {
    this.endErrand()
    this.onOuting = false
    this.crossing = false
    this.body = body
    this.snap(this.goal())
  }

  // The thing she is on her way to (or at), for the map.
  heading(): RoomId {
    return this.thingOf(this.goal().key)
  }

  // The thing a goal is at.
  private thingOf(key: string): RoomId {
    if (key === 'chair') return 'computer'
    if (key === 'bed' || key === 'watchbed') return 'bed'
    if (key === 'watchchair') return 'tv'
    if (key === 'mindchair') return 'chair'
    if (key === 'shelf') return 'bookshelf'
    if (key === 'work') return 'workbench'
    return this.inp.at
  }

  // Up, over into the doorway to the next room on the way, and on through it
  // into that room (the whole house is drawn, so she is seen walking
  // through); then the goal is planned again there (and, from the hall, on
  // into the next).
  private cross(to: RoomName) {
    const next = this.world.nextRoom(to)
    if (!next) return
    const b = this.body
    this.endErrand()
    this.onOuting = false
    this.crossing = true
    const d = this.world.door(next)
    b.run([
      ...this.getUp(),
      { k: 'walk', to: d.pos, ry: 0, through: true },
      {
        k: 'call', fn: () => {
          // She walks straight on: nothing moves, only the room she is in.
          const at = this.world.through(next, b.pos, b.yaw)
          b.place(at.pos.x, at.pos.z, at.face, 'stand')
          this.crossing = false
          this.goalKey = ''
          this.rest = ''
        },
      },
    ])
  }

  // ---- geometry helpers ----

  private travelOf(clip: ClipName, fallback: number) {
    return this.body.bank.get(clip)?.travel || fallback
  }

  private sitYBed() {
    const sd = this.body.bank.get('sit-down')
    return BED_TOP + SIT_HIP - (sd?.y1 ?? 0.476)
  }

  // Her root height sitting in the armchair: the hips sit as far above the
  // cushion as they do above a mattress.
  private sitYArm() {
    const sd = this.body.bank.get('sit-down')
    return ARMCHAIR_SEAT + SIT_HIP - (sd?.y1 ?? 0.476)
  }

  // Her root height sitting in the mind chair: its seat is a little higher.
  private sitYMind() {
    const sd = this.body.bank.get('sit-down')
    return MIND_SEAT + SIT_HIP - (sd?.y1 ?? 0.476)
  }
  // Whether she sits in the mind chair (and not the TV's armchair).
  mindSeat = false

  // Walks up to the mind chair, turns and sits into it.
  private mindSteps(): Step[] {
    const t = this.travelOf('sit-down', 0.4)
    const c = this.world.mind(t)
    const y = this.sitYMind()
    return [
      { k: 'walk', to: c.stand, yaw: c.out, ry: 0 },
      { k: 'trans', clip: 'sit-down', from: () => this.body.here, to: () => ({ x: this.world.mind(t).seat.x, z: this.world.mind(t).seat.z, yaw: c.yaw }), swivel: [0.1, 0.6], ry: [0, y], posture: 'armchair' },
      { k: 'call', fn: () => { this.mindSeat = true } },
      { k: 'loop', clip: 'sit-idle', ry: y, yaw: c.yaw },
    ]
  }

  // Steps from where she is to standing, off the chair or the bed.
  private getUp(): Step[] {
    const b = this.body
    const out: Step[] = []
    const up = this.travelOf('stand-up', 0.4)
    // The chair and the bed as they are this moment: they slide when moved.
    const bedNow = () => this.world.bedNow(up)
    const sitNow = (): Root => ({ x: bedNow().sit.x, z: bedNow().sit.z, yaw: bedNow().out })
    if (b.endPosture === 'lie') {
      // She is lying the way she lies now (on her side reading, say): the
      // clip backwards starts from that, so she does not snap round.
      const yaw = b.posture === 'lie' ? b.yaw : this.world.bed(up).yaw
      out.push({ k: 'trans', clip: 'lie-down', from: sitNow, follow: true, to: () => ({ x: bedNow().lie.x, z: bedNow().lie.z, yaw }), reverse: true, swivel: [0.1, 0.9], ry: [BED_TOP, BED_TOP], posture: 'bedsit' })
    }
    if (b.endPosture === 'lie' || b.endPosture === 'bedsit') {
      out.push({ k: 'trans', clip: 'stand-up', from: sitNow, follow: true, to: () => ({ x: this.world.bed(up).stand.x, z: this.world.bed(up).stand.z, yaw: this.world.bed(up).out }), ry: [this.sitYBed(), 0], posture: 'stand' })
    } else if (b.endPosture === 'armchair' && this.mindSeat) {
      // Out of the mind chair: it comes upright first, then she stands.
      const c = () => this.world.mind(up)
      out.push({ k: 'loop', clip: 'sit-idle', secs: 1.6, ry: this.sitYMind(), yaw: c().yaw })
      out.push({
        k: 'trans', clip: 'stand-up',
        from: () => ({ x: c().seat.x, z: c().seat.z, yaw: c().yaw }), to: () => ({ x: c().stand.x, z: c().stand.z, yaw: c().out }),
        follow: true, ry: [this.sitYMind(), 0], posture: 'stand',
      })
      this.mindSeat = false
    } else if (b.endPosture === 'armchair') {
      // Up out of the armchair, to where she stepped in: in front of it.
      const c = () => this.world.armchairNow(up)
      out.push({
        k: 'trans', clip: 'stand-up',
        from: () => ({ x: c().seat.x, z: c().seat.z, yaw: c().yaw }), to: () => ({ x: c().stand.x, z: c().stand.z, yaw: c().out }),
        follow: true, ry: [this.sitYArm(), 0], posture: 'stand',
      })
    } else if (b.endPosture === 'chair') {
      const c = () => this.world.chair(up)
      out.push({
        k: 'trans', clip: 'stand-up',
        from: () => ({ x: this.world.chairNow(up).seat.x, z: this.world.chairNow(up).seat.z, yaw: c().yaw }), to: () => ({ x: c().stand.x, z: c().stand.z, yaw: c().out }),
        swivel: [0, 0.45], ry: [0, 0], posture: 'stand',
      })
    }
    return out
  }

  private sitSteps(first: ClipName = 'sit-idle', secs?: number): Step[] {
    const t = this.travelOf('sit-down', 0.4)
    const c = this.world.chair(t)
    return [
      { k: 'walk', to: c.stand, yaw: c.out, ry: 0 },
      { k: 'trans', clip: 'sit-down', from: () => this.body.here, to: () => ({ x: this.world.chairNow(t).seat.x, z: this.world.chairNow(t).seat.z, yaw: this.world.chair(t).yaw }), swivel: [0.4, 1], ry: [0, 0], posture: 'chair' },
      { k: 'loop', clip: first, secs, ry: 0, yaw: c.yaw },
    ]
  }

  private lieSteps(first: ClipName): Step[] {
    const t = this.travelOf('sit-down', 0.4)
    const bed = this.world.bed(t)
    const bedNow = () => this.world.bedNow(t)
    const yawOf = (c: ClipName) => (c === 'lie-read' ? bed.readYaw : bed.yaw)
    const sitNow = (): Root => ({ x: bedNow().sit.x, z: bedNow().sit.z, yaw: bedNow().out })
    return [
      { k: 'walk', to: bed.stand, yaw: bed.out, ry: 0 },
      { k: 'trans', clip: 'sit-down', from: () => this.body.here, to: sitNow, ry: [0, this.sitYBed()], posture: 'bedsit' },
      { k: 'trans', clip: 'lie-down', from: sitNow, follow: true, to: () => ({ x: bedNow().lie.x, z: bedNow().lie.z, yaw: bedNow().yaw }), swivel: [0.1, 0.9], ry: [BED_TOP, BED_TOP], posture: 'lie' },
      { k: 'loop', clip: first, ry: BED_TOP, yaw: yawOf(first), fade: 0.6 },
    ]
  }

  // The way round to face the TV from where she sits on the bed.
  private tvYaw(t: number) {
    const tv = this.world.spot('tv').pos
    const sit = this.world.bedNow(t).sit
    return Math.atan2(tv.x - sit.x, tv.z - sit.z)
  }

  // Sits on the edge of the bed, turned to the TV.
  private watchSteps(): Step[] {
    const t = this.travelOf('sit-down', 0.4)
    const bed = this.world.bed(t)
    const sitNow = (): Root => ({ x: this.world.bedNow(t).sit.x, z: this.world.bedNow(t).sit.z, yaw: this.tvYaw(t) })
    return [
      { k: 'walk', to: bed.stand, yaw: bed.out, ry: 0 },
      { k: 'trans', clip: 'sit-down', from: () => this.body.here, to: sitNow, swivel: [0.4, 1], ry: [0, this.sitYBed()], posture: 'bedsit' },
      { k: 'loop', clip: 'sit-idle', ry: this.sitYBed(), yaw: this.tvYaw(t) },
    ]
  }

  // Walks up to the armchair, turns her back to it (she faces the TV) and
  // sits back into it.
  private armSteps(): Step[] {
    const t = this.travelOf('sit-down', 0.4)
    const c = this.world.armchairNow(t)
    const y = this.sitYArm()
    const now = () => this.world.armchairNow(t)
    return [
      { k: 'walk', to: c.stand, yaw: c.out, ry: 0 },
      { k: 'trans', clip: 'sit-down', from: () => this.body.here, to: () => ({ x: now().seat.x, z: now().seat.z, yaw: now().yaw }), swivel: [0.1, 0.6], ry: [0, y], posture: 'armchair' },
      { k: 'loop', clip: 'sit-idle', ry: y, yaw: c.yaw },
    ]
  }

  private standSteps(): Step[] {
    const s = this.world.spot(this.anchor())
    return [{ k: 'walk', to: s.pos, yaw: s.face, ry: 0 }, { k: 'loop', clip: this.lastIdle, secs: rand(8, 14), ry: 0, yaw: s.face }]
  }

  private restFor(posture: Posture): ClipName {
    const a = this.activity()
    const i = this.inp
    const busy = i.typing || i.replying || !!i.building
    if (posture === 'chair') {
      // She types only while she writes. His typing is not hers.
      if (this.speakingFor > 0) return 'sit-talk'
      if (i.replying || i.building) return 'typing'
      return i.thinking ? 'sit-think' : 'sit-idle'
    }
    if (posture === 'bedsit' || posture === 'armchair') return 'sit-idle'
    if (posture === 'lie') {
      if (a === 'asleep') return 'sleep'
      if (a === 'reading') return 'lie-read'
      return this.speakingFor > 0 ? 'lie-talk' : busy || i.attending ? 'lie-nod' : 'lie-idle'
    }
    return this.lastIdle
  }

  // Carries something from one thing to another (her mug): up if she sits,
  // over to where it is, takes it, on to where it goes, puts it down, and
  // back to what she was doing. A null end is her hand: nothing to walk to.
  // Lying down or asleep she does not get up for it: false, and the caller
  // just moves it.
  errand(from: RoomId | null, to: RoomId | null, take: () => void, done: () => void): boolean {
    const b = this.body
    const a = this.activity()
    if (!this.started || a === 'asleep' || a === 'resting' || a === 'reading' || b.endPosture === 'lie' || b.endPosture === 'bedsit') return false
    // Only in the room she is in; anywhere else it is just moved.
    const room = this.world.room()
    if (this.crossing || (from && this.world.roomOf(from) !== room) || (to && this.world.roomOf(to) !== room)) return false
    this.endErrand()
    this.errandEnd = done
    const steps: Step[] = [...this.getUp()]
    const visit = (id: RoomId, fn: () => void) => {
      const s = this.world.spot(id)
      steps.push(
        { k: 'walk', to: s.pos, yaw: s.face, ry: 0 },
        { k: 'loop', clip: 'idle-female', secs: 0.5, ry: 0, yaw: s.face, fade: 0.3 },
        { k: 'call', fn },
        { k: 'loop', clip: 'idle-female', secs: 0.6, ry: 0, yaw: s.face },
      )
    }
    if (from) visit(from, take)
    else steps.push({ k: 'call', fn: take })
    if (to) visit(to, () => this.endErrand())
    else steps.push({ k: 'call', fn: () => this.endErrand() })
    // Then back to what she was doing.
    steps.push({ k: 'call', fn: () => { this.goalKey = '' } })
    this.rest = ''
    b.run(steps)
    return true
  }

  // She moves a piece of furniture herself: walks to it, takes hold of it
  // (longer the heavier it is), and walks it over to where it goes; `move`
  // starts it moving with her, for the seconds her walk takes. False when
  // she cannot just now, and it is moved without her.
  shift(from: { pos: Pt; face: number }, to: { pos: Pt; face: number }, grip: Grip, move: (secs: number) => void, done: () => void): boolean {
    const b = this.body
    const a = this.activity()
    if (!this.started || this.crossing || a === 'asleep' || a === 'resting' || a === 'reading' || b.endPosture === 'lie' || b.endPosture === 'bedsit') return false
    this.endErrand()
    this.errandEnd = done
    const hold = grip === 'drag' ? 1.8 : grip === 'lift' ? 1.0 : 0.5
    const walk = Math.hypot(to.pos.x - from.pos.x, to.pos.z - from.pos.z) / 0.9 + 0.8
    this.rest = ''
    b.run([
      ...this.getUp(),
      { k: 'walk', to: from.pos, yaw: from.face, ry: 0 },
      { k: 'loop', clip: 'idle-female', secs: hold, ry: 0, yaw: from.face, fade: 0.3 },
      { k: 'call', fn: () => move(walk) },
      { k: 'walk', to: to.pos, yaw: to.face, ry: 0 },
      { k: 'loop', clip: 'idle-female', secs: 0.6, ry: 0, yaw: to.face },
      { k: 'call', fn: () => this.endErrand() },
      { k: 'call', fn: () => { this.goalKey = '' } },
    ])
    return true
  }

  private endErrand() {
    const end = this.errandEnd
    this.errandEnd = null
    end?.()
  }

  // ---- the frame ----

  update(dt: number) {
    this.clockT += dt
    this.dwell += dt
    this.speakingFor = this.inp.speaking ? 1 : Math.max(0, this.speakingFor - dt)
    if (this.inp.replying) this.wroteUntil = this.clockT + 40
    const g = this.goal()
    const b = this.body
    if (!this.started) {
      this.started = true
      // She is already where she is: in her room's view, at what she is
      // doing (in bed, at her desk, by the sea), not walking in from the
      // hall, which showed as a jump from the study to the corridor.
      const want = this.world.roomOf(this.thingOf(g.key))
      if (want !== this.world.room()) this.world.enter(want)
      this.snap(g)
      return
    }
    // Told to be at another thing while standing about: go there.
    if (g.key === 'stand' && b.posture === 'stand' && this.lastAt && this.lastAt !== this.inp.at && !b.locked) {
      this.endErrand()
      // In another room it is through the doors (below), never straight there.
      if (this.world.roomOf(this.anchor()) === this.world.room()) b.run(this.standSteps())
      else if (!this.crossing) b.run([{ k: 'loop', clip: this.lastIdle, secs: 0.2, ry: 0, yaw: b.yaw }])
    }
    this.lastAt = this.inp.at

    // Sitting or lying, she stays on the chair or the bed as it slides.
    if (b.posture === 'chair') b.snapRoot(this.world.seatNow())
    else if (b.posture === 'armchair') {
      // It slides with the TV: she goes with it and turns to keep facing it.
      if (g.key === 'mindchair' || this.mindSeat) {
        b.snapRoot(this.world.mind(0.4).seat)
      } else {
      const a = this.world.armchairNow(0.4)
      b.snapRoot(a.seat)
      if (g.key === 'watchchair' && !b.locked && b.pending === 0 && Math.abs(wrap(a.yaw - b.yaw)) > 0.03) b.run([{ k: 'loop', clip: 'sit-idle', ry: this.sitYArm(), yaw: a.yaw, fade: 0.1 }])
      }
    } else if (b.posture === 'lie') b.snapRoot(this.world.lieNow())

    // What she is going to is in another room: through the doors first.
    if (!this.crossing && !b.locked && this.world.roomOf(this.thingOf(g.key)) !== this.world.room()) this.cross(this.world.roomOf(this.thingOf(g.key)))
    // Something else took her body over on the way (a wave, a stretch): the
    // crossing is off, and she plans again from where she is.
    if (this.crossing && !b.busy) {
      this.crossing = false
      this.goalKey = ''
    }
    if (this.crossing) {
      this.state = `${this.activity()} / going to another room`
      return
    }
    // A new goal: plan the way there.
    if (g.key !== this.goalKey) {
      this.goalKey = g.key
      this.replan(g)
    }
    // Arrived (nothing planned): live there.
    if (b.pending === 0 && !b.locked) this.live(g, dt)
    this.asleep = this.activity() === 'asleep' && b.posture === 'lie' && b.clip === 'sleep'
    this.glanceTv = this.glanceFor > 0
    this.state = `${this.activity()} / ${b.posture} / ${b.clip}`
  }

  // The first moment: she is already where the activity puts her.
  private snap(g: { key: string; posture: Posture }) {
    const b = this.body
    this.lastAt = this.inp.at
    this.goalKey = g.key === 'shelf' ? 'bed' : g.key
    if (g.key === 'chair') {
      const c = this.world.chair(0.4)
      b.place(c.seat.x, c.seat.z, c.yaw, 'chair')
      b.run([{ k: 'loop', clip: this.restFor('chair'), ry: 0, yaw: c.yaw }])
    } else if (g.key === 'stand' || g.key === 'work') {
      const s = this.world.spot(this.anchor())
      b.place(s.pos.x, s.pos.z, s.face, 'stand')
      b.run([{ k: 'loop', clip: this.lastIdle, secs: rand(8, 14), ry: 0, yaw: s.face }])
    } else if (g.key === 'mindchair') {
      const a = this.world.mind(0.4)
      b.place(a.seat.x, a.seat.z, a.yaw, 'armchair')
      this.mindSeat = true
      b.run([{ k: 'loop', clip: 'sit-idle', ry: this.sitYMind(), yaw: a.yaw }])
    } else if (g.key === 'watchchair') {
      const a = this.world.armchairNow(0.4)
      b.place(a.seat.x, a.seat.z, a.yaw, 'armchair')
      b.run([{ k: 'loop', clip: 'sit-idle', ry: this.sitYArm(), yaw: a.yaw }])
    } else if (g.key === 'watchbed') {
      const t = this.travelOf('sit-down', 0.4)
      const sit = this.world.bedNow(t).sit
      b.place(sit.x, sit.z, this.tvYaw(t), 'bedsit')
      b.run([{ k: 'loop', clip: 'sit-idle', ry: this.sitYBed(), yaw: this.tvYaw(t) }])
    } else {
      const bed = this.world.bed(0.4)
      const first = this.restFor('lie')
      b.place(bed.lie.x, bed.lie.z, first === 'lie-read' ? bed.readYaw : bed.yaw, 'lie')
      b.run([{ k: 'loop', clip: first, ry: BED_TOP, yaw: first === 'lie-read' ? bed.readYaw : bed.yaw, fade: 0.2 }])
      if (this.activity() === 'reading') { this.shelfVisited = true; this.onBook(true) }
    }
  }

  // Moved furniture takes her with it while she sits or lies on it.
  // A gesture she wrote that takes her whole body ("*stretches*"). Only
  // standing still, between other things; a head move or a look is the
  // face layer's, in any posture.
  gesture(move: string) {
    const b = this.body
    const clips: Record<string, ClipName> = { wave: 'wave', yawn: 'yawn', stretch: 'stretch', look_around: 'look-around', think: 'thinking' }
    const clip = clips[move]
    if (!clip || b.locked || b.walking || this.onOuting || this.crossing || b.endPosture !== 'stand') return
    // Where she faces stays as it is.
    const step: Step = clip === 'thinking' ? { k: 'loop', clip, secs: 3, ry: 0, fade: 0.4 } : { k: 'once', clip, ry: 0, fade: 0.35 }
    b.run([step, { k: 'loop', clip: this.lastIdle, secs: rand(6, 10), ry: 0, fade: 0.6 }])
    this.state = `gesture ${move}`
  }

  retarget() {
    const b = this.body
    if (this.errandEnd) return
    if (this.goalKey === 'stand' && b.posture === 'stand' && !b.locked) b.run(this.standSteps())
    // On her way to the bed or the desk, which has moved: plan the way again.
    else if ((this.goalKey === 'bed' || this.goalKey === 'chair' || this.goalKey === 'watchbed' || this.goalKey === 'watchchair') && b.posture === 'stand' && !b.locked) this.goalKey = ''
  }

  private replan(g: { key: string; posture: Posture }) {
    const b = this.body
    this.endErrand()
    this.onOuting = false
    this.nextVariation = rand(20, 40)
    let steps: Step[] = []
    const wave: Step[] = this.wavePending ? [{ k: 'once', clip: 'wave', ry: 0, fade: 0.35 }] : []
    if (g.key === 'chair') {
      if (b.endPosture === 'chair') { this.rest = ''; return }
      const up = this.getUp()
      if (this.wavePending && (up.length || b.endPosture === 'stand')) steps = [...up, ...wave, ...this.sitSteps()]
      else steps = [...up, ...this.sitSteps()]
      this.wavePending = false
    } else if (g.key === 'bed') {
      if (b.endPosture === 'lie') { this.rest = ''; return }
      steps = [...this.getUp(), ...this.lieSteps(this.restFor('lie'))]
      // The book is already in her hand when she sits on the bed.
      if (this.activity() === 'reading') steps.splice(steps.length - 1, 0, { k: 'call', fn: () => this.onBook(true) })
      this.wavePending = false
    } else if (g.key === 'mindchair') {
      if (b.endPosture === 'armchair' && this.mindSeat) { this.rest = ''; return }
      steps = [...this.getUp(), ...this.mindSteps()]
      this.wavePending = false
    } else if (g.key === 'watchchair') {
      if (b.endPosture === 'armchair' && !this.mindSeat) { this.rest = ''; return }
      steps = [...this.getUp(), ...this.armSteps()]
      this.wavePending = false
    } else if (g.key === 'watchbed') {
      if (b.endPosture === 'bedsit') { this.rest = ''; return }
      steps = [...this.getUp(), ...this.watchSteps()]
      this.wavePending = false
    } else if (g.key === 'shelf') {
      const s = this.world.spot('bookshelf')
      steps = [
        ...this.getUp(),
        { k: 'walk', to: s.pos, yaw: s.face, ry: 0 },
        { k: 'loop', clip: 'idle-female', secs: 0.6, ry: 0, yaw: s.face },
        { k: 'once', clip: 'look-around', secs: 1.6, ry: 0, yaw: s.face, fade: 0.4 },
        { k: 'call', fn: () => { this.onBook(true); this.shelfVisited = true } },
        { k: 'loop', clip: 'idle-female', secs: 0.8, ry: 0, yaw: s.face },
      ]
    } else {
      if (b.endPosture !== 'stand') steps = [...this.getUp(), ...this.standSteps()]
      else steps = this.standSteps()
      this.wavePending = false
      this.nextOuting = rand(15, 40)
    }
    if (this.activity() !== 'reading') steps.unshift({ k: 'call', fn: () => this.onBook(false) })
    this.rest = ''
    b.run(steps)
    // A shelf visit leads on to the bed once it is done.
    if (g.key === 'shelf') {
      b.append([{ k: 'call', fn: () => { this.goalKey = '' } }])
    }
  }

  // At the goal and idle: choose the loop that fits what is going on.
  private live(g: { key: string; posture: Posture }, dt: number) {
    const b = this.body
    if (g.key === 'shelf') return
    if (b.posture === 'stand') return this.liveStanding(dt)
    if (b.posture !== g.posture) return
    const want = this.restFor(g.posture)
    if (this.rest === '') this.rest = b.clip as ClipName
    if (want !== this.rest && this.dwell > 1.4) {
      this.rest = want
      this.dwell = 0
      this.switchRest(want, g.posture)
    }
    // The reading ones now and then lift their eyes.
    if (g.posture === 'lie' && this.activity() === 'reading' && this.rest === 'lie-read') {
      this.nextVariation -= dt
      if (this.nextVariation <= 0) {
        this.nextVariation = rand(20, 40)
        const bed = this.world.bed(0.4)
        const v: ClipName = Math.random() < 0.5 ? 'lie-idle' : 'lie-nod'
        b.run([
          { k: 'loop', clip: v, secs: v === 'lie-idle' ? rand(3, 5) : 2.8, ry: BED_TOP, yaw: bed.yaw, fade: 0.7 },
          { k: 'loop', clip: 'lie-read', ry: BED_TOP, yaw: bed.readYaw, fade: 0.7 },
        ])
        this.dwell = 0
      }
    }
    // Sitting, she looks at the TV now and then.
    if (g.posture === 'chair' && this.world.roomOf('tv') === this.world.room()) {
      if (this.glanceFor > 0) this.glanceFor -= dt
      else {
        this.nextGlance -= dt
        if (this.nextGlance <= 0) {
          this.glanceFor = rand(1.8, 3.2)
          this.nextGlance = rand(9, 22)
        }
      }
    } else this.glanceFor = 0
  }

  // A different loop in the same posture, with the little clips between.
  private switchRest(to: ClipName, posture: Posture) {
    const b = this.body
    const from = b.clip as ClipName
    if (posture === 'chair') {
      const c = this.world.chair(0.4)
      const steps: Step[] = []
      if (from === 'typing' && to !== 'typing') steps.push({ k: 'once', clip: 'type-to-sit', ry: 0, yaw: c.yaw })
      if (to === 'typing' && from !== 'typing') steps.push({ k: 'once', clip: 'sit-to-type', ry: 0, yaw: c.yaw })
      steps.push({ k: 'loop', clip: to, ry: 0, yaw: c.yaw, fade: 0.5 })
      b.run(steps)
    } else if (posture === 'lie') {
      const bed = this.world.bed(0.4)
      b.run([{ k: 'loop', clip: to, ry: BED_TOP, yaw: to === 'lie-read' ? bed.readYaw : bed.yaw, fade: 0.6 }])
    }
  }

  // Standing about: idle variants, and now and then an outing.
  private liveStanding(dt: number) {
    const b = this.body
    if (b.locked || this.onOuting) return
    // Watching the TV she stays where she is.
    if (this.activity() === 'watching') this.nextOuting = rand(30, 90)
    this.nextOuting -= dt
    const building = this.activity() === 'building'
    // An idle chunk is on: let it run, until time for an outing.
    if (b.busy && this.nextOuting > 0) return
    const spot = this.world.spot(this.anchor())
    if (this.nextOuting <= 0 && building) {
      // Making a model: every half minute or so she steps to the wall of
      // views for a few seconds and comes back; now and then she only looks about.
      this.nextOuting = rand(30, 60)
      this.onOuting = true
      if (Math.random() < 0.7) {
        // The wall is on the left of the workshop, across from the printer.
        const to = { x: spot.pos.x - 0.9, z: spot.pos.z - 1.55 }
        b.run([
          { k: 'walk', to, yaw: -Math.PI / 2, ry: 0 },
          { k: 'loop', clip: 'idle-female', secs: rand(3, 6), ry: 0, yaw: -Math.PI / 2 },
          { k: 'walk', to: spot.pos, yaw: spot.face, ry: 0 },
          { k: 'call', fn: () => { this.onOuting = false } },
          { k: 'loop', clip: 'thinking', secs: rand(8, 14), ry: 0, yaw: spot.face },
        ])
        this.state = 'outing views'
      } else {
        b.run([...this.outing('look'), { k: 'call', fn: () => { this.onOuting = false } }, { k: 'loop', clip: 'thinking', secs: rand(8, 14), ry: 0, yaw: spot.face }])
        this.state = 'outing look'
      }
      return
    }
    if (this.nextOuting <= 0) {
      this.nextOuting = rand(30, 90)
      const evening = this.world.hour() >= 20 || this.world.hour() < 6
      // Only gestures where she stands: where she goes is hers to choose
      // (the core: room.go, and what she does when restless).
      const kinds: [string, number][] = [
        ['stretch', 1], ['yawn', evening ? 4 : 1], ['look', 1.5],
      ]
      const pool = kinds.filter(([k]) => k !== this.lastOuting)
      let r = Math.random() * pool.reduce((a, [, w]) => a + w, 0)
      let kind = pool[0][0]
      for (const [k, w] of pool) {
        if ((r -= w) <= 0) { kind = k; break }
      }
      this.lastOuting = kind
      this.onOuting = true
      b.run([...this.outing(kind), { k: 'call', fn: () => { this.onOuting = false } }, { k: 'loop', clip: this.lastIdle, secs: rand(6, 10), ry: 0, yaw: spot.face }])
      this.state = `outing ${kind}`
      return
    }
    // Between outings: mostly standing, the idle changing now and then.
    // At the printer she mostly thinks, with the odd idle between.
    this.lastIdle = building ? (Math.random() < 0.7 ? 'thinking' : 'idle-female') : this.lastIdle === 'idle-female' ? 'happy-idle' : 'idle-female'
    b.append([{ k: 'loop', clip: this.lastIdle, secs: rand(9, 18), ry: 0, yaw: spot.face, fade: 0.8 }])
  }

  private outing(kind: string): Step[] {
    const clip = kind === 'stretch' ? 'stretch' : kind === 'yawn' ? 'yawn' : 'look-around'
    return [{ k: 'once', clip, ry: 0 }, { k: 'loop', clip: this.lastIdle, ry: 0, secs: 6 }]
  }
}

export { FADE, wrap }
