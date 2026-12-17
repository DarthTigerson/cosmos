import { useEffect, useRef, useState } from 'react'
import { BUILT, PLAN, ROOMS, toPlan, yawOnPlan, type RoomName } from './house'
import type { RoomStage } from './roomStage'
import './minimap.css'

// A small round map of her house in the corner of her room, like a game's
// minimap: she stays in the middle and the house slides under her, the room
// she is in is lit and named underneath, and while she walks the way ahead
// is dashed. It is drawn from the same rooms as the 3D room (house.ts).

const PX = 12 // pixels per metre
const R = 115 // radius of the disc, in pixels

const TITLES: Record<RoomName, string> = { study: 'Study', bedroom: 'Bedroom', living: 'Living room', hall: 'Hall', kitchen: 'Kitchen', workshop: 'Workshop', garden: 'Garden' }

// A stretch of a room's wall (from a to b along it) on the plan.
function wallBit(room: RoomName, side: 'back' | 'front' | 'left' | 'right', a: number, b: number) {
  const r = ROOMS[room]
  const at = (t: number) =>
    side === 'back' ? toPlan(room, t, 0) : side === 'front' ? toPlan(room, t, r.d) : side === 'left' ? toPlan(room, 0, t) : toPlan(room, r.w, t)
  const p = at(a)
  const q = at(b)
  return { x1: p.x * PX, y1: p.z * PX, x2: q.x * PX, y2: q.z * PX }
}

export function Minimap({ stage }: { stage: RoomStage | null }) {
  const world = useRef<SVGGElement>(null)
  const cone = useRef<SVGPathElement>(null)
  const way = useRef<SVGPolylineElement>(null)
  const [room, setRoom] = useState<RoomName>('study')
  const [hidden, setHidden] = useState(false)
  const [things, setThings] = useState<{ id: string; x: number; z: number }[]>([])

  useEffect(() => {
    if (!stage) return
    let raf = 0
    let lastRoom = ''
    let lastThings = ''
    let lastHidden = false
    let tick = 0
    const step = () => {
      raf = requestAnimationFrame(step)
      const m = stage.mapState()
      if (!m) return
      const p = toPlan(m.room, m.x, m.z)
      world.current?.setAttribute('transform', `translate(${(-p.x * PX).toFixed(1)} ${(-p.z * PX).toFixed(1)})`)
      // The cone points along her heading; SVG y is the plan's z.
      const deg = (-yawOnPlan(m.room, m.yaw) * 180) / Math.PI + 180
      cone.current?.setAttribute('transform', `rotate(${deg.toFixed(1)})`)
      if (way.current) way.current.setAttribute('points', m.way.map((w) => toPlan(w.room, w.x, w.z)).map((q) => `${(q.x * PX).toFixed(1)},${(q.z * PX).toFixed(1)}`).join(' '))
      if (m.room !== lastRoom) setRoom((lastRoom = m.room))
      if (stage.throughEyes !== lastHidden) setHidden((lastHidden = stage.throughEyes))
      // The furniture moves rarely: looked at about once a second.
      if (tick++ % 60 === 0) {
        const t = stage.mapThings().map((o) => ({ id: o.id, ...toPlan(o.room, o.x, o.z) }))
        const key = JSON.stringify(t.map((o) => [o.id, o.x.toFixed(2), o.z.toFixed(2)]))
        if (key !== lastThings) {
          lastThings = key
          setThings(t)
        }
      }
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [stage])

  if (hidden) return null
  const rooms = Object.keys(PLAN) as RoomName[]
  return (
    <div className="room-minimap" aria-label={`Map of her house: she is in the ${TITLES[room].toLowerCase()}`}>
      <div className="disc">
        <svg viewBox={`${-R} ${-R} ${2 * R} ${2 * R}`} aria-hidden="true">
          <g ref={world}>
            {rooms.map((r) => {
              const p = PLAN[r]
              const built = BUILT.includes(r)
              const kind = !built ? 'shut' : r === 'garden' ? (r === room ? 'garden here-out' : 'garden') : r === room ? 'here' : 'room'
              return <rect key={r} className={kind} x={p.x * PX} y={p.z * PX} width={p.w * PX} height={p.d * PX} />
            })}
            {BUILT.map((r) => {
              const w = ROOMS[r].window
              const w2 = ROOMS[r].window2
              return (
                <g key={`w-${r}`}>
                  {w && <line className="window" {...wallBit(r, 'back', w.x0, w.x1)} />}
                  {w2 && <line className="window" {...wallBit(r, 'back', w2.x0, w2.x1)} />}
                </g>
              )
            })}
            {BUILT.flatMap((r) => ROOMS[r].doors.filter((d) => !d.shut && !d.glass && !ROOMS[r].open).map((d) => <line key={`d-${r}-${d.to}`} className="door" {...wallBit(r, d.side, d.at - d.width / 2, d.at + d.width / 2)} />))}
            {ROOMS.hall.frontDoor && (() => {
              const f = ROOMS.hall.frontDoor
              return <line className="door" {...wallBit('hall', f.side, f.at - f.width / 2, f.at + f.width / 2)} />
            })()}
            {things.map((t) => <rect key={t.id} className="thing" x={t.x * PX - 4} y={t.z * PX - 4} width={8} height={8} rx={2} />)}
            {rooms.filter((r) => BUILT.includes(r) && r !== 'hall').map((r) => (
              <text key={`t-${r}`} x={(PLAN[r].x + 0.3) * PX} y={(PLAN[r].z + 0.75) * PX}>{TITLES[r].toLowerCase()}</text>
            ))}
            <polyline ref={way} className="way" points="" />
          </g>
          <g>
            <circle className="pulse" r={4.5} />
            <path ref={cone} className="cone" d="M0 0 L-9 -18 A20 20 0 0 1 9 -18 Z" />
            <circle className="her" r={4} />
          </g>
        </svg>
      </div>
      <span className="where">{TITLES[room]}</span>
    </div>
  )
}
