import * as THREE from 'three'

// What her desk monitor shows (ROOM-17): the current chat with her reply as it
// is written, her tool steps while a run has any, or a build she is making in
// a universe: its newest picture and what she is doing. Drawn on a canvas that is
// redrawn at most four times a second, and only when what it shows changed.

export interface MonitorMessage {
  mine: boolean
  text: string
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
  pictureId: number
  // Over: shown a little longer, then the chat comes back.
  ended: string
}

export interface MonitorData {
  name: string
  messages: MonitorMessage[]
  // Her reply as she writes it.
  writing: string
  steps: MonitorStep[]
  // A reply is being made.
  running: boolean
  build?: MonitorBuild | null
}

const W = 1024
const H = 600
const MIN_GAP = 0.25

function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (g.measureText(next).width > width && line) {
        lines.push(line)
        line = word
      } else line = next
    }
    lines.push(line)
  }
  return lines
}

export class Monitor {
  readonly texture: THREE.CanvasTexture
  private canvas = document.createElement('canvas')
  private g: CanvasRenderingContext2D
  private data: MonitorData = { name: 'Clarke', messages: [], writing: '', steps: [], running: false }
  private sig = ''
  private drawn = ''
  private since = 1

  constructor() {
    this.canvas.width = W
    this.canvas.height = H
    this.g = this.canvas.getContext('2d')!
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.texture.anisotropy = 8
    this.draw()
  }

  set(data: MonitorData) {
    this.data = data
    const last = data.messages[data.messages.length - 1]
    this.sig = [
      data.name,
      data.messages.length,
      last?.text.length ?? 0,
      data.writing.length,
      data.running ? 1 : 0,
      data.steps.map((s) => `${s.name}${s.running ? '+' : s.ok ? '.' : '!'}`).join(','),
      data.build ? `${data.build.id}:${data.build.n}:${data.build.pictureId}:${data.build.ended}:${data.build.line}` : '',
    ].join('|')
  }

  // Called every frame; draws when something changed and the pause is over.
  update(dt: number) {
    this.since += dt
    if (this.sig === this.drawn || this.since < MIN_GAP) return
    this.since = 0
    this.draw()
  }

  dispose() {
    this.texture.dispose()
  }

  private get tools() {
    return this.data.running && this.data.steps.length > 0
  }

  private draw() {
    this.drawn = this.sig
    const g = this.g
    g.fillStyle = '#0f1424'
    g.fillRect(0, 0, W, H)
    g.fillStyle = '#1a2033'
    g.fillRect(0, 0, W, 54)
    g.fillStyle = '#e0a458'
    g.font = '500 26px monospace'
    g.textBaseline = 'alphabetic'
    const b = this.data.build
    const title = b ? `${this.data.name} · building${b.ended ? ` · ${b.ended}` : ` · step ${b.n} of ${b.max}`}` : this.tools ? `${this.data.name} · tools at work` : `${this.data.name} · chat`
    g.fillText(title, 24, 36)
    if (b) this.drawBuild(b)
    else if (this.tools) this.drawTools()
    else this.drawChat()
    this.texture.needsUpdate = true
  }

  private drawChat() {
    const g = this.g
    const { messages, writing, name } = this.data
    const items = messages.slice(-8).map((m) => ({ mine: m.mine, text: m.text }))
    if (writing) items.push({ mine: false, text: writing })
    g.font = '400 28px sans-serif'
    const lh = 36
    const maxW = W - 120
    let y = H - 24
    for (let i = items.length - 1; i >= 0 && y > 90; i--) {
      const it = items[i]
      const tail = it.text.length > 600 ? `…${it.text.slice(-600)}` : it.text
      let lines = wrap(g, i === items.length - 1 && writing ? `${tail}▍` : tail, maxW - 40)
      if (lines.length > 6) lines = ['…', ...lines.slice(-5)]
      const h = lines.length * lh + 24
      const top = y - h
      const w = Math.min(maxW, Math.max(...lines.map((l) => g.measureText(l).width)) + 40)
      const x = it.mine ? W - 24 - w : 24
      g.fillStyle = it.mine ? '#2c4a7c' : '#222a40'
      g.beginPath()
      g.roundRect(x, top, w, h, 16)
      g.fill()
      g.fillStyle = it.mine ? '#dbe8ff' : '#ece7dc'
      lines.forEach((l, k) => g.fillText(l, x + 20, top + 12 + lh * (k + 1) - 9))
      y = top - 14
    }
    if (items.length === 0) {
      g.fillStyle = 'rgba(236,231,220,0.5)'
      g.fillText(`Nothing said yet with ${name}.`, 24, 110)
    }
  }

  private drawBuild(b: MonitorBuild) {
    const g = this.g
    const top = 70
    const bottom = H - 96
    if (b.picture) {
      // The picture fits the space above the line, keeping its shape.
      const s = Math.min((W - 48) / b.picture.width, (bottom - top) / b.picture.height)
      const w = b.picture.width * s
      const h = b.picture.height * s
      g.drawImage(b.picture, (W - w) / 2, top + (bottom - top - h) / 2, w, h)
    } else {
      g.fillStyle = 'rgba(236,231,220,0.45)'
      g.font = '400 28px sans-serif'
      const t = 'No picture of it yet.'
      g.fillText(t, (W - g.measureText(t).width) / 2, (top + bottom) / 2)
    }
    g.fillStyle = '#1a2033'
    g.fillRect(0, H - 80, W, 80)
    // How far along, as a thin bar.
    g.fillStyle = '#e0a458'
    g.fillRect(0, H - 80, (W * Math.min(b.n, b.max)) / Math.max(1, b.max), 4)
    g.fillStyle = '#ece7dc'
    g.font = '400 26px monospace'
    let line = b.line
    while (line && g.measureText(line).width > W - 48) line = line.slice(0, -2)
    if (line !== b.line) line += '…'
    g.fillText(line, 24, H - 32)
  }

  private drawTools() {
    const g = this.g
    const steps = this.data.steps.slice(-11)
    g.font = '500 28px monospace'
    steps.forEach((s, i) => {
      const y = 100 + i * 44
      g.fillStyle = s.running ? '#e0a458' : s.ok ? '#7fcf9a' : '#e07a7a'
      g.beginPath()
      g.arc(40, y - 9, 8, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = s.running ? '#ece7dc' : 'rgba(236,231,220,0.75)'
      const label = s.name.length > 52 ? `${s.name.slice(0, 51)}…` : s.name
      g.fillText(label, 66, y)
      g.fillStyle = 'rgba(236,231,220,0.45)'
      const right = s.running ? 'running' : `${(s.ms / 1000).toFixed(1)} s`
      g.fillText(right, W - 24 - g.measureText(right).width, y)
    })
  }
}
