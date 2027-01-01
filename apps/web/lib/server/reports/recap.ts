import { isTimeChargeProduct } from '@oni/core'
import type {
  RecapCustomers, RecapDay, RecapHour, RecapItemGroup, RecapItems, RecapResource, RecapUsage,
} from './recapQueries'

// Year recap ("Tổng kết năm"): turns the yearly aggregates into the list of slides
// a client shows. Pure functions. A slide without enough data is left out, never
// shown with zeros. Plan: docs/YEAR-RECAP-PLAN.md

export type RecapTheme =
  | 'fnb' | 'lodging' | 'pickleball' | 'sports' | 'pharmacy' | 'grocery' | 'retail' | 'billiards' | 'fashion' | 'service'

export const MIN_ORDERS = 30
export const MIN_DAYS = 14
const MIN_ORDERS_FOR_PEAK = 50
const MIN_RETURNING = 5
const MIN_LATE_ORDERS = 10
/** Gross profit is shown only when nearly all goods sold have a known cost. */
const MIN_COSTED_SHARE = 0.9
const MEDICINE_SHARE = 0.2
/** Hours and nights are shown only when most sessions have both times. */
const MIN_TIMED_SHARE = 0.8

export interface RecapInputs {
  year: number
  today: string
  shopName: string
  theme: RecapTheme
  hasEarlierSales: boolean
  days: RecapDay[]
  refundsByMonth: Record<string, number>
  hours: RecapHour[]
  items: RecapItems
  products: RecapItemGroup[]
  categories: RecapItemGroup[]
  customers: RecapCustomers
  resources: RecapResource[]
  usage: RecapUsage | null
}

export interface RecapRank { name: string; count: number; unit?: string }
export interface RecapTitle { code: string; label: string; percent?: number }

export type RecapSlide =
  | { type: 'intro'; since: string; fullYear: boolean }
  | { type: 'open_days'; openDays: number; spanDays: number; longestStreak: number; calendar: { day: string; orders: number }[] }
  | { type: 'orders'; orders: number; perOpenDay: number }
  | { type: 'revenue'; total: number; months: { month: number; revenue: number }[]; bestMonth: number; bestVsAverage: number; grossProfit: number | null }
  | { type: 'record_day'; day: string; orders: number; revenue: number; vsAverage: number; largestOrderShare: number }
  | { type: 'favorites'; kind: 'product' | 'category' | 'resource'; items: RecapRank[] }
  | { type: 'peak_hour'; hour: number; percent: number; hours: { hour: number; percent: number }[] }
  | { type: 'regulars'; returning: number; highlight: RecapHighlight | null }
  | { type: 'title'; title: RecapTitle }
  | {
      /** Lines the owner can put on the picture. null: not enough data, leave the line out. */
      type: 'share'
      /** Best first; the owner picks one */
      titles: RecapTitle[]
      netRevenue: number
      grossProfit: number | null
      orders: number
      /** Goods sold, or nights / hours for shops that rent rooms, courts and tables */
      volume: { kind: 'items' | 'nights' | 'hours'; value: number } | null
      record: { day: string; revenue: number } | null
      favorite: string | null
      returning: number | null
    }

export type RecapHighlight =
  | { kind: 'top_customers'; customers: { name: string; visits: number }[] }
  | { kind: 'nights'; value: number }
  | { kind: 'hours'; value: number }
  | { kind: 'late_orders'; value: number; fromHour: number }

export type Recap =
  | { year: number; eligible: false; reason: 'unsupported' | 'not_enough_data' }
  | { year: number; eligible: true; shopName: string; theme: RecapTheme; slides: RecapSlide[] }

const DAY_MS = 86_400_000
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const round1 = (n: number) => Math.round(n * 10) / 10
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate()

/** January and February still look back at the year that just ended. */
export function defaultRecapYear(today: string) {
  const year = Number(today.slice(0, 4))
  return Number(today.slice(5, 7)) <= 2 ? year - 1 : year
}

export function recapTheme(industry: string, signals: { medicineShare: number; hasPickleball: boolean }): RecapTheme {
  switch (industry) {
    case 'fnb': return 'fnb'
    case 'lodging': return 'lodging'
    case 'billiards': return 'billiards'
    case 'fashion': return 'fashion'
    case 'service_hourly': return 'service'
    case 'sports_court': return signals.hasPickleball ? 'pickleball' : 'sports'
    default: return signals.medicineShare >= MEDICINE_SHARE ? 'pharmacy' : 'retail'
  }
}

/** Themes whose customers must never be named, not even by initial. */
const PRIVATE_CUSTOMERS: ReadonlySet<RecapTheme> = new Set(['lodging', 'pharmacy'])
const RESOURCE_THEMES: ReadonlySet<RecapTheme> = new Set(['lodging', 'pickleball', 'sports', 'billiards', 'service'])

export function usageUnit(theme: RecapTheme): 'hours' | 'nights' | null {
  if (theme === 'lodging') return 'nights'
  return RESOURCE_THEMES.has(theme) ? 'hours' : null
}

/** "Nguyễn Văn Hùng" → "Khách H." */
export function maskCustomerName(name: string) {
  const last = name.trim().split(/\s+/).pop() ?? ''
  const initial = [...last.normalize('NFC')].find((c) => /\p{L}/u.test(c))
  return initial ? `Khách ${initial.toLocaleUpperCase('vi')}.` : 'Khách quen'
}

export function longestStreak(days: string[]) {
  let best = 0
  let run = 0
  let prev = NaN
  for (const d of days) {
    const t = dayMs(d)
    run = t - prev === DAY_MS ? run + 1 : 1
    if (run > best) best = run
    prev = t
  }
  return best
}

const MAX_TITLES = 5
const MAX_EARNED_TITLES = 2

/** Must read well for a shop anywhere: no "khu phố", "phố thị", no medical promises. */
const TITLE_CHOICES: Record<RecapTheme, string[]> = {
  fnb: ['Trạm nạp năng lượng', 'Vị ngon khó quên', 'Góc nhỏ đông vui'],
  lodging: ['Ngôi nhà thứ hai', 'Chốn dừng chân êm ái', 'Ngủ ngon như ở nhà'],
  pickleball: ['Sân nhà của mọi tay vợt', 'Cháy hết mình từng điểm', 'Hẹn nhau trên sân'],
  sports: ['Sân nhà của mọi đội', 'Cháy hết mình từng trận', 'Hẹn nhau trên sân'],
  pharmacy: ['Trạm sạc sức khỏe', 'Điểm tựa an tâm', 'Tận tâm mỗi ngày', 'Khỏe cùng bà con'],
  grocery: ['Cần gì cũng có', 'Ghé là thấy vui', 'Người quen của mọi nhà'],
  retail: ['Ghé là thấy ưng', 'Trao hàng trao niềm vui', 'Khách đến là quý'],
  billiards: ['Nơi cơ thủ hội tụ', 'Đường cơ để đời', 'Bàn nào cũng đông'],
  fashion: ['Gu đẹp khó cưỡng', 'Mặc là mê', 'Tủ đồ của mọi nhà'],
  service: ['Đúng giờ đúng ý', 'Phục vụ hết mình', 'Khách vui là được'],
}

interface TitleFacts {
  theme: RecapTheme
  orders: number
  hours: RecapHour[]
  openDays: number
  spanDays: number
  returningOrders: number
  days: RecapDay[]
  /** Net revenue of months fully covered by the recap, in order */
  fullMonths: { month: number; revenue: number }[]
  revenue: number
}

/**
 * Titles the owner can pick from, best first: those the numbers earned (they carry the
 * number that earned them), then neutral ones that fit the trade. Never empty.
 */
export function pickTitles(f: TitleFacts): RecapTitle[] {
  const pct = (n: number, total: number) => (total > 0 ? (n / total) * 100 : 0)
  const ordersAt = (ok: (h: number) => boolean) => pct(sum(f.hours.filter((h) => ok(h.hour)).map((h) => h.orders)), f.orders)
  const weekend = pct(sum(f.days.filter((d) => [0, 6].includes(new Date(dayMs(d.day)).getUTCDay())).map((d) => d.orders)), f.orders)
  const open = f.spanDays >= 90 ? pct(f.openDays, f.spanDays) : 0
  const returning = pct(f.returningOrders, f.orders)
  const summerMonths = f.fullMonths.filter((m) => m.month >= 6 && m.month <= 8)
  const summer = summerMonths.length === 3 && f.fullMonths.length >= 6 ? pct(sum(summerMonths.map((m) => m.revenue)), f.revenue) : 0
  const last = f.fullMonths.at(-1)
  const before = f.fullMonths.slice(0, -1).map((m) => m.revenue)
  const growth = last && before.length >= 3 && sum(before) > 0 ? last.revenue / (sum(before) / before.length) : 0

  const evening = ordersAt((h) => h >= 17)
  const early = ordersAt((h) => h >= 4 && h < 9)
  const late = ordersAt((h) => h >= 21 || h < 4)
  const earned: [ok: boolean, code: string, label: string, percent?: number][] = [
    [f.theme === 'lodging' && summer > 45, 'summer_spot', 'Điểm hẹn mùa hè', summer],
    [(f.theme === 'pickleball' || f.theme === 'sports') && evening > 40, 'night_court', 'Sân đấu không ngủ', evening],
    [f.theme === 'pharmacy' && open >= 95, 'health_keeper', 'Trạm sạc sức khỏe', open],
    [(f.theme === 'retail' || f.theme === 'grocery') && returning > 40, 'familiar_stop', 'Điểm đến quen thuộc', returning],
    [early > 30, 'early_bird', 'Khởi đầu ngày mới', early],
    [late > 30, 'night_owl', 'Cú đêm chăm chỉ', late],
    [open >= 95, 'tireless', 'Bền bỉ không nghỉ', open],
    [returning > 40, 'always_back', 'Nơi khách luôn quay lại', returning],
    [weekend > 45, 'weekend_star', 'Ngôi sao cuối tuần', weekend],
    [growth >= 1.5, 'fast_growth', 'Tăng tốc ngoạn mục'],
  ]
  const titles = earned.filter(([ok]) => ok).slice(0, MAX_EARNED_TITLES).map(([, code, label, percent]): RecapTitle =>
    percent === undefined ? { code, label } : { code, label, percent: Math.floor(percent) })
  if (titles.length === 0) titles.push({ code: 'memorable_year', label: 'Một năm đáng nhớ' })
  for (const label of TITLE_CHOICES[f.theme]) {
    if (titles.length < MAX_TITLES && !titles.some((t) => t.label === label)) titles.push({ code: 'choice', label })
  }
  return titles
}

export function buildRecap(input: RecapInputs): Recap {
  const { year, days } = input
  const theme = input.theme === 'retail' && sellsGroceries(input.products) ? 'grocery' : input.theme
  const orders = sum(days.map((d) => d.orders))
  const openDays = days.length
  if (orders < MIN_ORDERS || openDays < MIN_DAYS) return { year, eligible: false, reason: 'not_enough_data' }

  const since = input.hasEarlierSales ? `${year}-01-01` : days[0].day
  const until = input.today < `${year}-12-31` ? input.today : `${year}-12-31`
  const spanDays = Math.round((dayMs(until) - dayMs(since)) / DAY_MS) + 1
  const slides: RecapSlide[] = [{ type: 'intro', since, fullYear: since.endsWith('-01-01') }]

  slides.push({
    type: 'open_days', openDays, spanDays,
    longestStreak: longestStreak(days.map((d) => d.day)),
    calendar: days.map((d) => ({ day: d.day, orders: d.orders })),
  })
  slides.push({ type: 'orders', orders, perOpenDay: Math.round(orders / openDays) })

  // ── Revenue: sales minus processed refunds, by month ──
  const firstMonth = Number(since.slice(5, 7))
  const lastMonth = Number(until.slice(5, 7))
  const months: { month: number; revenue: number }[] = []
  for (let m = firstMonth; m <= lastMonth; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`
    const sales = sum(days.filter((d) => d.day.startsWith(key)).map((d) => d.revenue))
    months.push({ month: m, revenue: sales - (input.refundsByMonth[key] ?? 0) })
  }
  const revenue = sum(months.map((m) => m.revenue))
  const best = months.reduce((a, b) => (b.revenue > a.revenue ? b : a))
  const grossProfit = grossProfitOf(revenue, input.items)
  if (months.length >= 2 && revenue > 0) {
    slides.push({
      type: 'revenue', total: revenue, months, bestMonth: best.month,
      bestVsAverage: round1(best.revenue / (revenue / months.length)), grossProfit,
    })
  }

  // ── Record day ──
  const sales = sum(days.map((d) => d.revenue))
  const record = days.reduce((a, b) => (b.revenue > a.revenue ? b : a))
  const hasRecord = record.revenue > 0
  if (hasRecord) {
    slides.push({
      type: 'record_day', day: record.day, orders: record.orders, revenue: record.revenue,
      vsAverage: round1(record.revenue / (sales / openDays)),
      largestOrderShare: Math.round((record.largestOrder / record.revenue) * 100),
    })
  }

  // ── Favorites: rooms/courts/tables by visits, categories for pharmacies, products otherwise ──
  const products = input.products.filter((p) => p.name && !isTimeChargeProduct(p.id, p.name))
  const favorites: { kind: 'product' | 'category' | 'resource'; items: RecapRank[] } =
    RESOURCE_THEMES.has(theme)
      ? { kind: 'resource', items: input.resources.map((r) => ({ name: r.name, count: r.orders })) }
      : theme === 'pharmacy'
        ? { kind: 'category', items: input.categories.map((c) => ({ name: c.name, count: round1(c.qty) })) }
        : { kind: 'product', items: products.slice(0, 5).map((p) => ({ name: p.name, count: round1(p.qty), unit: p.unit || undefined })) }
  const hasFavorites = favorites.items.length >= (favorites.kind === 'product' ? 3 : 2)
  if (hasFavorites) slides.push({ type: 'favorites', ...favorites })

  // ── Peak hour ──
  if (orders >= MIN_ORDERS_FOR_PEAK && input.hours.length > 0) {
    const peak = input.hours.reduce((a, b) => (b.orders > a.orders ? b : a))
    const percent = (n: number) => Math.round((n / orders) * 100)
    slides.push({
      type: 'peak_hour', hour: peak.hour, percent: percent(peak.orders),
      hours: input.hours.map((h) => ({ hour: h.hour, percent: round1((h.orders / orders) * 100) })),
    })
  }

  // ── Customers who came back ──
  const hasRegulars = input.customers.returning >= MIN_RETURNING
  if (hasRegulars) slides.push({ type: 'regulars', returning: input.customers.returning, highlight: highlightOf(input) })

  // ── Title ──
  const fullMonths = months.filter((m) => {
    const key = `${year}-${String(m.month).padStart(2, '0')}`
    return since <= `${key}-01` && until >= `${key}-${daysInMonth(year, m.month)}`
  })
  const titles = pickTitles({
    theme, orders, hours: input.hours, openDays, spanDays, days, fullMonths, revenue,
    returningOrders: input.customers.returningOrders,
  })
  slides.push({ type: 'title', title: titles[0] })
  slides.push({
    type: 'share', titles, netRevenue: revenue, grossProfit, orders,
    volume: volumeOf(input),
    record: hasRecord ? { day: record.day, revenue: record.revenue } : null,
    favorite: hasFavorites ? favorites.items[0].name : null,
    returning: hasRegulars ? input.customers.returning : null,
  })

  return { year, eligible: true, shopName: input.shopName, theme, slides }
}

const GROCERY = /(^|\s)(mì|mỳ|sữa|nước|trứng|gạo|bia|bánh|kẹo|snack|dầu ăn|nước mắm|hạt nêm|bột giặt|dầu gội)(\s|$)/iu
/** Grocery stores have no industry of their own: read it from what sells best. */
function sellsGroceries(products: RecapItemGroup[]) {
  return products.slice(0, 10).filter((p) => GROCERY.test(p.name.normalize('NFC'))).length >= 3
}

function grossProfitOf(netRevenue: number, items: RecapItems): number | null {
  if (items.productRevenue <= 0 || items.cost <= 0) return null
  if (items.costedRevenue / items.productRevenue < MIN_COSTED_SHARE) return null
  return netRevenue - items.cost
}

/** Total hours or nights, null when too many sessions miss a start or an end. */
function usageValue(input: RecapInputs, unit: 'hours' | 'nights'): number | null {
  const u = input.usage
  if (!u || u.orders === 0 || u.timed / u.orders < MIN_TIMED_SHARE) return null
  const value = Math.round(unit === 'nights' ? u.nights : u.hours)
  return value > 0 ? value : null
}

function volumeOf(input: RecapInputs): { kind: 'items' | 'nights' | 'hours'; value: number } | null {
  const unit = usageUnit(input.theme)
  const value = unit ? usageValue(input, unit) : Math.round(input.items.sold)
  return value ? { kind: unit ?? 'items', value } : null
}

function highlightOf(input: RecapInputs): RecapHighlight | null {
  const unit = usageUnit(input.theme)
  if (unit) {
    const value = usageValue(input, unit)
    return value ? { kind: unit, value } : null
  }
  if (input.theme === 'pharmacy') {
    const value = sum(input.hours.filter((h) => h.hour >= 21).map((h) => h.orders))
    return value >= MIN_LATE_ORDERS ? { kind: 'late_orders', value, fromHour: 21 } : null
  }
  if (PRIVATE_CUSTOMERS.has(input.theme)) return null
  return {
    kind: 'top_customers',
    customers: input.customers.top.map((c) => ({ name: maskCustomerName(c.name), visits: c.orders })),
  }
}
