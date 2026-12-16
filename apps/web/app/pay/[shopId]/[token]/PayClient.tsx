'use client'
import { useEffect, useState } from 'react'
import { VietQRPreview } from '@/app/components/ui/VietQRPreview'
import { saveQrCard } from '@/lib/pos/qrCard'

interface PublicRequest {
  shop_name: string
  kind: 'order' | 'debt'
  code: string
  transfer_content?: string
  order_no: string | null
  amount: number
  paid_amount: number
  remaining: number
  status: 'pending' | 'partially_paid' | 'paid' | 'cancelled' | 'expired'
  bank: { bank_name: string; account_number: string; account_name: string; qr_template: string } | null
}

function SaveQrButton({ bank, amount, content }: { bank: NonNullable<PublicRequest['bank']>; amount: number; content: string }) {
  const [state, setState] = useState<'' | 'busy' | 'done' | 'error'>('')
  return (
    <button
      type="button"
      disabled={state === 'busy'}
      onClick={async () => {
        setState('busy')
        try {
          await saveQrCard(bank, amount, content)
          setState('done')
          setTimeout(() => setState(''), 2500)
        } catch {
          setState('error')
        }
      }}
      className="mt-3 w-full rounded-xl border border-primary/30 py-2.5 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
    >
      {state === 'busy' ? 'Đang tạo ảnh…' : state === 'done' ? 'Đã lưu ảnh QR' : state === 'error' ? 'Chưa lưu được, thử lại' : 'Tải ảnh QR'}
    </button>
  )
}

const vnd = (v: number) => `${Number(v || 0).toLocaleString('vi-VN')}đ`

function CopyRow({ label, value, display }: { label: string; value: string; display?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-t border-slate-100 first:border-t-0">
      <span className="text-xs text-slate-500">{label}</span>
      <button
        type="button"
        onClick={() => {
          navigator.clipboard?.writeText(value).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
        className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 hover:text-primary"
      >
        <span className="tabular-nums">{display ?? value}</span>
        <span className="text-[10px] font-medium text-primary">{copied ? 'Đã copy' : 'Copy'}</span>
      </button>
    </div>
  )
}

export default function PayClient({ shopId, token }: { shopId: string; token: string }) {
  const [data, setData] = useState<PublicRequest | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const res = await fetch(`/api/public/pay/${encodeURIComponent(shopId)}/${encodeURIComponent(token)}`, { cache: 'no-store' })
        const body = await res.json()
        if (!alive) return
        if (!res.ok) {
          setError(body?.error || 'Không tìm thấy yêu cầu thanh toán')
          return
        }
        setData(body)
        setError('')
        if (body.status === 'pending' || body.status === 'partially_paid') timer = setTimeout(load, 5000)
      } catch {
        if (alive) timer = setTimeout(load, 8000)
      }
    }
    load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [shopId, token])

  if (error) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm w-full rounded-2xl bg-white border border-slate-200 p-6 text-center">
          <p className="text-sm font-semibold text-slate-900">{error}</p>
          <p className="mt-1 text-xs text-slate-500">Vui lòng liên hệ cửa hàng để nhận link thanh toán mới.</p>
        </div>
      </main>
    )
  }
  if (!data) {
    return <main className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">Đang tải…</main>
  }

  const open = data.status === 'pending' || data.status === 'partially_paid'
  const payNow = data.status === 'partially_paid' ? data.remaining : data.amount
  const title = data.kind === 'order' ? `Thanh toán đơn ${data.order_no ?? ''}` : 'Thanh toán công nợ'

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-sm space-y-4">
        <div className="text-center">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{data.shop_name}</p>
          <h1 className="mt-1 text-lg font-semibold text-slate-900">{title}</h1>
        </div>

        {data.status === 'paid' && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-center">
            <p className="text-base font-semibold text-emerald-700">Đã thanh toán</p>
            <p className="mt-1 text-sm text-emerald-700/80">Cửa hàng đã nhận {vnd(data.paid_amount)}. Cảm ơn Quý khách!</p>
          </div>
        )}
        {(data.status === 'cancelled' || data.status === 'expired') && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center">
            <p className="text-sm font-semibold text-amber-800">
              {data.status === 'cancelled' ? 'Yêu cầu thanh toán đã huỷ' : 'Yêu cầu thanh toán đã hết hạn'}
            </p>
            <p className="mt-1 text-xs text-amber-700">Vui lòng liên hệ cửa hàng để nhận mã mới.</p>
          </div>
        )}

        {open && data.bank && (
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <VietQRPreview
              bankCode={data.bank.bank_name}
              accountNumber={data.bank.account_number}
              accountName={data.bank.account_name}
              amount={payNow}
              addInfo={data.transfer_content || data.code}
              template="qr_only"
              hideFooter
              className="border-none shadow-none"
            />
            <SaveQrButton bank={data.bank} amount={payNow} content={data.transfer_content || data.code} />
            <p className="mt-1.5 text-center text-[11px] text-slate-500">Lưu ảnh rồi mở app ngân hàng, chọn quét QR từ ảnh.</p>
            <div className="mt-3">
              <CopyRow label="Số tiền" value={String(payNow)} display={vnd(payNow)} />
              <CopyRow label="Nội dung chuyển khoản" value={data.transfer_content || data.code} />
              <CopyRow label="Số tài khoản" value={data.bank.account_number} />
              <div className="flex items-center justify-between py-2 border-t border-slate-100">
                <span className="text-xs text-slate-500">Chủ tài khoản</span>
                <span className="text-sm font-semibold uppercase text-slate-900">{data.bank.account_name}</span>
              </div>
            </div>
            {data.status === 'partially_paid' && (
              <p className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800">
                Đã nhận {vnd(data.paid_amount)} / {vnd(data.amount)}. Quý khách có thể chuyển phần còn lại với cùng nội dung chuyển khoản.
              </p>
            )}
            <div className="mt-3 border-t border-slate-200 pt-3 space-y-1.5 text-center text-xs leading-relaxed text-slate-500">
              <p>
                Quý khách vui lòng giữ nguyên <strong className="text-slate-700">nội dung chuyển khoản</strong>. Sau khi nhận thanh toán, trang này sẽ tự cập nhật trạng thái.
              </p>
              <p>
                Nếu đã thanh toán nhưng trạng thái chưa thay đổi, vui lòng liên hệ{' '}
                <strong className="text-slate-700">{data.shop_name}</strong>.
              </p>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
