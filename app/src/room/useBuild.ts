import { useEffect, useRef, useState } from 'react'
import { assetUrl, useSignals } from '../api'
import type { MonitorBuild } from './monitor'

// A build she is making in a universe, as her desk monitor shows it: the step
// she is on, what she is doing, and the newest picture of it. After it ends
// the last picture stays up for a minute, then the monitor goes back to chat.

const LINGER_MS = 60_000

interface BuildSignal {
  build: number
  status: string
  n?: number
  max?: number
  thought?: string
  tool?: string
  picture?: number
}

const endedWords: Record<string, string> = { done: 'finished', failed: 'did not work out', stopped: 'stopped', ended: 'stopped' }

export function useBuild(): MonitorBuild | null {
  const [build, setBuild] = useState<MonitorBuild | null>(null)
  const linger = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(linger.current), [])

  // Pictures are fetched as blobs so WebGL may use them.
  const showPicture = async (id: number, pictureId: number) => {
    try {
      const res = await fetch(await assetUrl(`/api/images/${pictureId}`))
      if (!res.ok) return
      const picture = await createImageBitmap(await res.blob())
      setBuild((b) => {
        if (!b || b.id !== id || pictureId < b.pictureId) {
          picture.close()
          return b
        }
        b.picture?.close()
        return { ...b, picture, pictureId }
      })
    } catch {
      // The monitor keeps the picture it had.
    }
  }

  useSignals((s) => {
    if (s.kind !== 'build') return
    const d = s.data as BuildSignal
    if (d.status === 'running') {
      window.clearTimeout(linger.current)
      setBuild((b) => {
        const same = b && b.id === d.build && !b.ended ? b : null
        if (!same) b?.picture?.close()
        const line = d.tool ? `${d.tool}${d.thought ? ` · ${d.thought}` : ''}` : d.thought
        return {
          id: d.build,
          n: d.n ?? same?.n ?? 0,
          max: d.max ?? same?.max ?? 40,
          line: line ?? same?.line ?? 'Setting up a universe…',
          picture: same?.picture ?? null,
          pictureId: same?.pictureId ?? 0,
          ended: '',
        }
      })
      if (d.picture) void showPicture(d.build, d.picture)
      return
    }
    setBuild((b) => (b && b.id === d.build ? { ...b, ended: endedWords[d.status] ?? d.status } : b))
    window.clearTimeout(linger.current)
    linger.current = window.setTimeout(() => {
      setBuild((b) => {
        b?.picture?.close()
        return null
      })
    }, LINGER_MS)
  })

  return build
}
