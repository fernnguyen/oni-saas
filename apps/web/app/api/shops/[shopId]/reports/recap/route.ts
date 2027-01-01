import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { ReportBusyError, runReport } from '@/lib/server/reports/reportGuard'
import { loadRecap } from '@/lib/server/reports/loadRecap'
import { defaultRecapYear } from '@/lib/server/reports/recap'
import { vnDays } from '@/lib/server/reports/salesSummary'
import { handleApiError } from '../../../_helpers'

// A finished year barely changes, but old orders can still be edited or returned
const CACHE_TTL_MS = 60 * 60_000
const FIRST_YEAR = 2020

/** GET /api/shops/[shopId]/reports/recap?year=2026 — slides of the year recap (Tổng kết năm) */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ shopId: string }> }
) {
  try {
    const { shopId } = await params
    const { shop, connector } = await requireShopAccess(shopId, 'reports.view_shop')

    const { today } = vnDays()
    const raw = req.nextUrl.searchParams.get('year')
    const year = raw === null ? defaultRecapYear(today) : /^\d{4}$/.test(raw) ? Number(raw) : NaN
    if (!(year >= FIRST_YEAR && year <= Number(today.slice(0, 4)))) {
      return NextResponse.json({ error: 'Năm tổng kết không hợp lệ' }, { status: 400 })
    }

    const industry = shop?.industry_type ?? 'retail'
    const shopName = shop?.name ?? ''
    const result = await runReport(`reports-recap:${shopId}:${year}:${industry}:${shopName}`, { ttlMs: CACHE_TTL_MS }, () =>
      loadRecap(connector, { year, today, industry, shopName }))

    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof ReportBusyError) return NextResponse.json({ error: e.message }, { status: e.status })
    return handleApiError(e, 'GET reports/recap')
  }
}
