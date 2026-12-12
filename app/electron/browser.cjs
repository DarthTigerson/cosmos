// Her own browser (web.read): a sealed, headless Chromium that the core
// starts as a child process (electron browser.cjs) and talks to over
// stdin and stdout, one JSON line each way. It is the app's own Electron,
// so nothing is downloaded, and it runs whether the window is open or not.
//
// It only reads. Its profile is thrown away when it quits and has nothing
// of his: no cookies, no logins. It reaches only the public internet, never
// this Mac or the home network. Downloads, popups, permissions, plugins and
// sound are refused. A page is loaded, left to settle, pictured, and handed
// back as its finished HTML (the core reads the words and links out of it as
// it does for a plain page), its pictures, and a picture of the page.
//
//   {"id":1,"op":"read","url":"https://…"}   -> {"id":1,"ok":true,"url","title","html","pictures":[…],"shot":"data:image/jpeg…","xml":false}
//   {"id":2,"op":"picture","url":"https://…"} -> {"id":2,"ok":true,"picture":"data:image/jpeg…","width","height"}
//
// It quits when the core closes its stdin or after a while with nothing to do.

const { app, BrowserWindow, session } = require('electron')
const dns = require('node:dns').promises
const net = require('node:net')
const readline = require('node:readline')

const WIDTH = 1280
const HEIGHT = 800
const LOAD_MS = 20000
const SETTLE_MS = 1500
const IDLE_MS = 5 * 60 * 1000
const MAX_HTML = 3 * 1024 * 1024
const MAX_PICTURE = 10 * 1024 * 1024
const PICTURE_SIDE = 1600
// A plain Chrome's name: some sites turn away anything that says Electron.
const AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36'

app.dock?.hide()
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('disable-features', 'MediaRouter,Translate,AutofillServerCommunication')

// ---------- only the public internet ----------

function privateIP(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
  }
  const v = ip.toLowerCase()
  if (v.startsWith('::ffff:')) return privateIP(v.slice(7))
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff')
}

const verdicts = new Map()
async function publicHost(host) {
  host = host.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost') || host.endsWith('.internal')) return false
  if (net.isIP(host)) return !privateIP(host)
  if (verdicts.has(host)) return verdicts.get(host)
  let ok = false
  try {
    const addrs = await dns.lookup(host, { all: true })
    ok = addrs.length > 0 && addrs.every((a) => !privateIP(a.address))
  } catch {
    ok = false
  }
  verdicts.set(host, ok)
  return ok
}

function seal(ses) {
  ses.setUserAgent(AGENT)
  ses.webRequest.onBeforeRequest(async (details, done) => {
    let url
    try {
      url = new URL(details.url)
    } catch {
      return done({ cancel: true })
    }
    if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:' || url.protocol === 'devtools:') return done({})
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return done({ cancel: true })
    done({ cancel: !(await publicHost(url.hostname)) })
  })
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (e) => e.preventDefault())
}

// ---------- reading a page ----------

let ses

function newWindow() {
  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, session: ses, backgroundThrottling: false, spellcheck: false, plugins: false },
  })
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.setAudioMuted(true)
  return win
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// What is gathered once the page has settled: its HTML as it now is, and
// its pictures, the one it names for link previews first, then the big
// ones on the page, largest first.
const GATHER = `(() => {
  const abs = (u) => { try { return new URL(u, location.href).href } catch { return '' } }
  const pics = []
  const seen = new Set()
  const add = (src, alt, w, h) => {
    const u = abs(src)
    if (!/^https?:/.test(u) || seen.has(u)) return
    seen.add(u)
    pics.push({ url: u, alt: (alt || '').trim().slice(0, 160), width: w || 0, height: h || 0 })
  }
  for (const sel of ['meta[property="og:image"]', 'meta[name="og:image"]', 'meta[name="twitter:image"]', 'meta[property="twitter:image"]']) {
    const m = document.querySelector(sel)
    if (m && m.content) add(m.content, document.querySelector('meta[property="og:image:alt"]')?.content || document.title, 0, 0)
  }
  Array.from(document.images)
    .filter((i) => i.naturalWidth >= 300 && i.naturalHeight >= 200 && i.getBoundingClientRect().width >= 120)
    .sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight)
    .slice(0, 8)
    .forEach((i) => add(i.currentSrc || i.src, i.alt, i.naturalWidth, i.naturalHeight))
  return { title: document.title || '', html: document.documentElement ? document.documentElement.outerHTML : '', pictures: pics.slice(0, 8), xml: /xml/.test(document.contentType) && !/html/.test(document.contentType) }
})()`

async function read(address) {
  const u = new URL(address)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('that is not a web address')
  if (!(await publicHost(u.hostname))) throw new Error('that address is not on the public internet')
  const win = newWindow()
  try {
    const wc = win.webContents
    let failed = ''
    wc.on('did-fail-load', (_e, code, desc, _url, main) => {
      if (main && code !== -3) failed = desc || `error ${code}`
    })
    await Promise.race([wc.loadURL(u.href).catch((e) => { failed = failed || String(e.message || e) }), wait(LOAD_MS)])
    if (failed) throw new Error(`the page could not be opened: ${failed}`)
    await wait(SETTLE_MS)
    const shot = await wc.capturePage()
    const got = await wc.executeJavaScript(GATHER, true)
    const image = shot.isEmpty() ? null : shot.resize({ width: Math.min(WIDTH, shot.getSize().width), quality: 'good' })
    return {
      url: wc.getURL(),
      title: got.title,
      html: got.html.length > MAX_HTML ? got.html.slice(0, MAX_HTML) : got.html,
      pictures: got.pictures,
      xml: got.xml,
      shot: image ? 'data:image/jpeg;base64,' + image.toJPEG(78).toString('base64') : '',
    }
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

// A picture from a page, made into a JPEG whatever it was (WebP, AVIF, GIF,
// PNG): fetched through the same sealed session, then decoded by the
// browser itself in a blank window, so any picture a browser can show works.
async function picture(address) {
  const u = new URL(address)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('that is not a web address')
  if (!(await publicHost(u.hostname))) throw new Error('that address is not on the public internet')
  const res = await ses.fetch(u.href, { headers: { Accept: 'image/avif,image/webp,image/*,*/*;q=0.8', 'User-Agent': AGENT } })
  if (!res.ok) throw new Error(`the picture answered ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_PICTURE) throw new Error('the picture is too big')
  const win = newWindow()
  try {
    await win.loadURL('about:blank')
    const b64 = buf.toString('base64')
    return await win.webContents.executeJavaScript(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0))
      const bmp = await createImageBitmap(new Blob([bytes]))
      const k = Math.min(1, ${PICTURE_SIDE} / Math.max(bmp.width, bmp.height))
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(bmp.width * k))
      c.height = Math.max(1, Math.round(bmp.height * k))
      const g = c.getContext('2d')
      g.fillStyle = '#fff'
      g.fillRect(0, 0, c.width, c.height)
      g.drawImage(bmp, 0, 0, c.width, c.height)
      return { picture: c.toDataURL('image/jpeg', 0.88), width: bmp.width, height: bmp.height }
    })()`, true)
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

// ---------- the line protocol ----------

let idle
function rest() {
  clearTimeout(idle)
  idle = setTimeout(() => app.quit(), IDLE_MS)
}

function answer(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

app.on('window-all-closed', () => {}) // closing the last page is not the end
app.whenReady().then(() => {
  ses = session.fromPartition('cosmos-browser') // no "persist:": in memory only, gone when it quits
  seal(ses)
  rest()
  const lines = readline.createInterface({ input: process.stdin })
  lines.on('close', () => app.quit())
  lines.on('line', async (line) => {
    let req
    try {
      req = JSON.parse(line)
    } catch {
      return
    }
    rest()
    try {
      if (req.op === 'read') answer({ id: req.id, ok: true, ...(await read(String(req.url))) })
      else if (req.op === 'picture') answer({ id: req.id, ok: true, ...(await picture(String(req.url))) })
      else answer({ id: req.id, ok: false, error: `unknown op ${req.op}` })
    } catch (e) {
      answer({ id: req.id, ok: false, error: String((e && e.message) || e) })
    }
    rest()
  })
  answer({ ready: true })
})
