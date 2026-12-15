export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getReconciliation } from '@/lib/server/bankNotify/service'
import { gmt7 } from '@/lib/server/paymentRequests/service'
import { handleApiError } from '../../../_helpers'
import { paymentRequestErrorResponse } from '../../payment-requests/_shared'
import { signalAccess } from '../signals/_access'

/** Day reconciliation of iPhone transfer notices (owner and debt/cashbook staff). ?date=YYYY-MM-DD, GMT+7. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const a = await signalAccess(shopId)
    if (!a.canViewInbox) return NextResponse.json({ error: 'Bạn không có quyền xem đối soát chuyển khoản' }, { status: 403 })
    const asked = req.nextUrl.searchParams.get('date') || ''
    const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : gmt7().slice(0, 10)
    return NextResponse.json({ data: await getReconciliation(a.connector, shopId, date) })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET bank-notify report')
  }
}
