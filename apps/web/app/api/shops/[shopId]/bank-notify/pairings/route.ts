export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import QRCode from 'qrcode'
import { createPairing } from '@/lib/server/bankNotify/service'
import { requestOrigin } from '@/lib/server/bankNotify/owner'
import { getBankNotifySettings } from '@/lib/server/bankNotify/settings'
import { handleApiError } from '../../../_helpers'
import { paymentRequestErrorResponse } from '../../payment-requests/_shared'
import { requireOwner } from '../_shared'

const schema = z.object({
  name: z.string().trim().min(1).max(64),
  fund_id: z.string().min(1).max(255),
})

/** Owner starts pairing: returns a one-time link (shown as a QR) valid for 10 minutes. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { access, denied } = await requireOwner(shopId)
    if (denied) return denied
    const body = schema.parse(await req.json())
    if (!(await getBankNotifySettings(shopId)).enabled) {
      return NextResponse.json({ error: 'Chọn “iPhone của chủ shop” trong Cài đặt › Đối soát tự động trước khi kết nối' }, { status: 409 })
    }
    const p = await createPairing(access.connector, { shopId, fundId: body.fund_id, name: body.name, createdBy: access.userId })
    const origin = requestOrigin(req.headers, req.url)
    const pairUrl = `${origin}/api/public/bank-notify/pair?s=${encodeURIComponent(shopId)}&c=${p.code}`
    // Rendered here, never by a third-party QR service: the link is a one-time secret.
    const qrSvg = await QRCode.toString(pairUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 })
    return NextResponse.json(
      { data: { pair_url: pairUrl, qr_svg: qrSvg, expires_at: p.expiresAt, fund: p.fund } },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (e) {
    return paymentRequestErrorResponse(e) ?? handleApiError(e, 'POST bank-notify pairing')
  }
}
