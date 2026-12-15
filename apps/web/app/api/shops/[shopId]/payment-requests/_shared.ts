import { NextResponse } from 'next/server'
import { PaymentRequestError } from '@/lib/server/paymentRequests/service'

/** Collecting a customer's debt needs debt or cashbook rights; an order QR only shop access. */
export function canCollectDebt(permissions: string[]) {
  return permissions.includes('debt.view') || permissions.includes('cashbook.manage')
}

export function paymentRequestErrorResponse(e: unknown): NextResponse | null {
  if (e instanceof PaymentRequestError) {
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status })
  }
  return null
}
