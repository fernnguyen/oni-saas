import { createHash, createHmac, timingSafeEqual } from 'crypto'
import type { IDataConnector, TransactionClient } from '@oni/adapters'

/**
 * SePay bank-transfer webhook: pure helpers + the posting step.
 *
 * Posting is idempotent on a key derived from the SePay transaction (`id`, else the bank
 * reference, else a hash of the raw body): the payment row's primary key is that key, so a
 * retried or replayed webhook can never credit the order, the fund or the cashbook twice.
 * On Postgres everything runs in one transaction with row locks and in-SQL increments.
 */

export interface SepayShopSettings {
  sepay_auth_method?: string | null
  sepay_webhook_token?: string | null
  sepay_api_key?: string | null
  sepay_hmac_key?: string | null
}

export type AuthResult = { ok: true } | { ok: false; reason: string }

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

/**
 * The shop was already resolved by `?token=`, so the token itself is proven. `api_key` and
 * `hmac` add a second factor that MUST be configured: an empty key is a misconfiguration and is
 * refused instead of silently letting every request through.
 */
export function verifySepayAuth(
  settings: SepayShopSettings,
  headers: { get(name: string): string | null },
  rawBody: string,
): AuthResult {
  const method = settings.sepay_auth_method || 'token_query'
  if (method === 'token_query') return { ok: true }

  if (method === 'api_key') {
    const expected = (settings.sepay_api_key || '').trim()
    if (!expected) return { ok: false, reason: 'API key auth selected but no API key is configured' }
    // SePay sends "Authorization: Apikey <key>"; "Bearer <key>" is kept for custom senders.
    const m = /^(?:apikey|bearer)\s+(.+)$/i.exec((headers.get('authorization') || '').trim())
    if (!m || !safeEqual(m[1].trim(), expected)) return { ok: false, reason: 'API key mismatch' }
    return { ok: true }
  }

  if (method === 'hmac') {
    const key = settings.sepay_hmac_key || ''
    if (!key) return { ok: false, reason: 'HMAC auth selected but no HMAC key is configured' }
    const received = (headers.get('x-sepay-signature') || '').trim().toLowerCase()
    const computed = createHmac('sha256', key).update(rawBody).digest('hex')
    if (!received || !safeEqual(received, computed)) return { ok: false, reason: 'HMAC signature mismatch' }
    return { ok: true }
  }

  return { ok: false, reason: `Unknown auth method ${method}` }
}

export interface SepayTransfer {
  /** Stable idempotency key for this bank transaction */
  txKey: string
  /** Bank / SePay reference shown to staff */
  reference: string
  gateway: string
  accountNumber: string
  amount: number
  direction: 'in' | 'out'
  content: string
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : NaN
}

export function parseSepayPayload(body: any, rawBody: string): SepayTransfer {
  const content = String(body?.transactionContent ?? body?.content ?? '')
  const gateway = String(body?.gateway ?? '')
  const accountNumber = String(body?.accountNumber ?? body?.account_number ?? '').trim()

  let amount = 0
  let direction: 'in' | 'out' = 'in'
  const amountIn = num(body?.amountIn)
  const amountOut = num(body?.amountOut)
  if (amountIn > 0) {
    amount = amountIn
  } else if (amountOut > 0) {
    amount = amountOut
    direction = 'out'
  } else {
    const t = num(body?.transferAmount)
    amount = t > 0 ? t : 0
    direction = body?.transferType === 'out' ? 'out' : 'in'
  }

  const bankRef = String(body?.referenceCode ?? body?.referenceNumber ?? '').trim()
  const code = String(body?.code ?? '').trim()
  const sepayId = body?.id !== undefined && body?.id !== null ? String(body.id).trim() : ''

  let txKey: string
  if (sepayId) txKey = `id:${sepayId}`
  else if (bankRef) txKey = `ref:${gateway}:${bankRef}`
  else if (code) txKey = `code:${gateway}:${code}`
  else txKey = `body:${createHash('sha256').update(rawBody).digest('hex').slice(0, 32)}`

  return { txKey, reference: bankRef || code || sepayId, gateway, accountNumber, amount, direction, content }
}

/** Deterministic, id-safe payment primary key for a transfer */
export function sepayPaymentId(txKey: string): string {
  return `PAY-SEPAY-${createHash('sha256').update(txKey).digest('hex').slice(0, 24).toUpperCase()}`
}

export function extractOrderRef(content: string): string {
  const m = String(content).toUpperCase().match(/(ORD[-_A-Z0-9]+)/)
  return m ? m[1].trim() : ''
}

export interface Settlement {
  newPaid: number
  newDebt: number
  fullyPaid: boolean
  /** Amount received beyond what the order still owed (recorded, flagged, never lost) */
  overpaid: number
}

export function computeSettlement(totalAmount: number, paidAmount: number, transfer: number): Settlement {
  const total = Number.isFinite(totalAmount) ? totalAmount : 0
  const paid = Number.isFinite(paidAmount) ? paidAmount : 0
  const owed = Math.max(0, total - paid)
  const applied = Math.min(owed, transfer)
  const newPaid = paid + applied
  return {
    newPaid,
    newDebt: Math.max(0, total - newPaid),
    fullyPaid: newPaid >= total,
    overpaid: Math.max(0, transfer - owed),
  }
}

export interface PostInput {
  shopId: string
  orderId: string
  orderNo: string
  transfer: SepayTransfer
  paidAt: string
}

export type PostResult =
  | { kind: 'duplicate'; paymentId: string }
  | {
      kind: 'posted'
      paymentId: string
      settlement: Settlement
      fundId: string
      balanceAfter: string
      order: Record<string, any>
    }

export class SepayPostError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

function pickBankFund<T extends { type?: string; is_default?: string }>(funds: T[]): T | undefined {
  return (
    funds.find((f) => f.type === 'bank' && f.is_default === 'TRUE') ||
    funds.find((f) => f.type === 'bank') ||
    funds[0]
  )
}

const paymentNote = (t: SepayTransfer) => `Tự động gạch nợ SEPay: ${t.gateway} - TK ${t.accountNumber}`
const cashbookNote = (orderNo: string, s: Settlement) =>
  `Thanh toán chuyển khoản tự động SEPay cho đơn hàng ${orderNo}` +
  (s.overpaid > 0 ? ` (chuyển dư ${s.overpaid.toLocaleString('vi-VN')}đ, cần kiểm tra)` : '')

/** Postgres: one transaction, payment PK claims the transfer, row locks + in-SQL increments. */
export async function postSepayPaymentTx(tx: TransactionClient, input: PostInput): Promise<PostResult> {
  const { shopId, orderId, orderNo, transfer, paidAt } = input
  const tenantId = tx.tenantId ?? ''
  const paymentId = sepayPaymentId(transfer.txKey)

  const claimed = await tx.query(
    `INSERT INTO payments (id, tenant_id, branch_id, order_id, order_no, method, amount, reference_no, note, paid_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'bank_transfer', $6, $7, $8, $9::text, $9::timestamp, $9::timestamp)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [paymentId, tenantId, shopId, orderId, orderNo, String(transfer.amount), transfer.reference, paymentNote(transfer), paidAt],
  )
  if (claimed.length === 0) return { kind: 'duplicate', paymentId }

  const orders = await tx.query(
    `SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 AND branch_id = $3 FOR UPDATE`,
    [orderId, tenantId, shopId],
  )
  const order = orders[0]
  // Throwing rolls the payment claim back, so a later retry can still post.
  if (!order) throw new SepayPostError(404, `Order ${orderNo} not found in this branch`)

  const settlement = computeSettlement(num(order.total_amount), num(order.paid_amount), transfer.amount)
  await tx.query(
    `UPDATE orders SET paid_amount = $1, debt_amount = $2, status = $3, updated_at = $4::timestamp WHERE id = $5 AND tenant_id = $6`,
    [String(settlement.newPaid), String(settlement.newDebt), settlement.fullyPaid ? 'completed' : order.status, paidAt, orderId, tenantId],
  )

  const funds = await tx.query(
    `SELECT id, type, is_default FROM payment_funds WHERE tenant_id = $1 AND branch_id = $2 ORDER BY id`,
    [tenantId, shopId],
  )
  const fund = pickBankFund(funds)
  let balanceAfter = ''
  if (fund) {
    const updated = await tx.query(
      `UPDATE payment_funds
          SET current_balance = (COALESCE(NULLIF(current_balance, ''), '0')::numeric + $1::numeric)::text,
              updated_at = $2::timestamp
        WHERE id = $3 AND tenant_id = $4
        RETURNING current_balance`,
      [String(transfer.amount), paidAt, fund.id, tenantId],
    )
    balanceAfter = String(updated[0]?.current_balance ?? '')
  }

  await tx.query(
    `INSERT INTO cashbook (id, tenant_id, branch_id, type, amount, method, category, reference_id, reference_name, employee_id, note, fund_id, balance_after_transaction, created_at, updated_at)
     VALUES ($1, $2, $3, 'receipt', $4, 'bank_transfer', 'sales', $5, $6, $7, $8, $9, $10, $11::timestamp, $11::timestamp)`,
    [
      paymentId.replace(/^PAY-/, 'CB-'), tenantId, shopId, String(transfer.amount), orderId,
      order.customer_name || 'Khách lẻ', order.employee_id || '', cashbookNote(orderNo, settlement),
      fund?.id || '', balanceAfter, paidAt,
    ],
  )

  return { kind: 'posted', paymentId, settlement, fundId: fund?.id || '', balanceAfter, order }
}

/**
 * Connectors without transactions (Google Sheets, MySQL): best effort. The payment row is
 * written FIRST under the deterministic id so retries are recognised as duplicates; the
 * remaining writes are not atomic and a failure after the claim needs manual review (logged).
 */
export async function postSepayPaymentLegacy(
  connector: IDataConnector,
  input: PostInput & { order: Record<string, any> },
): Promise<PostResult> {
  const { shopId, orderId, orderNo, transfer, paidAt, order } = input
  const paymentId = sepayPaymentId(transfer.txKey)

  if (await connector.findById('payments', paymentId).catch(() => null)) {
    return { kind: 'duplicate', paymentId }
  }
  try {
    await connector.create('payments', {
      id: paymentId,
      order_id: orderId,
      order_no: orderNo,
      method: 'bank_transfer',
      amount: String(transfer.amount),
      reference_no: transfer.reference,
      note: paymentNote(transfer),
      paid_at: paidAt,
    })
  } catch (err: any) {
    // Lost a race against a concurrent delivery of the same transfer (unique PK)
    if (err?.code === '23505' || err?.code === 'ER_DUP_ENTRY') return { kind: 'duplicate', paymentId }
    throw err
  }

  const settlement = computeSettlement(num(order.total_amount), num(order.paid_amount), transfer.amount)
  await connector.update('orders', orderId, {
    paid_amount: String(settlement.newPaid),
    debt_amount: String(settlement.newDebt),
    status: settlement.fullyPaid ? 'completed' : String(order.status || ''),
  })

  const fundsRes = await connector.list('payment-funds', { filters: { branch_id: shopId }, limit: 100 })
  const fund = pickBankFund(fundsRes.data as Record<string, string>[])
  let balanceAfter = ''
  if (fund) {
    balanceAfter = String(num(fund.current_balance || '0') + transfer.amount)
    await connector.update('payment-funds', fund.id, { current_balance: balanceAfter })
  }

  await connector.create('cashbook', {
    type: 'receipt',
    amount: String(transfer.amount),
    method: 'bank_transfer',
    category: 'sales',
    reference_id: orderId,
    reference_name: order.customer_name || 'Khách lẻ',
    note: cashbookNote(orderNo, settlement),
    employee_id: order.employee_id || '',
    branch_id: shopId,
    fund_id: fund?.id || '',
    balance_after_transaction: balanceAfter,
  })

  return { kind: 'posted', paymentId, settlement, fundId: fund?.id || '', balanceAfter, order }
}
