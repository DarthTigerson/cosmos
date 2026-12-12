import { useEffect, useState } from 'react'
import { connectApi, copyText, phoneApi, useLoad, useSignals } from '../api'
import { isZero } from '../format'
import { Problem, Screen } from '../parts'
import type { ConnectView, PhoneCode, PhoneView } from '../types'

function ago(at: string): string {
  const minutes = Math.round((Date.now() - new Date(at).getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

// Her phone app, what vIDE needs to use her, and the sealed universe she
// practises in.
export function Connect({ name }: { name: string }) {
  const { data, error, reload } = useLoad<ConnectView>('/api/connect')
  const phone = useLoad<PhoneView>('/api/phone')
  useSignals((s) => {
    if (s.kind === 'practice') reload()
    if (s.kind === 'phones') phone.reload()
  })
  return (
    <Screen eyebrow="Connect" title={`Reach ${name}`}>
      <p className="sub">Your phone, and vIDE. Nothing here goes past your own devices.</p>
      <Problem message={error || phone.error} />
      {phone.data && <Phone view={phone.data} name={name} reload={phone.reload} />}
      {data && (
        <>
          <Bridge view={data} name={name} reload={reload} />
          <Universe view={data} name={name} reload={reload} />
        </>
      )}
    </Screen>
  )
}

function Phone({ view, name, reload }: { view: PhoneView; name: string; reload: () => void }) {
  const [code, setCode] = useState<PhoneCode | null>(null)
  const [now, setNow] = useState(Date.now())
  const [sure, setSure] = useState('')
  const [copied, setCopied] = useState(false)
  const [problem, setProblem] = useState('')
  const left = code ? Math.max(0, new Date(code.expires_at).getTime() - now) : 0
  useEffect(() => {
    if (!code) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [code])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  // A phone that just paired used the code up.
  const paired = view.phones.length
  useEffect(() => setCode(null), [paired])

  const run = async (work: () => Promise<unknown>) => {
    setProblem('')
    try {
      await work()
      reload()
    } catch (e) {
      setProblem((e as Error).message)
    }
  }
  const choices = view.addresses.filter((a) => !a.thunderbolt)
  const on = view.listen.split(':')[0]
  const status = view.listening ? { cls: 'blue', text: `on · ${view.listening}` } : view.error ? { cls: 'red', text: view.error } : { cls: 'dim', text: 'off' }
  const mmss = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`

  return (
    <section className="pr-card cn-card" aria-labelledby="phone-h">
      <div className="cn-head">
        <h2 id="phone-h">Talk to {name} from your phone</h2>
        <span className={`pr-pill ${status.cls}`}>{status.text}</span>
      </div>
      <p className="muted cn-text">A small app on your phone's Home Screen, reached through your Cloudflare tunnel. Each phone pairs once with a code and gets its own key, which you can take back here.</p>

      <div className="field">
        <label htmlFor="ph-addr">Listen on</label>
        <select id="ph-addr" value={view.listen ? on : ''} onChange={(e) => void run(() => phoneApi.change(e.target.value))}>
          <option value="">Off</option>
          {choices.map((a) => (
            <option key={a.ip} value={a.ip}>
              {a.name} · {a.ip}
            </option>
          ))}
        </select>
        <span className="sub">Set a fixed IP for this Mac in your router, so this does not change.</span>
      </div>

      {view.listening && (
        <>
          <div className="field">
            <span className="field-label">On the phone, open</span>
            <Line>
              <span className="cn-val">{view.url}</span>
              <button type="button" className="secondary" onClick={() => void copyText(view.url).then(() => setCopied(true))}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </Line>
          </div>

          <div className="field">
            <span className="field-label">Certificate profile</span>
            <Line>
              <span className="cn-val">Cosmos.mobileconfig</span>
              <button type="button" className="secondary" onClick={() => void run(phoneApi.reveal)}>
                Show in Finder
              </button>
            </Line>
            <span className="sub">AirDrop it to the phone, install it, then turn it on in Settings › General › About › Certificate Trust Settings. Once per phone.</span>
          </div>

          <div className="field">
            <span className="field-label">Phones</span>
            {view.phones.length === 0 && <p className="muted">No phone paired yet.</p>}
            {view.phones.map((p) => (
              <div key={p.id} className="ph-row">
                <div className="ph-who">
                  <span>{p.name}</span>
                  <span className="sub">
                    paired {new Date(p.added_at).toLocaleDateString([], { day: 'numeric', month: 'short' })} · {p.last_seen ? `used ${ago(p.last_seen)}` : 'not used yet'} · notifications {p.notify ? 'on' : 'off'}
                  </span>
                </div>
                <button
                  type="button"
                  className={sure === p.id ? 'secondary danger' : 'secondary'}
                  onClick={() => {
                    if (sure !== p.id) return setSure(p.id)
                    setSure('')
                    void run(() => phoneApi.forget(p.id))
                  }}
                  onBlur={() => setSure('')}
                >
                  {sure === p.id ? 'Sure? It stops working' : 'Remove'}
                </button>
              </div>
            ))}
          </div>

          {code && left > 0 ? (
            <div className="ph-code" role="status">
              <span className="ph-digits">{code.code}</span>
              <span className="sub">
                Type this in the {name} app on the phone. It works once, for {mmss}.
              </span>
              <button type="button" className="secondary" onClick={() => setCode(null)}>
                Done
              </button>
            </div>
          ) : (
            <div className="pr-go">
              <button
                type="button"
                className="primary"
                onClick={() =>
                  void run(async () => {
                    setCode(await phoneApi.code())
                    setNow(Date.now())
                  })
                }
              >
                Pair a phone
              </button>
              <span className="sub">Add the page to the Home Screen first, then pair from there.</span>
            </div>
          )}
        </>
      )}
      <Problem message={problem} />
    </section>
  )
}

function Line({ children }: { children: React.ReactNode }) {
  return <div className="cn-line">{children}</div>
}

function Bridge({ view, name, reload }: { view: ConnectView; name: string; reload: () => void }) {
  const [shown, setShown] = useState(false)
  const [sure, setSure] = useState(false)
  const [copied, setCopied] = useState('')
  const [problem, setProblem] = useState('')
  const [where, setWhere] = useState<'mac' | 'imac'>(view.listen ? 'imac' : 'mac')
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  const run = async (work: () => Promise<unknown>) => {
    setProblem('')
    try {
      await work()
      reload()
    } catch (e) {
      setProblem((e as Error).message)
    }
  }
  const copy = (what: string, text: string) => void copyText(text).then(() => setCopied(what), () => setProblem('Copying did not work. Select the text and copy it by hand.'))

  const listenIP = view.listen.split(':')[0]
  const chosen = view.addresses.find((a) => a.ip === listenIP) ?? view.addresses[0]
  const port = view.listening ? view.listening.split(':')[1] : (view.listen.split(':')[1] ?? view.default_port)
  const endpoint = where === 'mac' ? view.local_endpoint : chosen ? `http://${chosen.ip}:${port}/v1` : ''
  const masked = `${'•'.repeat(24)}${view.key.slice(-4)}`

  function pick(next: 'mac' | 'imac') {
    setWhere(next)
    if (next === 'mac') void run(() => connectApi.change({ listen: '' }))
    else if (view.addresses[0]) void run(() => connectApi.change({ listen: view.addresses[0].ip }))
  }

  return (
    <section className="pr-card cn-card" aria-labelledby="bridge-h">
      <div className="cn-head">
        <h2 id="bridge-h">Use {name} in vIDE</h2>
        <span className={isZero(view.last_used) || !view.last_used ? 'pr-pill dim' : 'pr-pill blue'}>{view.last_used ? `vIDE used it ${ago(view.last_used)}` : 'not used yet'}</span>
      </div>
      <p className="muted cn-text">In vIDE, open Bridge › Settings and paste these. Bridge then talks to her model through Cosmos, taking turns with her own thinking.</p>

      <div className="field">
        <span className="field-label">Where vIDE runs</span>
        <div role="radiogroup" aria-label="Where vIDE runs" className="pr-modes">
          <button type="button" role="radio" aria-checked={where === 'mac'} className="secondary" onClick={() => pick('mac')}>
            This Mac
          </button>
          <button type="button" role="radio" aria-checked={where === 'imac'} className="secondary" onClick={() => pick('imac')}>
            The iMac, over Thunderbolt
          </button>
        </div>
      </div>

      <div className="field">
        <span className="field-label">Endpoint</span>
        {where === 'imac' && view.addresses.length === 0 ? (
          <p className="muted">This Mac has no address other computers can reach. Connect the Thunderbolt cable and set up the Thunderbolt Bridge in System Settings › Network.</p>
        ) : (
          <>
            <Line>
              <span className="cn-val">{endpoint}</span>
              <button type="button" className="secondary" onClick={() => copy('endpoint', endpoint)}>
                {copied === 'endpoint' ? 'Copied' : 'Copy'}
              </button>
            </Line>
            {where === 'mac' ? (
              <span className="sub">Same Mac as {name}. Nothing else can reach it.</span>
            ) : (
              <>
                <span className="sub">
                  {chosen?.thunderbolt ? 'Thunderbolt Bridge' : (chosen?.name ?? '')} · {chosen?.ip}. Set fixed IPs on both Macs so this doesn't change.
                </span>
                {view.addresses.length > 1 && (
                  <select aria-label="Which address of this Mac" value={chosen?.ip} onChange={(e) => void run(() => connectApi.change({ listen: e.target.value }))}>
                    {view.addresses.map((a) => (
                      <option key={a.ip} value={a.ip}>
                        {a.thunderbolt ? 'Thunderbolt Bridge' : a.name} · {a.ip}
                      </option>
                    ))}
                  </select>
                )}
                <span className="sub">{name} listens on this address for vIDE's requests only (/v1, with the key below). Her own app stays on this Mac.</span>
                {view.listen_error && <Problem message={view.listen_error} />}
              </>
            )}
          </>
        )}
      </div>

      <div className="field">
        <span className="field-label">API key</span>
        <Line>
          <span className="cn-val">{shown ? view.key : masked}</span>
          <button type="button" className="secondary" onClick={() => setShown(!shown)}>
            {shown ? 'Hide' : 'Show'}
          </button>
          <button type="button" className="secondary" onClick={() => copy('key', view.key)}>
            {copied === 'key' ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              if (!sure) return setSure(true)
              setSure(false)
              void run(connectApi.newKey)
            }}
            onBlur={() => setSure(false)}
          >
            {sure ? 'Sure? The old key stops' : 'New key'}
          </button>
        </Line>
      </div>

      <div className="field">
        <span className="field-label">Model ID</span>
        <Line>
          <span className="cn-val">{view.model}</span>
          <button type="button" className="secondary" onClick={() => copy('model', view.model)}>
            {copied === 'model' ? 'Copied' : 'Copy'}
          </button>
        </Line>
      </div>

      <div className="cn-opt">
        <input id="cn-lessons" type="checkbox" checked={view.lessons} onChange={(e) => void run(() => connectApi.change({ lessons: e.target.checked }))} />
        <label htmlFor="cn-lessons">
          She brings what she learned
          <span className="sub">Her practice lessons that fit the request go in front of it, each with who taught her.</span>
        </label>
      </div>

      <div className="pr-go">
        <button type="button" className="primary" disabled={!endpoint} onClick={() => copy('all', `${endpoint}\n${view.key}\n${view.model}`)}>
          {copied === 'all' ? 'Copied' : 'Copy all for Bridge'}
        </button>
        <span className="sub">Endpoint, key and model, one per line.</span>
      </div>
      <Problem message={problem} />
    </section>
  )
}

function Universe({ view, name, reload }: { view: ConnectView; name: string; reload: () => void }) {
  const u = view.universe
  const [url, setUrl] = useState(u.url)
  const [token, setToken] = useState('')
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => setUrl(u.url), [u.url])

  const status = u.connected ? { cls: 'blue', text: `connected · ${u.tools} tools` } : u.error ? { cls: 'red', text: `not connected: ${u.error}` } : { cls: 'dim', text: u.url ? 'not connected' : 'not set up' }
  async function act(work: () => Promise<void>) {
    setBusy(true)
    setProblem('')
    setResult(null)
    try {
      await work()
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const paste = async () => {
    try {
      setToken((await navigator.clipboard.readText()).trim())
    } catch {
      setProblem('Pasting from the clipboard was not allowed here. Paste into the box with ⌘V.')
    }
  }

  return (
    <section className="pr-card cn-card" aria-labelledby="uni-h">
      <div className="cn-head">
        <h2 id="uni-h">Let {name} use Universe</h2>
        <span className={`pr-pill ${status.cls}`}>{status.text}</span>
      </div>
      <p className="muted cn-text">Her sealed sandboxes for Practice. In vIDE, open Settings › Universe › Remote link, turn it on, and paste its address and token here.</p>
      <div className="field">
        <label htmlFor="cn-addr">Address</label>
        <input id="cn-addr" className="cn-mono" value={url} placeholder="http://127.0.0.1:7341/mcp" onChange={(e) => setUrl(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="cn-tok">Token</label>
        <Line>
          <input id="cn-tok" className="cn-mono" type="password" autoComplete="off" value={token} placeholder={u.has_token ? 'saved; type to replace it' : ''} onChange={(e) => setToken(e.target.value)} />
          <button type="button" className="secondary" onClick={() => void paste()}>
            Paste
          </button>
        </Line>
      </div>
      <div className="pr-go">
        <button
          type="button"
          className="primary"
          disabled={busy || !url.trim()}
          onClick={() =>
            void act(async () => {
              await connectApi.saveUniverse(url, token)
              setToken('')
              reload()
            })
          }
        >
          Save and connect
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy || !url.trim()}
          onClick={() =>
            void act(async () => {
              const t = await connectApi.testUniverse(url, token)
              setResult(t.ok ? { ok: true, text: `Test ok · ${t.tools} tools` } : { ok: false, text: t.error || `It is missing: ${t.missing.join(', ')}` })
            })
          }
        >
          Test
        </button>
        {result && (
          <span className={result.ok ? 'sub hers' : 'sub bad'} role="status">
            {result.text}
          </span>
        )}
      </div>
      <Problem message={problem} />
    </section>
  )
}
