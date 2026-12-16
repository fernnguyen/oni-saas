export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getBankNotifySettings } from '@/lib/server/bankNotify/settings'
import { handleApiError } from '../../../_helpers'

/**
 * Will a transfer on an ONI QR be posted without anyone confirming it? Shown under "send a QR to the
 * customer" so nobody assumes ONI clears the debt when this branch has no automatic source.
 *   mode 'sepay'  : SePay webhook set up → posted automatically
 *   mode 'iphone' : iPhone notices; auto = auto-post on (up to auto_max_amount), devices = iPhones connected
 *   mode 'none'   : neither → the staff confirms the payment by hand
 * No secrets are returned.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { connector } = await requireShopAccess(shopId)
    const [{ data: row }, bn] = await Promise.all([
      getSupabaseAdminClient()
        .from('shop_settings')
        .select('sepay_webhook_token')
        .eq('shop_id', shopId)
        .maybeSingle(),
      getBankNotifySettings(shopId),
    ])

    if (bn.enabled) {
      let devices = 0
      const c = connector as any
      if (typeof c.withTransaction === 'function') {
        devices = await c.withTransaction(async (tx: any) => {
          const [r] = await tx.query(
            `SELECT count(*)::int AS n FROM bank_notify_devices
              WHERE tenant_id = $1 AND branch_id = $2 AND revoked_at IS NULL AND suspended_at IS NULL`,
            [tx.tenantId ?? '', shopId],
          )
          return Number(r?.n || 0)
        })
      }
      return NextResponse.json({ data: { mode: 'iphone', auto: bn.auto_post, auto_max_amount: bn.auto_max_amount, devices } })
    }
    const sepayOn = !!(row as any)?.sepay_webhook_token
    return NextResponse.json({ data: { mode: sepayOn ? 'sepay' : 'none', auto: sepayOn, auto_max_amount: null, devices: 0 } })
  } catch (e) {
    return handleApiError(e, 'GET payment-requests auto-status')
  }
}
