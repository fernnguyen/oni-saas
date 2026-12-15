import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import { parseSepayPayload, postSepayPaymentTx } from '../../apps/web/lib/server/sepay/webhook'

// SePay posting against a DISPOSABLE Postgres:
//   SEPAY_TEST_PG_URI=<uri of a db whose name contains "test"> pnpm test:sepay
// Falls back to TABLE_SYNC_TEST_PG_URI. Skipped when neither is set.
const uri = process.env.SEPAY_TEST_PG_URI || process.env.TABLE_SYNC_TEST_PG_URI || ''
const skip = !uri ? 'SEPAY_TEST_PG_URI / TABLE_SYNC_TEST_PG_URI not set' : false

const TENANT = 'tenant-sepay-test'
const BRANCH = 'branch-sepay-test'
const requireFromAdapters = createRequire(path.resolve(process.cwd(), 'packages/adapters/package.json'))
let pool: PgPool
let connector: PostgresConnector

const transfer = (id: number, amount: number) =>
  parseSepayPayload({ id, gateway: 'MB', accountNumber: '0123', amountIn: amount, transactionContent: 'ORD-T1', referenceCode: `R${id}` }, '')

const post = (id: number, amount: number, orderId = 'SO-1') =>
  connector.withTransaction((tx) =>
    postSepayPaymentTx(tx, { shopId: BRANCH, orderId, orderNo: orderId, transfer: transfer(id, amount), paidAt: '2026-12-15T10:00:00.000' }))

before(async () => {
  if (skip) return
  const { Pool } = requireFromAdapters('pg') as typeof import('pg')
  pool = new Pool({ connectionString: uri, max: 10 })
  const { rows } = await pool.query('SELECT current_database() AS db')
  if (!String(rows[0].db).includes('test')) throw new Error(`Refusing to run on non-test database ${rows[0].db}`)
  for (const t of ['cashbook', 'payments', 'payment_funds', 'orders']) {
    await pool.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [TENANT])
  }
  await pool.query(
    `INSERT INTO orders (id, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_name)
     VALUES ('SO-1', $1, $2, 'in_progress', '100000', '0', '100000', 'Anh A'),
            ('SO-OTHER', $1, 'another-branch', 'in_progress', '100000', '0', '100000', 'B')`,
    [TENANT, BRANCH],
  )
  await pool.query(
    `INSERT INTO payment_funds (id, tenant_id, branch_id, name, type, current_balance, is_default)
     VALUES ('F-CASH', $1, $2, 'Tiền mặt', 'cash', '0', 'TRUE'), ('F-BANK', $1, $2, 'NH', 'bank', '1000', 'FALSE')`,
    [TENANT, BRANCH],
  )
  connector = new PostgresConnector(uri, TENANT, BRANCH)
})

after(async () => {
  if (skip) return
  await pool.end()
  await (connector as any).pool?.end?.()
})

const state = async () => {
  const order = (await pool.query(`SELECT paid_amount, debt_amount, status FROM orders WHERE id='SO-1' AND tenant_id=$1`, [TENANT])).rows[0]
  const fund = (await pool.query(`SELECT current_balance FROM payment_funds WHERE id='F-BANK' AND tenant_id=$1`, [TENANT])).rows[0]
  const payments = Number((await pool.query(`SELECT count(*) FROM payments WHERE tenant_id=$1`, [TENANT])).rows[0].count)
  const cashbook = Number((await pool.query(`SELECT count(*) FROM cashbook WHERE tenant_id=$1`, [TENANT])).rows[0].count)
  return { order, balance: Number(fund.current_balance), payments, cashbook }
}

test('partial then duplicate retry then concurrent duplicates credit exactly once', { skip }, async () => {
  const r1 = await post(1, 40000)
  assert.equal(r1.kind, 'posted')
  let s = await state()
  assert.deepEqual([s.order.paid_amount, s.order.debt_amount, s.order.status], ['40000', '60000', 'in_progress'])
  assert.deepEqual([s.balance, s.payments, s.cashbook], [41000, 1, 1])

  assert.equal((await post(1, 40000)).kind, 'duplicate')

  // Same transfer delivered 5x in parallel + a different transfer in parallel
  const results = await Promise.all([...Array(5)].map(() => post(2, 60000)).concat([post(3, 10000)]))
  assert.equal(results.filter((r) => r.kind === 'posted').length, 2)
  s = await state()
  assert.deepEqual([s.order.paid_amount, s.order.debt_amount, s.order.status], ['100000', '0', 'completed'])
  assert.equal(s.balance, 1000 + 40000 + 60000 + 10000, 'every real transfer lands in the fund exactly once')
  assert.deepEqual([s.payments, s.cashbook], [3, 3])
})

test('order from another branch is refused and nothing is written', { skip }, async () => {
  const before = await state()
  await assert.rejects(post(9, 5000, 'SO-OTHER'), /not found in this branch/)
  const afterState = await state()
  assert.deepEqual([afterState.payments, afterState.balance], [before.payments, before.balance])
})
