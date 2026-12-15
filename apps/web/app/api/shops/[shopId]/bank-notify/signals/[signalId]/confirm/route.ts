export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { confirmSignal } from '@/lib/server/bankNotify/service'
import { applySettlementEffects } from '@/lib/server/paymentRequests/effects'
import { handleApiError } from '../../../../../_helpers'
import { paymentRequestErrorResponse } from '../../../../payment-requests/_shared'
import { signalAccess } from '../../_access'

const schema = z.object({ request_id: z.string().min(1).max(64).optional(), note: z.string().max(200).optional() })

/** A person confirms an iPhone report: posts it to the payment request (P3). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ shopId: string; signalId: string }> }) {
  try {
    const { shopId, signalId } = await params
    const a = await signalAccess(shopId)
    if (!a.canAct) return NextResponse.json({ error: 'Bạn không có quyền xác nhận tiền về' }, { status: 403 })
    const body = schema.parse(await req.json().catch(() => ({})))
    const out = await confirmSignal(a.connector, {
      shopId, signalId, by: a.userId, requestId: body.request_id, note: body.note, canCollectDebt: a.canCollectDebt,
    })
    if (out.status === 'posted') await applySettlementEffects(a.connector, shopId, out.result)
    const r = out.status === 'posted' ? out.result : null
    return NextResponse.json({
      data: {
        status: out.status,
        reason: out.status === 'already_posted' ? out.reason : null,
        request_status: r?.request.status ?? null,
        applied: r?.applied ?? 0,
        excess: r?.excess ?? 0,
        excess_to: r?.excessTo ?? null,
        order_fully_paid: r?.orderFullyPaid ?? false,
        remaining_debt: r?.remainingDebt ?? null,
      },
    })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST bank-notify confirm')
  }
}
