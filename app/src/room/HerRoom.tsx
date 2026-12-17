import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, assetUrl, useLoad, useSignals } from '../api'
import { RoomStage, type RoomId } from './roomStage'
import { onSightStream, sightStream } from '../avatar/sightStream'
import { herSpeaking, onHerSpeaking } from '../avatar/herVoice'
import type { MonitorData } from './monitor'
import { Minimap } from './Minimap'
import { onRoomShared, roomShared, setRoomReady, setRoomSlot, setRoomStage } from './shared'
import { SHELF_CAPACITY } from './shelf'
import { FIXED } from './house'
import { TvCard } from './TvCard'
import { WardrobeCard } from './WardrobeCard'
import type { Model3D, RoomView } from '../types'

// Her room, shown in the chat's side rail so the user can keep talking to
// her while watching it. Every object is something she can really do.

// What each object is, kept here so the room still stands when the core
// cannot be reached; the live status then goes missing, nothing more.
const OBJECTS: { id: RoomId; name: string; ability: string; about: string }[] = [
  { id: 'computer', name: 'Computer', ability: 'Workshop + tools', about: 'Her tools and, soon, her Workshop projects.' },
  { id: 'tv', name: 'TV', ability: 'Shows + videos', about: 'For shows and videos. It also shows your camera when that is on.' },
  { id: 'bookshelf', name: 'Bookshelf', ability: 'Books', about: 'Books you give her. She reads at night or when you ask.' },
  { id: 'radio', name: 'Radio', ability: 'Podcasts', about: 'Podcasts you follow. She brings one up only when it fits.' },
  { id: 'window', name: 'Window', ability: 'Weather', about: 'A glance at the weather where you live.' },
  { id: 'mirror', name: 'Mirror', ability: 'Her look', about: 'Soon: she can see herself and ask for changes to her look.' },
  { id: 'bed', name: 'Bed', ability: 'Sleep + journal', about: 'Where she sleeps, reflects and writes her journal.' },
  { id: 'wardrobe', name: 'Wardrobe', ability: 'Her clothes', about: 'Her outfits. She changes into another when she likes, or when you ask.' },
  { id: 'door', name: 'Door', ability: 'Conversation', about: 'A conversation is you stepping into her room.' },
]

// mode 'room' fills the rail with the room and the smart camera; 'laptop' only
// keeps the one room alive and puts its canvas where the avatar's stage is,
// seen from her laptop's camera (close: the face only).
export function HerRoom({ attending, typing = false, thinking = false, replying = false, screen, mode = 'room', close = false }: { name?: string; attending: boolean; typing?: boolean; thinking?: boolean; replying?: boolean; screen?: MonitorData; mode?: 'room' | 'laptop'; close?: boolean }) {
  const view = useLoad<RoomView>('/api/room')
  const stage = useRef<RoomStage | null>(null)
  useSignals((s) => {
    if (s.kind === 'room' || s.kind === 'tv') view.reload()
    // Her eyes: the core asks for a still of what she sees of an object.
    if (s.kind === 'room_look') {
      const d = s.data as { id?: number; object?: string; glance?: boolean }
      const known = OBJECTS.find((o) => o.id === d.object)
      if (!stage.current || !known || d.id === undefined) return
      stage.current
        .eyesOn(known.id, d.glance ? 0 : 22000)
        .then((image) => api('/api/room/eyes', { method: 'POST', body: { id: d.id, image } }))
        .catch((e) => console.warn(`Her room: her eyes could not send a still: ${(e as Error).message}`))
    }
  })
  useEffect(() => {
    const timer = setInterval(view.reload, 30000)
    return () => clearInterval(timer)
  }, [view.reload])

  const live = view.data
  const at = ((OBJECTS.some((o) => o.id === live?.clarke.at) || (live?.clarke.at ?? '') in FIXED ? live?.clarke.at : 'computer') ?? 'computer') as RoomId
  const [picked, setPicked] = useState<RoomId | null>(null)
  // The stage once her body is in, for the minimap.
  const [ready, setReady] = useState<RoomStage | null>(null)
  // What her phone's camera sees, while a video call is on.
  const [pip, setPip] = useState('')
  const selected = picked ?? at

  // The canvas lives in an element of its own, moved to whichever slot is on
  // screen (shared.ts), so the room and the model are never loaded twice.
  const [host] = useState(() => {
    const el = document.createElement('div')
    el.className = 'room-host'
    return el
  })
  useEffect(() => {
    const attach = () => {
      const slot = roomShared().slot
      if (slot && host.parentElement !== slot) slot.appendChild(host)
    }
    attach()
    const off = onRoomShared(attach)
    const s = new RoomStage(host, OBJECTS)
    s.onReady = () => {
      setRoomReady(true)
      setReady(s)
    }
    setRoomStage(s)
    s.onPick = (id) => setPicked((cur) => (cur === id ? null : id))
    stage.current = s
    // Covers come from the core with the token; they are fetched here and
    // handed over as blob URLs so the picture is not tainted for WebGL.
    s.setCoverUrl(async (id) => {
      try {
        const res = await fetch(await assetUrl(`/api/books/${id}/cover`))
        return res.ok ? URL.createObjectURL(await res.blob()) : null
      } catch {
        return null
      }
    })
    // The things she made fetch their models from the core; on a video call
    // her phone's picture goes to the core and to the corner of her room.
    s.loadModel = (id) => api<Model3D>(`/api/images/${id}/model`)
    // Her pictures for the wall of views come as blob URLs, so drawing them
    // does not taint the wall's canvas.
    s.loadPicture = async (id) => {
      try {
        const res = await fetch(await assetUrl(`/api/images/${id}`))
        return res.ok ? URL.createObjectURL(await res.blob()) : null
      } catch {
        return null
      }
    }
    s.postFrame = async (jpeg) => {
      const res = await fetch(await assetUrl('/api/call/frame'), { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg })
      if (!res.ok) throw new Error(`the core answered ${res.status}`)
    }
    s.onCallFrame = (jpeg) => {
      setPip((old) => {
        if (old) URL.revokeObjectURL(old)
        return jpeg ? URL.createObjectURL(jpeg) : ''
      })
    }
    // The video on her TV ends: the core puts his camera back.
    s.onTvEnded = (id) => {
      api('/api/tv/ended', { method: 'POST', body: { item_id: id } }).catch((e) => console.warn(`Her room: could not report the end of the video: ${(e as Error).message}`))
    }
    // Her body comes with the outfit she wears (below); if the core does
    // not answer, she comes in her usual one.
    const fallback = window.setTimeout(() => s.dressed || void s.wear('./nova.vrm'), 6000)
    return () => {
      window.clearTimeout(fallback)
      off()
      setRoomStage(null)
      s.dispose()
      host.remove()
      stage.current = null
    }
  }, [host])
  useEffect(() => stage.current?.setView(mode, close), [mode, close, host])
  // Her TV shows the camera the avatar already has open; this never opens
  // a second one.
  const [feed, setFeed] = useState<MediaStream | null>(sightStream)
  useEffect(() => onSightStream(setFeed), [])
  useEffect(() => stage.current?.setFeed(feed), [feed])
  useEffect(() => stage.current?.setAttending(attending), [attending])
  useEffect(() => stage.current?.setTyping(typing), [typing])
  // Her desk monitor: the chat, or her tools while a reply runs. The monitor
  // itself redraws only when this changes, and at most four times a second.
  useEffect(() => {
    if (screen) stage.current?.setScreen(screen)
  })
  // She types at her keyboard only when her core does not have her on her
  // phone. The UI's `replying` turns on a moment before the core's room event
  // says phone = 'typing', so away from the desk it waits 1.5 s for that
  // answer before sending her there (HOME-10).
  const coreTyping = live?.clarke.typing === true
  const atDesk = live?.clarke.at === 'computer'
  const wants = (replying || coreTyping) && live?.clarke.phone !== 'typing'
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    setWaited(false)
    if (!wants || coreTyping || atDesk) return
    const t = window.setTimeout(() => setWaited(true), 1500)
    return () => window.clearTimeout(t)
  }, [wants, coreTyping, atDesk])
  const writes = wants && (coreTyping || atDesk || waited)
  useEffect(() => stage.current?.setReplying(writes), [writes])
  useEffect(() => stage.current?.setItems(live?.items), [live?.items])
  useEffect(() => stage.current?.setChair(live?.clarke.chair), [live?.clarke.chair?.thought, live?.clarke.chair?.reach, live?.clarke.chair?.reach_at, live?.clarke.chair])
  const shop = live?.workshop
  const shopKey = shop ? `${shop.model}|${shop.pictures.join(',')}|${shop.active}` : ''
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => stage.current?.setWorkshop(shop), [shopKey])
  useEffect(() => stage.current?.setPhone(live?.clarke.phone), [live?.clarke.phone])
  // Each gesture once, when it arrives.
  const gesture = live?.clarke.gesture
  useEffect(() => {
    if (gesture) stage.current?.gesture(gesture.move, gesture.face)
  }, [gesture?.at])
  useEffect(() => stage.current?.setCall(live?.call), [live?.call?.video, live?.call?.camera, live?.call?.at, live?.call?.since])
  useEffect(() => stage.current?.setThinking(thinking), [thinking])
  // Whether her voice is playing, from the one Speaker (avatar/herVoice.ts).
  useEffect(() => {
    stage.current?.setSpeaking(herSpeaking())
    return onHerSpeaking((on) => stage.current?.setSpeaking(on))
  }, [])
  useEffect(() => stage.current?.setActivity(live?.clarke.activity), [live?.clarke.activity])
  // What she wears: the first answer brings her in it; a change later has
  // her change at her wardrobe.
  const outfit = live ? live.outfit?.file || './nova.vrm' : null
  useEffect(() => {
    if (outfit) void stage.current?.wear(outfit)
  }, [outfit, host])
  // Something from Jellyfin plays on her TV: the stream comes through the
  // core, so the app never holds the Jellyfin key.
  const tv = live?.tv
  const tvId = tv?.item_id
  const tvSound = tv?.sound
  useEffect(() => {
    let current = true
    if (!tv) {
      stage.current?.setTv(null, null)
      return
    }
    void assetUrl(`/api/tv/stream/${tv.item_id}`).then((url) => current && stage.current?.setTv(tv, url))
    return () => {
      current = false
    }
    // Only a new item or the sound setting changes what the TV plays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tvId, tvSound])
  const tvProgress = useCallback(() => stage.current?.tvProgress() ?? null, [])
  // Where the video is goes to the core, so she takes it in up to there.
  const tvReport = useCallback(() => {
    const s = stage.current
    const p = s?.tvProgress()
    if (!s || !p || !s.tvItem || p.waiting) return
    api('/api/tv/position', { method: 'POST', body: { item_id: s.tvItem, at: p.t } }).catch(() => {})
  }, [])
  const tvSeek = useCallback((t: number) => {
    stage.current?.tvSeek(t)
    window.setTimeout(tvReport, 1500)
  }, [tvReport])
  useEffect(() => {
    if (!tv) return
    const id = window.setInterval(tvReport, 10_000)
    return () => window.clearInterval(id)
  }, [tv, tvReport])
  useEffect(() => stage.current?.setBuilding(live?.clarke.building === true), [live?.clarke.building])
  useEffect(() => stage.current?.setShelf(live?.shelf ?? null), [live?.shelf])
  useEffect(() => stage.current?.setOutside(live?.outside ?? null), [live?.outside])
  useEffect(() => stage.current?.setSun(live?.sun), [live?.sun?.rise, live?.sun?.set])
  const mugSpot = live?.mug?.spot
  const mugFilled = live?.mug?.filled_at
  useEffect(() => stage.current?.setMug(mugSpot ? { spot: mugSpot, filled_at: mugFilled } : null), [mugSpot, mugFilled])
  useEffect(() => stage.current?.setClaude(live?.claude ?? ''), [live?.claude])
  // Where the movable things stand, and what she has turned to look at.
  useEffect(() => {
    if (!live) return
    stage.current?.setPlaces(Object.fromEntries(live.objects.map((o) => [o.id, o.place])), Object.fromEntries(live.objects.filter((o) => o.grip).map((o) => [o.id, o.grip])))
  }, [live])
  const looking = OBJECTS.find((o) => o.id === live?.clarke.looking)?.id ?? null
  useEffect(() => stage.current?.setLooking(looking), [looking])
  useEffect(() => stage.current?.setAt(at), [at])
  useEffect(() => stage.current?.setSelected(selected), [selected])

  const item = OBJECTS.find((o) => o.id === selected) ?? OBJECTS[0]
  // Whether Thomas's own camera is showing on her TV is known here better
  // than by the core.
  const status =
    item.id === 'tv'
      ? feed ? 'Showing your camera. This is how she sees you.' : 'Your camera is off. The screen is dark.'
      : live?.objects.find((o) => o.id === item.id)?.status

  const overlay = mode === 'room' && (
    <>
      <div className="room-top">
        {live?.clarke.doing && <span className="room-doing">{live.clarke.doing}</span>}
      </div>
      <aside className={item.id === 'tv' || item.id === 'wardrobe' ? 'room-card tv' : 'room-card'} aria-live="polite">
        {item.id === 'tv' ? (
          <TvCard now={tv} progress={tvProgress} seek={tvSeek} />
        ) : item.id === 'wardrobe' ? (
          <WardrobeCard live={live} />
        ) : (
          <>
            <span className="eyebrow">{item.ability}</span>
            <b>{item.name}</b>
            {status ? <p className="room-status">{status}</p> : <p className="sub">Live status unavailable</p>}
            <p className="room-about">{item.about}</p>
            {item.id === 'bookshelf' && live?.shelf && <ShelfList books={live.shelf} />}
          </>
        )}
      </aside>
      {pip && live?.call?.video && (
        <figure className="room-pip" aria-label="What they see">
          <img src={pip} alt="What they see" />
          <figcaption>what they see</figcaption>
        </figure>
      )}
      <Minimap stage={ready} />
    </>
  )
  return (
    <>
      {overlay && createPortal(overlay, host)}
      {mode === 'room' && (
        <div className="her-room">
          <div className="room-canvas" ref={setRoomSlot} />
        </div>
      )}
    </>
  )
}

// What is on her shelf, counted, and the titles.
function ShelfList({ books }: { books: NonNullable<RoomView['shelf']> }) {
  const reading = books.find((b) => b.reading)
  const read = books.filter((b) => !b.reading && b.status === 'done')
  const waiting = books.filter((b) => !b.reading && b.status !== 'done')
  const room = Math.max(0, SHELF_CAPACITY - read.length - waiting.length)
  return (
    <>
      <p className="room-status">{read.length} read · {waiting.length} waiting · room for {room} more</p>
      <ul className="room-books">
        {reading && <li><b>{reading.title}</b> <span>reading now</span></li>}
        {waiting.map((b) => <li key={b.id}>{b.title} <span>waiting</span></li>)}
        {[...read].reverse().map((b) => <li key={b.id}>{b.title}{b.author ? <span> {b.author}</span> : null}</li>)}
      </ul>
    </>
  )
}
