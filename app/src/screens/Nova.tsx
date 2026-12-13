import { type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, copyText, useLoad, useSignals } from '../api'
import { Avatar, type HerView } from '../avatar/Avatar'
import { HerRoom } from '../room/HerRoom'
import type { MonitorClaude, MonitorData } from '../room/monitor'
import { useBuild } from '../room/useBuild'
import { useSearch } from '../room/useSearch'
import { useBrowse } from '../room/useBrowse'
import { useScreensaver } from '../room/useScreensaver'
import { asksToLook, glance } from '../avatar/glance'
import { FaceAsk, FacePicture } from '../faces'
import { ModelPicture } from './ModelViewer'
import { clock, longDate, when } from '../format'
import { Linked, Meters, Problem } from '../parts'
import { ScreenPicker } from '../ScreenPicker'
import type { ClaudeTalk, Run, Session, State, Step, StepSignal, StreamEvent, Today } from '../types'

// At most this many pictures go with one message, each no bigger than this
// on its long side: enough for her to read, small enough to send.
const maxPictures = 4
const pictureSide = 1280

// shrink turns a picture file into a JPEG data: address, as glance does for
// the camera, or null when it cannot be read as a picture.
async function shrink(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, pictureSide / Math.max(bitmap.width, bitmap.height))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(bitmap.width * scale))
    c.height = Math.max(1, Math.round(bitmap.height * scale))
    c.getContext('2d')!.drawImage(bitmap, 0, 0, c.width, c.height)
    bitmap.close()
    return c.toDataURL('image/jpeg', 0.85)
  } catch {
    return null
  }
}

const tierLabel: Record<Step['tier'], string> = { main: 'main model', worker: 'worker', tool: 'tool', code: 'check', voice: 'voice' }

interface LiveStep {
  name: string
  tier: Step['tier']
  running: boolean
  ok: boolean
  ms: number
}

// The side panel's choices, kept between launches.
function kept(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Not kept; it still applies for now.
  }
}

// The rail's views: her figure in four sizes, or her room.
type RailView = HerView | 'room'

const views: { view: RailView; label: string; icon: string }[] = [
  { view: 'full', label: 'Full', icon: 'M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM12 6.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2zM8 16.5c.8-2 2.2-3 4-3s3.2 1 4 3' },
  { view: 'compact', label: 'Compact', icon: 'M7.5 4.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM13 6h7M13 9h5M4 14h16M4 18h12' },
  { view: 'text', label: 'Text', icon: 'M4 6h16M4 10h16M4 14h12M4 18h9' },
  { view: 'only', label: 'Only her', icon: 'M12 4.9a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2zM5 21c1-4.2 3.6-6.5 7-6.5s6 2.3 7 6.5' },
  { view: 'room', label: 'Her room', icon: 'M3.5 11.5L12 4l8.5 7.5M5.5 10v9.5h13V10M10 19.5v-5h4v5' },
]

function firstView(): RailView {
  const v = kept('cosmos:her-view')
  if (v && views.some((x) => x.view === v)) return v as RailView
  // Before the views, hiding her was a yes or no.
  return kept('cosmos:avatar') === 'false' ? 'text' : 'full'
}

const RAIL_MIN = 280
const RAIL_MAX = 560
const RAIL_USUAL = 356
// The chat keeps at least this much room when the panel is widened.
const CHAT_MIN = 420
// Her room has its own width, and the grip is its whole control: from a small
// room up to leaving only a small chat.
const ROOM_MIN = 360
const ROOM_CHAT_MIN = 300
const ROOM_SHARE = 0.65

interface RailLimits {
  min: number
  max: number
  usual: number
  // What the chat keeps, so the panel cannot take the whole window.
  chat: number
}

const normalLimits: RailLimits = { min: RAIL_MIN, max: RAIL_MAX, usual: RAIL_USUAL, chat: CHAT_MIN }
const roomLimits = (): RailLimits => {
  const max = Math.max(ROOM_MIN, window.innerWidth - ROOM_CHAT_MIN)
  return { min: ROOM_MIN, max, usual: Math.round(Math.max(ROOM_MIN, Math.min(max, window.innerWidth * ROOM_SHARE))), chat: ROOM_CHAT_MIN }
}

// The room's width as last set, or most of the window the first time.
function firstRoomWidth(): number {
  const w = Number(kept('cosmos:room-width'))
  return w >= ROOM_MIN ? w : roomLimits().usual
}

function firstWidth(): number {
  const w = Number(kept('cosmos:rail-width'))
  return w >= RAIL_MIN && w <= RAIL_MAX ? w : RAIL_USUAL
}

// A section of the side panel that folds. Folded, it still says in one
// line what is in it.
function Fold({ id, label, summary, open, children }: { id: string; label: string; summary: string; open?: boolean; children: ReactNode }) {
  const [isOpen, setOpen] = useState(() => (kept(`cosmos:fold:${id}`) ?? String(open ?? true)) === 'true')
  const toggle = () => {
    keep(`cosmos:fold:${id}`, String(!isOpen))
    setOpen(!isOpen)
  }
  return (
    <section className={isOpen ? 'her-fold open' : 'her-fold'}>
      <button type="button" className="her-fold-head" aria-expanded={isOpen} onClick={toggle}>
        <span className="label">{label}</span>
        <span className="her-fold-sum">{summary}</span>
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3l5 5-5 5" />
        </svg>
      </button>
      {isOpen && <div className="her-fold-body">{children}</div>}
    </section>
  )
}

// The line between the chat and the side panel. Dragging it, or the arrow
// keys while it has focus, sets the panel's width; a double click resets it.
function RailGrip({ width, setWidth, limits }: { width: number; setWidth: (w: number) => void; limits: RailLimits }) {
  const fit = (w: number) => Math.round(Math.max(limits.min, Math.min(limits.max, w, window.innerWidth - limits.chat)))
  const [dragging, setDragging] = useState(false)
  function down(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault()
    const grip = e.currentTarget
    grip.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const start = width
    setDragging(true)
    document.body.classList.add('her-resizing')
    const move = (ev: PointerEvent) => setWidth(fit(start + startX - ev.clientX))
    const up = () => {
      setDragging(false)
      document.body.classList.remove('her-resizing')
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', up)
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', up)
  }
  return (
    <div
      className={dragging ? 'her-grip dragging' : 'her-grip'}
      role="separator"
      aria-orientation="vertical"
      aria-label="Side panel width"
      aria-valuemin={limits.min}
      aria-valuemax={Math.max(limits.min, Math.min(limits.max, window.innerWidth - limits.chat))}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={down}
      onDoubleClick={() => setWidth(limits.usual)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') setWidth(fit(width + 20))
        else if (e.key === 'ArrowRight') setWidth(fit(width - 20))
        else return
        e.preventDefault()
      }}
    >
      <span />
    </div>
  )
}

// How long the chat is quiet before her monitor rests on her screensaver.
const REST_AFTER_MS = 90_000

export function Nova({ state, chatHidden = false }: { state: State | null; chatHidden?: boolean }) {
  const { data, error, reload } = useLoad<Today>('/api/today')
  const claude = useLoad<{ available: boolean; talks: ClaudeTalk[] }>('/api/claude')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  // Words said or typed while she was busy. Nothing is dropped: they go
  // to her together as soon as she is free.
  const [waiting, setWaiting] = useState<string[]>([])
  const queued = useRef<string[]>([])
  const queuedAloud = useRef(false)
  const queuedHeard = useRef(0)
  const queuedPictures = useRef<string[]>([])
  // Pictures chosen for the next message, as data: addresses.
  const [pictures, setPictures] = useState<string[]>([])
  const picker = useRef<HTMLInputElement>(null)
  // The screenshot picker is open (desktop app only), and a picture is being
  // dragged over the chat.
  const [shooting, setShooting] = useState(false)
  const [dropping, setDropping] = useState(false)
  const dragDepth = useRef(0)
  const [sendError, setSendError] = useState('')
  const [live, setLive] = useState<LiveStep[] | null>(null)
  // Her reply as she writes it, before the finished one arrives.
  const [writing, setWriting] = useState('')
  const [extra, setExtra] = useState<StreamEvent[]>([])
  const end = useRef<HTMLDivElement>(null)
  // The reply whose checks are open in the side panel, if any.
  const [inspect, setInspect] = useState<{ run: Run; at: string } | null>(null)
  const [inspectError, setInspectError] = useState('')
  // A reply being read out on request, and the one just copied.
  const [readOut, setReadOut] = useState<{ id: number; text: string } | null>(null)
  const [copied, setCopied] = useState<number | null>(null)
  const copiedTimer = useRef(0)
  const [view, setViewState] = useState<RailView>(firstView)
  const [details, setDetails] = useState(false)
  const [width, setWidthState] = useState(firstWidth)
  const setView = (v: RailView) => {
    keep('cosmos:her-view', v)
    setViewState(v)
    setDetails(false)
  }
  // The room has a width of its own, set with the grip. Re-clamped when the
  // window shrinks, so the chat never gets less than its small minimum.
  const [roomWidth, setRoomWidthState] = useState(firstRoomWidth)
  const [, setWindowWidth] = useState(window.innerWidth)
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const inRoom = view === 'room' && !inspect
  const limits = inRoom ? roomLimits() : normalLimits
  const railBasis = inRoom ? Math.max(limits.min, Math.min(roomWidth, limits.max)) : width
  const setWidth = (w: number) => {
    if (inRoom) {
      keep('cosmos:room-width', String(w))
      setRoomWidthState(w)
      return
    }
    keep('cosmos:rail-width', String(w))
    setWidthState(w)
  }
  async function showChecks(m: StreamEvent) {
    if (!m.meta?.run_id) return
    if (inspect?.run.id === m.meta.run_id) {
      setInspect(null)
      return
    }
    setInspectError('')
    try {
      setInspect({ run: await api<Run>(`/api/runs/${m.meta.run_id}`), at: m.at })
    } catch (e) {
      setInspectError((e as Error).message)
    }
  }
  const box = useRef<HTMLTextAreaElement>(null)

  // Grow the message box with its text, up to the CSS max-height.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [text])

  // Enter sends; Shift+Enter (or Enter while composing with an IME) adds a new line.
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      e.currentTarget.form?.requestSubmit()
    }
  }

  useSignals((s) => {
    if (s.kind === 'sessions') {
      // A session was started or reopened: show its thread.
      setExtra([])
      setInspect(null)
      reload()
    }
    if (s.kind === 'claude') claude.reload()
    if (s.kind === 'message') {
      // Shown straight away; the next reload replaces it with the stored copy.
      const msg = s.data as StreamEvent
      setExtra((list) => (list.some((m) => m.id === msg.id) ? list : [...list, msg]))
      // A call's mark goes where the call began, so the thread is read again.
      if ((s.data as StreamEvent).kind === 'initiative' || (s.data as StreamEvent).kind === 'call') reload()
    }
    if (s.kind === 'writing') setWriting((s.data as { text: string }).text)
    if (s.kind === 'interrupted') setWriting('')
    if (s.kind === 'message' || (s.kind === 'step' && (s.data as StepSignal).state === 'running')) setWriting('')
    if (s.kind === 'step') {
      const step = s.data as StepSignal
      setLive((steps) => {
        const list = step.name === 'route' && step.state === 'running' ? [] : [...(steps ?? [])]
        if (step.state === 'running') {
          list.push({ name: step.name, tier: step.tier, running: true, ok: true, ms: 0 })
        } else {
          const i = list.findLastIndex((x) => x.name === step.name && x.running)
          if (i >= 0) list[i] = { ...list[i], running: false, ok: step.ok ?? true, ms: step.ms ?? 0 }
        }
        return list
      })
    }
  })

  const stored = data?.messages ?? []
  const seen = new Set(stored.map((m) => m.id))
  const here = data?.session?.id
  // Live messages for another session (one she opened herself) stay out.
  const messages = [...stored, ...extra.filter((m) => !seen.has(m.id) && (!here || !m.session_id || m.session_id === here))]
  const earlier = data?.earlier ?? []
  // A session that is her talk with Claude: read-only for him, with a note of
  // what was sent to Claude.
  const withClaude = data?.session?.started_by === 'claude'
  const talk = withClaude ? claude.data?.talks.find((t) => t.session_id === data?.session?.id) : undefined

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, sending, writing, waiting.length])

  async function send(e: FormEvent) {
    e.preventDefault()
    const typed = text.trim()
    if (!typed && pictures.length === 0) return
    const attached = pictures
    setText('')
    setPictures([])
    await say(typed || '(picture)', false, 0, attached)
  }

  // attach adds picture files to the next message, up to the most one
  // message can carry.
  async function attach(files: File[]) {
    const shots = files.filter((f) => f.type.startsWith('image/'))
    if (shots.length === 0) return
    const read = (await Promise.all(shots.map(shrink))).filter((p): p is string => !!p)
    setPictures((old) => [...old, ...read].slice(0, maxPictures))
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.items)
      .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
      .map((i) => i.getAsFile())
      .filter((f): f is File => !!f)
    if (files.length === 0) return
    // Words pasted alongside still paste as words; only the pictures are taken.
    e.preventDefault()
    void attach(files)
  }

  // A picture dragged anywhere onto the chat, the message box too, goes with
  // the next message; dropped elsewhere in the window it would open in
  // place of the app.
  const dragsFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files')
  function onDragEnter(e: DragEvent<HTMLElement>) {
    if (withClaude || !dragsFiles(e)) return
    dragDepth.current++
    setDropping(true)
  }
  function onDragLeave(e: DragEvent<HTMLElement>) {
    if (!dragsFiles(e)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDropping(false)
  }
  function onDragOver(e: DragEvent<HTMLElement>) {
    if (withClaude || !dragsFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }
  function onDrop(e: DragEvent<HTMLElement>) {
    dragDepth.current = 0
    setDropping(false)
    if (withClaude || !dragsFiles(e)) return
    e.preventDefault()
    void attach(Array.from(e.dataTransfer.files))
  }

  // say sends words to her, typed or spoken. While she is busy they
  // wait, and everything that waited goes as one message.
  async function say(say: string, spoken = false, heard = 0, shots: string[] = []) {
    if (!say) return
    if (busy.current) {
      queued.current = [...queued.current, say]
      queuedAloud.current ||= spoken
      if (heard) queuedHeard.current = heard
      queuedPictures.current = [...queuedPictures.current, ...shots].slice(0, maxPictures)
      setWaiting(queued.current)
      return
    }
    busy.current = true
    setSending(true)
    setSendError('')
    let next = say
    let aloud = spoken
    // The number the call gave what was said, so its timings go with
    // the reply.
    let from = heard
    let images = shots
    while (next) {
      // Asked to look, she takes one still from her camera, if it is on.
      const seen = asksToLook(next) ? glance() : null
      try {
        await api('/api/message', { method: 'POST', body: { text: next, spoken: aloud, ...(seen ? { seen } : {}), ...(images.length ? { images } : {}), ...(from ? { heard: from } : {}) } })
      } catch (err) {
        setSendError((err as Error).message)
      }
      setExtra([])
      reload()
      next = queued.current.join(' ')
      aloud = queuedAloud.current
      from = queuedHeard.current
      images = queuedPictures.current
      queuedPictures.current = []
      queued.current = []
      queuedAloud.current = false
      queuedHeard.current = 0
      setWaiting([])
    }
    busy.current = false
    setSending(false)
  }

  const name = state?.name ?? 'Companion'

  // Opens a session the sidebar lists, as its own button does.
  async function openSession(id: number) {
    setSendError('')
    try {
      await api(`/api/sessions/${id}/open`, { method: 'POST' })
    } catch (e) {
      setSendError((e as Error).message)
    }
  }

  // Leaves a talk with Claude for the chat he was last in, or a new one.
  async function backToChat() {
    setSendError('')
    try {
      const { open } = await api<{ open: Session[] }>('/api/sessions')
      const last = open.filter((s) => s.started_by !== 'claude' && s.messages > 0).sort((a, b) => Date.parse(b.ended_at) - Date.parse(a.ended_at))[0]
      await api(last ? `/api/sessions/${last.id}/open` : '/api/sessions', { method: 'POST' })
    } catch (e) {
      setSendError((e as Error).message)
    }
  }

  async function copyReply(id: number, text: string) {
    try {
      await copyText(text)
    } catch (err) {
      setSendError(`Could not copy: ${(err as Error).message}`)
      return
    }
    setCopied(id)
    window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1600)
  }
  useEffect(() => () => window.clearTimeout(copiedTimer.current), [])

  // She looks at Thomas on her TV while he is talking to her: as he types,
  // while a reply is made, and for a few seconds after his last message or
  // her last reply.
  const [lately, setLately] = useState(false)
  const lastHeard = messages[messages.length - 1]?.id
  useEffect(() => {
    setLately(true)
    const timer = window.setTimeout(() => setLately(false), 12000)
    return () => window.clearTimeout(timer)
  }, [sending, lastHeard])
  const attending = text.trim().length > 0 || sending || lately
  const current = live?.find((s) => s.running)
  const steps: LiveStep[] = sending && live ? live : (data?.last_run?.steps ?? []).map((s) => ({ ...s, running: false }))

  // What her desk monitor shows: her side of this screen, with the last
  // messages, the pictures sent and her reply as it is written, her steps
  // while a reply runs, a web search she makes, and a build while she makes one.
  const build = useBuild()
  const search = useSearch()
  const page = useBrowse()
  const saverPage = useScreensaver()
  const onScreen = claudeOnScreen(claude.data?.talks[0])
  // Her monitor rests, and shows her screensaver, once nothing has happened
  // in the chat for a while and nothing else is on it.
  const [resting, setResting] = useState(false)
  useEffect(() => {
    setResting(false)
    const timer = window.setTimeout(() => setResting(true), REST_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [sending, lastHeard, writing, text])
  const rests = resting && !sending && !writing && !build && !search && !page && !onScreen
  const screen: MonitorData = {
    name,
    eyebrow: `${longDate(new Date())}${data?.session && messages.length > 0 ? ` · started ${clock(data.session.started_at)}` : ''}`,
    title: data?.session?.title || name,
    messages: messages
      .filter((m) => m.kind === 'user_msg' || m.kind === 'nova_msg')
      .map((m) => ({ mine: m.kind === 'user_msg', text: m.text, at: clock(m.at), images: m.meta?.image_ids })),
    writing,
    steps: steps.map((s) => ({ name: s.name, running: s.running, ok: s.ok, ms: s.ms })),
    running: sending,
    build,
    search,
    page,
    claude: onScreen,
    saver: rests ? saverPage : null,
  }

  const mind = data?.intentions ?? []
  const sidePanelSections = (
    <>
      <Fold
        id="steps"
        label={sending ? 'This reply' : 'Last reply'}
        open={false}
        summary={sending ? 'working…' : steps.length === 0 ? 'none yet' : `${steps.length} steps${data?.last_run ? ` · ${(data.last_run.ms / 1000).toFixed(1)} s` : ''}`}
      >
        {steps.length === 0 ? (
          <p className="quiet">No reply yet.</p>
        ) : (
          <ol className="steps">
            {steps.map((s, i) => (
              <li key={i} className={s.running ? 'running' : s.ok ? '' : 'failed'}>
                <span>{s.name}</span>
                <span className={`tier ${s.tier}`}>
                  {tierLabel[s.tier]}
                  {s.running ? ' …' : s.ok ? '' : ' failed'}
                </span>
              </li>
            ))}
          </ol>
        )}
        {!sending && data?.last_run && (
          <p className="quiet">
            {(data.last_run.ms / 1000).toFixed(1)} s · planned {data.last_run.mode === 'steps' ? 'step by step' : 'in one go'}
            {data.last_run.rewrites > 0 && ' · rewritten once'}
          </p>
        )}
      </Fold>
      <Fold id="mind" label="On her mind" summary={mind.length === 0 ? 'nothing' : `${mind.length} waiting`}>
        {mind.length === 0 ? (
          <p className="quiet">Nothing she is waiting to bring up.</p>
        ) : (
          <ul className="intentions">
            {mind.map((i) => (
              <li key={i.id}>
                <span>{i.text}</span>
                <span className="sub">{i.status === 'sent' ? 'asked, waiting for an answer' : `${when(i.trigger_at)} · lets go ${when(i.expires_at)}`}</span>
              </li>
            ))}
          </ul>
        )}
      </Fold>
    </>
  )

  return (
    <div className="split">
      <main className="chat" hidden={chatHidden} onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}>
        {dropping && (
          <div className="drop-hint" aria-hidden="true">
            Drop to send to {name}
          </div>
        )}
        <header className="screen-head">
          <div>
            <span className="eyebrow">
              {longDate(new Date())}
              {data?.session && messages.length > 0 && ` · started ${clock(data.session.started_at)}`}
            </span>
            {data?.session?.title ? <h1 className="session-name">{data.session.title}</h1> : <h1>{name}</h1>}
          </div>
        </header>
        <Problem message={error} />

        <div className="messages">
          {messages.length === 0 && !error && (
            <p className="fresh">
              A fresh session. She keeps everything she remembers.
              {earlier.length > 0 && ` Since she last slept you also talked about: ${earlier.map((e) => e.title).join('; ')}.`}
            </p>
          )}
          {withClaude && (
            <div className="claude-note">
              <span>
                {name} sent Claude {talk && talk.shared.length > 0 ? 'only this' : 'nothing else'}:
              </span>
              {talk && talk.shared.length > 0 && (
                <ul className="chips">
                  {talk.shared.map((s) => (
                    <li className="chip" key={s}>
                      {s}
                    </li>
                  ))}
                </ul>
              )}
              {talk?.status === 'failed' && <p className="problem">{talk.error || 'The talk with Claude failed.'}</p>}
            </div>
          )}
          {messages.map((m) =>
            m.kind === 'claude_talk' ? (
              <article className={m.meta?.who === 'claude' ? 'reply claude' : 'reply'} key={m.id}>
                <span className="who">
                  {m.meta?.who === 'claude' ? 'Claude' : name} · {clock(m.at)}
                </span>
                {m.text.split('\n').filter(Boolean).map((line, i) => (
                  <p key={i}>
                    <Linked text={line} />
                  </p>
                ))}
              </article>
            ) : m.kind === 'user_msg' ? (
              <div className="bubble" key={m.id}>
                {m.meta?.image_ids && m.meta.image_ids.length > 0 && (
                  <div className="bubble-pics">
                    {m.meta.image_ids.map((id) => (
                      <FacePicture key={id} id={id} size={96} alt="A picture you sent" />
                    ))}
                  </div>
                )}
                <Linked text={m.text} />
              </div>
            ) : m.kind === 'call' ? (
              <div className="call-chip" key={m.id}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  {m.meta?.call === 'video' ? (
                    <path d="M4 6.5h10a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5zM15.5 10.5l5-3v9l-5-3" />
                  ) : (
                    <path d="M6.8 3.5h2.4l1.4 4-2 1.4a10.5 10.5 0 0 0 6.5 6.5l1.4-2 4 1.4v2.4a2 2 0 0 1-2.2 2A16 16 0 0 1 4.8 5.7a2 2 0 0 1 2-2.2z" />
                  )}
                </svg>
                <span>{m.text}</span>
                <span className="when">{clock(m.at)}</span>
              </div>
            ) : m.kind === 'initiative' ? (
              <article className="reach" key={m.id}>
                <span className="who">
                  {name} reached out · {clock(m.at)}
                </span>
                <p>
                  <Linked text={m.text} />
                </p>
                {m.meta?.image_ids && m.meta.image_ids.length > 0 && <HerPictures ids={m.meta.image_ids} from={m.meta.image_from} models={m.meta.image_models} />}
                {m.meta?.image_id && m.meta.subject ? (
                  <FaceAsk subject={m.meta.subject} image={m.meta.image_id} user={state?.user ?? 'you'} />
                ) : (
                  m.meta?.reason && <p className="why">Why: {m.meta.reason}</p>
                )}
                {m.meta?.open_session && (
                  <button type="button" className="text read-it" onClick={() => void openSession(m.meta?.open_session ?? 0)}>
                    Read it
                  </button>
                )}
              </article>
            ) : (
              <article className="reply" key={m.id}>
                <span className="who">
                  {name} · {clock(m.at)}
                  {m.meta?.run_id !== undefined && (
                    <button
                      type="button"
                      className={m.meta.verified ? 'mark ok' : 'mark failed'}
                      aria-pressed={inspect?.run.id === m.meta.run_id}
                      aria-label={m.meta.verified ? 'Passed her checks. Show how this reply was made.' : 'Did not pass her checks. Show what failed.'}
                      title={m.meta.verified ? 'Passed her checks' : 'Did not pass her checks'}
                      onClick={() => void showChecks(m)}
                    >
                      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="none">
                        <rect x="1" y="1" width="14" height="14" rx="4" className="tile" />
                        {m.meta.verified ? (
                          <path d="M4.8 8.3l2.2 2.2L11.2 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                        ) : (
                          <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                        )}
                      </svg>
                    </button>
                  )}
                  <span className={readOut?.id === m.id || copied === m.id ? 'reply-acts on' : 'reply-acts'}>
                    <button
                      type="button"
                      className={readOut?.id === m.id ? 'mark act playing' : 'mark act'}
                      aria-label={readOut?.id === m.id ? 'Stop reading' : 'Read it to me'}
                      title={readOut?.id === m.id ? 'Stop reading' : 'Read it to me'}
                      onClick={() => setReadOut(readOut?.id === m.id ? null : { id: m.id, text: m.text })}
                    >
                      {readOut?.id === m.id ? (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                          <rect x="4" y="4" width="8" height="8" rx="1.5" />
                        </svg>
                      ) : (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M2.5 6v4h2.5l3.5 3V3L5 6z" />
                          <path d="M11 5.5a3.5 3.5 0 0 1 0 5" />
                          <path d="M12.8 3.6a6 6 0 0 1 0 8.8" />
                        </svg>
                      )}
                    </button>
                    <button type="button" className="mark act" aria-label={copied === m.id ? 'Copied' : 'Copy reply'} title={copied === m.id ? 'Copied' : 'Copy reply'} onClick={() => void copyReply(m.id, m.text)}>
                      {copied === m.id ? (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3.5 8.5l3 3 6-7" />
                        </svg>
                      ) : (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
                          <rect x="5.5" y="5.5" width="8" height="8" rx="2" />
                          <path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" />
                        </svg>
                      )}
                    </button>
                    {copied === m.id && <span className="copied">Copied</span>}
                  </span>
                </span>
                {m.text.split('\n').filter(Boolean).map((line, i) => (
                  <p key={i}>
                    <Linked text={line} />
                  </p>
                ))}
                {m.meta?.image_ids && m.meta.image_ids.length > 0 && <HerPictures ids={m.meta.image_ids} from={m.meta.image_from} models={m.meta.image_models} />}
              </article>
            ),
          )}
          {withClaude && talk?.waiting === 'claude' && (
            <p className="claude-writing" role="status">
              Claude is writing…
            </p>
          )}
          {sending && writing && (
            <article className="reply" aria-live="off">
              <span className="who">{name} is writing</span>
              {writing.split('\n').filter(Boolean).map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </article>
          )}
          {sending && !writing && (
            <p className="thinking" role="status">
              {current ? `${name} is on: ${current.name}` : `${name} is thinking`}
            </p>
          )}
          {waiting.length > 0 && (
            <div className="bubble waiting" role="status" title="Goes to her as soon as she is free">
              {waiting.join(' ')}
            </div>
          )}
          <Problem message={sendError || inspectError} />
          <div ref={end} />
        </div>

        {withClaude ? (
          <div className="claude-readonly">
            <p>This conversation is between {name} and Claude. You can read it; your messages go to your own sessions.</p>
            <button type="button" className="secondary" onClick={() => void backToChat()}>
              Back to our chat
            </button>
          </div>
        ) : (
        <form className="composer" onSubmit={send}>
          {shooting && <ScreenPicker onPick={(p) => setPictures((old) => [...old, p].slice(0, maxPictures))} onClose={() => setShooting(false)} />}
          {pictures.length > 0 && (
            <ul className="attached" aria-label="Pictures to send">
              {pictures.map((p, i) => (
                <li key={i}>
                  <img src={p} alt={`Picture ${i + 1} to send`} />
                  <button type="button" aria-label={`Remove picture ${i + 1}`} onClick={() => setPictures(pictures.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void attach(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
          <button type="button" className="attach" title="Attach a picture" aria-label="Attach a picture" disabled={pictures.length >= maxPictures} onClick={() => picker.current?.click()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 01-7.8-7.8l9-9a3.7 3.7 0 015.2 5.2l-9 9a1.8 1.8 0 01-2.6-2.6l8.3-8.3" />
            </svg>
          </button>
          {window.cosmos?.screens && (
            <button
              type="button"
              className={`attach shoot${shooting ? ' on' : ''}`}
              title="Send a screenshot"
              aria-label="Send a screenshot"
              aria-expanded={shooting}
              disabled={pictures.length >= maxPictures}
              onClick={() => setShooting((on) => !on)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="13" rx="2" />
                <path d="M8 21h8M12 17v4M7 8h2M7 8v2M17 13h-2M17 13v-2" />
              </svg>
            </button>
          )}
          <label htmlFor="say" className="visually-hidden">
            Message {name}
          </label>
          <textarea
            id="say"
            ref={box}
            rows={1}
            autoComplete="off"
            autoFocus
            placeholder={`Say something to ${name}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            onPaste={onPaste}
          />
          <button type="submit" className="primary" disabled={!text.trim() && pictures.length === 0}>
            Send
          </button>
        </form>
        )}
      </main>

      {!chatHidden && <RailGrip width={inRoom ? railBasis : width} setWidth={setWidth} limits={limits} />}
      {inspect ? (
        <aside className="rail" style={{ flexBasis: width }} aria-label="How this reply was made">
          <section>
            <div className="inspect-head">
              <h2 className="label">Reply at {clock(inspect.at)}</h2>
              <button type="button" className="text" onClick={() => setInspect(null)}>
                Close
              </button>
            </div>
            <p className={inspect.run.verified ? 'verdict ok' : 'verdict failed'}>
              {inspect.run.verified
                ? inspect.run.rewrites > 0
                  ? 'Passed her checks after one rewrite.'
                  : 'Passed her checks.'
                : 'Sent without passing: the rewrite failed a check too.'}
            </p>
            <p className="quiet">You said: “{inspect.run.request}”</p>
          </section>
          <section>
            <h2 className="label">Step by step</h2>
            <ol className="steps detailed">
              {inspect.run.steps.map((st, i) => (
                <li key={i} className={st.ok ? '' : 'failed'}>
                  <div>
                    <span>{st.name}</span>
                    <span className={`tier ${st.tier}`}>
                      {tierLabel[st.tier]}
                      {st.ok ? '' : ' failed'}
                    </span>
                  </div>
                  {!st.ok && st.note && <p className="reason">{st.note}</p>}
                  {st.ok && st.tier === 'tool' && st.note && <p className="args">{st.note}</p>}
                </li>
              ))}
            </ol>
            <p className="quiet">
              {(inspect.run.ms / 1000).toFixed(1)} s · planned {inspect.run.mode === 'steps' ? 'step by step' : 'in one go'}
            </p>
          </section>
        </aside>
      ) : (
      <aside className={`rail her-rail her-rail-${view}`} style={chatHidden ? { flex: '1 1 auto' } : { flexBasis: railBasis }} aria-label={`${name}'s state`}>
        <div className="her-bar">
          <span className="label">{name}</span>
          <div className="her-views" role="group" aria-label={`How to show ${name}`}>
            {views.map((v) => (
              <button key={v.view} type="button" aria-pressed={view === v.view} title={v.label} aria-label={v.label} onClick={() => setView(v.view)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={v.icon} />
                </svg>
              </button>
            ))}
          </div>
        </div>
        {/* One room for every view but Text; the rail's views only change where she is seen from. */}
        {view !== 'text' && <HerRoom name={name} attending={attending} typing={text.trim().length > 0} thinking={sending && !writing} replying={writing !== ''} screen={screen} mode={view === 'room' ? 'room' : 'laptop'} close={view === 'compact'} />}
        {state && (
          <Avatar
            state={state}
            working={sending}
            onSay={(words, spoken, heard) => void say(words, spoken, heard)}
            view={view === 'room' ? 'text' : view}
            mindCount={data?.intentions.length ?? 0}
            readOut={readOut}
            onReadOut={() => setReadOut(null)}
          />
        )}
        {view === 'only' ? (
          <>
            <button type="button" className="her-details-open" aria-expanded={details} onClick={() => setDetails(!details)}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h10" />
              </svg>
              Details
            </button>
            {details && (
              <div className="her-drawer">
                <div className="her-drawer-top">
                  <span className="label">Details</span>
                  <button type="button" className="linkish" onClick={() => setDetails(false)}>
                    Close
                  </button>
                </div>
                {state && <Meters mood={state.mood} />}
                {sidePanelSections}
              </div>
            )}
          </>
        ) : view === 'room' ? null : (
          <>
            {state && <Meters mood={state.mood} row={view === 'compact'} />}
            {sidePanelSections}
          </>
        )}
      </aside>
      )}
    </div>
  )
}

// Her talk with Claude, for her desk monitor: while it goes on, and for a
// minute after, so the last word can be read.
function claudeOnScreen(t: ClaudeTalk | undefined): MonitorClaude | null {
  if (!t || (t.status !== 'talking' && Date.now() - Date.parse(t.ended_at) > 60_000)) return null
  return { id: t.id, title: t.title, shared: t.shared, lines: t.lines, waiting: t.status === 'talking' ? t.waiting : '', max: 6 }
}

// Pictures she sent with her words: one she found online or one of her own
// of someone they know, each with where it is from. A tap enlarges it.
function HerPictures({ ids, from, models }: { ids: number[]; from?: string[]; models?: number[] }) {
  return (
    <div className="her-pics">
      {ids.map((id, i) => (
        <figure key={id}>
          {models?.includes(id) ? (
            <ModelPicture id={id} size={220} alt="A 3D model she showed" />
          ) : (
            <FacePicture id={id} size={220} alt={from?.[i] ? `A picture from ${from[i]}` : 'A picture she sent'} />
          )}
          {from?.[i] && <figcaption>{from[i] === 'your memory' ? 'From her memory' : `From ${from[i]}`}</figcaption>}
        </figure>
      ))}
    </div>
  )
}
