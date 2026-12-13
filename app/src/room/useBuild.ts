import { useEffect, useRef, useState } from 'react'
import { api, assetUrl, useSignals } from '../api'
import type { MonitorBuild } from './monitor'

// A build she is making in a universe, as her desk monitor shows it: the step
// she is on, what she is doing, and the newest picture of it. After it ends
// the last picture stays up for a minute, then the monitor goes back to chat.
// A picture of a 3D model comes as its turntable, which the monitor turns.

const LINGER_MS = 60_000

interface BuildSignal {
  build: number
  status: string
  n?: number
  max?: number
  thought?: string
  tool?: string
  picture?: number
  model?: boolean
}

interface BuildsView {
  active: number
  builds: { id: number; status: string; step_count: number; max_steps: number; pictures: number[]; models?: number[]; steps: { thought?: string; tool?: string }[] | null }[]
}

const endedWords: Record<string, string> = { done: 'finished', failed: 'did not work out', stopped: 'stopped', ended: 'stopped' }

export function useBuild(): MonitorBuild | null {
  const [build, setBuild] = useState<MonitorBuild | null>(null)
  const linger = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(linger.current), [])

  // A build already under way when the app opens is shown from the start.
  useEffect(() => {
    let gone = false
    api<BuildsView>('/api/builds')
      .then((v) => {
        const x = v.builds.find((b) => b.id === v.active)
        if (gone || !x) return
        const last = x.steps?.[x.steps.length - 1]
        const line = last ? `${last.tool ?? ''}${last.thought ? ` · ${last.thought}` : ''}` : 'Setting up a universe…'
        setBuild((b) => b ?? { id: x.id, n: x.step_count, max: x.max_steps || 40, line, picture: null, turntable: null, pictureId: 0, ended: '' })
        const pic = x.pictures[x.pictures.length - 1]
        if (pic) void showPicture(x.id, pic, x.models?.includes(pic) ?? false)
      })
      .catch(() => {
        // No build to show.
      })
    return () => {
      gone = true
    }
  }, [])

  // Pictures are fetched as blobs so WebGL may use them.
  const showPicture = async (id: number, pictureId: number, model: boolean) => {
    try {
      const res = await fetch(await assetUrl(model ? `/api/images/${pictureId}/turntable` : `/api/images/${pictureId}`))
      if (!res.ok) return
      const picture = await createImageBitmap(await res.blob())
      setBuild((b) => {
        if (!b || b.id !== id || pictureId < b.pictureId) {
          picture.close()
          return b
        }
        b.picture?.close()
        b.turntable?.close()
        return model ? { ...b, picture: null, turntable: picture, pictureId } : { ...b, picture, turntable: null, pictureId }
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
        if (!same) {
          b?.picture?.close()
          b?.turntable?.close()
        }
        const line = d.tool ? `${d.tool}${d.thought ? ` · ${d.thought}` : ''}` : d.thought
        return {
          id: d.build,
          n: d.n ?? same?.n ?? 0,
          max: d.max ?? same?.max ?? 40,
          line: line ?? same?.line ?? 'Setting up a universe…',
          picture: same?.picture ?? null,
          turntable: same?.turntable ?? null,
          pictureId: same?.pictureId ?? 0,
          ended: '',
        }
      })
      if (d.picture) void showPicture(d.build, d.picture, d.model ?? false)
      return
    }
    setBuild((b) => (b && b.id === d.build ? { ...b, ended: endedWords[d.status] ?? d.status } : b))
    window.clearTimeout(linger.current)
    linger.current = window.setTimeout(() => {
      setBuild((b) => {
        b?.picture?.close()
        b?.turntable?.close()
        return null
      })
    }, LINGER_MS)
  })

  return build
}
