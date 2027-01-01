'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, X } from 'lucide-react'
import type { Recap } from '@/lib/server/reports/recap'
import { illustration, pattern } from '@/lib/recap/art'
import { recapLook } from '@/lib/recap/looks'

const seenKey = (shopId: string, year: number) => `oni_recap_seen_${shopId}_${year}`

/** Private mode and full storage throw: then the popup simply shows again next time */
function wasSeen(key: string) {
  try { return localStorage.getItem(key) === '1' } catch { return false }
}
function markSeen(key: string) {
  try { localStorage.setItem(key, '1') } catch { /* see wasSeen */ }
}

/**
 * Year recap on the dashboard, for the owner only (decided by the page): a popup
 * once per shop and year on this browser, and a banner that stays to open it again.
 * Renders nothing when the shop has too little data for a recap.
 */
export function RecapPromo({ shopId, homePath }: { shopId: string; homePath: string }) {
  // Same key as RecapClient, so the recap opens without loading again
  const { data } = useQuery<Recap>({
    queryKey: ['reports-recap', shopId, 'default'],
    queryFn: async () => {
      const res = await fetch(`/api/shops/${shopId}/reports/recap`)
      if (!res.ok) throw new Error('recap')
      return res.json()
    },
    staleTime: 600_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
  if (!data?.eligible) return null
  return <RecapPromoView recap={data} shopId={shopId} href={`${homePath === '/' ? '' : homePath}/reports/recap?from=home`} />
}

export function RecapPromoView({ recap, shopId, href }: { recap: Extract<Recap, { eligible: true }>; shopId: string; href: string }) {
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const key = seenKey(shopId, recap.year)
  const [popup, setPopup] = useState(false)
  const look = recapLook(recap.theme)
  const gradient = `linear-gradient(120deg, ${look.v}, ${look.v2})`

  useEffect(() => { if (!wasSeen(key)) setPopup(true) }, [key])
  useEffect(() => { if (popup) dialog.current?.showModal() }, [popup])

  // Fires for the buttons, Escape and a click on the backdrop alike
  const onClose = () => { markSeen(key); setPopup(false) }
  const openRecap = () => { markSeen(key); router.push(href) }

  return (
    <>
      <button
        type="button"
        onClick={openRecap}
        className="group relative flex w-full items-center gap-4 overflow-hidden rounded-2xl px-5 py-4 text-left text-white shadow-sm"
        style={{ background: gradient }}
      >
        <span className="pointer-events-none absolute inset-y-0 right-0 w-2/3 opacity-60 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: pattern(look, 'vivid', 1) }} />
        <span className="relative hidden h-16 w-[86px] shrink-0 sm:block [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: illustration(look) }} />
        <span className="relative min-w-0 flex-1">
          <span className="block text-base font-bold">Tổng kết năm {recap.year}</span>
          <span className="block text-sm text-white/90">Nhìn lại một năm bán hàng và tải ảnh để chia sẻ.</span>
        </span>
        <span className="relative flex shrink-0 items-center gap-1 rounded-full bg-white px-4 py-2 text-xs font-bold" style={{ color: look.v }}>
          Xem lại <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </span>
      </button>

      {popup && (
        <dialog
          ref={dialog}
          onClose={onClose}
          onClick={(e) => { if (e.target === dialog.current) dialog.current?.close() }}
          aria-labelledby="recap-promo-title"
          className="m-auto w-[min(440px,calc(100vw-2rem))] overflow-hidden rounded-3xl bg-white p-0 shadow-2xl backdrop:bg-slate-900/50"
        >
          <div className="relative h-56 overflow-hidden" style={{ background: gradient }}>
            <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: pattern(look, 'vivid', 0) }} />
            <div className="absolute inset-x-0 bottom-0 top-4 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: illustration(look, { disc: '#ffffff38', confetti: true }) }} />
            <button type="button" onClick={() => dialog.current?.close()} aria-label="Đóng" className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/20 text-white hover:bg-black/35">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <div className="px-7 pb-7 pt-6 text-center">
            <h2 id="recap-promo-title" className="text-xl font-extrabold text-slate-800">Tổng kết năm {recap.year} đã sẵn sàng</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-500">
              Cùng nhìn lại những con số đáng nhớ trong năm, rồi tải ảnh về chia sẻ với mọi người.
            </p>
            <div className="mt-6 flex items-center justify-center gap-2">
              <button type="button" onClick={() => dialog.current?.close()} className="h-11 rounded-xl px-5 text-sm font-semibold text-slate-500 hover:bg-slate-50">
                Để sau
              </button>
              <button type="button" autoFocus onClick={openRecap} className="h-11 rounded-xl px-6 text-sm font-bold text-white" style={{ background: look.v }}>
                Xem ngay
              </button>
            </div>
          </div>
        </dialog>
      )}
    </>
  )
}
