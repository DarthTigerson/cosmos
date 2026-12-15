import { useEffect, useState } from 'react'
import { api } from '../api'
import type { RoomView } from '../types'

// What the room's selected-object card shows for her wardrobe (the approved
// mockup): what she has on and every other outfit with a Wear button, which
// sends her to the wardrobe to change, as if he had asked in chat.

// The colours of each outfit, for its little figure.
const COLOURS: Record<string, [string, string]> = {
  'space-suit': ['#d8dbe4', '#9aa0b2'],
  'outfit-1105': ['#f1f0ec', '#2b3042'],
  'outfit-25': ['#2a2a2e', '#121214'],
  'long-hair': ['#eef2f8', '#c9a95a'],
  dress: ['#b3202e', '#5e0f18'],
}

function Figure({ id, small }: { id: string; small?: boolean }) {
  const [a, b] = COLOURS[id] ?? ['#8b95b3', '#4a5372']
  return (
    <div className={small ? 'ward-fig small' : 'ward-fig'} aria-hidden="true">
      <em />
      <i style={{ background: `linear-gradient(${a}, ${b})` }} />
    </div>
  )
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + '.'

export function WardrobeCard({ live }: { live?: RoomView | null }) {
  const [going, setGoing] = useState('')
  const [error, setError] = useState('')
  const now = live?.outfit
  const all = live?.wardrobe ?? []
  // She has it on: the change is done.
  useEffect(() => {
    if (going && now?.id === going) setGoing('')
  }, [going, now?.id])

  const wear = (id: string) => {
    setError('')
    setGoing(id)
    api('/api/wardrobe/wear', { method: 'POST', body: { outfit: id } }).catch((e: Error) => {
      setGoing('')
      setError(e.message)
    })
  }
  const wearing = all.find((o) => o.id === now?.id)
  const next = all.find((o) => o.id === going)

  return (
    <>
      <span className="eyebrow">Wardrobe</span>
      {now && (
        <div className="ward-now">
          <Figure id={now.id} />
          <div>
            <b>{now.name}</b>
            <span>{wearing ? `${sentence(wearing.words)} ` : ''}Wearing it now.</span>
          </div>
        </div>
      )}
      <p className="room-about" aria-live="polite">
        {next ? <strong className="ward-going">Walking to her wardrobe to put on the {next.name.toLowerCase()}…</strong> : 'She changes when you ask, or when she feels like it.'}
      </p>
      {error && <p className="tv-err" role="alert">{error}</p>}
      {all.length > 1 && (
        <>
          <span className="ward-label">Also in her wardrobe</span>
          <div className="ward-list">
            {all.filter((o) => o.id !== now?.id).map((o) => (
              <div className={o.id === going ? 'ward-row going' : 'ward-row'} key={o.id}>
                <Figure id={o.id} small />
                <div>
                  <b>{o.name}</b>
                  <span>{sentence(o.words)}</span>
                </div>
                <button type="button" className="secondary" disabled={!!going} onClick={() => wear(o.id)}>
                  {o.id === going ? 'Changing…' : 'Wear'}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  )
}
