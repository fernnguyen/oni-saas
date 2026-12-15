export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { listSignals } from '@/lib/server/bankNotify/service'
import { isTenantOwner } from '@/lib/server/bankNotify/owner'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { handleApiError } from '../../../_helpers'
import { canCollectDebt, paymentRequestErrorResponse } from '../../payment-requests/_shared'

const STATUSES = new Set(['unmatched', 'suggested', 'confirmed', 'rejected', 'possible_duplicate'])

/** Inbox of bank notifications reported by paired iPhones (read-only in P2). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { connector, permissions, userId, shop } = await requireShopAccess(shopId)
    if (!canCollectDebt(permissions) && !(await isTenantOwner(userId, shop.tenant_id))) {
      return NextResponse.json({ error: 'Bạn không có quyền xem tin báo tiền' }, { status: 403 })
    }
    const sp = req.nextUrl.searchParams
    const status = sp.get('status') || undefined
    const data = await listSignals(connector, shopId, {
      status: status && STATUSES.has(status) ? status : undefined,
      limit: Number(sp.get('limit') || 50),
    })
    return NextResponse.json({ data })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET bank-notify signals')
  }
}
