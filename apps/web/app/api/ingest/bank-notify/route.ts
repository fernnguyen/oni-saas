export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getConnectorForShop } from '@/lib/server/connectorFactory'
import { dispatchNotification } from '@/lib/server/notifications'
import { ingestNotification, shopIdFromDeviceKey, validateIngestBody } from '@/lib/server/bankNotify/service'
import { supportsPaymentRequests } from '@/lib/server/paymentRequests/service'

const MAX_BODY_BYTES = 8 * 1024
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const unauthorized = () => json({ status: 'error', error: 'Unauthorized' }, 401)

function deviceKeyFrom(req: NextRequest): string {
  const direct = req.headers.get('x-oni-device-key')
  if (direct) return direct.trim()
  const auth = req.headers.get('authorization') || ''
  return /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : ''
}

/**
 * Bank balance-change notifications forwarded by a paired iPhone Shortcut.
 * The report is self-declared evidence: it lands in the inbox (bank_signals) and, when it
 * carries a live ONI code, is suggested against that payment request. Nothing is posted here.
 * Neither the key nor the message is ever logged.
 */
export async function POST(req: NextRequest) {
  try {
    const key = deviceKeyFrom(req)
    const shopId = shopIdFromDeviceKey(key)
    if (!shopId) return unauthorized()

    const raw = await req.text()
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json({ status: 'error', error: 'Body quá lớn' }, 413)
    let parsedBody: unknown
    try { parsedBody = JSON.parse(raw) } catch { return json({ status: 'error', error: 'Body phải là JSON' }, 400) }
    const body = validateIngestBody(parsedBody)
    if (!body.ok) return json({ status: 'error', error: body.error }, 400)

    const { data: shop } = await getSupabaseAdminClient()
      .from('shops').select('id, tenant_id, name, slug').eq('id', shopId).maybeSingle()
    if (!shop) return unauthorized()
    const connector = await getConnectorForShop(shop.id, shop.tenant_id)
    if (!supportsPaymentRequests(connector)) return unauthorized()

    const out = await ingestNotification(connector, { shopId: shop.id, deviceKey: key, body: body.value })

    if (out.status === 'received' && out.amount) {
      const vnd = out.amount.toLocaleString('vi-VN')
      await dispatchNotification(shop.tenant_id, shop.id, 'BANK_NOTIFY_RECEIVED', {
        title: `📲 Biến động số dư +${vnd}đ (iPhone) - ${shop.name}`,
        message: `${out.device_name}: ${out.match_reason || 'Chưa khớp yêu cầu thanh toán nào'}\nChờ xác nhận trên ONI (tin từ iPhone chưa được ghi sổ tự động).`,
        url: `/${shop.slug}/settings/bank-notify`,
        data: { signal_id: out.signal_id, match_status: out.match_status },
      })
    }

    const { http, ...rest } = out
    return json(rest, http)
  } catch (e) {
    console.error('[bank-notify ingest] failed:', (e as Error)?.message)
    return json({ status: 'error', error: 'Lỗi máy chủ' }, 500)
  }
}
