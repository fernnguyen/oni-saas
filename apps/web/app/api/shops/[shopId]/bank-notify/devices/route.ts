export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { listDevices } from '@/lib/server/bankNotify/service'
import { handleApiError } from '../../../_helpers'
import { paymentRequestErrorResponse } from '../../payment-requests/_shared'
import { requireOwner } from '../_shared'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { access, denied } = await requireOwner(shopId)
    if (denied) return denied
    return NextResponse.json({ data: await listDevices(access.connector, shopId) })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET bank-notify devices')
  }
}
