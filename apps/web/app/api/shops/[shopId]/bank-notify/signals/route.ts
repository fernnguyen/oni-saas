export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { listSignals } from '@/lib/server/bankNotify/service'
import { handleApiError } from '../../../_helpers'
import { paymentRequestErrorResponse } from '../../payment-requests/_shared'
import { signalAccess } from './_access'

const STATUSES = new Set(['unmatched', 'suggested', 'confirmed', 'rejected', 'possible_duplicate'])

/** Inbox of bank notifications reported by paired iPhones; POS reads it per payment request. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const a = await signalAccess(shopId)
    const sp = req.nextUrl.searchParams
    const requestId = sp.get('request_id') || undefined
    // Cashiers only see reports already matched to one payment request (the QR on their screen)
    if (!a.canViewInbox && !(a.canAct && requestId)) {
      return NextResponse.json({ error: 'Bạn không có quyền xem thông báo chuyển khoản' }, { status: 403 })
    }
    const status = sp.get('status') || undefined
    const data = await listSignals(a.connector, shopId, {
      status: status && STATUSES.has(status) ? status : undefined,
      requestId,
      limit: Number(sp.get('limit') || 50),
    })
    const visible = a.canViewInbox ? data : data.map(({ message: _m, ...rest }: any) => rest)
    return NextResponse.json({ data: visible })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET bank-notify signals')
  }
}
