// Draws a page she built, for a screenshot. The page's files come from the
// core (read out of the universe); nothing else is ever loaded. The window
// is hidden and sealed: no node, no network, no navigation, no popups, an
// in-memory session of its own, and it is closed after the picture or 15 s.

const { BrowserWindow, session } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL, fileURLToPath } = require('node:url')

const LIMIT_MS = 15000

function clamp(n, lo, hi, fallback) {
  const v = Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
  return Math.min(hi, Math.max(lo, v))
}

// inside says whether a path is within dir.
function inside(dir, p) {
  const rel = path.relative(dir, p)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// render({files: [{path, base64}], page, width, height, full_page, wait_ms})
// resolves to a PNG data: address.
async function render(req) {
  if (!req || !Array.isArray(req.files) || typeof req.page !== 'string') throw new Error('bad request')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmos-page-'))
  let win
  let timer
  try {
    for (const f of req.files) {
      const target = path.resolve(dir, String(f.path))
      if (!inside(dir, target) || target === dir) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, Buffer.from(String(f.base64), 'base64'))
    }
    const pagePath = path.resolve(dir, req.page)
    if (!inside(dir, pagePath) || !fs.existsSync(pagePath)) throw new Error(`there is no page ${req.page}`)
    const width = clamp(req.width, 200, 2400, 1000)
    const height = clamp(req.height, 200, 2400, 700)
    const ses = session.fromPartition('cosmos-pageshot-' + crypto.randomUUID()) // no "persist:": kept in memory only
    // Only the page's own files may load. An absolute path such as
    // /style.css means the page's folder, as it would on a server.
    ses.webRequest.onBeforeRequest((details, done) => {
      let url
      try {
        url = new URL(details.url)
      } catch {
        return done({ cancel: true })
      }
      if (url.protocol === 'devtools:') return done({})
      if (url.protocol !== 'file:') return done({ cancel: true })
      const p = fileURLToPath(url)
      if (inside(dir, p)) return done({})
      const rooted = path.join(dir, url.pathname)
      if (inside(dir, rooted) && fs.existsSync(rooted)) return done({ redirectURL: pathToFileURL(rooted).href })
      done({ cancel: true })
    })
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
    win = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        session: ses,
        backgroundThrottling: false,
        spellcheck: false,
      },
    })
    const wc = win.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => e.preventDefault())
    wc.on('will-redirect', (e) => e.preventDefault())
    wc.setAudioMuted(true)
    const done = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('drawing the page took longer than 15 seconds')), LIMIT_MS)
    })
    const work = (async () => {
      await win.loadURL(pathToFileURL(pagePath).href)
      await new Promise((r) => setTimeout(r, Math.max(100, Number(req.wait_ms) || 0)))
      if (req.full_page) {
        const full = await wc.executeJavaScript('Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)')
        win.setContentSize(width, clamp(full, height, 6000, height))
        await new Promise((r) => setTimeout(r, 150))
      }
      const image = await wc.capturePage()
      if (image.isEmpty()) throw new Error('the picture came out empty')
      return 'data:image/png;base64,' + image.toPNG().toString('base64')
    })()
    work.catch(() => {})
    return await Promise.race([work, done])
  } finally {
    clearTimeout(timer)
    if (win && !win.isDestroyed()) win.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

module.exports = { render }
