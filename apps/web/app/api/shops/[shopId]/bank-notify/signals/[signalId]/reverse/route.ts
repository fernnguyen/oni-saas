export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { reverseSignal } from '@/lib/server/bankNotify/service'
import { invalidate } from '@/lib/server/cache'
import { handleApiError } from '../../../../../_helpers'
import { paymentRequestErrorResponse } from '../../../../payment-requests/_shared'
import { signalAccess } from '../../_access'

const schema = z.object({ note: z.string().max(255).optional() })

/** Undo a mistaken posting: owner or staff with debt / cash-book rights (not cashiers). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ shopId: string; signalId: string }> }) {
  try {
    const { shopId, signalId } = await params
    const a = await signalAccess(shopId)
    if (!a.canCollectDebt) return NextResponse.json({ error: 'Chỉ chủ shop hoặc quản lý công nợ được hoàn tác' }, { status: 403 })
    const body = schema.parse(await req.json().catch(() => ({})))
    const out = await reverseSignal(a.connector, { shopId, signalId, by: a.userId, note: body.note })
    for (const key of ['orders', 'payments', 'cashbook', 'payment-funds', 'customers', 'customer-branch-stats']) invalidate(shopId, key)
    return NextResponse.json({ data: { amount: out.amount, request_status: out.request?.status ?? null } })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST bank-notify reverse')
  }
}
