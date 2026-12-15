export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { rejectSignal } from '@/lib/server/bankNotify/service'
import { handleApiError } from '../../../../../_helpers'
import { paymentRequestErrorResponse } from '../../../../payment-requests/_shared'
import { signalAccess } from '../../_access'

const schema = z.object({ reason: z.string().max(255).optional() })

export async function POST(req: NextRequest, { params }: { params: Promise<{ shopId: string; signalId: string }> }) {
  try {
    const { shopId, signalId } = await params
    const a = await signalAccess(shopId)
    if (!a.canAct) return NextResponse.json({ error: 'Bạn không có quyền xử lý thông báo chuyển khoản' }, { status: 403 })
    const body = schema.parse(await req.json().catch(() => ({})))
    return NextResponse.json({ data: await rejectSignal(a.connector, { shopId, signalId, by: a.userId, reason: body.reason }) })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST bank-notify reject')
  }
}
