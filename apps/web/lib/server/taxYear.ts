import type { IDataConnector } from '@oni/adapters'
import { listAllConnectorRows } from '@/lib/server/listAllConnectorRows'
import type { TaxDay } from '@/lib/taxBooks'

type Row = Record<string, string>

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1_000

/**
 * Đơn đã bán. Đơn bị trả một phần/toàn bộ vẫn là doanh thu tại ngày bán;
 * phần trả được trừ bằng phiếu trả hàng vào ngày xử lý phiếu. Loại các đơn này
 * ra thì phiếu trả bị trừ hai lần.
 */
const SOLD_STATUSES = new Set(['completed', 'partially_refunded', 'refunded'])

/**
 * Ngày theo giờ Việt Nam (YYYY-MM-DD). Giá trị có múi giờ (`Z`, `+07:00`) được
 * đổi sang GMT+7; giá trị không có múi giờ (getGMT7Time) đã là giờ Việt Nam.
 */
export function vietnamDateKey(value: string | undefined) {
  if (!value) return ''
  const text = value.trim().replace(' ', 'T')
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : ''
  const time = new Date(text).getTime()
  if (!Number.isFinite(time)) return ''
  return new Date(time + VIETNAM_OFFSET_MS).toISOString().slice(0, 10)
}

function parseAmount(value: string | undefined) {
  return parseFloat(value ?? '0') || 0
}

export interface TaxYearData {
  year: number
  /** Mỗi ngày có phát sinh một dòng, kèm thuế GTGT theo mức thuế suất. */
  days: TaxDay[]
}

/**
 * Dựng doanh thu ghi sổ của một năm, gom theo ngày.
 *
 * Ngày ghi sổ của đơn là ngày tạo đơn (`created_at`): `updated_at` đổi mỗi khi
 * sửa đơn hoặc xử lý trả hàng nên sẽ kéo doanh thu sang kỳ khác.
 */
export function buildTaxYear(orderItems: Row[], orders: Row[], returns: Row[], year: number): TaxYearData {
  const yearPrefix = `${year}-`
  const days = new Map<string, TaxDay>()
  const dayOf = (date: string) => {
    let day = days.get(date)
    if (!day) {
      day = { date, order_count: 0, return_count: 0, gross_sales: 0, refunds: 0, revenue: 0, tax_amount: 0, rates: {} }
      days.set(date, day)
    }
    return day
  }
  const addRate = (day: TaxDay, rate: string, subtotal: number, tax: number) => {
    const rates = (day.rates ??= {})
    rates[rate] ??= { subtotal: 0, tax: 0 }
    rates[rate].subtotal += subtotal
    rates[rate].tax += tax
  }

  const soldOrders = new Map<string, { total: number; date: string }>()
  for (const order of orders) {
    const orderId = order.order_id || order.id
    if (!orderId || !SOLD_STATUSES.has(order.status) || order.is_return === 'TRUE') continue
    const date = vietnamDateKey(order.created_at)
    if (!date.startsWith(yearPrefix)) continue
    soldOrders.set(orderId, { total: parseAmount(order.total_amount), date })
  }

  const taxByOrder = new Map<string, number>()
  for (const item of orderItems) {
    if (!item.order_id || !soldOrders.has(item.order_id)) continue
    taxByOrder.set(item.order_id, (taxByOrder.get(item.order_id) ?? 0) + parseAmount(item.tax_amount))
  }

  for (const [orderId, { total, date }] of soldOrders) {
    const tax = Math.min(taxByOrder.get(orderId) ?? 0, total)
    const day = dayOf(date)
    day.order_count += 1
    day.gross_sales += total
    day.revenue += total
    day.tax_amount += tax
    const subtotal = Math.max(0, total - tax)
    addRate(day, String(Math.round(subtotal > 0 ? (tax / subtotal) * 100 : 0)), subtotal, tax)
  }

  for (const item of returns) {
    if (item.status !== 'processed') continue
    const date = vietnamDateKey(item.processed_at || item.created_at)
    if (!date.startsWith(yearPrefix)) continue
    const refund = parseAmount(item.total_refund)
    if (refund <= 0) continue
    const day = dayOf(date)
    day.return_count += 1
    day.refunds += refund
    day.revenue -= refund
    addRate(day, '0', -refund, 0)
  }

  return { year, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) }
}

/**
 * Chỉ đọc dữ liệu quanh năm cần xem. Connector Postgres lọc ngay trong câu truy
 * vấn (`date_range`, dùng chỉ mục tenant/branch/created_at); Google Sheets và
 * MySQL bỏ qua tham số này, `buildTaxYear` vẫn lọc chính xác trong bộ nhớ.
 * Khoảng đọc rộng hơn năm một chút để không sót do múi giờ, dòng hàng thêm
 * sau và phiếu trả lập trước nhưng xử lý trong năm.
 */
export async function loadTaxYear(connector: IDataConnector, year: number): Promise<TaxYearData> {
  const range = (column: string, start: string, end: string) => ({ date_range: { column, start, end } })
  const yearStart = `${year - 1}-12-31`
  const yearEnd = `${year}-12-31T23:59:59.999`
  const [orders, orderItems, returns] = await Promise.all([
    listAllConnectorRows(connector, 'orders', range('created_at', yearStart, yearEnd)),
    listAllConnectorRows(connector, 'order-items', range('created_at', yearStart, `${year + 1}-01-03`)),
    listAllConnectorRows(connector, 'returns', range('created_at', `${year - 1}-10-01`, yearEnd)).catch(() => []),
  ])
  return buildTaxYear(orderItems, orders, returns, year)
}
