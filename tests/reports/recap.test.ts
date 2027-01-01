import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildRecap, defaultRecapYear, longestStreak, maskCustomerName, pickTitles, recapTheme,
  type RecapInputs, type RecapSlide,
} from '../../apps/web/lib/server/reports/recap'

const day = (n: number, from = '2026-06-01') => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** 61 open days in June and July, 2 orders of 100.000đ each day */
function input(over: Partial<RecapInputs> = {}): RecapInputs {
  const days = Array.from({ length: 61 }, (_, i) => ({ day: day(i), orders: 2, revenue: 200_000, largestOrder: 100_000 }))
  return {
    year: 2026, today: '2026-07-31', shopName: 'Shop', theme: 'retail', hasEarlierSales: false, days,
    refundsByMonth: {}, hours: [{ hour: 10, orders: 122 }],
    items: { sold: 300, cost: 5_000_000, productRevenue: 12_200_000, costedRevenue: 12_200_000 },
    products: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `P${i}`, name: `Món ${i}`, unit: 'cái', qty: 100 - i })),
    categories: [{ id: 'C1', name: 'Vitamin', unit: '', qty: 9 }, { id: 'C2', name: 'Khẩu trang', unit: '', qty: 5 }],
    customers: { returning: 6, returningOrders: 20, top: [{ name: 'Nguyễn Văn Hùng', orders: 9 }] },
    resources: [{ id: 'R1', name: 'Phòng 1', orders: 50 }, { id: 'R2', name: 'Phòng 2', orders: 40 }],
    usage: { orders: 100, timed: 90, hours: 500.4, nights: 130 },
    ...over,
  }
}
function slide<T extends RecapSlide['type']>(i: RecapInputs, type: T) {
  const r = buildRecap(i)
  assert.ok(r.eligible)
  return r.slides.find((s) => s.type === type) as Extract<RecapSlide, { type: T }> | undefined
}

test('a full recap has every slide, in order', () => {
  const r = buildRecap(input())
  assert.ok(r.eligible)
  assert.deepEqual(r.slides.map((s) => s.type), ['intro', 'open_days', 'orders', 'revenue', 'record_day', 'favorites', 'peak_hour', 'regulars', 'title', 'share'])
})

test('too few orders or days: not eligible', () => {
  assert.equal(buildRecap(input({ days: input().days.slice(0, 13) })).eligible, false)
  assert.equal(buildRecap(input({ days: input().days.slice(0, 14).map((d) => ({ ...d, orders: 1 })) })).eligible, false)
  assert.equal(buildRecap(input({ days: [] })).eligible, false)
})

test('revenue is net of refunds and the share line agrees with the revenue slide', () => {
  const i = input({ refundsByMonth: { '2026-07': 1_000_000 } })
  const rev = slide(i, 'revenue')!
  assert.equal(rev.total, 61 * 200_000 - 1_000_000)
  assert.deepEqual(rev.months, [{ month: 6, revenue: 6_000_000 }, { month: 7, revenue: 5_200_000 }])
  assert.equal(slide(i, 'share')!.netRevenue, rev.total)
  assert.equal(slide(i, 'share')!.grossProfit, rev.total - 5_000_000)
})

test('gross profit is left out when costs are missing', () => {
  const items = input().items
  assert.equal(slide(input({ items: { ...items, costedRevenue: items.productRevenue * 0.89 } }), 'share')!.grossProfit, null)
  assert.equal(slide(input({ items: { sold: 0, cost: 0, productRevenue: 0, costedRevenue: 0 } }), 'share')!.grossProfit, null)
})

test('volume: goods, nights or hours; hidden when sessions are not timed', () => {
  assert.deepEqual(slide(input(), 'share')!.volume, { kind: 'items', value: 300 })
  assert.deepEqual(slide(input({ theme: 'lodging' }), 'share')!.volume, { kind: 'nights', value: 130 })
  assert.deepEqual(slide(input({ theme: 'pickleball' }), 'share')!.volume, { kind: 'hours', value: 500 })
  const usage = { orders: 100, timed: 79, hours: 500, nights: 130 }
  assert.equal(slide(input({ theme: 'lodging', usage }), 'share')!.volume, null)
  assert.equal(slide(input({ theme: 'lodging', usage: null }), 'regulars')!.highlight, null)
})

test('pharmacies never expose medicine names; pharmacies and lodging never expose customers', () => {
  for (const theme of ['pharmacy', 'lodging'] as const) {
    const json = JSON.stringify(buildRecap(input({ theme })))
    assert.ok(!json.includes('Món '), theme)
    assert.ok(!json.includes('Khách H'), theme)
  }
  const json = JSON.stringify(buildRecap(input()))
  assert.ok(json.includes('Khách H.') && !json.includes('Hùng'))
})

test('time charges are not a favorite product', () => {
  const products = [{ id: 'time_charge_1', name: 'Tiền giờ', unit: '', qty: 999 }, ...input().products]
  assert.equal(slide(input({ products }), 'favorites')!.items[0].name, 'Món 1')
})

test('span starts on the first sale, or on 1 January for an older shop', () => {
  assert.equal(slide(input(), 'open_days')!.spanDays, 61)
  const old = slide(input({ hasEarlierSales: true }), 'open_days')!
  assert.equal(old.spanDays, 212)
  assert.equal(slide(input({ hasEarlierSales: true }), 'intro')!.fullYear, true)
})

test('titles', () => {
  const base = { theme: 'fnb' as const, orders: 100, hours: [{ hour: 12, orders: 100 }], openDays: 50, spanDays: 100, returningOrders: 0, days: [], fullMonths: [], revenue: 100 }
  const code = (o: object) => pickTitles({ ...base, ...o })[0].code
  assert.equal(code({}), 'memorable_year')
  assert.equal(code({ hours: [{ hour: 7, orders: 31 }, { hour: 12, orders: 69 }] }), 'early_bird')
  assert.equal(code({ hours: [{ hour: 1, orders: 31 }, { hour: 12, orders: 69 }] }), 'night_owl')
  assert.equal(code({ openDays: 95 }), 'tireless')
  assert.equal(code({ openDays: 20, spanDays: 20 }), 'memorable_year')
  assert.equal(code({ theme: 'retail', returningOrders: 41 }), 'familiar_stop')
  assert.equal(code({ theme: 'pharmacy', openDays: 95 }), 'health_keeper')
  assert.equal(code({ theme: 'sports', hours: [{ hour: 18, orders: 41 }, { hour: 9, orders: 59 }] }), 'night_court')
  assert.equal(code({ fullMonths: [1, 2, 3, 4].map((month) => ({ month, revenue: month === 4 ? 30 : 20 })) }), 'fast_growth')
  assert.equal(code({ theme: 'lodging', fullMonths: [4, 5, 6, 7, 8, 9].map((month) => ({ month, revenue: month >= 6 && month <= 8 ? 20 : 10 })), revenue: 90 }), 'summer_spot')
})

test('title choices: earned first, no repeats, always a few to pick from', () => {
  const base = { orders: 100, hours: [{ hour: 7, orders: 100 }], openDays: 99, spanDays: 100, returningOrders: 90, days: [], fullMonths: [], revenue: 100 }
  for (const theme of ['fnb', 'lodging', 'pickleball', 'sports', 'pharmacy', 'grocery', 'retail', 'billiards', 'fashion', 'service'] as const) {
    for (const hours of [base.hours, [{ hour: 12, orders: 100 }]]) {
      const labels = pickTitles({ ...base, theme, hours }).map((t) => t.label)
      assert.ok(labels.length >= 4 && labels.length <= 5, theme)
      assert.equal(new Set(labels).size, labels.length)
      assert.ok(labels.every((l) => l.length <= 24), labels.join())
    }
  }
  const pharmacy = pickTitles({ ...base, theme: 'pharmacy', hours: [{ hour: 12, orders: 100 }] })
  assert.deepEqual(pharmacy[0], { code: 'health_keeper', label: 'Trạm sạc sức khỏe', percent: 99 })
  const share = slide(input(), 'share')!
  assert.equal(share.titles[0].label, slide(input(), 'title')!.title.label)
})

test('a retail shop that sells groceries gets the grocery look', () => {
  const named = (names: string[]) => names.map((name, i) => ({ id: `G${i}`, name, unit: '', qty: 9 - i }))
  const themeOf = (names: string[], theme: 'retail' | 'fnb' = 'retail') => {
    const r = buildRecap(input({ theme, products: named(names) }))
    return r.eligible && r.theme
  }
  assert.equal(themeOf(['Mì Hảo Hảo', 'Sữa tươi 1L', 'Trứng gà', 'Pin AA']), 'grocery')
  assert.equal(themeOf(['Ốp lưng', 'Sạc nhanh', 'Nước lau màn hình']), 'retail')
  assert.equal(themeOf(['Mì xào', 'Sữa chua', 'Nước cam'], 'fnb'), 'fnb')
})

test('small helpers', () => {
  assert.equal(defaultRecapYear('2027-01-01'), 2026)
  assert.equal(defaultRecapYear('2027-03-01'), 2027)
  assert.equal(longestStreak(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-03']), 3)
  assert.equal(longestStreak([]), 0)
  assert.equal(maskCustomerName('trần thị ánh'), 'Khách Á.')
  assert.equal(maskCustomerName('0901234567'), 'Khách quen')
  assert.equal(recapTheme('retail', { medicineShare: 0.2, hasPickleball: false }), 'pharmacy')
  assert.equal(recapTheme('retail', { medicineShare: 0.1, hasPickleball: false }), 'retail')
  assert.equal(recapTheme('sports_court', { medicineShare: 0, hasPickleball: true }), 'pickleball')
})
