import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import {
  cancelPaymentRequest, createPaymentRequest, findOrderRequestByRefsTx, reversePaymentReceiptTx, getPaymentRequest, getPublicPaymentRequest, INVOICE_TTL_HOURS, settlePaymentRequestTx,
} from '../../apps/web/lib/server/paymentRequests/service'
import { extractOrderRefs } from '../../apps/web/lib/server/paymentRequests/codes'

// Payment requests against a DISPOSABLE Postgres with the current schema (drizzle push):
//   PAYMENT_TEST_PG_URI=<uri of a db whose name contains "test"> pnpm test:payment-requests
// Falls back to SEPAY_TEST_PG_URI / TABLE_SYNC_TEST_PG_URI. Skipped when none is set.
const uri = process.env.PAYMENT_TEST_PG_URI || process.env.SEPAY_TEST_PG_URI || process.env.TABLE_SYNC_TEST_PG_URI || ''
const skip = !uri ? 'PAYMENT_TEST_PG_URI not set' : false

const TENANT = 'tenant-prq-test'
const BRANCH = 'branch-prq-test'
const requireFromAdapters = createRequire(path.resolve(process.cwd(), 'packages/adapters/package.json'))
let pool: PgPool
let connector: PostgresConnector
let seq = 0

const q = (text: string, params: unknown[] = []) => pool.query(text, params).then((r) => r.rows)
const num = (v: unknown) => Number(v)

async function seedOrder(id: string, o: { total: number; paid: number; debt?: number; customer?: string; status?: string; created?: string }) {
  await q(
    `INSERT INTO orders (id, order_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, payment_method, created_at)
     VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, TENANT, BRANCH, o.status ?? 'pending', String(o.total), String(o.paid), String(o.debt ?? 0),
      o.customer ?? 'C-DEFAULT-RETAIL', o.customer ? `Khách ${o.customer}` : 'Khách lẻ', o.debt ? 'debt' : 'bank_transfer', o.created ?? '2026-12-01 10:00:00'],
  )
}
async function seedCustomer(id: string, debt: number, prepaid = 0) {
  await q(`INSERT INTO customers (id, tenant_id, branch_id, name, debt_amount, prepaid_balance) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, TENANT, BRANCH, `Khách ${id}`, String(debt), String(prepaid)])
  await q(`INSERT INTO customer_branch_stats (id, tenant_id, customer_id, branch_id, debt_amount, prepaid_balance) VALUES ($1, $2, $3, $4, $5, $6)`,
    [`CBS-${id}`, TENANT, id, BRANCH, String(debt), String(prepaid)])
}
const settle = (code: string, amount: number, receiptId = `R-${++seq}`) =>
  connector.withTransaction((tx) => settlePaymentRequestTx(tx, {
    shopId: BRANCH, code, transfer: { receiptId, amount, reference: receiptId, gateway: 'MB', source: 'sepay' },
  }))
const fundBalance = async () => num((await q(`SELECT current_balance FROM payment_funds WHERE id = 'PF-BANK' AND tenant_id = $1`, [TENANT]))[0].current_balance)
const order = async (id: string) => (await q(`SELECT * FROM orders WHERE id = $1 AND tenant_id = $2`, [id, TENANT]))[0]
const customer = async (id: string) => {
  const c = (await q(`SELECT debt_amount, prepaid_balance FROM customers WHERE id = $1 AND tenant_id = $2`, [id, TENANT]))[0]
  const s = (await q(`SELECT debt_amount, prepaid_balance FROM customer_branch_stats WHERE customer_id = $1 AND tenant_id = $2`, [id, TENANT]))[0]
  return { debt: num(c.debt_amount), prepaid: num(c.prepaid_balance), statsDebt: num(s.debt_amount), statsPrepaid: num(s.prepaid_balance) }
}

before(async () => {
  if (skip) return
  const { Pool } = requireFromAdapters('pg') as typeof import('pg')
  pool = new Pool({ connectionString: uri, max: 10 })
  const { rows } = await pool.query('SELECT current_database() AS db')
  if (!String(rows[0].db).includes('test')) throw new Error(`Refusing to run on non-test database ${rows[0].db}`)
  for (const t of ['payment_request_receipts', 'payment_requests', 'cashbook', 'payments', 'payment_funds', 'orders', 'customer_branch_stats', 'customers']) {
    await q(`DELETE FROM ${t} WHERE tenant_id = $1`, [TENANT])
  }
  await q(`INSERT INTO payment_funds (id, tenant_id, branch_id, name, type, current_balance, is_default, bank_name, account_number, account_name)
           VALUES ('PF-CASH', $1, $2, 'Tiền mặt', 'cash', '0', 'TRUE', '', '', ''),
                  ('PF-BANK', $1, $2, 'MB', 'bank', '0', 'FALSE', 'MB', '0123456789', 'SHOP A')`, [TENANT, BRANCH])
  connector = new PostgresConnector(uri, TENANT, BRANCH)
})

after(async () => {
  if (skip) return
  await pool.end()
})

test('order QR: reuse, partial + rest on one QR, duplicates and parallel deliveries credit once', { skip }, async () => {
  await seedOrder('PO-1', { total: 100000, paid: 0 })
  const a = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-1' })
  assert.equal(a.reused, false)
  assert.equal(num(a.request.amount), 100000)
  assert.equal(a.fund?.account_number, '0123456789')
  const again = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-1' })
  assert.equal(again.reused, true)
  assert.equal(again.request.code, a.request.code)

  const r1 = await settle(a.request.code, 30000, 'R-A')
  assert.equal(r1.kind, 'posted')
  assert.equal((await settle(a.request.code, 30000, 'R-A')).kind, 'duplicate')
  let o = await order('PO-1')
  assert.deepEqual([num(o.paid_amount), o.status], [30000, 'pending'])

  const res = await Promise.all([...Array(5)].map(() => settle(a.request.code, 70000, 'R-B')))
  assert.equal(res.filter((r) => r.kind === 'posted').length, 1)
  o = await order('PO-1')
  assert.deepEqual([num(o.paid_amount), num(o.debt_amount), o.status], [100000, 0, 'completed'])
  const d = await getPaymentRequest(connector, BRANCH, a.request.id)
  assert.equal(d?.request.status, 'paid')
  assert.equal(d?.receipts.length, 2)
  assert.equal(await fundBalance(), 100000)
  assert.equal((await q(`SELECT count(*) FROM payments WHERE tenant_id = $1 AND order_id = 'PO-1'`, [TENANT]))[0].count, '2')

  // Paid order: no new QR
  await assert.rejects(createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-1' }), /thanh toán đủ/)
})

test('order QR overpaid: customer prepaid, walk-in flagged unassigned', { skip }, async () => {
  await seedCustomer('KH-OVER', 0, 5000)
  await seedOrder('PO-2', { total: 50000, paid: 0, customer: 'KH-OVER' })
  const r = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-2' })
  const s = await settle(r.request.code, 80000)
  assert.equal(s.kind, 'posted')
  if (s.kind !== 'posted') return
  assert.deepEqual([s.applied, s.excess, s.excessTo], [50000, 30000, 'prepaid'])
  const c = await customer('KH-OVER')
  assert.deepEqual([c.prepaid, c.statsPrepaid], [35000, 35000])
  const cb = await q(`SELECT category, amount FROM cashbook WHERE tenant_id = $1 AND reference_name = 'Khách KH-OVER' ORDER BY id`, [TENANT])
  assert.deepEqual(cb.map((x: any) => [x.category, num(x.amount)]).sort(), [['prepaid_deposit', 30000], ['sales', 50000]])

  await seedOrder('PO-3', { total: 20000, paid: 0 })
  const w = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-3' })
  const ws = await settle(w.request.code, 25000)
  assert.equal(ws.kind === 'posted' && ws.excessTo, 'unassigned')
})

test('order with a credit part: transfer fills the QR part first, then reduces debt', { skip }, async () => {
  await seedCustomer('KH-MIX', 40000)
  // total 100k: 40k on credit (already in customer debt), 60k expected by QR
  await seedOrder('PO-4', { total: 100000, paid: 0, debt: 40000, customer: 'KH-MIX' })
  const r = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-4', amount: 60000 })
  await settle(r.request.code, 60000)
  let o = await order('PO-4')
  assert.deepEqual([num(o.paid_amount), num(o.debt_amount)], [60000, 40000])
  assert.equal((await customer('KH-MIX')).debt, 40000, 'QR part never touches customer debt')
  // The customer later pays the rest with another transfer on the same (paid) QR
  await settle(r.request.code, 40000)
  o = await order('PO-4')
  assert.deepEqual([num(o.paid_amount), num(o.debt_amount)], [100000, 0])
  assert.deepEqual([(await customer('KH-MIX')).debt, (await customer('KH-MIX')).statsDebt], [0, 0])
})

test('debt QR: FIFO over unpaid orders, several transfers, excess to prepaid', { skip }, async () => {
  await seedCustomer('KH-DEBT', 150000)
  await seedOrder('DO-OLD', { total: 100000, paid: 0, debt: 100000, customer: 'KH-DEBT', status: 'completed', created: '2026-11-01 08:00:00' })
  await seedOrder('DO-NEW', { total: 50000, paid: 0, debt: 50000, customer: 'KH-DEBT', status: 'completed', created: '2026-11-20 08:00:00' })
  const r = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'debt', customerId: 'KH-DEBT' })
  assert.equal(num(r.request.amount), 150000)

  const s1 = await settle(r.request.code, 120000)
  assert.equal(s1.kind, 'posted')
  if (s1.kind === 'posted') assert.deepEqual(s1.allocations.map((a) => [a.order_id, a.applied]), [['DO-OLD', 100000], ['DO-NEW', 20000]])
  assert.equal(num((await order('DO-OLD')).debt_amount), 0)
  assert.equal((await order('DO-OLD')).payment_method, 'bank_transfer')
  assert.equal(num((await order('DO-NEW')).debt_amount), 30000)
  let c = await customer('KH-DEBT')
  assert.deepEqual([c.debt, c.statsDebt], [30000, 30000])
  assert.equal((await getPaymentRequest(connector, BRANCH, r.request.id))?.request.status, 'partially_paid')

  const s2 = await settle(r.request.code, 50000)
  assert.equal(s2.kind === 'posted' && s2.excessTo, 'prepaid')
  c = await customer('KH-DEBT')
  assert.deepEqual([c.debt, c.prepaid], [0, 20000])
  assert.equal((await getPaymentRequest(connector, BRANCH, r.request.id))?.request.status, 'paid')
  await assert.rejects(createPaymentRequest(connector, { shopId: BRANCH, kind: 'debt', customerId: 'KH-DEBT' }), /không có nợ/)
})

test('cancelled request does not take money; public view exposes only payer fields', { skip }, async () => {
  await seedOrder('PO-5', { total: 10000, paid: 0 })
  const r = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-5' })
  const pub = await getPublicPaymentRequest(connector, BRANCH, r.request.share_token)
  assert.deepEqual(Object.keys(pub!).sort(), ['amount', 'bank', 'code', 'expires_at', 'kind', 'order_no', 'paid_amount', 'remaining', 'status', 'transfer_content'])
  assert.equal(pub!.status, 'pending')
  assert.equal(pub!.transfer_content, 'PO-5', 'an order QR is paid with the order number')
  assert.equal(await getPublicPaymentRequest(connector, 'other-branch', r.request.share_token), null)

  await cancelPaymentRequest(connector, BRANCH, r.request.id)
  const before = await fundBalance()
  assert.equal((await settle(r.request.code, 10000)).kind, 'closed')
  assert.equal(await fundBalance(), before)
  assert.equal((await settle('ONIZZZZZZZ', 10000)).kind, 'no_request')
})

test('order number in the transfer: opens the order QR when none is live, settles on it, guards the edge cases', { skip }, async () => {
  const byContent = (content: string, create?: { fundId?: string | null }) =>
    connector.withTransaction((tx) => findOrderRequestByRefsTx(tx, BRANCH, extractOrderRefs(content), create))

  // Invoice sent with the goods, paid days later: no QR is live, the content names the order
  await seedOrder('ORD-1780000000001', { total: 250000, paid: 0, debt: 250000 })
  assert.equal((await byContent('MBVCB.99.ORD1780000000001.CT tu 0123')).kind, 'none', 'without create nothing is opened')
  const m = await byContent('MBVCB.99.ORD1780000000001.CT tu 0123', {})
  assert.equal(m.kind, 'request')
  if (m.kind !== 'request') return
  assert.deepEqual([m.created, m.orderNo, num(m.request.amount), m.request.fund_id], [true, 'ORD-1780000000001', 250000, 'PF-BANK'])
  // Same order again: the live QR is reused, not a second one
  const again = await byContent('ord-1780000000001 thanh toan', {})
  assert.ok(again.kind === 'request' && !again.created && again.request.id === m.request.id)

  const before = await fundBalance()
  assert.equal((await settle(m.request.code, 100000, 'R-ORD-1')).kind, 'posted')
  assert.equal((await settle(m.request.code, 150000, 'R-ORD-2')).kind, 'posted')
  const o = await order('ORD-1780000000001')
  assert.deepEqual([num(o.paid_amount), num(o.debt_amount), o.status], [250000, 0, 'completed'])
  assert.equal(await fundBalance(), before + 250000)
  assert.equal((await byContent('ORD-1780000000001', {})).kind, 'order_paid', 'a paid order opens no new QR')

  // QR-… orders (online ordering) match too; "SEVQR"/"VIETQR" prefixes never do
  await seedOrder('QR-707349223', { total: 40000, paid: 0 })
  const qr = await byContent('SEVQR VIETQR QR707349223 chuyen', {})
  assert.ok(qr.kind === 'request' && qr.orderNo === 'QR-707349223')
  assert.deepEqual(extractOrderRefs('SEVQR chuyen tien 0912345678'), [])

  // Real POS numbers keep several dashes and no order_no: ORD-E007393D-10223, paid as ORDE007393D10223 glued to a word
  await q(`INSERT INTO orders (id, order_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, created_at)
           VALUES ('ORD-E007393D-10223', NULL, $1, $2, 'completed', '68000', '0', '68000', 'C-DEFAULT-RETAIL', 'Khách lẻ', '2026-12-01 10:00:00')`, [TENANT, BRANCH])
  const pos = await byContent('MBVCB.1.ORDE007393D10223CHUYENKHOAN.CT tu 0123', {})
  assert.ok(pos.kind === 'request' && pos.orderNo === 'ORD-E007393D-10223' && num(pos.request.amount) === 68000)
  assert.equal(pos.kind === 'request' && pos.request.order_no, 'ORD-E007393D-10223', 'the QR is paid with the number as the shop knows it')

  // A bill printed before the order synced says LORD-<last 8 of the POS id>; the synced order keeps that id
  await q(`INSERT INTO orders (id, order_no, reference_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, created_at)
           VALUES ('ORD-E007393D-10300', NULL, '5b1d2c3e-7a8b-4c9d-8e1f-a2b307c5f9f9', $1, $2, 'completed', '10000', '0', '10000', 'C-DEFAULT-RETAIL', 'Khách lẻ', now())`, [TENANT, BRANCH])
  assert.deepEqual(extractOrderRefs('NGUYEN VAN A chuyen khoan LORD-07C5F9F9'), ['LORD07C5F9F9'], 'not read as ORD-07C5F9F9')
  const local = await byContent('MBVCB.2.LORD07C5F9F9.CT tu 0123', {})
  assert.ok(local.kind === 'request' && local.orderNo === 'ORD-E007393D-10300' && num(local.request.amount) === 10000)
  assert.equal((await byContent('LORD-0000ABCD', {})).kind, 'none')

  // Another branch's order is invisible; two orders in one content need a person
  assert.equal((await connector.withTransaction((tx) => findOrderRequestByRefsTx(tx, 'other-branch', ['ORD1780000000001'], {}))).kind, 'none')
  await seedOrder('ORD-1780000000002', { total: 10000, paid: 0 })
  await seedOrder('ORD-1780000000003', { total: 10000, paid: 0 })
  assert.equal((await byContent('ORD-1780000000002 ORD-1780000000003', {})).kind, 'ambiguous')
})

test('an invoice QR lives 30 days; re-printing extends a live POS QR instead of opening another', { skip }, async () => {
  await seedOrder('PO-TTL', { total: 50000, paid: 0 })
  const pos = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-TTL' })
  const hours = (d: string | Date) => (new Date(d).getTime() - Date.now()) / 3600e3
  assert.ok(hours(pos.request.expires_at) < 25 + 7, 'POS QR: about a day')
  const printed = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'PO-TTL', ttlHours: INVOICE_TTL_HOURS })
  assert.equal(printed.request.id, pos.request.id)
  assert.ok(hours(printed.request.expires_at) > 24 * 29, 'invoice QR: about a month')
})

test('a customer with many unpaid orders pays one invoice by its number: only that order is cleared, booked as debt collection', { skip }, async () => {
  await seedCustomer('KH-MANY', 300000)
  await seedOrder('ORD-MANY-0001', { total: 100000, paid: 0, debt: 100000, customer: 'KH-MANY', status: 'completed', created: '2026-11-01 09:00:00' })
  await seedOrder('ORD-MANY-0002', { total: 120000, paid: 0, debt: 120000, customer: 'KH-MANY', status: 'completed', created: '2026-11-05 09:00:00' })
  await seedOrder('ORD-MANY-0003', { total: 80000, paid: 0, debt: 80000, customer: 'KH-MANY', status: 'completed', created: '2026-11-09 09:00:00' })

  // The invoice of the newest order is paid: FIFO must not move the money to the oldest one
  const m = await connector.withTransaction((tx) => findOrderRequestByRefsTx(tx, BRANCH, extractOrderRefs('ORDMANY0003 chuyen khoan'), {}))
  assert.ok(m.kind === 'request')
  if (m.kind !== 'request') return
  const r = await settle(m.request.code, 80000, 'R-MANY-1')
  assert.equal(r.kind, 'posted')
  const [o1, o2, o3] = [await order('ORD-MANY-0001'), await order('ORD-MANY-0002'), await order('ORD-MANY-0003')]
  assert.deepEqual([num(o1.debt_amount), num(o2.debt_amount), num(o3.debt_amount)], [100000, 120000, 0])
  assert.equal(o3.payment_method, 'bank_transfer', 'cleared debt order shows how it was paid')
  const c = await customer('KH-MANY')
  assert.deepEqual([c.debt, c.statsDebt], [220000, 220000])
  const [cb] = await q(`SELECT category, reference_id, note FROM cashbook WHERE tenant_id = $1 AND id LIKE 'CB-%' AND note LIKE '%ORD-MANY-0003%' AND type = 'receipt'`, [TENANT])
  assert.deepEqual([cb.category, cb.reference_id], ['debt_collection', 'KH-MANY'])
  assert.match(cb.note, /^Gạch nợ đơn ORD-MANY-0003 \(80\.000đ\) của khách hàng/)

  // Undo puts the order, its payment method and the customer debt back
  if (r.kind !== 'posted') return
  await connector.withTransaction((tx) => reversePaymentReceiptTx(tx, { shopId: BRANCH, receiptId: 'R-MANY-1', by: 'u' }))
  const back = await order('ORD-MANY-0003')
  assert.deepEqual([num(back.debt_amount), back.payment_method], [80000, 'debt'])
  assert.equal((await customer('KH-MANY')).debt, 300000)
})
