import { useEffect, useRef, useState } from 'react'

// The chat's screenshot picker (the approved mockup): his screens and the
// windows open now, each as a small picture; one click takes that one at
// full size and hands it back for his next message. The main process leaves
// Cosmos's own windows out. Without Screen Recording permission macOS gives
// back no pictures, so the picker says how to turn it on instead.

type Listing = { access: string; sources: ScreenSource[]; error?: string }

export function ScreenPicker({ onPick, onClose }: { onPick: (picture: string) => void; onClose: () => void }) {
  const [list, setList] = useState<Listing | null>(null)
  const [taking, setTaking] = useState('')
  const [problem, setProblem] = useState('')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    void window.cosmos?.screens?.().then((l) => live && setList(l))
    return () => {
      live = false
    }
  }, [])

  // Esc or a click anywhere else closes it.
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node) && !(e.target as Element).closest?.('.shoot')) onClose()
    }
    window.addEventListener('keydown', key)
    window.addEventListener('mousedown', down)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('mousedown', down)
    }
  }, [onClose])

  async function take(s: ScreenSource) {
    setTaking(s.id)
    setProblem('')
    const picture = await window.cosmos?.screenshot?.(s.id)
    setTaking('')
    if (!picture) {
      setProblem(`${s.name} could not be captured. It may have closed; try another.`)
      return
    }
    onPick(picture)
    onClose()
  }

  const blocked = list !== null && list.access !== 'granted' && list.sources.every((s) => s.screen)
  return (
    <div className="screen-picker" role="dialog" aria-label="Pick what to screenshot" ref={box}>
      <h2 className="label">Send a screenshot of…</h2>
      {list === null && <p className="muted">Looking at your screens…</p>}
      {blocked && (
        <div className="screen-perm">
          <p>macOS needs to let Cosmos see your screen first: turn on Cosmos (or Electron, when it runs from the code) under Screen &amp; System Audio Recording, then reopen it.</p>
          <button type="button" className="secondary" onClick={() => void window.cosmos?.screenSettings?.()}>
            Open Screen Recording settings
          </button>
        </div>
      )}
      {list?.error && !blocked && <p className="problem">{list.error}</p>}
      {list && list.sources.length > 0 && (
        <div className="screen-tiles">
          {list.sources.map((s) => (
            <button type="button" key={s.id} className="screen-tile" disabled={taking !== ''} onClick={() => void take(s)} title={s.name}>
              <img src={s.thumb} alt="" />
              <span>{taking === s.id ? 'Taking…' : s.screen ? 'Whole screen' : s.name}</span>
            </button>
          ))}
        </div>
      )}
      {list && list.sources.length === 0 && !blocked && !list.error && <p className="muted">There is nothing to capture right now.</p>}
      {problem && <p className="problem">{problem}</p>}
    </div>
  )
}
