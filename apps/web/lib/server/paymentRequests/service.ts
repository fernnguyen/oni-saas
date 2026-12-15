import type { IDataConnector, TransactionClient } from '@oni/adapters'
import { generateRequestCode, generateShareToken, normalizeOrderRef, orderNoVariants, transferContentOf } from './codes'

/**
 * Payment requests ("Yêu cầu thanh toán"): the QR a cashier sends for an order or for a
 * customer's debt. Postgres only (raw SQL in one transaction); other connectors keep the
 * legacy order-number QR.
 *
 * Money rules (decided 2026-12-15):
 *  - one QR accepts several transfers until it is fully paid;
 *  - anything beyond what is owed goes to the customer's prepaid balance, or is recorded as
 *    "unassigned" (flagged) for walk-in customers;
 *  - every bank transfer is claimed once (payment_request_receipts PK), so retries and
 *    concurrent deliveries never credit twice.
 */

export const RETAIL_CUSTOMER_ID = 'C-DEFAULT-RETAIL'
const ORDER_TTL_HOURS = 24
/** A QR printed on an invoice travels with the parcel: it must still work days later */
export const INVOICE_TTL_HOURS = 24 * 30
const DEBT_TTL_HOURS = 24 * 7

export class PaymentRequestError extends Error {
  constructor(public status: number, message: string, public code = 'payment_request_error') {
    super(message)
  }
}

type TxConnector = IDataConnector & { withTransaction: NonNullable<IDataConnector['withTransaction']> }

export function supportsPaymentRequests(connector: IDataConnector): connector is TxConnector {
  return typeof connector.withTransaction === 'function'
}

function requireTx(connector: IDataConnector): TxConnector {
  if (!supportsPaymentRequests(connector)) {
    throw new PaymentRequestError(501, 'Kết nối dữ liệu hiện tại chưa hỗ trợ QR theo mã yêu cầu', 'unsupported_connector')
  }
  return connector
}

/** Naive GMT+7 timestamp, the convention used across the tenant database */
export function gmt7(date = new Date()): string {
  const d = new Date(date.getTime() + 7 * 3600 * 1000)
  return d.toISOString().replace('Z', '')
}

const n = (v: unknown): number => {
  const x = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(x) ? x : 0
}
const money = (v: number) => String(Math.round(v * 100) / 100)

const isRealCustomer = (id: unknown) => !!id && String(id) !== RETAIL_CUSTOMER_ID && !String(id).startsWith('virtual:')

const UNPAID_ORDER_FILTER = `COALESCE(NULLIF(debt_amount, ''), '0')::numeric > 0
  AND COALESCE(is_return, 'FALSE') <> 'TRUE'
  AND COALESCE(status, '') NOT IN ('cancelled', 'failed', 'refunded')`

export interface PaymentRequestRow {
  id: string
  tenant_id: string
  branch_id: string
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
  expires_at: string | Date
  paid_at: string | Date | null
  created_by: string | null
  note: string | null
  created_at: string | Date
}

export interface FundInfo {
  id: string
  name: string
  bank_name: string
  account_number: string
  account_name: string
  qr_template: string
}

async function loadFund(tx: TransactionClient, shopId: string, fundId?: string | null): Promise<FundInfo | null> {
  const rows = await tx.query(
    `SELECT id, name, type, is_default, bank_name, account_number, account_name, qr_template
       FROM payment_funds
      WHERE tenant_id = $1 AND branch_id = $2 AND COALESCE(active, 'TRUE') <> 'FALSE'
      ORDER BY id`,
    [tx.tenantId ?? '', shopId],
  )
  const fund = (fundId && rows.find((f: any) => f.id === fundId)) ||
    rows.find((f: any) => f.type === 'bank' && f.is_default === 'TRUE') ||
    rows.find((f: any) => f.type === 'bank') ||
    null
  if (!fund) return null
  return {
    id: fund.id,
    name: fund.name || '',
    bank_name: fund.bank_name || '',
    account_number: fund.account_number || '',
    account_name: fund.account_name || '',
    qr_template: fund.qr_template || '',
  }
}

/** Outstanding customer debt, self-healing like the cashbook route: max(cached, sum of unpaid orders). */
async function customerDebt(tx: TransactionClient, shopId: string, customerId: string) {
  const tenantId = tx.tenantId ?? ''
  const [customer] = await tx.query(`SELECT id, name, debt_amount, prepaid_balance FROM customers WHERE id = $1 AND tenant_id = $2`, [customerId, tenantId])
  if (!customer) return null
  const [stats] = await tx.query(
    `SELECT id, debt_amount, prepaid_balance FROM customer_branch_stats WHERE tenant_id = $1 AND customer_id = $2 AND branch_id = $3 LIMIT 1`,
    [tenantId, customerId, shopId],
  )
  const [sum] = await tx.query(
    `SELECT COALESCE(SUM(COALESCE(NULLIF(debt_amount, ''), '0')::numeric), 0) AS total
       FROM orders WHERE tenant_id = $1 AND branch_id = $2 AND customer_id = $3 AND ${UNPAID_ORDER_FILTER}`,
    [tenantId, shopId, customerId],
  )
  const debt = Math.max(n(stats?.debt_amount), n(customer.debt_amount), n(sum?.total))
  return { customer, stats, debt }
}

export interface CreateInput {
  shopId: string
  kind: 'order' | 'debt'
  orderId?: string
  customerId?: string
  amount?: number
  fundId?: string
  createdBy?: string
  note?: string
  /** Validity; default 24h for an order QR, 7 days for a debt QR. Reusing a live QR extends it to at least this. */
  ttlHours?: number
}

export interface CreatedRequest {
  request: PaymentRequestRow
  fund: FundInfo | null
  reused: boolean
}

export async function createPaymentRequest(connector: IDataConnector, input: CreateInput): Promise<CreatedRequest> {
  const c = requireTx(connector)
  return c.withTransaction((tx) => createPaymentRequestTx(tx, input))
}

export async function createPaymentRequestTx(tx: TransactionClient, input: CreateInput): Promise<CreatedRequest> {
  const now = gmt7()
  const ttlHours = input.ttlHours && input.ttlHours > 0
    ? Math.min(input.ttlHours, INVOICE_TTL_HOURS)
    : (input.kind === 'order' ? ORDER_TTL_HOURS : DEBT_TTL_HOURS)
  const expires = gmt7(new Date(Date.now() + ttlHours * 3600 * 1000))
  {
    const tenantId = tx.tenantId ?? ''
    let amount = input.amount !== undefined ? n(input.amount) : NaN
    let orderId: string | null = null
    let orderNo: string | null = null
    let customerId: string | null = null
    let customerName: string | null = null

    if (input.kind === 'order') {
      if (!input.orderId) throw new PaymentRequestError(400, 'Thiếu order_id')
      const [order] = await tx.query(
        `SELECT id, order_no, customer_id, customer_name, total_amount, paid_amount, status FROM orders
          WHERE id = $1 AND tenant_id = $2 AND branch_id = $3`,
        [input.orderId, tenantId, input.shopId],
      )
      if (!order) throw new PaymentRequestError(404, 'Không tìm thấy đơn hàng trong chi nhánh')
      if (['cancelled', 'failed', 'refunded'].includes(String(order.status))) {
        throw new PaymentRequestError(409, 'Đơn hàng đã huỷ, không tạo được QR thanh toán')
      }
      const owed = Math.max(0, n(order.total_amount) - n(order.paid_amount))
      if (owed <= 0) throw new PaymentRequestError(409, 'Đơn hàng đã được thanh toán đủ')
      if (!Number.isFinite(amount)) amount = owed
      if (amount <= 0 || amount > owed) throw new PaymentRequestError(400, `Số tiền QR phải từ 1đ đến số còn phải trả (${owed.toLocaleString('vi-VN')}đ)`)
      orderId = order.id
      orderNo = order.order_no || order.id
      customerId = isRealCustomer(order.customer_id) ? order.customer_id : null
      customerName = order.customer_name || null

      // Re-opening the QR for the same order and amount returns the live request (same code).
      const [live] = await tx.query(
        `SELECT * FROM payment_requests
          WHERE tenant_id = $1 AND branch_id = $2 AND kind = 'order' AND order_id = $3
            AND status IN ('pending', 'partially_paid') AND expires_at > $4::timestamp
            AND amount = $5::numeric AND COALESCE(fund_id, '') = COALESCE($6, COALESCE(fund_id, ''))
          ORDER BY created_at DESC LIMIT 1`,
        [tenantId, input.shopId, orderId, now, money(amount), input.fundId || null],
      )
      if (live) {
        // Printing it on an invoice later must not leave the old, shorter expiry
        const [kept] = await tx.query(
          `UPDATE payment_requests SET expires_at = GREATEST(expires_at, $3::timestamp), updated_at = $4::timestamp
            WHERE tenant_id = $1 AND id = $2 RETURNING *`,
          [tenantId, live.id, expires, now],
        )
        return { request: kept || live, fund: await loadFund(tx, input.shopId, live.fund_id), reused: true }
      }
    } else if (input.kind === 'debt') {
      if (!input.customerId || !isRealCustomer(input.customerId)) throw new PaymentRequestError(400, 'Thiếu khách hàng cần thu nợ')
      const info = await customerDebt(tx, input.shopId, input.customerId)
      if (!info) throw new PaymentRequestError(404, 'Không tìm thấy khách hàng')
      if (info.debt <= 0) throw new PaymentRequestError(409, 'Khách hàng hiện không có nợ cần thu')
      if (!Number.isFinite(amount)) amount = info.debt
      if (amount <= 0 || amount > info.debt) throw new PaymentRequestError(400, `Số tiền QR phải từ 1đ đến dư nợ hiện tại (${info.debt.toLocaleString('vi-VN')}đ)`)
      customerId = info.customer.id
      customerName = info.customer.name || null
    } else {
      throw new PaymentRequestError(400, 'kind phải là order hoặc debt')
    }

    const fund = await loadFund(tx, input.shopId, input.fundId)
    if (!fund || !fund.account_number) {
      throw new PaymentRequestError(409, 'Chưa cấu hình tài khoản ngân hàng nhận tiền (Quỹ ngân hàng có số tài khoản)', 'no_bank_fund')
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const id = `PRQ-${generateShareToken().slice(0, 16)}`
      const code = generateRequestCode()
      const rows = await tx.query(
        `INSERT INTO payment_requests
           (id, tenant_id, branch_id, kind, code, order_id, order_no, customer_id, customer_name, amount, paid_amount,
            fund_id, status, share_token, expires_at, created_by, note, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::numeric, 0, $11, 'pending', $12, $13::timestamp, $14, $15, $16::timestamp, $16::timestamp)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [id, tenantId, input.shopId, input.kind, code, orderId, orderNo, customerId, customerName, money(amount),
          fund.id, generateShareToken(), expires, input.createdBy || null, input.note || null, now],
      )
      if (rows[0]) return { request: rows[0], fund, reused: false }
    }
    throw new PaymentRequestError(500, 'Không tạo được mã thanh toán, vui lòng thử lại')
  }
}

export type OrderRefMatch =
  | { kind: 'request'; request: PaymentRequestRow; orderNo: string; created: boolean }
  | { kind: 'order_paid'; orderNo: string }
  | { kind: 'ambiguous'; orderNos: string[] }
  | { kind: 'none' }

/**
 * An order number read from a transfer content → the order's live QR in this branch. When the order
 * still owes money but has no live QR (an old invoice, an expired QR) and `create` is given, one is
 * opened for what is owed, so the transfer goes through the same ledger path as any QR.
 */
export async function findOrderRequestByRefsTx(
  tx: TransactionClient,
  shopId: string,
  refs: string[],
  create?: { fundId?: string | null; createdBy?: string },
): Promise<OrderRefMatch> {
  if (!refs.length) return { kind: 'none' }
  const tenantId = tx.tenantId ?? ''
  const normalized = [...new Set(refs.map(normalizeOrderRef))]
  const variants = [...new Set(normalized.flatMap(orderNoVariants))]
  const notVoid = `AND COALESCE(status, '') NOT IN ('cancelled', 'failed', 'refunded')`
  // Exact spellings first (indexed); then any dash layout (ORD-E007393D-10223 paid as ORDE007393D10223)
  let orders = await tx.query(
    `SELECT id, order_no, total_amount, paid_amount FROM orders
      WHERE tenant_id = $1 AND branch_id = $2 AND (order_no = ANY($3::varchar[]) OR id = ANY($3::varchar[])) ${notVoid}`,
    [tenantId, shopId, variants],
  )
  if (!orders.length) {
    orders = await tx.query(
      `SELECT id, order_no, total_amount, paid_amount FROM orders
        WHERE tenant_id = $1 AND branch_id = $2 ${notVoid}
          AND regexp_replace(upper(COALESCE(NULLIF(order_no, ''), id)), '[^A-Z0-9]', '', 'g') = ANY($3::varchar[])`,
      [tenantId, shopId, normalized],
    )
  }
  const localSuffixes = normalized.filter((r) => /^LORD[0-9A-F]{8}$/.test(r)).map((r) => r.slice(4))
  if (!orders.length && localSuffixes.length) {
    orders = await tx.query(
      `SELECT id, order_no, total_amount, paid_amount FROM orders
        WHERE tenant_id = $1 AND branch_id = $2 ${notVoid}
          AND COALESCE(reference_no, '') <> '' AND upper(right(reference_no, 8)) = ANY($3::varchar[])
          AND created_at > now() - interval '120 days'`,
      [tenantId, shopId, localSuffixes],
    )
  }
  if (!orders.length) return { kind: 'none' }
  if (orders.length > 1) return { kind: 'ambiguous', orderNos: orders.map((o: any) => o.order_no || o.id) }
  const order = orders[0]
  const orderNo = order.order_no || order.id
  const [live] = await tx.query(
    `SELECT * FROM payment_requests
      WHERE tenant_id = $1 AND branch_id = $2 AND kind = 'order' AND order_id = $3
        AND status IN ('pending', 'partially_paid') AND expires_at > $4::timestamp
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, shopId, order.id, gmt7()],
  )
  if (live) return { kind: 'request', request: live, orderNo, created: false }
  if (n(order.total_amount) - n(order.paid_amount) <= 0) return { kind: 'order_paid', orderNo }
  if (!create) return { kind: 'none' }
  try {
    const made = await createPaymentRequestTx(tx, {
      shopId, kind: 'order', orderId: order.id, fundId: create.fundId || undefined, createdBy: create.createdBy,
      note: 'Mở tự động khi nhận chuyển khoản theo mã đơn',
    })
    return { kind: 'request', request: made.request, orderNo, created: true }
  } catch (e) {
    // No bank fund to attach the QR to: the caller falls back to posting on the order itself
    if (e instanceof PaymentRequestError && e.code === 'no_bank_fund') return { kind: 'none' }
    throw e
  }
}

export async function getPaymentRequest(connector: IDataConnector, shopId: string, id: string) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const [request] = await tx.query(
      `SELECT * FROM payment_requests WHERE tenant_id = $1 AND branch_id = $2 AND id = $3`,
      [tx.tenantId ?? '', shopId, id],
    )
    if (!request) return null
    const receipts = await tx.query(
      `SELECT id, amount, applied, excess, excess_to, source, reference, gateway, created_at
         FROM payment_request_receipts WHERE tenant_id = $1 AND request_id = $2 ORDER BY created_at`,
      [tx.tenantId ?? '', id],
    )
    return { request: request as PaymentRequestRow, receipts, fund: await loadFund(tx, shopId, request.fund_id) }
  })
}

export async function listPaymentRequests(
  connector: IDataConnector,
  shopId: string,
  filter: { orderId?: string; customerId?: string; open?: boolean; limit?: number },
) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const params: unknown[] = [tx.tenantId ?? '', shopId]
    let where = 'tenant_id = $1 AND branch_id = $2'
    if (filter.orderId) { params.push(filter.orderId); where += ` AND order_id = $${params.length}` }
    if (filter.customerId) { params.push(filter.customerId); where += ` AND customer_id = $${params.length}` }
    if (filter.open) { params.push(gmt7()); where += ` AND status IN ('pending', 'partially_paid') AND expires_at > $${params.length}::timestamp` }
    params.push(Math.min(200, Math.max(1, filter.limit ?? 50)))
    return tx.query(`SELECT * FROM payment_requests WHERE ${where} ORDER BY created_at DESC LIMIT $${params.length}`, params) as Promise<PaymentRequestRow[]>
  })
}

export async function cancelPaymentRequest(connector: IDataConnector, shopId: string, id: string) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const rows = await tx.query(
      `UPDATE payment_requests SET status = 'cancelled', updated_at = $4::timestamp
        WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 AND status IN ('pending', 'partially_paid')
        RETURNING *`,
      [tx.tenantId ?? '', shopId, id, gmt7()],
    )
    if (!rows[0]) throw new PaymentRequestError(409, 'Yêu cầu không tồn tại hoặc đã thanh toán / đã huỷ')
    return rows[0] as PaymentRequestRow
  })
}

/** Public view for the customer-facing link: only what the payer needs, nothing else. */
export async function getPublicPaymentRequest(connector: IDataConnector, shopId: string, token: string) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const [r] = await tx.query(
      `SELECT *, (expires_at < $4::timestamp) AS is_expired FROM payment_requests WHERE tenant_id = $1 AND branch_id = $2 AND share_token = $3`,
      [tx.tenantId ?? '', shopId, token, gmt7()],
    )
    if (!r) return null
    const fund = await loadFund(tx, shopId, r.fund_id)
    const amount = n(r.amount)
    const paid = n(r.paid_amount)
    const expired = r.status !== 'paid' && r.is_expired === true
    return {
      kind: r.kind as 'order' | 'debt',
      code: r.code as string,
      transfer_content: transferContentOf(r),
      order_no: r.kind === 'order' ? (r.order_no as string) : null,
      amount,
      paid_amount: paid,
      remaining: Math.max(0, amount - paid),
      status: (expired && r.status !== 'cancelled' ? 'expired' : r.status) as string,
      expires_at: r.expires_at,
      bank: fund ? { bank_name: fund.bank_name, account_number: fund.account_number, account_name: fund.account_name, qr_template: fund.qr_template } : null,
    }
  })
}

// ───────────────────────────── Settlement ─────────────────────────────

export interface IncomingTransfer {
  /** Stable id of this bank transfer (idempotency key) */
  receiptId: string
  amount: number
  reference: string
  gateway: string
  source: 'sepay' | 'iphone' | 'manual'
  /** Free text from the person who assigned it by hand; goes into the payment and cashbook notes */
  memo?: string
}

export interface Allocation { order_id: string; order_no: string; applied: number }

export type SettleResult =
  | { kind: 'no_request' }
  | { kind: 'closed'; request: PaymentRequestRow }
  /** Already posted: a retry of this transfer, or (twinOf) the same money reported by another source */
  | { kind: 'duplicate'; request: PaymentRequestRow; twinOf?: string }
  | {
      kind: 'posted'
      request: PaymentRequestRow
      applied: number
      excess: number
      excessTo: 'prepaid' | 'unassigned' | null
      allocations: Allocation[]
      order: Record<string, any> | null
      orderFullyPaid: boolean
      remainingDebt: number
    }

/**
 * Apply one bank transfer to the request whose code is `code`. Runs inside the caller's
 * transaction: the receipt claim, the order/debt allocation, the customer balances, the fund
 * and the cashbook either all commit or all roll back.
 */
export interface ReceiptEffects {
  orders: Array<{ id: string; paid: number; debt: number; status_before: string | null; status_after: string | null; pm_before: string | null; pm_after: string | null }>
  customer: { id: string; debt: number; prepaid: number } | null
  payments: string[]
  cashbook: string[]
  fund: { id: string; amount: number } | null
}

/**
 * Undo one posted receipt (a mistaken confirmation): put back what the posting changed, recorded in
 * its effects journal, in one transaction. Payment rows are removed (they mirror the order's paid
 * amount); the cash book keeps the original receipt plus an offsetting entry, so the trail stays.
 */
export async function reversePaymentReceiptTx(
  tx: TransactionClient,
  input: { shopId: string; receiptId: string; by: string; note?: string },
) {
  const tenantId = tx.tenantId ?? ''
  const { shopId } = input
  const now = gmt7()
  const [rc] = await tx.query(
    `SELECT * FROM payment_request_receipts WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 FOR UPDATE`,
    [tenantId, shopId, input.receiptId],
  )
  if (!rc) throw new PaymentRequestError(404, 'Không tìm thấy lần ghi sổ này')
  if (rc.reversed_at) throw new PaymentRequestError(409, 'Lần ghi sổ này đã được hoàn tác', 'already_reversed')
  if (rc.twin_of) return { kind: 'twin' as const, receipt: rc }
  if (!rc.effects) throw new PaymentRequestError(409, 'Khoản này được ghi sổ trước khi có tính năng hoàn tác. Hãy điều chỉnh thủ công trong sổ quỹ.', 'no_journal')
  const [otherSource] = await tx.query(
    `SELECT id, source FROM payment_request_receipts WHERE tenant_id = $1 AND twin_of = $2 AND reversed_at IS NULL LIMIT 1`,
    [tenantId, rc.id],
  )
  if (otherSource) {
    throw new PaymentRequestError(409, `${otherSource.source === 'sepay' ? 'SePay' : 'Nguồn khác'} cũng báo đã nhận khoản này, không thể hoàn tác`, 'confirmed_elsewhere')
  }
  const fx = JSON.parse(rc.effects) as ReceiptEffects
  const [req] = await tx.query(`SELECT * FROM payment_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, rc.request_id])

  // Customer first: refuse if the prepaid top-up has already been spent
  if (fx.customer) {
    await tx.query(`SELECT id FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [fx.customer.id, tenantId])
    const info = await customerDebt(tx, shopId, fx.customer.id)
    if (info) {
      const prepaid = Math.max(n(info.stats?.prepaid_balance), n(info.customer.prepaid_balance))
      if (fx.customer.prepaid > prepaid + 0.001) {
        throw new PaymentRequestError(409, `Khách đã dùng phần tiền dư ghi vào tài khoản trả trước (${fx.customer.prepaid.toLocaleString('vi-VN')}đ), không thể hoàn tác tự động`, 'prepaid_spent')
      }
      await setCustomerBalances(tx, shopId, fx.customer.id, info, {
        debt: info.debt + fx.customer.debt,
        ...(fx.customer.prepaid > 0 ? { prepaid: prepaid - fx.customer.prepaid } : {}),
      })
    }
  }
  for (const e of fx.orders) {
    const [o] = await tx.query(`SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [e.id, tenantId])
    if (!o) continue
    const status = e.status_before !== e.status_after && o.status === e.status_after ? e.status_before : o.status
    const pm = e.pm_before !== e.pm_after && o.payment_method === e.pm_after ? e.pm_before : o.payment_method
    await tx.query(
      `UPDATE orders SET paid_amount = $1, debt_amount = $2, status = $3, payment_method = $4, updated_at = $5::timestamp WHERE id = $6 AND tenant_id = $7`,
      [money(Math.max(0, n(o.paid_amount) - e.paid)), money(n(o.debt_amount) + e.debt), status, pm, now, o.id, tenantId],
    )
  }
  if (fx.payments.length) {
    await tx.query(`DELETE FROM payments WHERE tenant_id = $1 AND id = ANY($2::varchar[])`, [tenantId, fx.payments])
  }
  let balanceAfter = NaN
  if (fx.fund) {
    const [u] = await tx.query(
      `UPDATE payment_funds SET current_balance = (COALESCE(NULLIF(current_balance, ''), '0')::numeric - $1::numeric)::text, updated_at = $2::timestamp
        WHERE id = $3 AND tenant_id = $4 RETURNING current_balance`,
      [money(fx.fund.amount), now, fx.fund.id, tenantId],
    )
    balanceAfter = n(u?.current_balance)
  }
  const amount = n(rc.amount)
  const why = input.note ? `: ${input.note.slice(0, 120)}` : ''
  await tx.query(
    `INSERT INTO cashbook (id, tenant_id, branch_id, type, amount, method, category, reference_id, reference_name, employee_id, note, fund_id, balance_after_transaction, created_at, updated_at)
     VALUES ($1, $2, $3, 'payment', $4, 'bank_transfer', 'adjustment', $5, $6, '', $7, $8, $9, $10::timestamp, $10::timestamp)`,
    [`CB-REV-${String(rc.id).replace(/[^A-Za-z0-9]/g, '').slice(-24)}`, tenantId, shopId, money(amount), req?.order_id || req?.customer_id || '',
      req?.customer_name || 'Khách lẻ', `Hoàn tác ghi sổ nhầm ${amount.toLocaleString('vi-VN')}đ (QR ${req?.code ?? ''})${why}`,
      fx.fund?.id || '', Number.isFinite(balanceAfter) ? money(balanceAfter) : '', now],
  )
  let updated = req
  if (req) {
    const paidTotal = Math.max(0, n(req.paid_amount) - amount)
    ;[updated] = await tx.query(
      `UPDATE payment_requests SET paid_amount = $1::numeric, status = $2::varchar, paid_at = CASE WHEN $2::varchar = 'paid' THEN paid_at ELSE NULL END, updated_at = $3::timestamp
        WHERE id = $4 AND tenant_id = $5 RETURNING *`,
      [money(paidTotal), req.status === 'cancelled' ? 'cancelled' : paidTotal >= n(req.amount) ? 'paid' : paidTotal > 0 ? 'partially_paid' : 'pending', now, req.id, tenantId],
    )
  }
  await tx.query(
    `UPDATE payment_request_receipts SET reversed_at = $1::timestamp, reversed_by = $2, reversal_note = $3 WHERE tenant_id = $4 AND id = $5`,
    [now, input.by, input.note ? input.note.slice(0, 255) : null, tenantId, rc.id],
  )
  return { kind: 'reversed' as const, receipt: rc, request: updated, amount }
}

const TWIN_SOURCES = new Set(['sepay', 'iphone'])
const normRef = (r: string | null | undefined) => String(r || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()

async function findTwinReceipt(tx: TransactionClient, requestId: string, transfer: IncomingTransfer, at: string) {
  if (!TWIN_SOURCES.has(transfer.source)) return null
  const rows = await tx.query(
    `SELECT r.id, r.reference FROM payment_request_receipts r
      WHERE r.tenant_id = $1 AND r.request_id = $2 AND r.source IN ('sepay', 'iphone') AND r.source <> $3
        AND r.twin_of IS NULL AND r.reversed_at IS NULL AND r.amount = $4::numeric
        AND r.created_at BETWEEN ($5::timestamp - interval '30 minutes') AND ($5::timestamp + interval '30 minutes')
        AND NOT EXISTS (SELECT 1 FROM payment_request_receipts t WHERE t.tenant_id = r.tenant_id AND t.twin_of = r.id)
      ORDER BY r.created_at`,
    [tx.tenantId ?? '', requestId, transfer.source, money(transfer.amount), at],
  )
  const mine = normRef(transfer.reference)
  return rows.find((r: any) => !mine || !normRef(r.reference) || normRef(r.reference) === mine) ?? null
}

export async function settlePaymentRequestTx(
  tx: TransactionClient,
  input: { shopId: string; code: string; transfer: IncomingTransfer; paidAt?: string },
): Promise<SettleResult> {
  const tenantId = tx.tenantId ?? ''
  const { shopId, code, transfer } = input
  const paidAt = input.paidAt || gmt7()

  const [req] = await tx.query(
    `SELECT * FROM payment_requests WHERE tenant_id = $1 AND branch_id = $2 AND code = $3 FOR UPDATE`,
    [tenantId, shopId, code],
  )
  if (!req) return { kind: 'no_request' }
  if (req.status === 'cancelled') return { kind: 'closed', request: req }
  if (!(transfer.amount > 0)) return { kind: 'closed', request: req }

  // Cross-source dedupe: SePay and a paired iPhone can both report the same transfer. The second
  // report (other source, same QR, same amount, within 30 minutes, bank references not
  // contradicting) is recorded as a twin and posts nothing.
  const twin = await findTwinReceipt(tx, req.id, transfer, paidAt)
  if (twin) {
    const rows = await tx.query(
      `INSERT INTO payment_request_receipts (tenant_id, id, branch_id, request_id, amount, applied, excess, source, reference, gateway, twin_of, created_at)
       VALUES ($1, $2, $3, $4, $5::numeric, 0, 0, $6, $7, $8, $9, $10::timestamp)
       ON CONFLICT DO NOTHING RETURNING id`,
      [tenantId, transfer.receiptId, shopId, req.id, money(transfer.amount), transfer.source, transfer.reference, transfer.gateway, twin.id, paidAt],
    )
    return { kind: 'duplicate', request: req, twinOf: rows.length ? twin.id : undefined }
  }

  const claimed = await tx.query(
    `INSERT INTO payment_request_receipts (tenant_id, id, branch_id, request_id, amount, applied, excess, source, reference, gateway, created_at)
     VALUES ($1, $2, $3, $4, $5::numeric, 0, 0, $6, $7, $8, $9::timestamp)
     ON CONFLICT DO NOTHING RETURNING id`,
    [tenantId, transfer.receiptId, shopId, req.id, money(transfer.amount), transfer.source, transfer.reference, transfer.gateway, paidAt],
  )
  if (claimed.length === 0) return { kind: 'duplicate', request: req }

  const allocations: Allocation[] = []
  // What this posting changed, so a mistaken confirmation can be undone exactly (reversePaymentReceiptTx)
  const effects: ReceiptEffects = { orders: [], customer: null, payments: [], cashbook: [], fund: null }
  let applied = 0
  let order: Record<string, any> | null = null
  let orderFullyPaid = false
  let remainingDebt = 0
  let customerId: string | null = req.customer_id
  const payIdBase = `PAY-${transfer.receiptId.replace(/[^A-Za-z0-9]/g, '').slice(-24)}`
  const note = `${transfer.source === 'sepay' ? 'SePay' : transfer.source === 'iphone' ? 'iPhone' : 'Thủ công'} · QR ${req.code}${transfer.gateway ? ` · ${transfer.gateway}` : ''}${transfer.memo ? ` · ${transfer.memo}` : ''}`

  // Part of an order payment that cleared the customer's credit on that order (cash book: debt collection)
  let orderDebtCollected = 0
  if (req.kind === 'order') {
    const [o] = await tx.query(`SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 AND branch_id = $3 FOR UPDATE`, [req.order_id, tenantId, shopId])
    if (!o) throw new PaymentRequestError(404, `Đơn ${req.order_no} không còn tồn tại`)
    order = o
    customerId = isRealCustomer(o.customer_id) ? o.customer_id : null
    const total = n(o.total_amount)
    const paid = n(o.paid_amount)
    const owed = ['cancelled', 'failed', 'refunded'].includes(String(o.status)) ? 0 : Math.max(0, total - paid)
    applied = Math.min(owed, transfer.amount)
    const newPaid = paid + applied
    orderFullyPaid = newPaid >= total
    remainingDebt = Math.max(0, total - newPaid)
    if (applied > 0) {
      // An order waiting for its QR carries two unpaid parts: the transfer still expected (not debt)
      // and what the customer put on credit (debt_amount, already in the customer's debt). Money
      // fills the expected transfer first; only the rest reduces the order's and customer's debt.
      const debtNow = Math.min(n(o.debt_amount), owed)
      const pendingTransfer = owed - debtNow
      const toDebt = Math.max(0, applied - pendingTransfer)
      const newOrderDebt = debtNow - toDebt
      const statusAfter = orderFullyPaid && ['pending', 'in_progress', 'checking_out', ''].includes(String(o.status || '')) ? 'completed' : o.status
      // Same as collecting debt by order in the cash book: once the debt is cleared the order shows how it was paid
      const pmBefore = String(o.payment_method || '')
      const pmAfter = toDebt > 0 && newOrderDebt <= 0 && (pmBefore === 'debt' || pmBefore.startsWith('debt-')) ? 'bank_transfer' : o.payment_method
      if (customerId) orderDebtCollected = toDebt
      await tx.query(
        `UPDATE orders SET paid_amount = $1, debt_amount = $2, status = $3, payment_method = $4, updated_at = $5::timestamp WHERE id = $6 AND tenant_id = $7`,
        [money(newPaid), money(newOrderDebt), statusAfter, pmAfter, paidAt, o.id, tenantId],
      )
      effects.orders.push({ id: o.id, paid: applied, debt: toDebt, status_before: o.status ?? null, status_after: statusAfter ?? null, pm_before: o.payment_method ?? null, pm_after: pmAfter ?? null })
      if (toDebt > 0 && customerId) {
        const info = await customerDebt(tx, shopId, customerId)
        if (info) {
          const cut = Math.min(info.debt, toDebt)
          await setCustomerBalances(tx, shopId, customerId, info, { debt: info.debt - cut })
          effects.customer = { id: customerId, debt: cut, prepaid: 0 }
        }
      }
      await tx.query(
        `INSERT INTO payments (id, tenant_id, branch_id, order_id, order_no, method, amount, reference_no, note, paid_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'bank_transfer', $6, $7, $8, $9::text, $9::timestamp, $9::timestamp)`,
        [payIdBase, tenantId, shopId, o.id, o.order_no || req.order_no || '', money(applied), transfer.reference, `Chuyển khoản ${note}`, paidAt],
      )
      effects.payments.push(payIdBase)
      allocations.push({ order_id: o.id, order_no: o.order_no || '', applied })
    }
  } else {
    const info = await customerDebt(tx, shopId, req.customer_id)
    if (!info) throw new PaymentRequestError(404, 'Khách hàng không còn tồn tại')
    await tx.query(`SELECT id FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [req.customer_id, tenantId])
    applied = Math.min(info.debt, transfer.amount)
    remainingDebt = Math.max(0, info.debt - applied)

    // FIFO over the customer's unpaid orders in this branch
    let left = applied
    const unpaid = await tx.query(
      `SELECT id, order_no, debt_amount, paid_amount, status, payment_method FROM orders
        WHERE tenant_id = $1 AND branch_id = $2 AND customer_id = $3 AND ${UNPAID_ORDER_FILTER}
        ORDER BY created_at ASC, id ASC FOR UPDATE`,
      [tenantId, shopId, req.customer_id],
    )
    let i = 0
    for (const o of unpaid) {
      if (left <= 0) break
      const debt = n(o.debt_amount)
      const part = Math.min(left, debt)
      const newDebt = debt - part
      const pm = String(o.payment_method || '')
      const statusAfter = newDebt === 0 && o.status === 'pending' ? 'completed' : o.status
      const pmAfter = newDebt === 0 && (pm === 'debt' || pm.startsWith('debt-')) ? 'bank_transfer' : o.payment_method
      await tx.query(
        `UPDATE orders SET debt_amount = $1, paid_amount = $2, status = $3, payment_method = $4, updated_at = $5::timestamp
          WHERE id = $6 AND tenant_id = $7`,
        [money(newDebt), money(n(o.paid_amount) + part), statusAfter, pmAfter, paidAt, o.id, tenantId],
      )
      effects.orders.push({ id: o.id, paid: part, debt: part, status_before: o.status ?? null, status_after: statusAfter ?? null, pm_before: o.payment_method ?? null, pm_after: pmAfter ?? null })
      await tx.query(
        `INSERT INTO payments (id, tenant_id, branch_id, order_id, order_no, method, amount, reference_no, note, paid_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'bank_transfer', $6, $7, $8, $9::text, $9::timestamp, $9::timestamp)`,
        [`${payIdBase}-${++i}`, tenantId, shopId, o.id, o.order_no || '', money(part), transfer.reference, `Thu nợ ${note}`, paidAt],
      )
      effects.payments.push(`${payIdBase}-${i}`)
      allocations.push({ order_id: o.id, order_no: o.order_no || '', applied: part })
      left -= part
    }

    await setCustomerBalances(tx, shopId, req.customer_id, info, { debt: remainingDebt })
    effects.customer = { id: req.customer_id, debt: info.debt - remainingDebt, prepaid: 0 }
  }

  // Excess: customer prepaid balance, or flagged as unassigned for walk-in customers
  const excess = Math.max(0, transfer.amount - applied)
  let excessTo: 'prepaid' | 'unassigned' | null = null
  if (excess > 0) {
    if (customerId) {
      const info = await customerDebt(tx, shopId, customerId)
      if (info) {
        const prepaid = Math.max(n(info.stats?.prepaid_balance), n(info.customer.prepaid_balance))
        await setCustomerBalances(tx, shopId, customerId, info, { prepaid: prepaid + excess })
        excessTo = 'prepaid'
        effects.customer = { id: customerId, debt: effects.customer?.id === customerId ? effects.customer.debt : 0, prepaid: excess }
      } else excessTo = 'unassigned'
    } else excessTo = 'unassigned'
  }

  // Fund (the request's bank fund) and cashbook
  const fund = await loadFund(tx, shopId, req.fund_id)
  let balanceAfter = NaN
  if (fund) {
    const [u] = await tx.query(
      `UPDATE payment_funds SET current_balance = (COALESCE(NULLIF(current_balance, ''), '0')::numeric + $1::numeric)::text, updated_at = $2::timestamp
        WHERE id = $3 AND tenant_id = $4 RETURNING current_balance`,
      [money(transfer.amount), paidAt, fund.id, tenantId],
    )
    balanceAfter = n(u?.current_balance)
    effects.fund = { id: fund.id, amount: transfer.amount }
  }
  const cashbookRow = async (suffix: string, amount: number, category: string, referenceId: string, referenceName: string, text: string, bal: number) => {
    effects.cashbook.push(`CB-${payIdBase.slice(4)}${suffix}`)
    return tx.query(
      `INSERT INTO cashbook (id, tenant_id, branch_id, type, amount, method, category, reference_id, reference_name, employee_id, note, fund_id, balance_after_transaction, created_at, updated_at)
       VALUES ($1, $2, $3, 'receipt', $4, 'bank_transfer', $5, $6, $7, '', $8, $9, $10, $11::timestamp, $11::timestamp)`,
      [`CB-${payIdBase.slice(4)}${suffix}`, tenantId, shopId, money(amount), category, referenceId, referenceName, text,
        fund?.id || '', Number.isFinite(bal) ? money(bal) : '', paidAt],
    )
  }
  const who = req.customer_name || order?.customer_name || 'Khách lẻ'
  if (req.kind === 'order' && orderDebtCollected > 0 && customerId) {
    // Debt on this very order: recorded like "Gạch nợ theo đơn" so it shows in the customer's debt history
    const salesPart = applied - orderDebtCollected
    if (salesPart > 0) {
      await cashbookRow('', salesPart, 'sales', String(order?.id), who, `Thanh toán đơn ${req.order_no} qua ${note}`,
        balanceAfter - excess - orderDebtCollected)
    }
    await cashbookRow('-D', orderDebtCollected, 'debt_collection', customerId, who,
      `Gạch nợ đơn ${req.order_no} (${orderDebtCollected.toLocaleString('vi-VN')}đ) của khách hàng ${who} qua ${note}`,
      balanceAfter - excess)
  } else if (applied > 0) {
    await cashbookRow('', applied, req.kind === 'order' ? 'sales' : 'debt_collection',
      req.kind === 'order' ? String(order?.id) : String(req.customer_id), who,
      req.kind === 'order' ? `Thanh toán đơn ${req.order_no} qua ${note}` : `Thu nợ khách ${who} qua ${note}`,
      balanceAfter - excess)
  }
  if (excess > 0) {
    await cashbookRow('-X', excess, excessTo === 'prepaid' ? 'prepaid_deposit' : (req.kind === 'order' ? 'sales' : 'debt_collection'),
      customerId || String(order?.id || req.customer_id || ''), who,
      excessTo === 'prepaid'
        ? `Tiền chuyển dư ${excess.toLocaleString('vi-VN')}đ ghi vào tài khoản trả trước của khách (QR ${req.code})`
        : `Tiền chuyển dư ${excess.toLocaleString('vi-VN')}đ CHƯA PHÂN BỔ, cần kiểm tra (QR ${req.code})`,
      balanceAfter)
  }

  // Request progress: gross money received against the QR amount
  const paidTotal = n(req.paid_amount) + transfer.amount
  const done = paidTotal >= n(req.amount) || (req.kind === 'order' && orderFullyPaid) || (req.kind === 'debt' && remainingDebt <= 0)
  const [updated] = await tx.query(
    `UPDATE payment_requests SET paid_amount = $1::numeric, status = $2::varchar, paid_at = CASE WHEN $2::varchar = 'paid' THEN $3::timestamp ELSE paid_at END, updated_at = $3::timestamp
      WHERE id = $4 AND tenant_id = $5 RETURNING *`,
    [money(paidTotal), done ? 'paid' : 'partially_paid', paidAt, req.id, tenantId],
  )
  await tx.query(
    `UPDATE payment_request_receipts SET applied = $1::numeric, excess = $2::numeric, excess_to = $3, effects = $6 WHERE tenant_id = $4 AND id = $5`,
    [money(applied), money(excess), excessTo, tenantId, transfer.receiptId, JSON.stringify(effects)],
  )

  return { kind: 'posted', request: updated, applied, excess, excessTo, allocations, order, orderFullyPaid, remainingDebt }
}

async function setCustomerBalances(
  tx: TransactionClient,
  shopId: string,
  customerId: string,
  info: { customer: any; stats: any },
  values: { debt?: number; prepaid?: number },
) {
  const tenantId = tx.tenantId ?? ''
  const sets: string[] = []
  const params: unknown[] = []
  if (values.debt !== undefined) { params.push(money(values.debt)); sets.push(`debt_amount = $${params.length}`) }
  if (values.prepaid !== undefined) { params.push(money(values.prepaid)); sets.push(`prepaid_balance = $${params.length}`) }
  if (!sets.length) return
  params.push(customerId, tenantId)
  await tx.query(`UPDATE customers SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND tenant_id = $${params.length}`, params)
  if (info.stats) {
    params[params.length - 2] = info.stats.id
    await tx.query(`UPDATE customer_branch_stats SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND tenant_id = $${params.length}`, params)
  } else {
    await tx.query(
      `INSERT INTO customer_branch_stats (id, tenant_id, customer_id, branch_id, debt_amount, loyalty_points, prepaid_balance)
       VALUES ($1, $2, $3, $4, $5, '0', $6)`,
      [`CBS-PR-${customerId.slice(-12)}-${Date.now()}`, tenantId, customerId, shopId,
        money(values.debt ?? n(info.customer.debt_amount)), money(values.prepaid ?? n(info.customer.prepaid_balance))],
    )
  }
}
