'use client'

import { useCallback, useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useBranchChanges, type BranchEvent } from '@/lib/hooks/useBranchChanges'
import { armNotifyChime, playNotifyChime } from '@/lib/sound/notifyChime'

// Lists that show money a transfer can change. Only queries on screen refetch (React Query keeps the
// rest stale until they are opened); filters, page, scroll and selection stay as they are.
const LIST_KEYS = ['orders', 'orders-stats', 'debt', 'cashbook', 'customers', 'payment-funds']
const IDLE_CHECK_MS = 3_000

/** The person is in the middle of something: a dialog / slide-over / form open, or typing. */
function isBusy(): boolean {
  const el = document.activeElement as HTMLElement | null
  if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return true
  for (const node of document.querySelectorAll<HTMLElement>('.fixed.inset-0, [role="dialog"], [aria-modal="true"]')) {
    const st = getComputedStyle(node)
    if (st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.05 && st.pointerEvents !== 'none') return true
  }
  return false
}

/**
 * One per tab, for the whole branch: says when a customer's transfer is posted (an order paid, a debt
 * cleared), whatever page is open, and refreshes the lists on screen, but never while the person is
 * working in a form or dialog. Then the refresh waits until they are done (checked locally, no request).
 */
export function BranchChangesWatcher({ shopId }: { shopId: string }) {
  const queryClient = useQueryClient()
  const pathname = usePathname() || ''
  const pendingRef = useRef(false)

  const refresh = useCallback(() => {
    pendingRef.current = false
    for (const key of LIST_KEYS) queryClient.invalidateQueries({ queryKey: [key, shopId] })
  }, [queryClient, shopId])

  useBranchChanges(shopId, (events: BranchEvent[]) => {
    // Kitchen screens stay quiet; the POS QR screen already shows its own confirmation
    const onPos = pathname.includes('/channels/pos')
    if (!pathname.includes('/kitchen')) {
      let shown = 0
      for (const e of events.slice(0, 3)) {
        if (onPos && e.kind === 'order') continue
        const amount = `${e.amount.toLocaleString('vi-VN')}đ`
        const via = e.bank ? `qua ${e.bank}` : 'qua chuyển khoản'
        toast.success(e.kind === 'debt' ? `${e.label} đã trả nợ ${amount} ${via}` : `Đơn ${e.label} đã thanh toán ${amount} ${via}`)
        shown++
      }
      if (shown) playNotifyChime()
    }
    if (isBusy()) pendingRef.current = true
    else refresh()
  })

  useEffect(() => armNotifyChime(), [])

  // A refresh put off while the person was busy runs as soon as they are done
  useEffect(() => {
    const id = setInterval(() => {
      if (pendingRef.current && document.visibilityState === 'visible' && !isBusy()) refresh()
    }, IDLE_CHECK_MS)
    return () => clearInterval(id)
  }, [refresh])

  return null
}
