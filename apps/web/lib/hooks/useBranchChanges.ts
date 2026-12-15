'use client'

import { useEffect, useRef } from 'react'

export interface BranchEvent { kind: 'order' | 'debt'; label: string; amount: number; source: string; bank?: string }

const INTERVAL_MS = 15_000

/**
 * Asks the server "anything new for this branch?" every 15s, only while the tab is visible, and once
 * more as soon as the tab comes back. A hidden tab, a minimised window or a locked screen sends nothing.
 * Calls onChange when the branch's version moves (new order, transfer posted or undone).
 */
export function useBranchChanges(shopId: string, onChange: (events: BranchEvent[]) => void) {
  const versionRef = useRef<string | null>(null)
  const cbRef = useRef(onChange)
  cbRef.current = onChange

  useEffect(() => {
    if (!shopId) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let inFlight = false
    let stopped = false

    const check = async () => {
      if (inFlight || stopped || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const since = versionRef.current
        const res = await fetch(`/api/shops/${shopId}/changes${since ? `?since=${encodeURIComponent(since)}` : ''}`, { cache: 'no-store' })
        if (res.status === 401 || res.status === 403) { stopped = true; return }
        if (!res.ok) return
        const body = (await res.json()) as { v: string | null; events?: BranchEvent[] }
        if (since === null) { versionRef.current = body.v; return } // first answer is the baseline
        if (body.v && body.v !== since) {
          versionRef.current = body.v
          cbRef.current(body.events || [])
        }
      } catch { /* offline: try again next tick */ } finally {
        inFlight = false
      }
    }
    const schedule = () => {
      if (timer) clearTimeout(timer)
      if (stopped || document.visibilityState !== 'visible') return
      timer = setTimeout(async () => { await check(); schedule() }, INTERVAL_MS)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') { void check(); schedule() }
      else if (timer) { clearTimeout(timer); timer = null }
    }

    void check()
    schedule()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [shopId])
}
