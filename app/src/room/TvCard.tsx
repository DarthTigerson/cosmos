import { useEffect, useState } from 'react'
import { api, assetUrl, useLoad } from '../api'
import type { JellyfinView, TVNow, TvItem } from '../types'

// What the room's selected-object card shows for the TV (ROOM-22): what is
// playing with a Stop, and a search to put something on for her.

function Poster({ path, small }: { path?: string; small?: boolean }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let live = true
    setSrc('')
    if (path) void assetUrl(path).then((u) => live && setSrc(u)).catch(() => {})
    return () => {
      live = false
    }
  }, [path])
  return <div className={small ? 'tv-poster small' : 'tv-poster'}>{src && <img src={src} alt="" loading="lazy" />}</div>
}

const runtime = (min?: number) => (min ? (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} m` : `${min} m`) : '')

export function TvCard({ now, progress }: { now?: TVNow; progress: () => { t: number; d: number } | null }) {
  const jf = useLoad<JellyfinView>('/api/jellyfin')
  const [q, setQ] = useState('')
  const [items, setItems] = useState<TvItem[] | null>(null)
  const [error, setError] = useState('')
  const [ratio, setRatio] = useState(0)

  useEffect(() => {
    const term = q.trim()
    if (!term) {
      setItems(null)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      api<{ items: TvItem[] }>(`/api/jellyfin/search?q=${encodeURIComponent(term)}`)
        .then((r) => {
          if (!live) return
          setItems(r.items)
          setError('')
        })
        .catch((e: Error) => live && setError(e.message))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q])

  // How far on it is: the video's own time, else the clock since it began.
  useEffect(() => {
    if (!now) {
      setRatio(0)
      return
    }
    const tick = () => {
      const p = progress()
      const d = p && p.d > 0 ? p.d : now.duration_sec
      const t = p && p.d > 0 ? p.t : (Date.now() - new Date(now.started_at).getTime()) / 1000
      setRatio(d > 0 ? Math.min(1, Math.max(0, t / d)) : 0)
    }
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }, [now, progress])

  const act = (path: string, body?: unknown) => {
    setError('')
    api(path, { method: 'POST', body }).catch((e: Error) => setError(e.message))
  }
  const connected = jf.data?.connected

  return (
    <>
      <span className="eyebrow">TV</span>
      {now ? (
        <div className="tv-now">
          <div className="tv-playing">
            <Poster path={`/api/jellyfin/image/${now.item_id}`} />
            <div>
              <b>{now.series ? `${now.series}: ${now.title}` : now.title}</b>
              <span>
                {[now.year, now.by === 'thomas' ? 'you put it on for her' : 'she put it on'].filter(Boolean).join(' · ')}
              </span>
            </div>
            <button type="button" className="secondary" onClick={() => act('/api/tv/stop')}>
              Stop
            </button>
          </div>
          <div className="tv-bar" role="progressbar" aria-label="Played" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}>
            <i style={{ width: `${ratio * 100}%` }} />
          </div>
        </div>
      ) : (
        <p className="room-status">Showing your camera. Nothing is playing.</p>
      )}
      {jf.data && !connected ? (
        <p className="room-about">
          Connect Jellyfin in <a href="#settings">Settings → Her TV</a> to put something on for her.
        </p>
      ) : (
        <>
          <div className="field">
            <label htmlFor="tv-q">Put something on for her</label>
            <input id="tv-q" value={q} placeholder="Search your Jellyfin" autoComplete="off" onChange={(e) => setQ(e.target.value)} />
          </div>
          {error && <p className="tv-err" role="alert">{error}</p>}
          {items && items.length === 0 && <p className="room-about">Nothing matches.</p>}
          {items && items.length > 0 && (
            <div className="tv-results">
              {items.map((it) => (
                <div className="tv-result" key={it.id}>
                  <Poster path={it.poster} small />
                  <div>
                    <b>{it.series ? `${it.series}: ${it.title}` : it.title}</b>
                    <span>{[it.kind === 'Movie' ? 'Film' : it.kind === 'Episode' ? 'Episode' : 'Video', it.year, runtime(it.runtime_min)].filter(Boolean).join(' · ')}</span>
                  </div>
                  <button type="button" className="secondary" onClick={() => act('/api/tv/play', { item_id: it.id })}>
                    Play
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </>
  )
}
