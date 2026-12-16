'use client'

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Copy, Image as ImageIcon, Link2, QrCode, X } from 'lucide-react'
import { VietQRPreview } from './VietQRPreview'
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
  const onPaidRef = useRef(onPaid)
  onPaidRef.current = onPaid

  // A different amount, order or account needs a new QR
  const paramsKey = `${kind}|${orderId || ''}|${customerId || ''}|${amount}|${fundId}`
  useEffect(() => { setRequest(null); setFund(null) }, [paramsKey])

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
      const url = paymentShareUrl(shopId, request.share_token)
      const who = customerName ? `${customerName} ơi, ` : ''
      await navigator.clipboard.writeText(`${who}mời quét QR hoặc mở link để chuyển khoản ${toVnd(remaining)}: ${url}`)
      toast.success('Đã sao chép link thanh toán, dán vào Zalo / SMS để gửi khách')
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
      <button
        type="button"
        onClick={handleCreate}
        disabled={creating || amount <= 0 || !fundId}
        className={`w-full rounded-xl border border-primary/30 bg-white py-2.5 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer ${className}`}
      >
        <QrCode className="w-4 h-4" />
        {creating ? 'Đang tạo QR…' : `Tạo QR ${toVnd(amount)} gửi khách`}
      </button>
    )
  }

  if (request.status === 'paid') {
    return (
      <div className={`rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-center text-sm font-semibold text-emerald-700 ${className}`}>
        Khách đã chuyển đủ {toVnd(paid)}, ONI đã tự ghi sổ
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
        <div className="flex justify-between gap-2"><span className="text-slate-500">Nội dung CK</span><span className="font-mono font-bold text-slate-800">{content}</span></div>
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
      <p className="text-[11px] text-slate-500 flex items-start gap-1">
        <Copy className="w-3 h-3 mt-0.5 shrink-0" />
        Khách chuyển khoản đúng nội dung thì ONI tự gạch nợ, không cần bấm xác nhận. QR dùng được 30 ngày.
      </p>
      <button type="button" onClick={handleCancel}
        className="w-full text-[11px] font-semibold text-red-600 hover:underline flex items-center justify-center gap-1 cursor-pointer">
        <X className="w-3 h-3" /> Huỷ QR này
      </button>
    </div>
  )
}
