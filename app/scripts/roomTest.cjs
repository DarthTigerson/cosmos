// Runs the room's motion self test (src/room/labTest.ts) headless in Electron
// against the Vite dev server, and prints the report. Usage:
//   npx vite --port 5179 &   then   npx electron scripts/roomTest.cjs [seed] [scale]
// Exits 1 if the test fails. ROOM_TEST_URL overrides the address.
const { app, BrowserWindow } = require('electron')

const seed = Number(process.argv[2] ?? 1)
const scale = Number(process.argv[3] ?? 1)
const until = Number(process.argv[4] ?? 0)
const url = process.env.ROOM_TEST_URL ?? 'http://localhost:5179/room-lab.html'

app.commandLine.appendSwitch('ignore-gpu-blocklist')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { backgroundThrottling: false } })
  win.webContents.on('console-message', (_e, _l, msg) => {
    if (msg.startsWith('[selftest]') || msg.includes('Her room')) console.log(msg)
  })
  await win.loadURL(url)
  try {
    // The dev server may reload the page once after a source change: try again.
    let report
    for (let tries = 0; ; tries++) {
      try {
        report = await win.webContents.executeJavaScript(`window.__lab.selfTest({ seed: ${seed}, scale: ${scale}, until: ${until} })`)
        break
      } catch (e) {
        if (tries >= 3 || !String(e).includes('WebFrame')) throw e
        await new Promise((r) => setTimeout(r, 1500))
        await win.loadURL(url)
      }
    }
    console.log(JSON.stringify(report, null, 2))
    console.log(report.pass ? `PASS seed ${seed}` : `FAIL seed ${seed}: ${Object.entries(report.issues).map(([k, v]) => `${k} x${v.count}`).join(', ')}`)
    app.exit(report.pass ? 0 : 1)
  } catch (e) {
    console.error('self test crashed:', e)
    app.exit(2)
  }
})
