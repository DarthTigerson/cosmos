import { useEffect, useRef, useState } from 'react'
import { assetUrl, useSignals } from '../api'
import type { StreamEvent } from '../types'
import type { MonitorPage } from './monitor'

// A page she reads in her browser, as her desk monitor shows it: the
// picture her browser took of it, with its title and site. It replaces her
// search on the monitor once it comes, stays while she writes from it, and
// a while after (so he can see what she saw), then the chat comes back.

const LINGER_MS = 60_000
// A page whose reply never comes is let go after this long.
const STALE_MS = 180_000

interface BrowseSignal {
  title: string
  site: string
  url: string
  at: string
}

export function useBrowse(): MonitorPage | null {
  const [page, setPage] = useState<MonitorPage | null>(null)
  const linger = useRef<number | undefined>(undefined)
  const latest = useRef('')

  useEffect(() => () => window.clearTimeout(linger.current), [])

  const fade = (ms: number) => {
    window.clearTimeout(linger.current)
    linger.current = window.setTimeout(() => setPage(null), ms)
  }

  useSignals((s) => {
    if (s.kind === 'browse') {
      const d = s.data as BrowseSignal
      latest.current = d.at
      void (async () => {
        try {
          const res = await fetch(await assetUrl('/api/room/screen'))
          if (!res.ok || latest.current !== d.at) return
          const picture = await createImageBitmap(await res.blob())
          if (latest.current !== d.at) return picture.close()
          setPage({ title: d.title, site: d.site, picture })
          fade(STALE_MS)
        } catch {
          // The monitor stays on what it showed.
        }
      })()
      return
    }
    if (s.kind === 'message' && (s.data as StreamEvent).kind === 'nova_msg') fade(LINGER_MS)
  })

  return page
}
