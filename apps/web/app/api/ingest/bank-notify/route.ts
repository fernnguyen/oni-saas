export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getConnectorForShop } from '@/lib/server/connectorFactory'
import { dispatchNotification } from '@/lib/server/notifications'
import { ingestNotification, shopIdFromDeviceKey, validateIngestBody } from '@/lib/server/bankNotify/service'
import { supportsPaymentRequests } from '@/lib/server/paymentRequests/service'
import { applySettlementEffects } from '@/lib/server/paymentRequests/effects'
import { getBankNotifySettings } from '@/lib/server/bankNotify/settings'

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
 * Bank transaction notices forwarded by the owner's paired iPhone Shortcut. A notice lands in the
 * inbox (bank_signals). When it names exactly one open ONI QR and auto-posting is on (shop_settings,
 * default on, up to a per-transfer limit) it is posted at once; otherwise a person confirms it.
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

    const settings = await getBankNotifySettings(shop.id)
    const out = await ingestNotification(connector, { shopId: shop.id, deviceKey: key, body: body.value, settings })

    if (out.status === 'received' && out.posted) await applySettlementEffects(connector, shop.id, out.posted)
    if (out.status === 'received' && out.amount) {
      const vnd = out.amount.toLocaleString('vi-VN')
      await dispatchNotification(shop.tenant_id, shop.id, 'BANK_NOTIFY_RECEIVED', {
        title: `📲 Chuyển khoản +${vnd}đ (iPhone) - ${shop.name}`,
        message: out.posted
          ? `${out.device_name}: ${out.match_reason}. Có thể hoàn tác trong Cài đặt › Thông báo chuyển khoản nếu nhầm.`
          : `${out.device_name}: ${out.match_reason || 'Chưa khớp yêu cầu thanh toán nào'}\nChờ xác nhận trên ONI.`,
        url: `/${shop.slug}/settings/bank-notify`,
        data: { signal_id: out.signal_id, match_status: out.match_status },
      })
    }

    const { http, ...rest } = out
    const { posted: _posted, ...visible } = rest as typeof rest & { posted?: unknown }
    return json(visible, http)
  } catch (e) {
    console.error('[bank-notify ingest] failed:', (e as Error)?.message)
    return json({ status: 'error', error: 'Lỗi máy chủ' }, 500)
  }
}
