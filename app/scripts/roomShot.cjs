// Takes stills of the room in the lab, headless: node electron scripts/roomShot.cjs out.png "<js to run first>" [secs]
// The js runs in the lab page (window.__lab), then the room is played forward
// by `secs` simulated seconds and drawn.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const [out, js = '', secs = '20'] = process.argv.slice(2)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { backgroundThrottling: false } })
  await win.loadURL(process.env.ROOM_TEST_URL ?? 'http://localhost:5179/room-lab.html')
  await win.webContents.executeJavaScript(`(async () => { while (!window.__lab.stage.body) await new Promise(r => setTimeout(r, 100)); ${js}; await window.__lab.advance(${Number(secs)}) })()`)
  const img = await win.webContents.capturePage()
  fs.writeFileSync(out, img.toPNG())
  app.exit(0)
})
