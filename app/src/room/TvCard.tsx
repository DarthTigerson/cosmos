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

// 45:14, or 1:05:09 past the hour.
const clock = (sec: number) => {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const x = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`
}

const runtime = (min?: number) => (min ? (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} m` : `${min} m`) : '')

type Progress = { t: number; d: number; waiting: boolean } | null

export function TvCard({ now, progress, seek }: { now?: TVNow; progress: () => Progress; seek: (t: number) => void }) {
  const jf = useLoad<JellyfinView>('/api/jellyfin')
  const [q, setQ] = useState('')
  const [items, setItems] = useState<TvItem[] | null>(null)
  const [error, setError] = useState('')
  const [pos, setPos] = useState({ t: 0, d: 0, waiting: false })
  // While the bar is dragged it shows where he will land, not the video.
  const [drag, setDrag] = useState<number | null>(null)
  const [landing, setLanding] = useState<number | null>(null)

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
      setPos({ t: 0, d: 0, waiting: false })
      return
    }
    const tick = () => {
      const p = progress()
      const d = p && p.d > 0 ? p.d : now.duration_sec
      const t = p ? p.t : (Date.now() - new Date(now.started_at).getTime()) / 1000
      setPos({ t: d > 0 ? Math.min(d, Math.max(0, t)) : t, d, waiting: !!p?.waiting })
    }
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }, [now, progress])
  // The note under the bar stays until the picture is moving again.
  useEffect(() => {
    if (landing !== null && !pos.waiting && Math.abs(pos.t - landing) < 20) setLanding(null)
  }, [pos, landing])

  const jump = (t: number) => {
    const to = Math.max(0, pos.d > 0 ? Math.min(t, pos.d) : t)
    setDrag(null)
    setLanding(to)
    seek(to)
  }
  const shown = drag ?? pos.t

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
          <div className="tv-seek">
            <input
              id="tv-seek"
              type="range"
              min={0}
              max={Math.max(1, Math.round(pos.d))}
              step={1}
              value={Math.round(shown)}
              aria-label="Position"
              aria-valuetext={`${clock(shown)} of ${clock(pos.d)}`}
              style={{ '--p': `${pos.d > 0 ? (shown / pos.d) * 100 : 0}%` } as React.CSSProperties}
              onChange={(e) => setDrag(Number(e.target.value))}
              onPointerUp={(e) => jump(Number(e.currentTarget.value))}
              // Home, End and Page keys move the bar without a pointer.
              onKeyUp={() => drag !== null && jump(drag)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  jump(pos.t + (e.key === 'ArrowRight' ? 5 : -5))
                }
              }}
            />
            <div className="tv-seek-row">
              <span className="tv-time">
                {clock(shown)} / {clock(pos.d)}
              </span>
              <div className="tv-skips">
                <button type="button" className="tv-skip" aria-label="Back 10 seconds" onClick={() => jump(pos.t - 10)}>
                  −10 s
                </button>
                <button type="button" className="tv-skip" aria-label="Forward 30 seconds" onClick={() => jump(pos.t + 30)}>
                  +30 s
                </button>
              </div>
            </div>
            <span className="tv-hint" aria-live="polite">
              {landing !== null ? `Starting from ${clock(landing)}…` : ''}
            </span>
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
