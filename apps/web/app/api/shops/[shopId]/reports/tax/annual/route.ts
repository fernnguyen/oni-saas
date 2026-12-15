import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { shopTag, shopCache } from '@/lib/server/cache'
import { loadTaxYear } from '@/lib/server/taxYear'
import { monthlyRevenueOf } from '@/lib/taxBooks'
import { handleApiError } from '../../../../_helpers'

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ shopId: string }> }
) {
  try {
    const { shopId } = await params
    const { connector } = await requireShopAccess(shopId, 'reports.view_shop')

    // ── plan_pro gate ────────────────────────────────────────────────────────
    const admin = getSupabaseAdminClient()
    const { data: shop } = await admin
      .from('shops_view')
      .select('tenant_id')
      .eq('id', shopId)
      .maybeSingle()

    if (shop) {
      const { data: sub } = await admin
        .from('subscriptions')
        .select('plans(code)')
        .eq('tenant_id', shop.tenant_id)
        .eq('status', 'active')
        .maybeSingle()

      const planCode = sub?.plans
        ? (Array.isArray(sub.plans) ? sub.plans[0] : sub.plans as { code: string }).code
        : ''

      if (planCode !== 'plan_pro' && planCode !== 'plan_enterprise') {
        return NextResponse.json(
          { error: 'Tính năng báo cáo thuế chỉ dành cho gói Pro trở lên.', upgrade: true },
          { status: 403 }
        )
      }
    }

    const sp = req.nextUrl.searchParams
    const year = parseInt(sp.get('year') ?? new Date().getFullYear().toString(), 10)

    const { days } = await shopCache(
      () => loadTaxYear(connector, year),
      ['reports-tax-year', shopId, String(year)],
      { tags: [shopTag(shopId, 'orders')], revalidate: 300 }
    )
    const { monthlyRevenue, yearToDateRevenue } = monthlyRevenueOf(days)
    const result = {
      year,
      monthlyRevenue,
      yearToDateRevenue: Math.max(0, yearToDateRevenue),
      totalReturns: days.reduce((sum, day) => sum + day.refunds, 0),
    }

    return NextResponse.json(result)
  } catch (e) {
    return handleApiError(e, 'GET reports/tax/annual')
  }
}
