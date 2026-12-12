import { useEffect, useRef, useState } from 'react'
import { useSignals } from '../api'
import type { SearchSignal, StepSignal, StreamEvent } from '../types'
import type { MonitorSearch } from './monitor'

// A web search she makes, as her desk monitor shows it: the query, then the
// results as the core hands them over. It stays up while she writes the reply
// from it and a few seconds after, then the monitor goes back to chat.

const LINGER_MS = 6_000
// A search whose reply never comes is let go after this long.
const STALE_MS = 120_000

export function useSearch(): MonitorSearch | null {
  const [search, setSearch] = useState<MonitorSearch | null>(null)
  const linger = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(linger.current), [])

  const fade = (ms: number) => {
    window.clearTimeout(linger.current)
    linger.current = window.setTimeout(() => setSearch(null), ms)
  }

  useSignals((s) => {
    if (s.kind === 'search') {
      const d = s.data as SearchSignal
      setSearch({
        query: d.query,
        done: d.state === 'done',
        ok: d.ok ?? true,
        results: (d.results ?? []).map((r) => ({ title: r.title, site: r.site, snippet: r.snippet })),
      })
      fade(STALE_MS)
      return
    }
    // Her reply is out (or was stopped): the search goes a little after.
    if ((s.kind === 'message' && (s.data as StreamEvent).kind === 'nova_msg') || s.kind === 'interrupted') {
      fade(LINGER_MS)
      return
    }
    // A new reply starts with its route: an old search is not part of it.
    if (s.kind === 'step' && (s.data as StepSignal).name === 'route' && (s.data as StepSignal).state === 'running') {
      window.clearTimeout(linger.current)
      setSearch(null)
    }
  })

  return search
}
