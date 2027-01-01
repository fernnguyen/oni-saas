import { isTimeChargeProduct } from '@oni/core'
import { num, params, scope, isReturn, vnTime, type ReportTx } from './pgReportQueries'

// SQL aggregates behind reports/recap (Postgres only). Same conventions as
// pgReportQueries.ts: Vietnam wall-clock created_at, junk money counts as 0.
//
// A sale is a finished order. Cancelled orders and orders still open (draft,
// confirmed, processing, in_progress, pending) are not part of the year.

const SALE_STATUSES = `('completed', 'returning', 'partially_refunded', 'refunded')`
/** Shared "Khách lẻ" record plus virtual customers: not a person who came back. */
const realCustomer = `COALESCE(customer_id, '') <> '' AND customer_id <> 'C-DEFAULT-RETAIL' AND customer_id NOT LIKE 'virtual:%' AND lower(btrim(COALESCE(customer_name, ''))) NOT IN ('khách lẻ', 'khách vãng lai')`

const MAX_STAY_NIGHTS = 60
const MAX_SESSION_HOURS = 24

export interface YearRange { from: string; to: string }

const yearParams = (tx: ReportTx, r: YearRange) => params(tx, r.from, r.to)

const sale = (alias = '') => {
  const a = alias ? `${alias}.` : ''
  return `${scope(alias)} AND ${a}status IN ${SALE_STATUSES} AND NOT ${alias ? isReturn.replace('is_return', `${a}is_return`) : isReturn}
        AND ${a}created_at >= $3::timestamp AND ${a}created_at < $4::timestamp`
}

export interface RecapDay { day: string; orders: number; revenue: number; largestOrder: number }
export interface RecapHour { hour: number; orders: number }
export interface RecapItemGroup { id: string; name: string; qty: number; unit: string }
export interface RecapCustomers {
  returning: number
  returningOrders: number
  top: { name: string; orders: number }[]
}
export interface RecapResource { id: string; name: string; orders: number }
/** costedRevenue: product revenue whose cost is known, out of productRevenue */
export interface RecapItems { sold: number; cost: number; productRevenue: number; costedRevenue: number }
export interface RecapUsage { orders: number; timed: number; hours: number; nights: number }

export async function queryRecapDays(tx: ReportTx, r: YearRange): Promise<RecapDay[]> {
  const rows = await tx.query(
    `SELECT to_char(created_at, 'YYYY-MM-DD') AS day, COUNT(*)::int AS orders,
            SUM(${num('total_amount')}) AS revenue, MAX(${num('total_amount')}) AS largest
       FROM orders WHERE ${sale()} GROUP BY 1 ORDER BY 1`,
    yearParams(tx, r),
  )
  return rows.map((x) => ({ day: x.day, orders: x.orders, revenue: Number(x.revenue), largestOrder: Number(x.largest) }))
}

/** Processed refunds by month (YYYY-MM), on the day they were processed, like reports/profit. */
export async function queryRecapRefunds(tx: ReportTx, r: YearRange): Promise<Record<string, number>> {
  const at = `COALESCE(${vnTime('processed_at')}, created_at)`
  const rows = await tx.query(
    `SELECT to_char(${at}, 'YYYY-MM') AS month, SUM(${num('total_refund')}) AS refund
       FROM returns
      WHERE ${scope()} AND status = 'processed' AND ${at} >= $3::timestamp AND ${at} < $4::timestamp
      GROUP BY 1`,
    yearParams(tx, r),
  )
  return Object.fromEntries(rows.map((x) => [x.month, Number(x.refund)]))
}

export async function queryRecapHours(tx: ReportTx, r: YearRange): Promise<RecapHour[]> {
  const rows = await tx.query(
    `SELECT EXTRACT(hour FROM created_at)::int AS hour, COUNT(*)::int AS orders
       FROM orders WHERE ${sale()} GROUP BY 1 ORDER BY 1`,
    yearParams(tx, r),
  )
  return rows.map((x) => ({ hour: x.hour, orders: x.orders }))
}

/** Best sellers by quantity. Time charges are still in here: the caller drops them. */
export async function queryRecapProducts(tx: ReportTx, r: YearRange, limit = 30): Promise<RecapItemGroup[]> {
  const rows = await tx.query(
    `SELECT i.product_id AS id, MAX(COALESCE(NULLIF(p.name, ''), i.product_name, '')) AS name,
            MAX(COALESCE(NULLIF(p.unit, ''), i.unit_name, '')) AS unit, SUM(${num('i.qty')}) AS qty
       FROM order_items i
       JOIN orders o ON o.id = i.order_id AND ${sale('o')}
       LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
      WHERE ${scope('i')} AND COALESCE(i.product_id, '') <> ''
      GROUP BY 1 HAVING SUM(${num('i.qty')}) > 0
      ORDER BY qty DESC, id LIMIT ${Number(limit)}`,
    yearParams(tx, r),
  )
  return rows.map((x) => ({ id: x.id, name: x.name, unit: x.unit, qty: Number(x.qty) }))
}

/**
 * Units sold and cost of goods. Cost is the one saved on the line, else the product's
 * current cost, exactly like reports/profit, so gross profit matches that report.
 * Time charges are not goods: they count in neither units nor cost coverage.
 */
export async function queryRecapItems(tx: ReportTx, r: YearRange): Promise<RecapItems> {
  const rows = await tx.query(
    `SELECT product_id AS id, SUM(qty) AS sold, SUM(qty * cost) AS cost, SUM(total) AS revenue,
            COALESCE(SUM(total) FILTER (WHERE cost > 0), 0) AS costed
       FROM (SELECT COALESCE(i.product_id, '') AS product_id, ${num('i.qty')} AS qty, ${num('i.line_total')} AS total,
                    COALESCE(NULLIF(${num('i.unit_cost')}, 0), ${num('p.cost_price')}) AS cost
               FROM order_items i
               JOIN orders o ON o.id = i.order_id AND ${sale('o')}
               LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
              WHERE ${scope('i')}) l
      GROUP BY 1`,
    yearParams(tx, r),
  )
  const out: RecapItems = { sold: 0, cost: 0, productRevenue: 0, costedRevenue: 0 }
  for (const x of rows) {
    out.cost += Number(x.cost)
    if (isTimeChargeProduct(x.id)) continue
    out.sold += Number(x.sold)
    out.productRevenue += Number(x.revenue)
    out.costedRevenue += Number(x.costed)
  }
  return out
}

/** Same as queryRecapProducts by category: pharmacies never show medicine names. */
export async function queryRecapCategories(tx: ReportTx, r: YearRange, limit = 5): Promise<RecapItemGroup[]> {
  const rows = await tx.query(
    `SELECT c.id, MAX(c.name) AS name, SUM(${num('i.qty')}) AS qty
       FROM order_items i
       JOIN orders o ON o.id = i.order_id AND ${sale('o')}
       JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
       JOIN categories c ON c.id = p.category_id AND c.tenant_id = i.tenant_id
      WHERE ${scope('i')} AND COALESCE(c.name, '') <> ''
      GROUP BY 1 HAVING SUM(${num('i.qty')}) > 0
      ORDER BY qty DESC, c.id LIMIT ${Number(limit)}`,
    yearParams(tx, r),
  )
  return rows.map((x) => ({ id: x.id, name: x.name, unit: '', qty: Number(x.qty) }))
}

export async function queryRecapCustomers(tx: ReportTx, r: YearRange): Promise<RecapCustomers> {
  const rows = await tx.query(
    `SELECT name, orders, COUNT(*) OVER ()::int AS returning, SUM(orders) OVER ()::int AS returning_orders
       FROM (SELECT customer_id, MAX(COALESCE(customer_name, '')) AS name, COUNT(*)::int AS orders
               FROM orders WHERE ${sale()} AND ${realCustomer}
              GROUP BY customer_id HAVING COUNT(*) >= 2) c
      ORDER BY orders DESC, customer_id LIMIT 3`,
    yearParams(tx, r),
  )
  return {
    returning: rows[0]?.returning ?? 0,
    returningOrders: rows[0]?.returning_orders ?? 0,
    top: rows.map((x) => ({ name: x.name, orders: x.orders })),
  }
}

const resourceRows = `
  SELECT COALESCE(NULLIF(metadata->>'resource_id', ''), NULLIF(resource_id, ''), NULLIF(metadata->>'resource_name', '')) AS key,
         COALESCE(metadata->>'resource_name', '') AS name,
         metadata->>'check_in' AS check_in, metadata->>'check_out' AS check_out
    FROM orders WHERE ${sale()}`
const realResource = `key IS NOT NULL AND lower(key) NOT LIKE 'takeaway%'`

export async function queryRecapResources(tx: ReportTx, r: YearRange, limit = 5): Promise<RecapResource[]> {
  const rows = await tx.query(
    `SELECT o.key AS id, COALESCE(NULLIF(MAX(l.name), ''), NULLIF(MAX(o.name), ''), o.key) AS name, COUNT(*)::int AS orders
       FROM (${resourceRows}) o
       LEFT JOIN location_resources l ON l.id = o.key AND l.tenant_id = $1
      WHERE ${realResource}
      GROUP BY o.key ORDER BY orders DESC, o.key LIMIT ${Number(limit)}`,
    yearParams(tx, r),
  )
  return rows.map((x) => ({ id: x.id, name: x.name, orders: x.orders }))
}

// check_in / check_out are ISO strings, or epoch milliseconds on older orders
const moment = (col: string) =>
  `(CASE WHEN ${col} ~ '^[0-9]{13}$' THEN to_timestamp(${col}::bigint / 1000.0) AT TIME ZONE 'Asia/Ho_Chi_Minh' ELSE ${vnTime(col)} END)`

/** Hours played and nights stayed. Impossible or forgotten sessions are not counted as timed. */
export async function queryRecapUsage(tx: ReportTx, r: YearRange, unit: 'hours' | 'nights'): Promise<RecapUsage> {
  const valid = unit === 'nights'
    ? `t_out > t_in AND t_out::date - t_in::date <= ${MAX_STAY_NIGHTS}`
    : `t_out > t_in AND t_out - t_in <= interval '${MAX_SESSION_HOURS} hours'`
  const [row] = await tx.query(
    `SELECT COUNT(*)::int AS orders, (COUNT(*) FILTER (WHERE ${valid}))::int AS timed,
            COALESCE(SUM(EXTRACT(epoch FROM t_out - t_in) / 3600) FILTER (WHERE ${valid}), 0) AS hours,
            COALESCE(SUM(GREATEST(1, t_out::date - t_in::date)) FILTER (WHERE ${valid}), 0) AS nights
       FROM (SELECT ${moment('check_in')} AS t_in, ${moment('check_out')} AS t_out
               FROM (${resourceRows}) o WHERE ${realResource}) t`,
    yearParams(tx, r),
  )
  return { orders: row.orders, timed: row.timed, hours: Number(row.hours), nights: Number(row.nights) }
}

/** Share of active products carrying medicine details: tells a pharmacy from other retail shops. */
export async function queryMedicineShare(tx: ReportTx): Promise<number> {
  const [row] = await tx.query(
    `SELECT COUNT(*)::int AS total,
            (COUNT(*) FILTER (WHERE COALESCE(NULLIF(metadata->>'registration_no', ''), NULLIF(metadata->>'medicine_code', ''), NULLIF(metadata->>'active_ingredient', '')) IS NOT NULL))::int AS medicines
       FROM products WHERE ${scope()}`,
    params(tx),
  )
  return row.total > 0 ? row.medicines / row.total : 0
}

export async function queryHasPickleball(tx: ReportTx): Promise<boolean> {
  const rows = await tx.query(
    `SELECT 1 FROM location_resources WHERE ${scope()} AND name ILIKE '%pickle%' LIMIT 1`,
    params(tx),
  )
  return rows.length > 0
}

/** True when the branch already sold before this year: then the recap covers the whole year. */
export async function queryHasEarlierSales(tx: ReportTx, r: YearRange): Promise<boolean> {
  const rows = await tx.query(
    `SELECT 1 FROM orders WHERE ${scope()} AND status IN ${SALE_STATUSES} AND created_at < $3::timestamp LIMIT 1`,
    params(tx, r.from),
  )
  return rows.length > 0
}
