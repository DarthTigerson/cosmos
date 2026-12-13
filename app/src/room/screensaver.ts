// Her screensaver (screensaver.go): a page she built, run on her desk monitor
// when nobody is using it. Only the page's own scripts are used, in a Web
// Worker of their own: they draw into an OffscreenCanvas the size of the
// monitor, and each frame comes back as a picture the monitor shows. The
// worker has no page, no storage and nothing of the app; its network calls
// are taken away before her code runs. It is stopped whenever the monitor
// shows anything else, and started fresh when it rests again.

const FPS = 24

// What her page's script expects of a browser, in a worker: one canvas (the
// one it asks for by id), the window's size, and animation frames, each of
// which sends the canvas back.
function shim(w: number, h: number): string {
  return `(() => {
  const W = ${w}, H = ${h};
  const canvas = new OffscreenCanvas(W, H);
  canvas.style = {};
  canvas.addEventListener = () => {};
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H });
  Object.defineProperty(canvas, 'clientWidth', { value: W });
  Object.defineProperty(canvas, 'clientHeight', { value: H });
  const el = () => ({ style: {}, appendChild() {}, addEventListener() {}, setAttribute() {}, classList: { add() {}, remove() {} } });
  for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches']) {
    try { Object.defineProperty(self, k, { value: undefined }); } catch {}
  }
  self.window = self;
  self.innerWidth = W;
  self.innerHeight = H;
  self.devicePixelRatio = 1;
  self.screen = { width: W, height: H };
  self.document = {
    getElementById: () => canvas,
    querySelector: (s) => (s && s.includes('canvas') ? canvas : el()),
    getElementsByTagName: (t) => (t === 'canvas' ? [canvas] : []),
    createElement: (t) => (t === 'canvas' ? new OffscreenCanvas(1, 1) : el()),
    addEventListener() {},
    body: el(),
    documentElement: el(),
    hidden: false,
    visibilityState: 'visible',
  };
  let queue = [];
  self.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length; };
  self.cancelAnimationFrame = () => {};
  const t0 = performance.now();
  setInterval(() => {
    const now = performance.now() - t0, run = queue;
    queue = [];
    for (const cb of run) { try { cb(now); } catch (e) { postMessage({ error: String(e) }); } }
    if (run.length) createImageBitmap(canvas).then((frame) => postMessage({ frame }, [frame]));
  }, ${Math.round(1000 / FPS)});
})();
`
}

// The page's inline scripts, in order; a script from elsewhere is left out.
export function pageScripts(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return Array.from(doc.querySelectorAll('script'))
    .filter((s) => !s.src && (!s.type || /javascript|module/.test(s.type)))
    .map((s) => s.textContent ?? '')
    .join('\n;\n')
}

export class ScreensaverRunner {
  private worker: Worker | null = null
  private url = ''

  constructor(private html: string, private w: number, private h: number, private onFrame: (frame: ImageBitmap) => void) {}

  get running() {
    return this.worker !== null
  }

  start() {
    if (this.worker) return
    const code = pageScripts(this.html)
    if (!code.trim()) return
    // Her script runs inside a block, so its names stay its own.
    this.url = URL.createObjectURL(new Blob([shim(this.w, this.h), '\n{\n', code, '\n}\n'], { type: 'text/javascript' }))
    this.worker = new Worker(this.url)
    this.worker.onmessage = (e: MessageEvent<{ frame?: ImageBitmap; error?: string }>) => {
      if (e.data.frame) this.onFrame(e.data.frame)
      else if (e.data.error) console.warn('[screensaver]', e.data.error)
    }
    this.worker.onerror = (e) => {
      console.warn('[screensaver]', e.message)
      e.preventDefault()
    }
  }

  stop() {
    this.worker?.terminate()
    this.worker = null
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = ''
  }
}
