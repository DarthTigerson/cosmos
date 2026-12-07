import * as THREE from 'three'

// What her desk monitor shows (ROOM-17): the current chat with her reply as it
// is written, or her tool steps while a run has any. Drawn on a canvas that is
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

export interface MonitorData {
  name: string
  messages: MonitorMessage[]
  // Her reply as she writes it.
  writing: string
  steps: MonitorStep[]
  // A reply is being made.
  running: boolean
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
    g.fillText(this.tools ? `${this.data.name} · tools at work` : `${this.data.name} · chat`, 24, 36)
    if (this.tools) this.drawTools()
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
