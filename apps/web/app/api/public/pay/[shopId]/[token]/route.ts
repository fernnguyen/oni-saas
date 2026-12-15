export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getConnectorForShop } from '@/lib/server/connectorFactory'
import { isValidShareToken } from '@/lib/server/paymentRequests/codes'
import { getPublicPaymentRequest, supportsPaymentRequests } from '@/lib/server/paymentRequests/service'

const UUIDISH = /^[A-Za-z0-9-]{1,64}$/
const notFound = () => NextResponse.json({ error: 'Không tìm thấy yêu cầu thanh toán' }, { status: 404 })

/**
 * Customer-facing payment link. Public: the unguessable share token is the only credential, and
 * the response carries only what a payer needs (amount, transfer content, receiving account).
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ shopId: string; token: string }> }) {
  try {
    const { shopId, token } = await params
    if (!UUIDISH.test(shopId) || !isValidShareToken(token)) return notFound()

    const { data: shop } = await getSupabaseAdminClient()
      .from('shops').select('id, tenant_id, name').eq('id', shopId).maybeSingle()
    if (!shop) return notFound()

    const connector = await getConnectorForShop(shop.id, shop.tenant_id)
    if (!supportsPaymentRequests(connector)) return notFound()
    const data = await getPublicPaymentRequest(connector, shop.id, token)
    if (!data) return notFound()

    return NextResponse.json(
      { shop_name: shop.name, ...data },
      { headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } },
    )
  } catch (e) {
    console.error('[public pay] failed:', (e as Error)?.message)
    return NextResponse.json({ error: 'Không tải được yêu cầu thanh toán' }, { status: 500 })
  }
}
