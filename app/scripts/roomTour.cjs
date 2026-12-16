// Usage (lab running on :5179): node_modules/.bin/electron scripts/roomTour.cjs <out-prefix> [stop,stop,...] [secs]
// A stop is a spot id, or 'reply' / 'done' to start / stop her writing. AUTO=1 uses the smart camera.
// Tour of her home in the lab: sends her to each spot, records her path on
// the plan, flags any step that crosses a wall away from a doorway, and
// takes a still on each arrival.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const out = process.argv[2]
const stops = (process.argv[3] || 'computer,bed,wardrobe,mirror,door,pictures,tv,bookshelf,radio,coffee,fridge,printer,workbench,builds,tree,flowers,sea,coffee,computer').split(',')
const secs = Number(process.argv[4] || 40)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { backgroundThrottling: false } })
  await win.loadURL('http://localhost:5179/room-lab.html')
  const run = (js) => win.webContents.executeJavaScript(js)
  await run(`(async () => {
    while (!window.__lab.stage.body) await new Promise(r => setTimeout(r, 100))
    const H = await import('/src/room/house.ts')
    window.__H = H
    window.__lab.setHour(12); ${process.env.AUTO ? 'window.__lab.stage.setAutoCamera(true)' : ''}
    window.__trail = []
    const S = window.__lab.stage
    const orig = S.tick.bind(S)
    S.tick = (now) => { orig(now); const f = S.vrm ? S.vrm.scene : S.stand; const cur = S.built.current; const p = H.toPlan(cur, f.position.x, f.position.z); window.__trail.push({ x: p.x, z: p.z, room: cur }) }
  })()`)
  const report = []
  for (const [i, s] of stops.entries()) {
    const cmd = s === 'reply' ? 'window.__lab.setReplying(true)' : s === 'done' ? 'window.__lab.setReplying(false)' : `window.__lab.at(${JSON.stringify(s)})`
    await run(`(async () => { window.__trail = []; ${cmd}; await window.__lab.advance(${secs}) })()`)
    const clip = await run('window.__lab.stage.body ? window.__lab.stage.body.clip + " " + window.__lab.stage.body.posture : ""')
    console.log('clip', s, clip)
    const res = await run(`(() => {
      const H = window.__H, t = window.__trail, bad = []
      const doors = []
      for (const name of H.BUILT) {
        const r = H.ROOMS[name], p = H.PLAN[name]
        if (r.open) continue
        for (const o of [...r.doors, ...(r.frontDoor ? [r.frontDoor] : [])]) {
          const c = o.side === 'back' ? [o.at, 0] : o.side === 'front' ? [o.at, r.d] : o.side === 'left' ? [0, o.at] : [r.w, o.at]
          const q = H.toPlan(name, c[0], c[1])
          const k = (o.side === 'back' || o.side === 'front') ? p.w / r.w : p.d / r.d
          doors.push({ x: q.x, z: q.z, half: o.width * k / 2, axis: (o.side === 'back' || o.side === 'front') ? 'z' : 'x' })
        }
      }
      const edges = []
      for (const name of H.BUILT) {
        if (H.ROOMS[name].open) continue
        const p = H.PLAN[name]
        edges.push({ axis: 'z', at: p.z, a: p.x, b: p.x + p.w, name }, { axis: 'z', at: p.z + p.d, a: p.x, b: p.x + p.w, name },
          { axis: 'x', at: p.x, a: p.z, b: p.z + p.d, name }, { axis: 'x', at: p.x + p.w, a: p.z, b: p.z + p.d, name })
      }
      for (let i = 1; i < t.length; i++) {
        const A = t[i - 1], B = t[i]
        if (Math.hypot(B.x - A.x, B.z - A.z) > 1.5) continue
        for (const e of edges) {
          const a = e.axis === 'z' ? A.z : A.x, b = e.axis === 'z' ? B.z : B.x
          if ((a - e.at) * (b - e.at) >= 0) continue
          const f = (e.at - a) / (b - a)
          const along = e.axis === 'z' ? A.x + (B.x - A.x) * f : A.z + (B.z - A.z) * f
          if (along < e.a || along > e.b) continue
          const ok = doors.some((d) => d.axis === e.axis && Math.abs((e.axis === 'z' ? d.z : d.x) - e.at) < 0.05 && Math.abs((e.axis === 'z' ? d.x : d.z) - along) < d.half - 0.1)
          if (!ok) bad.push({ wall: e.name + ' ' + e.axis + '=' + e.at.toFixed(2), at: along.toFixed(2), room: B.room })
        }
      }
      const end = t[t.length - 1]
      return { end, bad: bad.slice(0, 6), nbad: bad.length, rooms: [...new Set(t.map((p) => p.room))], trail: bad.length ? t.filter((_, i) => i % 6 === 0).map((p) => [+p.x.toFixed(2), +p.z.toFixed(2), p.room]) : undefined }
    })()`)
    report.push({ stop: s, ...res })
    console.log(JSON.stringify({ stop: s, nbad: res.nbad, end: res.end }))
    const img = await win.webContents.capturePage()
    fs.writeFileSync(`${out}-${String(i).padStart(2, '0')}-${s}.png`, img.toPNG())
  }
  fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 1))
  app.exit(0)
})
