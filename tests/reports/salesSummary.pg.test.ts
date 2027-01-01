import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import { listAllConnectorRows } from '../../apps/web/lib/server/listAllConnectorRows'
import {
  queryOrderDays,
  queryOrderPaymentMethods,
  queryPaymentMethods,
  queryPreviousSales,
  queryProcessedReturns,
  queryProductGroups,
  queryResourceGroups,
  queryStatusBreakdown,
  withReportTx,
} from '../../apps/web/lib/server/reports/pgReportQueries'
import {
  assembleOrderStats,
  assembleOverview,
  chartSeries,
  parseDayRange,
  rangeDays,
  rowsInRange,
  orderDaysFromRows,
  orderPaymentMethodsFromRows,
  paymentMethodsFromRows,
  previousMarks,
  previousSalesFromRows,
  processedReturnsFromRows,
  productGroupsFromRows,
  resourceGroupsFromRows,
  statusBreakdownFromRows,
  vnDays,
  withoutCancelled,
} from '../../apps/web/lib/server/reports/salesSummary'

// The SQL aggregates must give the same orders/stats and reports/overview as the
// row-based path they replace. Needs a DISPOSABLE database with the drizzle schema:
//   REPORTS_TEST_PG_URI=postgresql://localhost:5432/oni_table_sync_test pnpm test:reports
// Skipped when REPORTS_TEST_PG_URI is not set. Refuses a database whose name lacks "test".

const uri = process.env.REPORTS_TEST_PG_URI || ''
const skip = !uri ? 'REPORTS_TEST_PG_URI not set' : false

const TENANT = 'tenant-reports-test'
const BRANCH = 'branch-reports-test'
const requireFromAdapters = createRequire(path.resolve(process.cwd(), 'packages/adapters/package.json'))
let pool: PgPool
let connector: PostgresConnector

const days = vnDays()
const dayOffset = (n: number) => new Date(Date.parse(`${days.today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
// Vietnam wall-clock, as getGMT7Time() stores it
const at = (day: string, time = '12:00:00') => `${day} ${time}`

let seq = 0
async function order(o: { day: string; time?: string; total: string; debt?: string; status?: string; branch?: string | null; active?: string; method?: string; paid?: string; resource_id?: string; metadata?: Record<string, unknown> | string }) {
  const id = `RPT-O-${++seq}`
  await pool.query(
    `INSERT INTO orders (id, tenant_id, branch_id, status, total_amount, debt_amount, paid_amount, payment_method, resource_id, metadata, active, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
    [id, TENANT, o.branch === undefined ? BRANCH : o.branch, o.status ?? 'completed', o.total, o.debt ?? '0', o.paid ?? o.total, o.method ?? null,
     o.resource_id ?? null, o.metadata === undefined ? null : typeof o.metadata === 'string' ? o.metadata : JSON.stringify(o.metadata), o.active ?? 'TRUE', at(o.day, o.time)],
  )
  return id
}

async function item(orderId: string, productId: string, name: string, qty: string, lineTotal: string) {
  await pool.query(
    `INSERT INTO order_items (id, tenant_id, branch_id, order_id, product_id, product_name, qty, line_total, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
    [`RPT-I-${++seq}`, TENANT, BRANCH, orderId, productId, name, qty, lineTotal],
  )
}

async function payment(orderId: string, method: string, amount: string, paidAt: string, createdDay = days.today) {
  await pool.query(
    `INSERT INTO payments (id, tenant_id, branch_id, order_id, method, amount, paid_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [`RPT-P-${++seq}`, TENANT, BRANCH, orderId, method, amount, paidAt, at(createdDay)],
  )
}

async function ret(status: string, refund: string, createdDay: string, processedAt = '') {
  await pool.query(
    `INSERT INTO returns (id, tenant_id, branch_id, status, total_refund, processed_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [`RPT-R-${++seq}`, TENANT, BRANCH, status, refund, processedAt, at(createdDay)],
  )
}

async function clean() {
  for (const t of ['payments', 'order_items', 'returns', 'orders']) {
    await pool.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [TENANT])
  }
}

before(async () => {
  if (skip) return
  const { Pool } = requireFromAdapters('pg') as typeof import('pg')
  pool = new Pool({ connectionString: uri, max: 5 })
  const { rows } = await pool.query('SELECT current_database() AS db')
  if (!String(rows[0].db).includes('test')) throw new Error(`Refusing to run on non-test database ${rows[0].db}`)
  await clean()
  connector = new PostgresConnector(uri, TENANT, BRANCH)

  // Orders: today, yesterday, this week, older; junk amounts; other branch / no branch / soft-deleted
  const o1 = await order({ day: days.today, total: '100000', debt: '20000', method: 'cash', resource_id: 'R1', metadata: { resource_name: 'Bàn 1' } })
  // Cancelled but still carrying money, like an order merged into another
  const gone = await order({ day: days.today, total: '500000', debt: '40000', status: 'cancelled', method: 'momo', resource_id: 'R1' })
  await item(gone, 'P-COFFEE', 'Cà phê', '9', '500000')
  await payment(gone, 'cash', '500000', new Date().toISOString())
  const o2 = await order({ day: days.today, time: '00:00:01', total: '50000', method: 'bank_transfer', metadata: { resource_id: 'R2', resource_name: 'Bàn 2' } })
  await order({ day: days.today, time: '23:59:59', total: 'NaN', status: 'cancelled' })
  await order({ day: days.yesterday, total: '70000', metadata: { resource_name: 'Takeaway' } })
  await order({ day: dayOffset(-3), total: '30000', status: 'draft', metadata: '"not-an-object"' })
  await order({ day: dayOffset(-6), total: '', debt: 'abc' })
  await order({ day: dayOffset(-7), total: '45000' })
  await order({ day: dayOffset(-40), total: '999000', resource_id: 'R1' })
  await order({ day: dayOffset(1), total: '11000' }) // future-dated
  await order({ day: days.today, total: '5000', branch: null })
  await order({ day: days.today, total: '6000', branch: '' })
  await order({ day: days.today, total: '777000', branch: 'other-branch' })
  await order({ day: days.today, total: '888000', active: 'FALSE' })

  await item(o1, 'P-COFFEE', 'Cà phê', '2', '40000')
  await item(o1, 'P-COFFEE', 'Cà phê sữa', '1', '25000')
  await item(o1, 'time_charge_R1', 'Tiền giờ', '1', '35000')
  await item(o2, 'P-TEA', 'Trà', '5', 'NaN')
  await item(o2, 'P-TEA', 'Trà', '1.5', '15000')

  // Payments: paid_at as ISO Z, naive Vietnam time, empty (falls back to the order date)
  await payment(o1, 'cash', '80000', new Date().toISOString())
  await payment(o1, 'CASH', '20000', `${days.today}T09:00:00.000`)
  await payment(o2, 'bank_transfer_vcb', '50000', '')
  await payment(o2, 'momo', '12345', `${dayOffset(-45)}T09:00:00.000`)

  // Returns: only processed ones this month count
  await ret('processed', '15000', days.today, new Date().toISOString())
  await ret('processed', '5000', dayOffset(-40), '')
  await ret('pending', '99000', days.today)
  await ret('rejected', '88000', days.today)
})

after(async () => {
  if (skip) return
  await clean()
  await pool.end()
})

async function sqlInputs(skipCancelled = false) {
  const r = await withReportTx(connector, async (tx) => ({
    buckets: await queryOrderDays(tx, days.seriesStart, { skipCancelled }),
    returns: await queryProcessedReturns(tx, days.monthStart),
    statusBreakdown: await queryStatusBreakdown(tx),
    productGroups: await queryProductGroups(tx),
    paymentMethods: await queryPaymentMethods(tx, days.monthStart),
    orderPaymentMethods: await queryOrderPaymentMethods(tx, days.monthStart),
    resourceGroups: await queryResourceGroups(tx, days),
  }))
  assert.ok(r, 'Postgres connector must take the SQL path')
  return r
}

async function rowInputs(skipCancelled = false) {
  const orders = await listAllConnectorRows(connector, 'orders', { sortBy: 'created_at' }, 3)
  const returns = await listAllConnectorRows(connector, 'returns')
  const items = await listAllConnectorRows(connector, 'order-items')
  const payments = await listAllConnectorRows(connector, 'payments')
  const sales = withoutCancelled({ orders, items, payments })
  return {
    buckets: orderDaysFromRows(skipCancelled ? sales.orders : orders, days.seriesStart),
    returns: processedReturnsFromRows(returns, days.monthStart),
    statusBreakdown: statusBreakdownFromRows(orders),
    productGroups: productGroupsFromRows(sales.items),
    paymentMethods: paymentMethodsFromRows(sales.payments, orders, days.monthStart),
    orderPaymentMethods: orderPaymentMethodsFromRows(sales.orders, days.monthStart),
    resourceGroups: resourceGroupsFromRows(sales.orders, days),
  }
}

test('orders/stats: SQL path matches the row path', { skip }, async () => {
  const sql = await sqlInputs()
  const rows = await rowInputs()
  const viaSql = assembleOrderStats(sql.buckets, sql.returns, days)
  assert.deepEqual(viaSql, assembleOrderStats(rows.buckets, rows.returns, days))

  // today: 100k + 50k + NaN(0) + branch NULL 5k + branch '' 6k + future 11k
  // orders/stats is the order list's own count: cancelled orders stay in (500k, 40k debt)
  assert.equal(viaSql.today.count, 7)
  assert.equal(viaSql.today.revenue, 672000)
  assert.equal(viaSql.today.debt, 60000)
  assert.equal(viaSql.yesterday.count, 1)
  assert.equal(viaSql.week.count, 10)
  assert.deepEqual(viaSql.returns, { count: 1, revenue: 15000, debt: 0 })
})

test('reports/overview: SQL path matches the row path', { skip }, async () => {
  const resources = [{ id: 'R1', name: 'Bàn số 1', status: 'occupied', zone: 'A' }, { id: 'R2', name: 'Bàn số 2', status: 'available', zone: 'A' }]
  const viaSql = assembleOverview(await sqlInputs(true), resources, 'cafe', days)
  const viaRows = assembleOverview(await rowInputs(true), resources, 'cafe', days)
  assert.deepEqual(viaSql, viaRows)

  assert.deepEqual(viaSql.topProducts.map((p) => [p.id, p.revenue, p.qty]), [['P-COFFEE', 65000, 3], ['P-TEA', 15000, 6.5]])
  assert.equal(viaSql.topResources.find((r) => r.id === 'R1')?.count, 2)
  assert.ok(!viaSql.topResources.some((r) => r.id.toLowerCase().startsWith('takeaway')))
  assert.equal(viaSql.paymentRevenue.cash, 100000)
  assert.equal(viaSql.paymentRevenue.bank_transfer, 50000)
  assert.equal(viaSql.paymentRevenue.momo, undefined)
  assert.equal(viaSql.kpi.returns.count, 1)
  // Two cancelled orders: none of their money or count, but still in the status list
  assert.deepEqual(viaSql.kpi.today, { orders: 5, revenue: 172000, debt: 20000 })
  assert.equal(viaSql.statusBreakdown.cancelled, 2)
})

test('previousMarks compares equal stretches of time', () => {
  // 15:30 on 12 December 2026 in Vietnam
  assert.deepEqual(previousMarks(new Date('2026-12-12T08:30:00Z')), {
    dayStart: '2026-12-11 00:00:00', dayEnd: '2026-12-11 15:30:00', monthStart: '2026-11-01 00:00:00', monthEnd: '2026-11-12 15:30:00',
  })
  // January looks back at December; just after midnight in Vietnam is still the day before in UTC
  assert.deepEqual(previousMarks(new Date('2026-12-31T17:05:00Z')), {
    dayStart: '2026-12-31 00:00:00', dayEnd: '2026-12-31 00:05:00', monthStart: '2026-12-01 00:00:00', monthEnd: '2026-12-01 00:05:00',
  })
  // 31 March has no match in February: all of February
  assert.equal(previousMarks(new Date('2026-03-31T05:00:00Z')).monthEnd, '2026-03-01 00:00:00')
})

test('previous sales: SQL path matches the row path and stops at the same time of day', { skip }, async () => {
  const orders = await listAllConnectorRows(connector, 'orders', { sortBy: 'created_at' }, 3)
  const noon = (time: string) => previousMarks(new Date(`${days.today}T${time}+07:00`))
  for (const [time, expected] of [['11:59:59', { orders: 0, revenue: 0 }], ['12:00:01', { orders: 1, revenue: 70000 }]] as const) {
    const sql = await withReportTx(connector, (tx) => queryPreviousSales(tx, noon(time)))
    assert.deepEqual(sql, previousSalesFromRows(orders, noon(time)), time)
    assert.deepEqual(sql?.today, expected, time)
  }
  // A whole earlier month, with the order of 40 days ago in it
  const marks = { dayStart: dayOffset(-1), dayEnd: dayOffset(-1), monthStart: `${dayOffset(-41)} 00:00:00`, monthEnd: `${dayOffset(-5)} 00:00:00` }
  const sql = await withReportTx(connector, (tx) => queryPreviousSales(tx, marks))
  assert.deepEqual(sql, previousSalesFromRows(orders, marks))
  assert.deepEqual(sql?.month, { orders: 3, revenue: 999000 + 45000 })
})

test('reports/overview for a chosen period: SQL path matches the row path', { skip }, async () => {
  for (const [from, to] of [[days.yesterday, days.yesterday], [dayOffset(-7), days.yesterday], [dayOffset(-45), dayOffset(-40)], [dayOffset(-7), days.today]]) {
    const range = parseDayRange(from, to)
    assert.ok(range && range !== 'invalid')
    const d = rangeDays(range)
    const sql = await withReportTx(connector, async (tx) => ({
      buckets: await queryOrderDays(tx, d.seriesStart, { until: range.until, skipCancelled: true }),
      returns: await queryProcessedReturns(tx, d.monthStart, range.until),
      statusBreakdown: await queryStatusBreakdown(tx, range),
      productGroups: await queryProductGroups(tx, range),
      paymentMethods: await queryPaymentMethods(tx, d.monthStart, range.until),
      orderPaymentMethods: await queryOrderPaymentMethods(tx, d.monthStart, range.until),
      resourceGroups: await queryResourceGroups(tx, d, range),
    }))
    assert.ok(sql)
    const all = {
      orders: await listAllConnectorRows(connector, 'orders', { sortBy: 'created_at' }, 3),
      returns: await listAllConnectorRows(connector, 'returns'),
      items: await listAllConnectorRows(connector, 'order-items'),
      payments: await listAllConnectorRows(connector, 'payments'),
    }
    const r = rowsInRange({ ...all, ...withoutCancelled(all) }, range)
    const viaRows = assembleOverview({
      buckets: orderDaysFromRows(r.orders, d.seriesStart),
      returns: processedReturnsFromRows(r.returns, d.monthStart),
      statusBreakdown: statusBreakdownFromRows(rowsInRange(all, range).orders),
      productGroups: productGroupsFromRows(r.items),
      paymentMethods: paymentMethodsFromRows(r.payments, all.orders, d.monthStart),
      orderPaymentMethods: orderPaymentMethodsFromRows(r.orders, d.monthStart),
      resourceGroups: resourceGroupsFromRows(r.orders, d),
    }, [], 'cafe', d)
    const viaSql = assembleOverview(sql, [], 'cafe', d)
    assert.deepEqual(viaSql, viaRows, `${from} → ${to}`)

    if (from === to) {
      assert.deepEqual(viaSql.kpi.month, { orders: 1, revenue: 70000, debt: 0 })
      assert.equal(viaSql.revenueSeries.length, 1)
      assert.equal(viaSql.topProducts.length, 0)
    }
    if (to === dayOffset(-40)) {
      assert.deepEqual(viaSql.kpi.returns, { count: 1, refund: 5000 })
      assert.equal(viaSql.paymentRevenue.momo, 12345)
    }
    // The future-dated order and the other branch stay out
    if (to === days.today) assert.equal(viaSql.kpi.month.revenue, 161000 + 70000 + 30000 + 45000)
  }
})

test('parseDayRange rejects periods that cannot be read', () => {
  assert.equal(parseDayRange(null, null), null)
  assert.deepEqual(parseDayRange('2026-12-31', '2026-12-31'), { from: '2026-12-31', to: '2026-12-31', until: '2027-01-01' })
  for (const [a, b] of [['2026-12-02', '2026-12-01'], ['2026-02-30', '2026-03-01'], ['2026-01-01', null], ['2025-01-01', '2026-06-01'], ["2026-01-01'", '2026-01-02']]) {
    assert.equal(parseDayRange(a, b), 'invalid', `${a} → ${b}`)
  }
  assert.ok(parseDayRange('2028-01-01', '2028-12-31') !== 'invalid')
})

test('chartSeries groups long periods by month without losing revenue', () => {
  const series = Array.from({ length: 120 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), revenue: 10 }))
  assert.deepEqual(chartSeries(series).map((m) => [m.date, m.revenue]), [['2026-01', 310], ['2026-02', 280], ['2026-03', 310], ['2026-04', 300]])
  assert.equal(chartSeries(series.slice(0, 92)).length, 92)
})

test('SQL aggregates use the report indexes', { skip }, async () => {
  const plan = await withReportTx(connector, async (tx) => {
    await tx.query('SET LOCAL enable_seqscan = off')
    const rows = await tx.query(
      `EXPLAIN SELECT COUNT(*) FROM orders WHERE tenant_id = $1 AND (branch_id = $2 OR branch_id IS NULL OR branch_id = '') AND created_at >= $3::timestamp`,
      [TENANT, BRANCH, days.monthStart],
    )
    return rows.map((r) => r['QUERY PLAN']).join('\n')
  })
  assert.match(plan ?? '', /idx_orders_tenant_branch_created_at/)
})
