export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { getPaymentRequest } from '@/lib/server/paymentRequests/service'
import { handleApiError } from '../../../_helpers'
import { paymentRequestErrorResponse } from '../_shared'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ shopId: string; id: string }> }) {
  try {
    const { shopId, id } = await params
    const { connector } = await requireShopAccess(shopId)
    const data = await getPaymentRequest(connector, shopId, id)
    if (!data) return NextResponse.json({ error: 'Không tìm thấy yêu cầu thanh toán' }, { status: 404 })
    return NextResponse.json(data)
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET payment-request')
  }
}
