export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getReconciliation } from '@/lib/server/bankNotify/service'
import { gmt7 } from '@/lib/server/paymentRequests/service'
import { handleApiError } from '../../../_helpers'
import { paymentRequestErrorResponse } from '../../payment-requests/_shared'
import { signalAccess } from '../signals/_access'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_DAYS = 92

/**
 * Reconciliation of iPhone transfer notices (owner and debt/cashbook staff), GMT+7 days.
 * ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive, at most 92 days); ?date= still works for one day.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const a = await signalAccess(shopId)
    if (!a.canViewInbox) return NextResponse.json({ error: 'Bạn không có quyền xem đối soát chuyển khoản' }, { status: 403 })
    const sp = req.nextUrl.searchParams
    const today = gmt7().slice(0, 10)
    const pick = (v: string | null) => (v && DAY.test(v) ? v : null)
    let from = pick(sp.get('from')) ?? pick(sp.get('date')) ?? today
    let to = pick(sp.get('to')) ?? from
    if (to < from) [from, to] = [to, from]
    const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
    if (!(span >= 0) || span >= MAX_DAYS) {
      return NextResponse.json({ error: `Chọn khoảng tối đa ${MAX_DAYS} ngày` }, { status: 400 })
    }
    return NextResponse.json({ data: await getReconciliation(a.connector, shopId, from, to) })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET bank-notify report')
  }
}
