import * as THREE from 'three'
import { assetUrl } from '../api'
import { ScreensaverRunner } from './screensaver'

// What her desk monitor shows (ROOM-17): her side of the same chat screen
// Thomas has, with her reply as it is written, the pictures he sent, a web
// search she makes and its results, her tool steps while a run has any, or a
// build she is making in a universe. Drawn on a canvas that is redrawn at most
// four times a second, and only when what it shows changed. The type is larger
// than the app's so it still reads from across the room.

export interface MonitorMessage {
  mine: boolean
  text: string
  // The time it was said, as the chat shows it ("20:58").
  at?: string
  // Pictures he sent with it, served by the core at /api/images/{id}.
  images?: number[]
}

export interface MonitorStep {
  name: string
  running: boolean
  ok: boolean
  ms: number
}

export interface MonitorBuild {
  id: number
  // The step she is on, of at most max.
  n: number
  max: number
  // What she is doing now, in a line.
  line: string
  // The newest picture of what she is making, if there is one yet.
  picture: ImageBitmap | null
  // A model's turn all the way round, frames in a grid (TURN_COLS across),
  // shown in place of the picture.
  turntable: ImageBitmap | null
  pictureId: number
  // Over: shown a little longer, then the chat comes back.
  ended: string
}

export interface MonitorSearch {
  query: string
  // The results are in (or it failed).
  done: boolean
  ok: boolean
  results: { title: string; site: string; snippet: string }[]
}

// A page she read, as her browser pictured it.
export interface MonitorPage {
  title: string
  site: string
  picture: ImageBitmap
}

// Her talk with Claude about something she built (claude.go): what was
// shared, and the lines so far.
export interface MonitorClaude {
  id: number
  title: string
  shared: string[]
  lines: { who: 'claude' | 'her'; text: string }[]
  // Who is writing now: 'claude', 'her' or '' once it is over.
  waiting: '' | 'claude' | 'her'
  max: number
}

export interface MonitorData {
  name: string
  // The session's heading, as the chat shows it: the date and start in small
  // caps, then its title.
  eyebrow?: string
  title?: string
  messages: MonitorMessage[]
  // Her reply as she writes it.
  writing: string
  steps: MonitorStep[]
  // A reply is being made.
  running: boolean
  build?: MonitorBuild | null
  search?: MonitorSearch | null
  page?: MonitorPage | null
  claude?: MonitorClaude | null
  // Her screensaver page, while the monitor rests; null shows the rest.
  saver?: string | null
}

const W = 1024
const H = 600
const MIN_GAP = 0.25
// A model's turntable: frames in its grid, and how fast they go by.
const TURN_FRAMES = 36
const TURN_COLS = 6
const TURN_FPS = 9
const PAD = 44
// Where the conversation sits, under the heading.
const TOP = 128
const BOTTOM = H - 30
// Pictures cached at once; the ones no longer shown go first.
const MAX_PICS = 24

// The app's colours (styles.css).
const C = {
  ground: '#0b0e17',
  panel: '#121726',
  raised: '#1a2033',
  line: '#262d42',
  lineSoft: '#1f2638',
  text: '#ece7dc',
  muted: '#9aa3b5',
  dim: '#7d879b',
  nova: '#e0a458',
  sys: '#7ab8e0',
  claude: '#b9aee8',
  link: '#a9d3ee',
  danger: '#f2978a',
  ok: '#7fcf9a',
}

// The app's fonts, bundled with it (main.tsx).
const DISPLAY = '"Space Grotesk Variable", "Avenir Next", sans-serif'
const BODY = '"Inter Variable", -apple-system, sans-serif'
const MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace'
const F = {
  eyebrow: `500 17px ${MONO}`,
  title: `600 34px ${DISPLAY}`,
  body: `400 27px ${BODY}`,
  who: `400 19px ${MONO}`,
  query: `500 28px ${BODY}`,
  site: `400 17px ${MONO}`,
  result: `600 26px ${DISPLAY}`,
  snippet: `400 21px ${BODY}`,
  step: `500 24px ${MONO}`,
}
const LH = 38

function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    if (!para.trim()) continue
    let line = ''
    for (let word of para.split(/\s+/).filter(Boolean)) {
      // A word too long for a line (an address) is broken where it must be.
      while (g.measureText(word).width > width) {
        if (line) {
          lines.push(line)
          line = ''
        }
        let n = word.length - 1
        while (n > 1 && g.measureText(word.slice(0, n)).width > width) n--
        lines.push(word.slice(0, n))
        word = word.slice(n)
      }
      const next = line ? `${line} ${word}` : word
      if (g.measureText(next).width > width && line) {
        lines.push(line)
        line = word
      } else line = next
    }
    if (line) lines.push(line)
  }
  return lines
}

// fit shortens a line with an ellipsis until it fits.
function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text
  let t = text
  while (t && g.measureText(`${t}…`).width > width) t = t.slice(0, -1)
  return `${t.trimEnd()}…`
}

// cover draws a picture filling a rounded square, cropped as the chat crops it.
function cover(g: CanvasRenderingContext2D, pic: ImageBitmap, x: number, y: number, size: number, r: number) {
  const s = Math.max(size / pic.width, size / pic.height)
  const sw = size / s
  const sh = size / s
  g.save()
  g.beginPath()
  g.roundRect(x, y, size, size, r)
  g.clip()
  g.drawImage(pic, (pic.width - sw) / 2, (pic.height - sh) / 2, sw, sh, x, y, size, size)
  g.restore()
}

interface Item {
  mine: boolean
  text: string
  who: string
  images: number[]
  writing: boolean
  // The colour of the line over a reply; hers when not given.
  color?: string
}

export class Monitor {
  readonly texture: THREE.CanvasTexture
  private canvas = document.createElement('canvas')
  private g: CanvasRenderingContext2D
  private data: MonitorData = { name: 'Clarke', messages: [], writing: '', steps: [], running: false }
  private sig = ''
  private drawn = ''
  private since = 1
  // Pictures he sent, by id: null while one is on its way or could not be had.
  private pics = new Map<number, ImageBitmap | null>()
  private loaded = 0
  private fonts = 0
  private gone = false
  // Claude's newest line types out on her screen: how much of it shows.
  private typedLine = ''
  private typed = 0
  // Her screensaver, running while the monitor rests, and its newest frame.
  private saver: ScreensaverRunner | null = null
  private saverPage = ''
  private saverFrame: ImageBitmap | null = null
  private frames = 0
  // How far a model on the monitor has turned, in frames.
  private turnT = 0
  private turn = 0

  constructor() {
    this.canvas.width = W
    this.canvas.height = H
    this.g = this.canvas.getContext('2d')!
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.texture.anisotropy = 8
    this.draw()
    // A canvas uses a font only once it is loaded; drawn again when they are.
    void Promise.all(Object.values(F).map((f) => document.fonts?.load(f)))
      .then(() => this.fonts++)
      .catch(() => {
        // The fallback fonts do.
      })
  }

  set(data: MonitorData) {
    this.data = data
    const last = data.messages[data.messages.length - 1]
    const s = data.search
    this.sig = [
      data.name,
      data.eyebrow ?? '',
      data.title ?? '',
      data.messages.length,
      last?.text.length ?? 0,
      last?.images?.join(',') ?? '',
      data.writing.length,
      data.running ? 1 : 0,
      data.steps.map((s) => `${s.name}${s.running ? '+' : s.ok ? '.' : '!'}`).join(','),
      data.build ? `${data.build.id}:${data.build.n}:${data.build.pictureId}:${data.build.turntable ? 't' : ''}:${data.build.ended}:${data.build.line}` : '',
      s ? `${s.query}:${s.done ? 1 : 0}:${s.ok ? 1 : 0}:${s.results.length}` : '',
      data.page ? `${data.page.site}:${data.page.title}:${data.page.picture.width}x${data.page.picture.height}` : '',
      data.claude ? `${data.claude.id}:${data.claude.lines.length}:${data.claude.waiting}:${data.claude.shared.length}` : '',
    ].join('|')
    this.rest(data.saver ?? null)
    // Only the pictures of the last few messages can be on screen.
    for (const m of data.messages.slice(-6)) for (const id of m.images ?? []) this.picture(id)
  }

  // Called every frame; draws when something changed and the pause is over.
  update(dt: number) {
    this.since += dt
    if (this.saverFrame) {
      // Her animation is drawn as fast as it comes, not four times a second.
      if (this.want !== this.drawn) {
        this.since = 0
        this.draw()
      }
      return
    }
    const last = this.data.claude?.lines.at(-1)
    if (last?.who === 'claude') {
      const key = `${this.data.claude!.id}:${this.data.claude!.lines.length}`
      if (key !== this.typedLine) {
        this.typedLine = key
        this.typed = 0
      }
      if (this.typed < last.text.length) this.typed = Math.min(last.text.length, this.typed + dt * 40)
    }
    if (this.data.build?.turntable) {
      // A model turns at its own pace, not four times a second.
      this.turnT += dt
      this.turn = Math.floor(this.turnT * TURN_FPS) % TURN_FRAMES
      if (this.want !== this.drawn) {
        this.since = 0
        this.draw()
      }
      return
    }
    if (this.want === this.drawn || this.since < MIN_GAP) return
    this.since = 0
    this.draw()
  }

  // Starts her screensaver when the monitor rests with one to show, and
  // stops it as soon as it has anything else to show.
  private rest(page: string | null) {
    if (page !== this.saverPage) {
      this.saver?.stop()
      this.saver = page ? new ScreensaverRunner(page, W, H, (f) => this.frame(f)) : null
      this.saverPage = page ?? ''
    }
    if (page) this.saver?.start()
    else this.dropFrame()
  }

  private frame(f: ImageBitmap) {
    if (this.gone || !this.saver?.running) {
      f.close()
      return
    }
    this.saverFrame?.close()
    this.saverFrame = f
    this.frames++
  }

  private dropFrame() {
    this.saver?.stop()
    this.saverFrame?.close()
    this.saverFrame = null
  }

  dispose() {
    this.dropFrame()
    this.gone = true
    this.texture.dispose()
    for (const p of this.pics.values()) p?.close()
    this.pics.clear()
  }

  private get want() {
    return `${this.sig}|${this.loaded}|${this.fonts}|${Math.floor(this.typed / 4)}|${this.saverFrame ? this.frames : 0}|${this.data.build?.turntable ? this.turn : ''}`
  }

  // A picture he sent, fetched once and kept; null until it is here.
  private picture(id: number): ImageBitmap | null {
    if (!this.pics.has(id)) {
      this.pics.set(id, null)
      void this.fetchPicture(id)
    }
    return this.pics.get(id) ?? null
  }

  private async fetchPicture(id: number) {
    try {
      const res = await fetch(await assetUrl(`/api/images/${id}`))
      if (!res.ok) return
      // Kept small: it is shown no bigger than a thumbnail.
      const pic = await createImageBitmap(await res.blob(), { resizeWidth: 360, resizeQuality: 'high' })
      if (this.gone || !this.pics.has(id)) {
        pic.close()
        return
      }
      this.pics.set(id, pic)
      this.loaded++
      this.forget()
    } catch {
      // Shown as an empty frame.
    }
  }

  // Drops the oldest pictures no longer on screen once there are too many.
  private forget() {
    if (this.pics.size <= MAX_PICS) return
    const shown = new Set(this.data.messages.slice(-6).flatMap((m) => m.images ?? []))
    for (const [id, p] of this.pics) {
      if (this.pics.size <= MAX_PICS) break
      if (shown.has(id)) continue
      p?.close()
      this.pics.delete(id)
    }
  }

  private get tools() {
    return this.data.running && this.data.steps.length > 0 && !this.data.writing
  }

  private draw() {
    this.drawn = this.want
    const g = this.g
    g.textBaseline = 'middle'
    g.fillStyle = C.ground
    g.fillRect(0, 0, W, H)
    const b = this.data.build
    const s = this.data.search
    const p = this.data.page
    const c = this.data.claude
    if (this.saverFrame) g.drawImage(this.saverFrame, 0, 0, W, H)
    else if (b) this.drawBuild(b)
    else if (c) this.drawClaude(c)
    else if (p) this.drawPage(p)
    else if (s) this.drawSearch(s)
    else if (this.tools) this.drawTools()
    else this.drawChat()
    this.texture.needsUpdate = true
  }

  // The heading of the chat screen: small caps over a title.
  private head(eyebrow: string, title: string, eyebrowColor = C.dim) {
    const g = this.g
    g.font = F.eyebrow
    g.letterSpacing = '1.5px'
    g.fillStyle = eyebrowColor
    g.fillText(fit(g, eyebrow.toUpperCase(), W - PAD * 2), PAD, 46)
    g.letterSpacing = '0px'
    g.font = F.title
    g.fillStyle = C.text
    g.fillText(fit(g, title, W - PAD * 2), PAD, 84)
  }

  private drawChat() {
    const g = this.g
    const { messages, writing, name, running, steps } = this.data
    this.head(this.data.eyebrow ?? '', this.data.title || name)

    const items: Item[] = messages.slice(-6).map((m) => ({ mine: m.mine, text: m.text, who: m.at ? `${name} · ${m.at}` : name, images: m.images ?? [], writing: false }))
    if (writing) items.push({ mine: false, text: writing, who: `${name} is writing`, images: [], writing: true })

    if (items.length === 0) {
      g.font = F.body
      g.fillStyle = C.muted
      g.fillText('A fresh session.', PAD, TOP + 40)
      return
    }

    // Newest at the bottom; older ones go up out of sight, as the chat scrolls.
    let y = BOTTOM
    if (running && !writing) {
      const current = steps.find((s) => s.running)
      g.font = F.who
      g.fillStyle = C.sys
      g.fillText(current ? `${name} is on: ${current.name}` : `${name} is thinking`, PAD, y - 12)
      y -= 48
    }
    g.save()
    g.beginPath()
    g.rect(0, TOP, W, H - TOP)
    g.clip()
    for (let i = items.length - 1; i >= 0 && y > TOP; i--) {
      const it = items[i]
      const newest = i === items.length - 1
      const place = (draw: boolean) => (it.mine ? this.bubble(it, y, draw) : this.reply(it, y, newest, draw))
      // One that would show only a sliver is left out of sight.
      if (!newest && place(false) < TOP && y - TOP < 120) break
      y = place(true) - (it.mine ? 30 : 26)
    }
    g.restore()
    // The oldest line fades out under the heading.
    const fade = g.createLinearGradient(0, TOP, 0, TOP + 36)
    fade.addColorStop(0, C.ground)
    fade.addColorStop(1, 'rgba(11,14,23,0)')
    g.fillStyle = fade
    g.fillRect(0, TOP, W, 36)
  }

  // His message: a dark bubble on the right, with any pictures above the text.
  // Drawn upwards from bottom; gives back its top.
  private bubble(it: Item, bottom: number, draw: boolean): number {
    const g = this.g
    const maxW = (W - PAD * 2) * 0.7
    const padX = 22
    const size = it.images.length > 1 ? 128 : 168
    const gap = 8
    g.font = F.body
    let lines = wrap(g, it.text, maxW - padX * 2)
    if (lines.length > 4) lines = [...lines.slice(0, 3), fit(g, `${lines[3]} …`, maxW - padX * 2)]
    const pics = it.images.slice(0, 4)
    const picsW = pics.length ? pics.length * size + (pics.length - 1) * gap : 0
    const textW = lines.length ? Math.max(...lines.map((l) => g.measureText(l).width)) : 0
    const w = Math.min(maxW, Math.max(textW, picsW) + padX * 2)
    const h = 16 + (pics.length ? size + (lines.length ? 12 : 0) : 0) + lines.length * LH + 14
    const top = bottom - h
    if (!draw) return top
    const x = W - PAD - w
    g.fillStyle = C.raised
    g.beginPath()
    g.roundRect(x, top, w, h, [18, 18, 5, 18])
    g.fill()
    let py = top + 16
    if (pics.length) {
      let px = x + w - padX - picsW
      for (const id of pics) {
        const pic = this.pics.get(id)
        if (pic) cover(g, pic, px, py, size, 12)
        else {
          g.fillStyle = C.line
          g.beginPath()
          g.roundRect(px, py, size, size, 12)
          g.fill()
        }
        px += size + gap
      }
      py += size + (lines.length ? 12 : 0)
    }
    g.fillStyle = C.text
    lines.forEach((l, k) => g.fillText(l, x + padX, py + LH * k + LH / 2))
    return top
  }

  // Her reply: no bubble, under an amber line with her name and the time.
  private reply(it: Item, bottom: number, newest: boolean, draw: boolean): number {
    const g = this.g
    const maxW = (W - PAD * 2) * 0.82
    g.font = F.body
    const keep = newest ? 7 : 4
    let lines = wrap(g, it.writing ? `${it.text}▍` : it.text, maxW)
    // The newest shows its end, as it is written; older ones their start.
    if (lines.length > keep) lines = newest ? ['…', ...lines.slice(-(keep - 1))] : [...lines.slice(0, keep - 1), fit(g, `${lines[keep - 1]} …`, maxW)]
    const top = bottom - (30 + 8 + lines.length * LH)
    if (!draw) return top
    g.font = F.who
    g.fillStyle = it.color ?? C.nova
    g.fillText(it.who, PAD, top + 15)
    g.font = F.body
    g.fillStyle = C.text
    lines.forEach((l, k) => g.fillText(l, PAD, top + 38 + LH * k + LH / 2))
    return top
  }

  // Her talk with Claude: her lines on the right like his in the chat,
  // Claude's on the left under a lavender name, the newest typing out, and
  // what was shared with Claude under the heading.
  private drawClaude(c: MonitorClaude) {
    const g = this.g
    const { name } = this.data
    this.head(`with claude · ${Math.min(c.lines.length, c.max)} of ${c.max}`, c.title || 'What I built', C.claude)
    g.font = F.site
    g.fillStyle = C.dim
    g.fillText(fit(g, `Shared: ${c.shared.map((f) => f.replace(/^files\//, '')).join(' · ') || 'getting it ready…'}`, W - PAD * 2), PAD, 112)

    const items: Item[] = c.lines.slice(-4).map((l, i, all) => {
      const newest = i === all.length - 1
      const text = newest && l.who === 'claude' ? l.text.slice(0, Math.ceil(this.typed)) : l.text
      const typing = newest && l.who === 'claude' && this.typed < l.text.length
      return { mine: l.who === 'her', text, who: l.who === 'her' ? name : 'Claude', images: [], writing: typing, color: C.claude }
    })
    let y = BOTTOM
    const footer = c.waiting === 'claude' ? ['Claude is writing…', C.claude] : c.waiting === 'her' ? [`${name} is writing`, C.nova] : null
    if (footer) {
      g.font = F.who
      g.fillStyle = footer[1]
      g.fillText(footer[0], PAD, y - 12)
      y -= 48
    }
    const top = TOP + 8
    g.save()
    g.beginPath()
    g.rect(0, top, W, H - top)
    g.clip()
    for (let i = items.length - 1; i >= 0 && y > top; i--) {
      const it = items[i]
      y = (it.mine ? this.bubble(it, y, true) : this.reply(it, y, i === items.length - 1, true)) - (it.mine ? 30 : 26)
    }
    g.restore()
    const fade = g.createLinearGradient(0, top, 0, top + 36)
    fade.addColorStop(0, C.ground)
    fade.addColorStop(1, 'rgba(11,14,23,0)')
    g.fillStyle = fade
    g.fillRect(0, top, W, 36)
  }

  // A page she read: its site over its title, then the page as her browser
  // pictured it, from the top, filling the width.
  private drawPage(p: MonitorPage) {
    const g = this.g
    const { name, writing, running } = this.data
    this.head(`reading · ${p.site}`, p.title || p.site, C.sys)
    const footer = writing ? `${name} is writing` : running ? `${name} is reading` : ''
    const top = TOP - 12
    const bottom = footer ? H - 64 : H - 20
    const w = W - PAD * 2
    const s = w / p.picture.width
    const h = Math.min(bottom - top, p.picture.height * s)
    g.save()
    g.beginPath()
    g.roundRect(PAD, top, w, h, 10)
    g.clip()
    g.drawImage(p.picture, 0, 0, p.picture.width, h / s, PAD, top, w, h)
    g.restore()
    g.strokeStyle = C.line
    g.lineWidth = 2
    g.beginPath()
    g.roundRect(PAD, top, w, h, 10)
    g.stroke()
    if (footer) {
      g.font = F.who
      g.fillStyle = writing ? C.nova : C.sys
      g.fillText(footer, PAD, H - 34)
    }
  }

  // A web search, as a search page in the same look: the query in its field,
  // then each result's site, title and what it says.
  private drawSearch(s: MonitorSearch) {
    const g = this.g
    const { name, writing, running, steps } = this.data
    const status = !s.done ? 'searching' : !s.ok ? 'did not work' : s.results.length === 1 ? '1 result' : `${s.results.length} results`
    g.font = F.eyebrow
    g.letterSpacing = '1.5px'
    g.fillStyle = C.dim
    g.fillText(`WEB SEARCH · ${status.toUpperCase()}`, PAD, 40)
    g.letterSpacing = '0px'

    // The search field.
    const fy = 64
    const fh = 60
    g.fillStyle = C.panel
    g.strokeStyle = s.done ? C.line : C.sys
    g.lineWidth = 2
    g.beginPath()
    g.roundRect(PAD, fy, W - PAD * 2, fh, 14)
    g.fill()
    g.stroke()
    g.strokeStyle = C.muted
    g.lineWidth = 3
    g.beginPath()
    g.arc(PAD + 32, fy + fh / 2 - 3, 10, 0, Math.PI * 2)
    g.moveTo(PAD + 39, fy + fh / 2 + 4)
    g.lineTo(PAD + 47, fy + fh / 2 + 12)
    g.stroke()
    g.font = F.query
    g.fillStyle = C.text
    g.fillText(fit(g, s.query, W - PAD * 2 - 90), PAD + 66, fy + fh / 2 + 1)

    // The line under it: her writing from it, or what she is on.
    const footer = writing ? `${name} is writing` : running ? `${name} is ${steps.find((x) => x.running)?.name === 'web.search' || !s.done ? 'searching' : 'reading the results'}` : ''
    const end = footer ? H - (writing ? 142 : 64) : H - 20

    let y = fy + fh + 30
    if (!s.done) {
      // Grey lines where the results will come.
      g.fillStyle = C.raised
      for (let i = 0; i < 3 && y + 100 < end; i++) {
        g.beginPath()
        g.roundRect(PAD, y, 180, 14, 7)
        g.roundRect(PAD, y + 28, 520, 22, 8)
        g.roundRect(PAD, y + 64, W - PAD * 2 - 80, 14, 7)
        g.fill()
        y += 124
      }
    } else if (s.results.length === 0) {
      g.font = F.body
      g.fillStyle = C.muted
      g.fillText(s.ok ? 'The search found nothing.' : 'The search did not work.', PAD, y + 20)
    } else {
      for (const [i, r] of s.results.entries()) {
        g.font = F.snippet
        const said = wrap(g, r.snippet, W - PAD * 2).slice(0, 2)
        const h = 26 + 38 + said.length * 29
        if (y + h > end) {
          g.font = F.site
          g.fillStyle = C.dim
          if (y + 24 < end) g.fillText(`+ ${s.results.length - i} more`, PAD, y + 8)
          break
        }
        g.font = F.site
        g.fillStyle = C.sys
        g.fillText(fit(g, r.site, W - PAD * 2), PAD, y + 10)
        g.font = F.result
        g.fillStyle = C.link
        g.fillText(fit(g, r.title, W - PAD * 2), PAD, y + 26 + 17)
        g.font = F.snippet
        g.fillStyle = C.muted
        said.forEach((l, k) => g.fillText(k === 1 && wrap(g, r.snippet, W - PAD * 2).length > 2 ? fit(g, `${l}…`, W - PAD * 2) : l, PAD, y + 64 + 29 * k + 14))
        y += h + 22
      }
    }

    if (footer) {
      g.fillStyle = C.panel
      g.fillRect(0, end, W, H - end)
      g.fillStyle = C.lineSoft
      g.fillRect(0, end, W, 2)
      g.font = F.who
      g.fillStyle = writing ? C.nova : C.sys
      g.fillText(footer, PAD, end + 30)
      if (writing) {
        g.font = F.body
        g.fillStyle = C.text
        // Its last two lines, as they are written.
        wrap(g, `${writing}▍`, W - PAD * 2)
          .slice(-2)
          .forEach((l, k) => g.fillText(l, PAD, end + 70 + LH * k))
      }
    }
  }

  private drawBuild(b: MonitorBuild) {
    const g = this.g
    this.head(b.ended ? `building · ${b.ended}` : `building · step ${b.n} of ${b.max}`, this.data.name, C.nova)
    const top = TOP - 8
    const bottom = H - 96
    if (b.turntable) {
      // One frame of the turn, fitting the space as a picture does.
      const fw = b.turntable.width / TURN_COLS
      const fh = b.turntable.height / Math.ceil(TURN_FRAMES / TURN_COLS)
      const s = Math.min((W - PAD * 2) / fw, (bottom - top) / fh)
      const sx = (this.turn % TURN_COLS) * fw
      const sy = Math.floor(this.turn / TURN_COLS) * fh
      g.drawImage(b.turntable, sx, sy, fw, fh, (W - fw * s) / 2, top + (bottom - top - fh * s) / 2, fw * s, fh * s)
    } else if (b.picture) {
      // The picture fits the space above the line, keeping its shape.
      const s = Math.min((W - PAD * 2) / b.picture.width, (bottom - top) / b.picture.height)
      const w = b.picture.width * s
      const h = b.picture.height * s
      g.drawImage(b.picture, (W - w) / 2, top + (bottom - top - h) / 2, w, h)
    } else {
      g.fillStyle = C.muted
      g.font = F.body
      const t = 'No picture of it yet.'
      g.fillText(t, (W - g.measureText(t).width) / 2, (top + bottom) / 2)
    }
    g.fillStyle = C.panel
    g.fillRect(0, H - 80, W, 80)
    // How far along, as a thin bar.
    g.fillStyle = C.nova
    g.fillRect(0, H - 80, (W * Math.min(b.n, b.max)) / Math.max(1, b.max), 4)
    g.fillStyle = C.text
    g.font = F.step
    g.fillText(fit(g, b.line, W - PAD * 2), PAD, H - 38)
  }

  // Her steps while a reply is made, as the side panel lists them.
  private drawTools() {
    const g = this.g
    const { name } = this.data
    this.head('this reply · working', this.data.title || name)
    const steps = this.data.steps.slice(-9)
    g.font = F.step
    steps.forEach((s, i) => {
      const y = TOP + 26 + i * 48
      g.fillStyle = s.running ? C.nova : s.ok ? C.ok : C.danger
      g.beginPath()
      g.arc(PAD + 8, y, 7, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = s.running ? C.text : C.muted
      const right = s.running ? 'running' : s.ok ? `${(s.ms / 1000).toFixed(1)} s` : 'failed'
      g.fillText(fit(g, s.name, W - PAD * 2 - 200), PAD + 32, y)
      g.fillStyle = C.dim
      g.fillText(right, W - PAD - g.measureText(right).width, y)
    })
  }
}
