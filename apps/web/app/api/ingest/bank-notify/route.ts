export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getConnectorForShop } from '@/lib/server/connectorFactory'
import { dispatchNotification } from '@/lib/server/notifications'
import {
  CONNECTION_TEST_MESSAGE, ingestNotification, shopIdFromDeviceKey, suspendDevice, validateIngestBody, SUSPEND_AFTER_CONFLICT, SUSPEND_AFTER_MISMATCH,
} from '@/lib/server/bankNotify/service'
import {
  badKeyCounter, clientIp, conflictCounter, DEVICE_ANOMALY_WINDOW_SECONDS, ipBlocked, mismatchCounter, recordAndCount, recordBadAttempt,
} from '@/lib/server/bankNotify/guard'
import { supportsPaymentRequests } from '@/lib/server/paymentRequests/service'
import { applySettlementEffects } from '@/lib/server/paymentRequests/effects'
import { getBankNotifySettings } from '@/lib/server/bankNotify/settings'

const MAX_BODY_BYTES = 8 * 1024
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
// Shown as is by the Shortcut: same text for unknown, revoked and suspended keys (nothing to learn by probing)
const UNAUTHORIZED_TEXT =
  'ONI không nhận khoá của iPhone này (chưa kết nối, đã thu hồi hoặc đang tạm khoá). Kiểm tra trong ONI › Cài đặt › Đối soát tự động.'
const tooMany = () => json({ status: 'error', error: 'Thử quá nhiều lần, đợi ít phút' }, 429)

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
  const ipCounter = badKeyCounter(clientIp(req.headers))
  // A connection test (the Shortcut run by hand) shows ONI's refusal on the iPhone, under alert_error
  let isTest = false
  const refuse = (status: number, error: string) =>
    json({ status: 'error', error, ...(isTest ? { alert_error: error } : {}) }, status)
  // Wrong keys are counted per IP: guessing keys from one address stops after a few tries
  const badKey = async () => {
    await recordBadAttempt(ipCounter)
    return refuse(401, UNAUTHORIZED_TEXT)
  }
  try {
    if (await ipBlocked(ipCounter)) return tooMany()
    const raw = await req.text()
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json({ status: 'error', error: 'Body quá lớn' }, 413)
    let parsedBody: unknown
    try { parsedBody = JSON.parse(raw) } catch { return json({ status: 'error', error: 'Body phải là JSON' }, 400) }
    const body = validateIngestBody(parsedBody)
    if (!body.ok) return json({ status: 'error', error: body.error }, 400)
    isTest = body.value.message === CONNECTION_TEST_MESSAGE
    const key = deviceKeyFrom(req)
    const shopId = shopIdFromDeviceKey(key)
    if (!shopId) return badKey()

    const { data: shop } = await getSupabaseAdminClient()
      .from('shops').select('id, tenant_id, name, slug').eq('id', shopId).maybeSingle()
    if (!shop) return badKey()
    const connector = await getConnectorForShop(shop.id, shop.tenant_id)
    if (!supportsPaymentRequests(connector)) return badKey()

    const settings = await getBankNotifySettings(shop.id)
    const out = await ingestNotification(connector, { shopId: shop.id, deviceKey: key, body: body.value, settings })
    if (out.http === 401) return badKey()
    if (isTest && out.status === 'error') return refuse(out.http, out.error)
    if (out.status === 'test') {
      return json({
        status: 'test',
        message: `iPhone "${out.device_name}" đã kết nối với ONI – ${shop.name}. Từ giờ, khi có chuyển khoản, ONI sẽ tự nhận thông báo.`,
      }, 200)
    }

    // Device anomalies: notices of another account, or an event id reused for different text
    let suspended = 'suspended' in out ? out.suspended : undefined
    const device = out.status === 'error' ? out.device : undefined
    if (out.status === 'error' && device && (out.http === 422 || out.http === 409)) {
      const n = await recordAndCount(
        out.http === 422 ? mismatchCounter(device.id) : conflictCounter(device.id), DEVICE_ANOMALY_WINDOW_SECONDS,
      )
      const limit = out.http === 422 ? SUSPEND_AFTER_MISMATCH : SUSPEND_AFTER_CONFLICT
      if (n >= limit) {
        const why = out.http === 422 ? `${limit} tin của tài khoản khác trong 1 giờ` : `${limit} lần gửi lại mã tin với nội dung khác trong 1 giờ`
        if (await suspendDevice(connector, shop.id, device.id, why)) suspended = why
      } else if (out.http === 422 && n === 1) {
        await dispatchNotification(shop.tenant_id, shop.id, 'BANK_DEVICE_ALERT', {
          title: `⚠️ iPhone gửi thông báo của tài khoản khác - ${shop.name}`,
          message: `"${device.name}" vừa gửi một thông báo chuyển khoản không thuộc tài khoản đã gắn. ONI đã bỏ qua. Nếu lặp lại ${limit} lần trong 1 giờ, máy sẽ bị tạm khoá.`,
          url: `/${shop.slug}/settings/sepay`,
          data: { device_id: device.id },
        })
      }
    }
    if (suspended) {
      const name = device?.name ?? (out.status === 'received' ? out.device_name : 'iPhone')
      await dispatchNotification(shop.tenant_id, shop.id, 'BANK_DEVICE_ALERT', {
        title: `🔒 Đã tạm khoá iPhone "${name}" - ${shop.name}`,
        message: `Lý do: ${suspended}. Máy không gửi được thông báo chuyển khoản cho tới khi chủ shop mở khoá trong Cài đặt › Đối soát tự động.`,
        url: `/${shop.slug}/settings/sepay`,
        data: { device_id: device?.id ?? (out.status === 'received' ? out.device_id : undefined) },
      })
    }

    if (out.status === 'received' && out.posted) await applySettlementEffects(connector, shop.id, out.posted)
    if (out.status === 'received' && out.amount) {
      const vnd = out.amount.toLocaleString('vi-VN')
      await dispatchNotification(shop.tenant_id, shop.id, 'BANK_NOTIFY_RECEIVED', {
        title: `📲 Chuyển khoản +${vnd}đ (iPhone) - ${shop.name}`,
        message: out.posted
          ? `${out.device_name}: ${out.match_reason}. Có thể hoàn tác trong Tài chính › Đối soát chuyển khoản nếu nhầm.`
          : `${out.device_name}: ${out.match_reason || 'Chưa khớp yêu cầu thanh toán nào'}\nChờ xác nhận trên ONI.`,
        url: `/${shop.slug}/reconcile`,
        data: { signal_id: out.signal_id, match_status: out.match_status },
      })
    }

    const { http, ...rest } = out
    const { posted: _posted, device: _device, device_id: _deviceId, suspended: _suspended, ...visible } =
      rest as typeof rest & { posted?: unknown; device?: unknown; device_id?: unknown; suspended?: unknown }
    return json(visible, http)
  } catch (e) {
    console.error('[bank-notify ingest] failed:', (e as Error)?.message)
    return json({ status: 'error', error: 'Lỗi máy chủ' }, 500)
  }
}
