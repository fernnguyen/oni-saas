'use client'

import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Image as ImageIcon, Link2, QrCode, X } from 'lucide-react'
import { VietQRPreview } from './VietQRPreview'
import { ConfirmDialog } from './ConfirmDialog'
import { BANKS } from '@/lib/constants/banks'
import {
  cancelPaymentRequest, createPaymentRequest, fetchPaymentRequest, paymentShareUrl, toVnd, transferContentOf,
  type FundDTO, type PaymentRequestDTO,
} from '@/lib/pos/paymentRequestClient'

interface Props {
  shopId: string
  /** 'order': the customer pays one order (transfer content = order number); 'debt': spread over old debts */
  kind: 'order' | 'debt'
  orderId?: string
  customerId?: string
  customerName?: string
  amount: number
  fundId: string
  /** Called whenever money comes in on this QR (fully paid or not) */
  onPaid?: (r: PaymentRequestDTO) => void
  className?: string
}

export interface AutoClearStatus {
  mode: 'sepay' | 'iphone' | 'none'
  auto: boolean
  auto_max_amount: number | null
  devices: number
}

/** Whether this branch posts QR transfers by itself (SePay, or iPhone with auto-post on) */
export function useAutoClearStatus(shopId: string) {
  return useQuery({
    queryKey: ['auto-clear-status', shopId],
    queryFn: async (): Promise<AutoClearStatus | null> => {
      const res = await fetch(`/api/shops/${shopId}/payment-requests/auto-status`)
      if (!res.ok) return null
      return (await res.json()).data
    },
    staleTime: 60_000,
    enabled: !!shopId,
  })
}

/** Will a transfer of this amount be posted with nobody confirming it? */
export function clearsAutomatically(s: AutoClearStatus | null | undefined, amount: number): boolean {
  if (!s) return false
  if (s.mode === 'sepay') return true
  return s.mode === 'iphone' && s.auto && s.devices > 0 && (!s.auto_max_amount || amount <= s.auto_max_amount)
}

/** Plain explanation under the QR, so nobody assumes ONI clears the debt when it will not */
export function AutoClearNotice({ status, amount }: { status: AutoClearStatus | null | undefined; amount: number }) {
  if (!status) return null
  if (clearsAutomatically(status, amount)) {
    return (
      <p className="text-[11px] text-emerald-700 flex items-start gap-1">
        <CheckCircle2 className="w-3.5 h-3.5 mt-px shrink-0" />
        ONI sẽ gạch nợ tự động khi nhận được chuyển khoản đúng nội dung QR.
      </p>
    )
  }
  let why = 'Chi nhánh chưa bật đối soát tự động (SePay hoặc iPhone).'
  if (status.mode === 'iphone' && status.devices === 0) why = 'Chi nhánh dùng iPhone để đối soát nhưng chưa có iPhone nào đang kết nối.'
  else if (status.mode === 'iphone' && !status.auto) why = 'Chi nhánh đang để duyệt tay thông báo chuyển khoản.'
  else if (status.mode === 'iphone' && status.auto_max_amount && amount > status.auto_max_amount) {
    why = `Số tiền vượt ngưỡng tự ghi sổ ${toVnd(status.auto_max_amount)}.`
  }
  const what = status.mode === 'iphone' && status.devices > 0
    ? 'Khi tiền về, cần xác nhận ở Tài chính › Đối soát chuyển khoản.'
    : 'ONI sẽ không tự gạch nợ: khi khách đã chuyển khoản, bạn cần bấm Xác nhận thu nợ. Bật trong Cài đặt › Đối soát tự động.'
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800 flex items-start gap-1.5">
      <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
      <span><b>{why}</b> {what}</span>
    </div>
  )
}

function vietQrUrl(fund: FundDTO, amount: number, content: string, ext: 'png' | 'svg' = 'png') {
  const q = new URLSearchParams()
  if (amount > 0) q.set('amount', String(amount))
  if (content) q.set('addInfo', content)
  if (fund.account_name) q.set('accountName', fund.account_name)
  return `https://img.vietqr.io/image/${fund.bank_name}-${fund.account_number}-qr_only.${ext}?${q.toString()}`
}

function bankLabel(code: string) {
  const t = String(code || '').trim().toUpperCase()
  const b = (BANKS as any[]).find((x) => [x.code, x.shortName, x.short_name].some((v) => String(v || '').toUpperCase() === t))
  return b?.shortName || code
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Không tải được ảnh QR'))
    img.src = src
  })
}

/** QR + amount + transfer content on a white card, as a PNG ready to paste into Zalo / Messenger */
async function renderQrCard(fund: FundDTO, amount: number, content: string): Promise<Blob> {
  // vietqr.io serves the SVG with CORS; drawing it from a blob URL keeps the canvas exportable
  const svg = await fetch(vietQrUrl(fund, amount, content, 'svg')).then((r) => {
    if (!r.ok) throw new Error('Không tải được ảnh QR')
    return r.blob()
  })
  const url = URL.createObjectURL(svg)
  try {
    const img = await loadImage(url)
    const W = 640, QR = 560, pad = 40
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = pad + QR + 150
    const g = canvas.getContext('2d')!
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.imageSmoothingEnabled = false
    g.drawImage(img, (W - QR) / 2, pad, QR, QR)
    g.textAlign = 'center'
    g.fillStyle = '#0f172a'
    g.font = 'bold 36px system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    g.fillText(toVnd(amount), W / 2, pad + QR + 52)
    g.fillStyle = '#334155'
    g.font = '26px system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    g.fillText(`Nội dung CK: ${content}`, W / 2, pad + QR + 92)
    g.fillStyle = '#64748b'
    g.font = '22px system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    g.fillText(`${bankLabel(fund.bank_name)} · ${fund.account_number} · ${fund.account_name || ''}`.trim(), W / 2, pad + QR + 126)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không tạo được ảnh'))), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Shared "send a QR to the customer" block: creates the payment request (same rules as the POS QR:
 * order number for one order, ONI code for debt), then offers Copy link / Copy QR picture.
 * Money that comes in is posted by SePay / the iPhone automatically; this block only follows it.
 */
export function PaymentQrShare({ shopId, kind, orderId, customerId, customerName, amount, fundId, onPaid, className = '' }: Props) {
  const [creating, setCreating] = useState(false)
  const [copying, setCopying] = useState<'' | 'link' | 'image'>('')
  const [request, setRequest] = useState<PaymentRequestDTO | null>(null)
  const [fund, setFund] = useState<FundDTO | null>(null)
  const { data: autoStatus } = useAutoClearStatus(shopId)
  const onPaidRef = useRef(onPaid)
  onPaidRef.current = onPaid

  const [lookingUp, setLookingUp] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)

  // A QR already sent for this customer / order (and account) is shown again when the panel reopens,
  // so nobody creates a second one by mistake. A different amount does not hide it: cancel it first.
  const targetKey = `${kind}|${orderId || ''}|${customerId || ''}|${fundId}`
  useEffect(() => {
    let gone = false
    setRequest(null)
    setFund(null)
    const target = kind === 'order' ? orderId : customerId
    if (!target || !fundId) return
    setLookingUp(true)
    ;(async () => {
      try {
        const q = kind === 'order' ? `order_id=${encodeURIComponent(target)}` : `customer_id=${encodeURIComponent(target)}`
        const res = await fetch(`/api/shops/${shopId}/payment-requests?open=1&limit=20&${q}`)
        if (!res.ok) return
        const rows: PaymentRequestDTO[] = (await res.json()).data || []
        const hit = rows.find((r) => r.kind === kind && r.fund_id === fundId && (kind !== 'order' || r.order_id === orderId))
        if (!hit || gone) return
        const d = await fetchPaymentRequest(shopId, hit.id)
        if (d && !gone) { setRequest(d.request); setFund(d.fund) }
      } catch { /* no lookup: the create button stays */ } finally {
        if (!gone) setLookingUp(false)
      }
    })()
    return () => { gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, shopId])

  // Follow the QR while it is shown
  useEffect(() => {
    if (!request || request.status === 'paid' || request.status === 'cancelled') return
    const t = setInterval(async () => {
      const d = await fetchPaymentRequest(shopId, request.id).catch(() => null)
      if (!d) return
      if (Number(d.request.paid_amount) !== Number(request.paid_amount)) onPaidRef.current?.(d.request)
      setRequest(d.request)
    }, 5000)
    return () => clearInterval(t)
  }, [request, shopId])

  async function handleCreate() {
    setCreating(true)
    try {
      const r = await createPaymentRequest(shopId, {
        kind,
        order_id: kind === 'order' ? orderId : undefined,
        customer_id: kind === 'debt' ? customerId : undefined,
        amount,
        fund_id: fundId || undefined,
        share: true,
      })
      setRequest(r.request)
      setFund(r.fund)
    } catch (e: any) {
      toast.error(e?.message || 'Không tạo được QR')
    } finally {
      setCreating(false)
    }
  }

  async function handleCancel() {
    if (!request) return
    setConfirmCancel(false)
    try {
      await cancelPaymentRequest(shopId, request.id)
      setRequest(null)
      toast.info('Đã huỷ QR')
    } catch (e: any) {
      toast.error(e?.message || 'Không huỷ được QR')
    }
  }

  const paid = Number(request?.paid_amount || 0)
  const total = Number(request?.amount || 0)
  const remaining = Math.max(0, total - paid)
  const content = request ? transferContentOf(request) : ''

  async function copyLink() {
    if (!request) return
    setCopying('link')
    try {
      await navigator.clipboard.writeText(paymentShareUrl(shopId, request.share_token))
      toast.success('Đã sao chép link thanh toán')
    } catch {
      toast.error('Trình duyệt không cho sao chép, hãy thử lại')
    } finally {
      setCopying('')
    }
  }

  async function copyImage() {
    if (!request || !fund) return
    setCopying('image')
    const blob = renderQrCard(fund, remaining, content)
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        // Safari wants the promise handed over inside the click
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
        toast.success('Đã sao chép ảnh QR, dán vào Zalo / Messenger để gửi khách')
      } else {
        throw new Error('no-clipboard-image')
      }
    } catch {
      // No image clipboard (some browsers): save the picture instead
      try {
        const b = await blob
        const a = document.createElement('a')
        a.href = URL.createObjectURL(b)
        a.download = `QR-${content}.png`
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 2000)
        toast.success('Trình duyệt không sao chép được ảnh, đã tải ảnh QR về máy')
      } catch (e: any) {
        toast.error(e?.message || 'Không tạo được ảnh QR')
      }
    } finally {
      setCopying('')
    }
  }

  if (!request) {
    return (
      <div className={`space-y-2 ${className}`}>
      <button
        type="button"
        onClick={handleCreate}
        disabled={creating || lookingUp || amount <= 0 || !fundId}
        className="w-full rounded-xl border border-primary/30 bg-white py-2.5 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <QrCode className="w-4 h-4" />
        {creating ? 'Đang tạo QR…' : lookingUp ? 'Đang kiểm tra QR đã gửi…' : `Tạo QR ${toVnd(amount)} gửi khách`}
      </button>
      <AutoClearNotice status={autoStatus} amount={amount} />
      </div>
    )
  }

  if (request.status === 'paid') {
    return (
      <div className={`rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-center text-sm font-semibold text-emerald-700 ${className}`}>
        Khách đã chuyển đủ {toVnd(paid)}, ONI đã ghi sổ
      </div>
    )
  }

  return (
    <div className={`rounded-xl border border-slate-200 bg-white p-3 space-y-3 ${className}`}>
      {fund && (
        <VietQRPreview
          bankCode={fund.bank_name}
          accountNumber={fund.account_number}
          accountName={fund.account_name}
          amount={remaining}
          addInfo={content}
          template="qr_only"
          hideFooter
          className="!p-2 max-w-[200px]"
        />
      )}
      <div className="text-xs space-y-1">
        <div className="flex justify-between gap-2"><span className="text-slate-500">Nội dung CK</span><span className="font-bold tabular-nums text-slate-800">{content}</span></div>
        <div className="flex justify-between gap-2"><span className="text-slate-500">Số tiền</span><span className="font-bold text-slate-800">{toVnd(remaining)}</span></div>
        {paid > 0 && <div className="flex justify-between gap-2 text-amber-700"><span>Đã nhận</span><span className="font-bold">{toVnd(paid)}</span></div>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={copyLink} disabled={!!copying}
          className="rounded-lg border border-slate-200 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer">
          <Link2 className="w-3.5 h-3.5" />{copying === 'link' ? 'Đang chép…' : 'Sao chép link'}
        </button>
        <button type="button" onClick={copyImage} disabled={!!copying}
          className="rounded-lg border border-slate-200 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer">
          <ImageIcon className="w-3.5 h-3.5" />{copying === 'image' ? 'Đang tạo ảnh…' : 'Sao chép ảnh QR'}
        </button>
      </div>
      {total !== amount && (
        <p className="text-[11px] text-slate-600 rounded-lg bg-slate-50 px-2.5 py-1.5">
          QR này đã tạo với số tiền {toVnd(total)}. Muốn đổi số tiền, hãy huỷ QR này rồi tạo QR mới.
        </p>
      )}
      <AutoClearNotice status={autoStatus} amount={remaining} />
      <p className="text-[11px] text-slate-500">QR dùng được 30 ngày; khách có thể chuyển nhiều lần với cùng nội dung.</p>
      <button type="button" onClick={() => setConfirmCancel(true)}
        className="w-full text-[11px] font-semibold text-red-600 hover:underline flex items-center justify-center gap-1 cursor-pointer">
        <X className="w-3 h-3" /> Huỷ QR này
      </button>
      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={handleCancel}
        title="Huỷ QR đã gửi khách?"
        description="Sau khi huỷ, nếu khách vẫn chuyển khoản theo QR này, ONI sẽ không tự gạch nợ. Bạn sẽ phải đối chiếu và gạch nợ bằng tay."
        confirmLabel="Huỷ QR"
        cancelLabel="Giữ QR"
        variant="danger"
      />
    </div>
  )
}
