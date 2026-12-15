'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { SlideOver } from './SlideOver'
import { NumberInput } from './NumberInput'
import { VietQRPreview } from './VietQRPreview'
import {
  cancelPaymentRequest, createPaymentRequest, fetchPaymentRequest, paymentShareUrl, toVnd,
  type FundDTO, type PaymentRequestDTO,
} from '@/lib/pos/paymentRequestClient'

interface Props {
  open: boolean
  onClose: () => void
  shopId: string
  customer: Record<string, string> | null
  funds: Record<string, any>[]
  onPaid?: () => void
}

/**
 * "QR thu nợ": creates a payment request for the customer's debt. The customer can pay it in
 * several transfers; money is spread FIFO over the unpaid orders and any excess goes to the
 * customer's prepaid balance (server side).
 */
export function DebtQrSlideOver({ open, onClose, shopId, customer, funds, onPaid }: Props) {
  const debt = Number(customer?.debt_amount || 0)
  const bankFunds = funds.filter((f) => f.type === 'bank' && f.account_number)
  const [amount, setAmount] = useState<number>(debt)
  const [fundId, setFundId] = useState<string>('')
  const [creating, setCreating] = useState(false)
  const [request, setRequest] = useState<PaymentRequestDTO | null>(null)
  const [fund, setFund] = useState<FundDTO | null>(null)

  useEffect(() => {
    if (!open) return
    setAmount(debt)
    setRequest(null)
    setFund(null)
    setFundId((bankFunds.find((f) => f.is_default === 'TRUE') || bankFunds[0])?.id || '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer?.customer_id])

  // Follow the request while the panel is open
  useEffect(() => {
    if (!open || !request || request.status === 'paid' || request.status === 'cancelled') return
    const t = setInterval(async () => {
      const d = await fetchPaymentRequest(shopId, request.id)
      if (!d) return
      if (d.request.paid_amount !== request.paid_amount) {
        toast.success(`Đã nhận ${toVnd(Number(d.request.paid_amount) - Number(request.paid_amount))} từ ${customer?.name || 'khách'}`)
        onPaid?.()
      }
      setRequest(d.request)
    }, 4000)
    return () => clearInterval(t)
  }, [open, request, shopId, customer?.name, onPaid])

  async function handleCreate() {
    if (!customer) return
    setCreating(true)
    try {
      const r = await createPaymentRequest(shopId, { kind: 'debt', customer_id: customer.customer_id, amount, fund_id: fundId || undefined })
      setRequest(r.request)
      setFund(r.fund)
    } catch (e: any) {
      toast.error(e?.message || 'Không tạo được QR thu nợ')
    } finally {
      setCreating(false)
    }
  }

  async function handleCancel() {
    if (!request) return
    try {
      await cancelPaymentRequest(shopId, request.id)
      toast.info('Đã huỷ QR thu nợ')
      setRequest(null)
    } catch (e: any) {
      toast.error(e?.message || 'Không huỷ được')
    }
  }

  const paid = Number(request?.paid_amount || 0)
  const total = Number(request?.amount || 0)
  const remaining = Math.max(0, total - paid)

  return (
    <SlideOver open={open} onClose={onClose} title={`QR thu nợ · ${customer?.name || ''}`} width={420}>
      {!request ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-red-100 bg-red-50/50 p-3">
            <p className="text-xs text-red-600/80">Dư nợ hiện tại</p>
            <p className="text-xl font-bold text-red-600">{toVnd(debt)}</p>
          </div>
          <NumberInput label="Số tiền trên QR" value={amount} onChange={(v) => setAmount(Number(v) || 0)} min={1} max={debt} suffix="đ" />
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Tài khoản nhận</span>
            <select
              value={fundId}
              onChange={(e) => setFundId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            >
              {bankFunds.length === 0 && <option value="">Chưa có quỹ ngân hàng có số tài khoản</option>}
              {bankFunds.map((f) => (
                <option key={f.id} value={f.id}>{f.name} · {f.bank_name} {String(f.account_number).slice(-4)}</option>
              ))}
            </select>
          </label>
          <p className="text-xs text-slate-500">
            Khách có thể chuyển nhiều lần với cùng mã. Tiền được trừ vào các hoá đơn nợ cũ nhất trước; chuyển dư sẽ ghi vào tài khoản trả trước của khách.
          </p>
          <button
            type="button"
            onClick={handleCreate}
            disabled={creating || amount <= 0 || amount > debt || bankFunds.length === 0}
            className="w-full rounded-xl bg-primary py-2.5 text-sm font-bold text-white disabled:opacity-50 cursor-pointer"
          >
            {creating ? 'Đang tạo…' : 'Tạo QR thu nợ'}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {request.status === 'paid' ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center">
              <p className="font-semibold text-emerald-700">Đã thu đủ {toVnd(paid)}</p>
            </div>
          ) : (
            <>
              <VietQRPreview
                bankCode={fund?.bank_name || ''}
                accountNumber={fund?.account_number || ''}
                accountName={fund?.account_name || ''}
                amount={request.status === 'partially_paid' ? remaining : total}
                addInfo={request.code}
                template="qr_only"
                hideFooter
              />
              <div className="rounded-xl border border-slate-200 p-3 text-sm space-y-1">
                <div className="flex justify-between"><span className="text-slate-500">Nội dung CK</span><span className="font-mono font-bold">{request.code}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Số tiền</span><span className="font-bold">{toVnd(total)}</span></div>
                {paid > 0 && <div className="flex justify-between text-amber-700"><span>Đã nhận</span><span className="font-bold">{toVnd(paid)}</span></div>}
              </div>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(paymentShareUrl(shopId, request.share_token))
              toast.success('Đã sao chép link thanh toán, gửi cho khách qua Zalo/SMS')
            }}
            className="w-full rounded-xl border border-primary/30 py-2 text-sm font-semibold text-primary hover:bg-primary/5 cursor-pointer"
          >
            Sao chép link thanh toán gửi khách
          </button>
          {request.status !== 'paid' && (
            <button type="button" onClick={handleCancel} className="w-full rounded-xl border border-red-200 py-2 text-sm font-semibold text-red-600 hover:bg-red-50 cursor-pointer">
              Huỷ QR này
            </button>
          )}
        </div>
      )}
    </SlideOver>
  )
}
