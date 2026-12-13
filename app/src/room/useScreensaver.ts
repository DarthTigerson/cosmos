import { useEffect, useState } from 'react'
import { assetUrl, useSignals } from '../api'

// Her screensaver page (screensaver.go), fetched once and again whenever she
// puts a new one on her monitor; null when she has none.
export function useScreensaver(): string | null {
  const [page, setPage] = useState<string | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let gone = false
    void (async () => {
      try {
        const res = await fetch(await assetUrl('/api/room/screensaver'))
        const text = res.ok ? await res.text() : null
        if (!gone) setPage(text)
      } catch {
        // The monitor keeps what it had.
      }
    })()
    return () => {
      gone = true
    }
  }, [version])

  useSignals((s) => {
    if (s.kind === 'screensaver') setVersion((v) => v + 1)
  })

  return page
}
