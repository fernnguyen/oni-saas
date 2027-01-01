import { NextRequest, NextResponse } from 'next/server'
import type { IDataConnector } from '@oni/adapters'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { listAllConnectorRows } from '@/lib/server/listAllConnectorRows'
import { ReportBusyError, runReport } from '@/lib/server/reports/reportGuard'
import {
  isPgDataError,
  queryOrderDays,
  queryOrderPaymentMethods,
  queryPaymentMethods,
  queryPreviousSales,
  queryProcessedReturns,
  queryProductGroups,
  queryResourceGroups,
  queryStatusBreakdown,
  withReportTx,
} from '@/lib/server/reports/pgReportQueries'
import {
  assembleOverview,
  chartSeries,
  orderDaysFromRows,
  orderPaymentMethodsFromRows,
  parseDayRange,
  paymentMethodsFromRows,
  previousMarks,
  previousSalesFromRows,
  processedReturnsFromRows,
  productGroupsFromRows,
  rangeDays,
  resourceGroupsFromRows,
  rowsInRange,
  statusBreakdownFromRows,
  vnDays,
  withoutCancelled,
  type DayRange,
  type OverviewInputs,
  type VnDays,
} from '@/lib/server/reports/salesSummary'
import { handleApiError } from '../../../_helpers'

const CACHE_TTL_MS = 30_000

async function overviewInputs(connector: IDataConnector, days: VnDays, range?: DayRange): Promise<OverviewInputs> {
  const until = range?.until
  const marks = range ? null : previousMarks()
  try {
    const sql = await withReportTx(connector, async (tx) => ({
      buckets: await queryOrderDays(tx, days.seriesStart, { until, skipCancelled: true }),
      returns: await queryProcessedReturns(tx, days.monthStart, until),
      statusBreakdown: await queryStatusBreakdown(tx, range),
      productGroups: await queryProductGroups(tx, range),
      paymentMethods: await queryPaymentMethods(tx, days.monthStart, until),
      orderPaymentMethods: await queryOrderPaymentMethods(tx, days.monthStart, until),
      resourceGroups: await queryResourceGroups(tx, days, range),
      previous: marks ? await queryPreviousSales(tx, marks) : undefined,
    }))
    if (sql) return sql
  } catch (e) {
    if (!isPgDataError(e)) throw e
    console.error('[reports/overview] SQL aggregate failed on bad data, using row fallback', e)
  }

  // Non-Postgres connectors: read every page (a fixed limit silently drops the newest rows)
  const [allOrders, allReturns, allItems, allPayments] = await Promise.all([
    listAllConnectorRows(connector, 'orders', { sortBy: 'created_at' }),
    // Tab Returns may not exist yet — fall back to empty gracefully
    listAllConnectorRows(connector, 'returns').catch(() => []),
    listAllConnectorRows(connector, 'order-items', { sortBy: 'created_at' }),
    listAllConnectorRows(connector, 'payments', { sortBy: 'created_at' }).catch(() => []),
  ])
  const sales = withoutCancelled({ orders: allOrders, items: allItems, payments: allPayments })
  const { orders, returns, items, payments } = range
    ? rowsInRange({ ...sales, returns: allReturns }, range)
    : { ...sales, returns: allReturns }
  const statusOrders = range ? rowsInRange({ orders: allOrders, returns: [], items: [], payments: [] }, range).orders : allOrders
  return {
    buckets: orderDaysFromRows(orders, days.seriesStart),
    returns: processedReturnsFromRows(returns, days.monthStart),
    statusBreakdown: statusBreakdownFromRows(statusOrders),
    productGroups: productGroupsFromRows(items),
    paymentMethods: paymentMethodsFromRows(payments, allOrders, days.monthStart),
    orderPaymentMethods: orderPaymentMethodsFromRows(orders, days.monthStart),
    resourceGroups: resourceGroupsFromRows(orders, days),
    previous: marks ? previousSalesFromRows(orders, marks) : undefined,
  }
}

/**
 * Cancelled orders only show in statusBreakdown.
 *
 * GET reports/overview — today, this month and the last 30 days. kpi.previous holds
 * yesterday and last month up to the same time, to compare with.
 * With ?from=&to= (YYYY-MM-DD, both included) every figure covers that period instead:
 * kpi.month and kpi.returns hold its totals, and the series is monthly beyond 92 days.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ shopId: string }> }
) {
  try {
    const { shopId } = await params
    const { shop, connector } = await requireShopAccess(shopId, 'reports.view_shop')
    const industryType = shop?.industry_type ?? 'retail'
    const fresh = req.nextUrl.searchParams.get('fresh') === '1'

    const range = parseDayRange(req.nextUrl.searchParams.get('from'), req.nextUrl.searchParams.get('to'))
    if (range === 'invalid') {
      return NextResponse.json({ error: 'Khoảng ngày không hợp lệ (tối đa 366 ngày)' }, { status: 400 })
    }

    const period = range ? `:${range.from}:${range.to}` : ''
    const result = await runReport(`reports-overview:${shopId}:${industryType}${period}`, { ttlMs: CACHE_TTL_MS, fresh }, async () => {
      const days = range ? rangeDays(range) : vnDays()
      // Sequential on purpose: each guarded job holds at most one pool connection
      const inputs = await overviewInputs(connector, days, range ?? undefined)
      const resources = await listAllConnectorRows(connector, 'location-resources').catch(() => [])
      const overview = assembleOverview(inputs, resources, industryType, days)
      return range ? { ...overview, revenueSeries: chartSeries(overview.revenueSeries) } : overview
    })

    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof ReportBusyError) return NextResponse.json({ error: e.message }, { status: e.status })
    return handleApiError(e, 'GET reports/overview')
  }
}
