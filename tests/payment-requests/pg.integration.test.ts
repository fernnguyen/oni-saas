import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import {
  cancelPaymentRequest, createPaymentRequest, getPaymentRequest, getPublicPaymentRequest, settlePaymentRequestTx,
} from '../../apps/web/lib/server/paymentRequests/service'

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
  assert.deepEqual(Object.keys(pub!).sort(), ['amount', 'bank', 'code', 'expires_at', 'kind', 'order_no', 'paid_amount', 'remaining', 'status'])
  assert.equal(pub!.status, 'pending')
  assert.equal(await getPublicPaymentRequest(connector, 'other-branch', r.request.share_token), null)

  await cancelPaymentRequest(connector, BRANCH, r.request.id)
  const before = await fundBalance()
  assert.equal((await settle(r.request.code, 10000)).kind, 'closed')
  assert.equal(await fundBalance(), before)
  assert.equal((await settle('ONIZZZZZZZ', 10000)).kind, 'no_request')
})
