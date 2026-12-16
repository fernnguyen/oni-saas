export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { createPaymentRequest, listPaymentRequests, INVOICE_TTL_HOURS } from '@/lib/server/paymentRequests/service'
import { handleApiError } from '../../_helpers'
import { canCollectDebt, paymentRequestErrorResponse } from './_shared'

const createSchema = z.object({
  kind: z.enum(['order', 'debt']),
  order_id: z.string().min(1).max(255).optional(),
  customer_id: z.string().min(1).max(255).optional(),
  amount: z.number().positive().max(10_000_000_000).optional(),
  fund_id: z.string().min(1).max(255).optional(),
  note: z.string().max(500).optional(),
  /** A QR sent to the customer (link / picture) stays valid longer than one shown at the counter */
  share: z.boolean().optional(),
})

export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { connector } = await requireShopAccess(shopId)
    const sp = req.nextUrl.searchParams
    const data = await listPaymentRequests(connector, shopId, {
      orderId: sp.get('order_id') || undefined,
      customerId: sp.get('customer_id') || undefined,
      open: sp.get('open') === '1',
      limit: Number(sp.get('limit') || 50),
    })
    return NextResponse.json({ data })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'GET payment-requests')
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { connector, permissions, userId } = await requireShopAccess(shopId)
    const body = createSchema.parse(await req.json())
    if (body.kind === 'debt' && !canCollectDebt(permissions)) {
      return NextResponse.json({ error: 'Bạn không có quyền thu nợ' }, { status: 403 })
    }
    const result = await createPaymentRequest(connector, {
      shopId,
      kind: body.kind,
      orderId: body.order_id,
      customerId: body.customer_id,
      amount: body.amount,
      fundId: body.fund_id,
      note: body.note,
      ttlHours: body.share ? INVOICE_TTL_HOURS : undefined,
      createdBy: userId,
    })
    return NextResponse.json(result, { status: result.reused ? 200 : 201 })
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST payment-requests')
  }
}
