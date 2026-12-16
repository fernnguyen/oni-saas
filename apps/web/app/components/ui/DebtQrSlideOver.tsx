'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { SlideOver } from './SlideOver'
import { NumberInput } from './NumberInput'
import { PaymentQrShare } from './PaymentQrShare'
import { toVnd } from '@/lib/pos/paymentRequestClient'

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
  useEffect(() => {
    if (!open) return
    setAmount(debt)
    setFundId((bankFunds.find((f) => f.is_default === 'TRUE') || bankFunds[0])?.id || '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer?.customer_id])

  return (
    <SlideOver open={open} onClose={onClose} title={`QR thu nợ · ${customer?.name || ''}`} width={420}>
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
        {customer && amount > 0 && amount <= debt && (
          <PaymentQrShare
            shopId={shopId}
            kind="debt"
            customerId={customer.customer_id}
            customerName={customer.name}
            amount={amount}
            fundId={fundId}
            onPaid={(r) => {
              toast.success(`Đã nhận tiền từ ${customer.name || 'khách'}`)
              onPaid?.()
              if (r.status === 'paid') onClose()
            }}
          />
        )}
      </div>
    </SlideOver>
  )
}
