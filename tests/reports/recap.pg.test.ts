import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import { withReportTx } from '../../apps/web/lib/server/reports/pgReportQueries'
import { loadRecap } from '../../apps/web/lib/server/reports/loadRecap'
import * as q from '../../apps/web/lib/server/reports/recapQueries'

// Needs a DISPOSABLE database with the drizzle schema, like salesSummary.pg.test.ts:
//   REPORTS_TEST_PG_URI=postgresql://localhost:5432/oni_table_sync_test pnpm test:reports

const uri = process.env.REPORTS_TEST_PG_URI || ''
const skip = !uri ? 'REPORTS_TEST_PG_URI not set' : false
const TENANT = 'tenant-recap-test'
const BRANCH = 'branch-recap-test'
const RANGE = { from: '2026-01-01', to: '2027-01-01' }
const TABLES = ['order_items', 'returns', 'orders', 'products', 'categories', 'location_resources']
let pool: PgPool
let connector: PostgresConnector
let seq = 0

async function insert(table: string, row: Record<string, unknown>) {
  const full: Record<string, unknown> = { id: `RCP-${++seq}`, tenant_id: TENANT, branch_id: BRANCH, ...row }
  const cols = Object.keys(full)
  await pool.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(full))
  return full.id as string
}
const order = (at: string, total: string, o: Record<string, unknown> = {}) => insert('orders', { created_at: at, total_amount: total, status: 'completed', ...o })
const line = (order_id: string, product_id: string, qty: string, line_total: string, o: Record<string, unknown> = {}) =>
  insert('order_items', { order_id, product_id, product_name: product_id, qty, line_total, ...o })
const run = async <T>(fn: (tx: any) => Promise<T>) => (await withReportTx(connector, fn)) as T
async function clean() {
  for (const t of TABLES) await pool.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [TENANT])
}

before(async () => {
  if (skip) return
  const { Pool } = createRequire(path.resolve(process.cwd(), 'packages/adapters/package.json'))('pg') as typeof import('pg')
  pool = new Pool({ connectionString: uri, max: 3 })
  const { rows } = await pool.query('SELECT current_database() AS db')
  if (!String(rows[0].db).includes('test')) throw new Error(`Refusing to run on non-test database ${rows[0].db}`)
  await clean()
  connector = new PostgresConnector(uri, TENANT, BRANCH)

  const cat = await insert('categories', { name: 'Vitamin' })
  await insert('products', { id: 'RCP-A', name: 'Sữa', unit: 'hộp', cost_price: '6000', category_id: cat })
  await insert('products', { id: 'RCP-B', name: 'Mì', unit: 'gói', cost_price: '', metadata: JSON.stringify({ registration_no: 'VD-1' }) })
  await insert('location_resources', { id: 'RCP-R1', name: 'Sân Pickle 1' })

  // Year edges: both ends of 2026 count, neighbours do not
  const a = await order('2026-01-01 00:00:00', '100000', { customer_id: 'K1', customer_name: 'Trần An' })
  const b = await order('2026-12-31 23:59:59', '50000', { customer_id: 'K1', customer_name: 'Trần An', status: 'partially_refunded' })
  await order('2027-01-01 00:00:00', '999999')
  // Not sales
  for (const status of ['cancelled', 'in_progress', 'draft', 'pending']) await order('2026-06-01 10:00:00', '999999', { status })
  await order('2026-06-01 10:00:00', '999999', { is_return: 'TRUE' })
  await order('2026-06-01 10:00:00', '999999', { active: 'FALSE' })
  await order('2026-06-01 10:00:00', '999999', { branch_id: 'other' })
  // Walk-in customers are not regulars
  for (let i = 0; i < 3; i++) await order('2026-06-02 08:30:00', '10000', { customer_id: 'C-DEFAULT-RETAIL', customer_name: 'Khách lẻ' })
  await order('2026-06-02 08:30:00', 'NaN', { customer_id: 'K2', customer_name: 'Khách lẻ' })

  await line(a, 'RCP-A', '2', '20000')
  await line(a, 'RCP-A', '1', '10000', { unit_cost: '5000' })
  await line(b, 'RCP-B', '5', '15000')
  await line(b, 'time_charge_x', '3', '90000')
  const dead = await order('2026-06-03 10:00:00', '1', { status: 'cancelled' })
  await line(dead, 'RCP-B', '1000', '1')

  await insert('returns', { status: 'processed', total_refund: '7000', created_at: '2026-12-01 10:00:00', processed_at: '2026-11-30T17:30:00.000Z' })
  await insert('returns', { status: 'pending', total_refund: '999', created_at: '2026-12-01 10:00:00' })

  // Sessions: ISO, epoch ms, forgotten (20 days), missing check-out
  const stay = (check_in: unknown, check_out: unknown) => order('2026-07-01 09:00:00', '0', { resource_id: 'RCP-R1', metadata: JSON.stringify({ check_in, check_out }) })
  await stay('2026-07-01T02:00:00.000Z', '2026-07-01T04:30:00.000Z')
  await stay(String(Date.parse('2026-07-01T14:00:00Z')), '2026-07-02T03:00:00.000Z')
  await stay('2026-07-01T02:00:00.000Z', '2026-07-21T02:00:00.000Z')
  await stay('2026-07-01T02:00:00.000Z', '')
})

after(async () => {
  if (skip) return
  await clean()
  await pool.end()
})

test('only finished sales inside the year count', { skip }, async () => {
  const days = await run((tx) => q.queryRecapDays(tx, RANGE))
  assert.deepEqual(days.map((d) => [d.day, d.orders, d.revenue]), [
    ['2026-01-01', 1, 100000], ['2026-06-02', 4, 30000], ['2026-07-01', 4, 0], ['2026-12-31', 1, 50000],
  ])
  assert.equal(days[0].largestOrder, 100000)
})

test('refunds land on the Vietnam month they were processed in', { skip }, async () => {
  assert.deepEqual(await run((tx) => q.queryRecapRefunds(tx, RANGE)), { '2026-12': 7000 })
})

test('units, cost and coverage leave time charges out', { skip }, async () => {
  const items = await run((tx) => q.queryRecapItems(tx, RANGE))
  // 2 × current cost 6000 + 1 × saved cost 5000; "Mì" has no cost
  assert.deepEqual(items, { sold: 8, cost: 17000, productRevenue: 45000, costedRevenue: 30000 })
})

test('best sellers and categories', { skip }, async () => {
  const products = await run((tx) => q.queryRecapProducts(tx, RANGE))
  assert.deepEqual(products.map((p) => [p.name, p.qty, p.unit]), [['Mì', 5, 'gói'], ['Sữa', 3, 'hộp'], ['time_charge_x', 3, '']])
  assert.deepEqual((await run((tx) => q.queryRecapCategories(tx, RANGE))).map((c) => [c.name, c.qty]), [['Vitamin', 3]])
})

test('walk-in customers are not regulars', { skip }, async () => {
  assert.deepEqual(await run((tx) => q.queryRecapCustomers(tx, RANGE)), { returning: 1, returningOrders: 2, top: [{ name: 'Trần An', orders: 2 }] })
})

test('hours and nights skip forgotten and unfinished sessions', { skip }, async () => {
  const hours = await run((tx) => q.queryRecapUsage(tx, RANGE, 'hours'))
  assert.deepEqual([hours.orders, hours.timed, hours.hours], [4, 2, 15.5])
  const nights = await run((tx) => q.queryRecapUsage(tx, RANGE, 'nights'))
  assert.deepEqual([nights.timed, nights.nights], [3, 22])
  assert.deepEqual(await run((tx) => q.queryRecapResources(tx, RANGE)), [{ id: 'RCP-R1', name: 'Sân Pickle 1', orders: 4 }])
})

test('industry signals and earlier sales', { skip }, async () => {
  assert.equal(await run((tx) => q.queryMedicineShare(tx)), 0.5)
  assert.equal(await run((tx) => q.queryHasPickleball(tx)), true)
  assert.equal(await run((tx) => q.queryHasEarlierSales(tx, RANGE)), false)
  assert.equal(await run((tx) => q.queryHasEarlierSales(tx, { from: '2027-01-01', to: '2028-01-01' })), true)
})

test('loadRecap: small shops and non-Postgres connectors are not eligible', { skip }, async () => {
  const opts = { year: 2026, today: '2027-01-01', industry: 'retail', shopName: 'X' }
  assert.deepEqual(await loadRecap(connector, opts), { year: 2026, eligible: false, reason: 'not_enough_data' })
  assert.deepEqual(await loadRecap({} as any, opts), { year: 2026, eligible: false, reason: 'unsupported' })
})
