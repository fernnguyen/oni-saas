export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { cancelPaymentRequest, getPaymentRequest } from '@/lib/server/paymentRequests/service'
import { handleApiError } from '../../../../_helpers'
import { canCollectDebt, paymentRequestErrorResponse } from '../../_shared'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ shopId: string; id: string }> }) {
  try {
    const { shopId, id } = await params
    const { connector, permissions } = await requireShopAccess(shopId)
    const existing = await getPaymentRequest(connector, shopId, id)
    if (!existing) return NextResponse.json({ error: 'Không tìm thấy yêu cầu thanh toán' }, { status: 404 })
    if (existing.request.kind === 'debt' && !canCollectDebt(permissions)) {
      return NextResponse.json({ error: 'Bạn không có quyền thu nợ' }, { status: 403 })
    }
    const request = await cancelPaymentRequest(connector, shopId, id)
    return NextResponse.json({ request })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST payment-request cancel')
  }
}
