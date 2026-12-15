export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { revokeDevice } from '@/lib/server/bankNotify/service'
import { handleApiError } from '../../../../../_helpers'
import { paymentRequestErrorResponse } from '../../../../payment-requests/_shared'
import { requireOwner } from '../../../_shared'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ shopId: string; deviceId: string }> }) {
  try {
    const { shopId, deviceId } = await params
    const { access, denied } = await requireOwner(shopId)
    if (denied) return denied
    return NextResponse.json({ data: await revokeDevice(access.connector, shopId, deviceId, access.userId) })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST bank-notify revoke')
  }
}
