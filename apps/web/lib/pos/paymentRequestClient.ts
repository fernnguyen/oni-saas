// Client helpers for payment requests (QR thu tiền đơn / thu nợ). Server side:
// apps/web/lib/server/paymentRequests/service.ts

export interface PaymentRequestDTO {
  id: string
  kind: 'order' | 'debt'
  code: string
  order_id: string | null
  order_no: string | null
  customer_id: string | null
  customer_name: string | null
  amount: string
  paid_amount: string
  fund_id: string | null
  status: 'pending' | 'partially_paid' | 'paid' | 'cancelled'
  share_token: string
  expires_at: string
}

/** What the customer transfers with: the order number for an order QR (readable on the invoice and the
 *  bank statement), the ONI code for a debt QR. Mirrors transferContentOf on the server. */
export function transferContentOf(r: { kind: string; code: string; order_no?: string | null }): string {
  return r.kind === 'order' && r.order_no ? r.order_no : r.code
}

export interface FundDTO {
  id: string
  name: string
  bank_name: string
  account_number: string
  account_name: string
  qr_template: string
}

export async function createPaymentRequest(
  shopId: string,
  body: { kind: 'order' | 'debt'; order_id?: string; customer_id?: string; amount?: number; fund_id?: string; share?: boolean },
): Promise<{ request: PaymentRequestDTO; fund: FundDTO | null; reused: boolean }> {
  const res = await fetch(`/api/shops/${shopId}/payment-requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data?.error || 'Không tạo được QR thanh toán'), { code: data?.code, status: res.status })
  return data
}

export async function fetchPaymentRequest(shopId: string, id: string) {
  const res = await fetch(`/api/shops/${shopId}/payment-requests/${id}`)
  if (!res.ok) return null
  return res.json() as Promise<{ request: PaymentRequestDTO; receipts: Array<{ amount: string; created_at: string }>; fund: FundDTO | null }>
}

export async function cancelPaymentRequest(shopId: string, id: string) {
  const res = await fetch(`/api/shops/${shopId}/payment-requests/${id}/cancel`, { method: 'POST' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || 'Không huỷ được yêu cầu')
  return data
}

/** Customer-facing link, served on the current host (tenant subdomain or main domain). */
export function paymentShareUrl(shopId: string, shareToken: string) {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return `${origin}/pay/${shopId}/${shareToken}`
}

export const toVnd = (v: number | string) => `${Number(v || 0).toLocaleString('vi-VN')}đ`

// ── iPhone bank notifications (P3): reports matched to a payment request, and acting on them ──

export interface BankSignalDTO {
  id: string
  device_name: string | null
  bank: string | null
  amount: string | null
  content: string | null
  match_status: 'unmatched' | 'suggested' | 'possible_duplicate' | 'confirmed' | 'rejected'
  match_reason: string | null
  payment_request_id: string | null
  received_at: string
}

export async function fetchRequestSignals(shopId: string, requestId: string): Promise<BankSignalDTO[]> {
  const res = await fetch(`/api/shops/${shopId}/bank-notify/signals?request_id=${encodeURIComponent(requestId)}&limit=20`)
  if (!res.ok) return []
  const json = await res.json().catch(() => ({}))
  return Array.isArray(json?.data) ? json.data : []
}

export async function confirmBankSignal(shopId: string, signalId: string, requestId?: string, note?: string) {
  const res = await fetch(`/api/shops/${shopId}/bank-notify/signals/${signalId}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(requestId ? { request_id: requestId } : {}), ...(note?.trim() ? { note: note.trim() } : {}) }),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error || 'Không xác nhận được')
  return json.data as { status: 'posted' | 'already_posted'; reason: string | null; request_status: string | null; order_fully_paid: boolean; excess: number; excess_to: string | null }
}

export async function rejectBankSignal(shopId: string, signalId: string, reason?: string) {
  const res = await fetch(`/api/shops/${shopId}/bank-notify/signals/${signalId}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error || 'Không bỏ qua được')
  return json.data
}

export async function reverseBankSignal(shopId: string, signalId: string, note?: string) {
  const res = await fetch(`/api/shops/${shopId}/bank-notify/signals/${signalId}/reverse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(note ? { note } : {}),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error || 'Không hoàn tác được')
  return json.data as { amount: number; request_status: string | null }
}
