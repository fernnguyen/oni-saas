export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getConnectorForShop } from '@/lib/server/connectorFactory'
import { dispatchNotification } from '@/lib/server/notifications'
import { completePairing } from '@/lib/server/bankNotify/service'
import { requestOrigin } from '@/lib/server/bankNotify/owner'
import { supportsPaymentRequests } from '@/lib/server/paymentRequests/service'
import { badPairCounter, clientIp, ipBlocked, recordBadAttempt } from '@/lib/server/bankNotify/guard'
import { getBankNotifySettings } from '@/lib/server/bankNotify/settings'

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }
const invalidResponse = () =>
  NextResponse.json({ error: 'Mã kết nối không hợp lệ hoặc đã hết hạn. Tạo mã mới trong Cài đặt › Đối soát tự động.' }, { status: 410, headers: NO_STORE })

/** Opened with the phone camera instead of the ONI Shortcut: explain, never pair on GET. */
export async function GET() {
  return NextResponse.json(
    { error: 'Mở mã QR này bằng phím tắt "ONI – Gửi thông báo chuyển khoản" (bấm ▶), không mở bằng Camera.' },
    { status: 405, headers: { ...NO_STORE, Allow: 'POST' } },
  )
}

/**
 * Called once by the ONI pairing Shortcut with the one-time code from the owner's QR.
 * Returns the device key (shown nowhere else, stored only as a hash) and where to send notifications.
 */
export async function POST(req: NextRequest) {
  const ipCounter = badPairCounter(clientIp(req.headers))
  const invalid = async () => { await recordBadAttempt(ipCounter); return invalidResponse() }
  try {
    if (await ipBlocked(ipCounter)) {
      return NextResponse.json({ error: 'Thử quá nhiều lần, đợi ít phút rồi quét lại mã.' }, { status: 429, headers: NO_STORE })
    }
    const sp = req.nextUrl.searchParams
    const body = await req.json().catch(() => ({} as Record<string, unknown>))
    const shopId = String(sp.get('s') ?? body?.s ?? '')
    const code = String(sp.get('c') ?? body?.c ?? '')
    if (!/^[A-Za-z0-9-]{1,64}$/.test(shopId) || !/^[A-Za-z0-9_-]{32}$/.test(code)) return invalid()

    const { data: shop } = await getSupabaseAdminClient()
      .from('shops').select('id, tenant_id, name, slug').eq('id', shopId).maybeSingle()
    if (!shop) return invalid()
    const connector = await getConnectorForShop(shop.id, shop.tenant_id)
    if (!supportsPaymentRequests(connector)) return invalid()
    if (!(await getBankNotifySettings(shop.id)).enabled) return invalidResponse()

    const paired = await completePairing(connector, { shopId: shop.id, code })
    if (!paired) return invalid()

    await dispatchNotification(shop.tenant_id, shop.id, 'BANK_DEVICE_PAIRED', {
      title: `🔐 iPhone mới kết nối nhận thông báo chuyển khoản - ${shop.name}`,
      message: `Thiết bị "${paired.name}" vừa được kết nối với tài khoản …${paired.accountTail}. Nếu không phải bạn, thu hồi ngay trong Cài đặt › Đối soát tự động.`,
      url: `/${shop.slug}/settings/sepay`,
      data: { device_id: paired.deviceId },
    })

    return NextResponse.json(
      {
        device_key: paired.deviceKey,
        ingest_url: `${requestOrigin(req.headers, req.url)}/api/ingest/bank-notify`,
        device_name: paired.name,
        account_tail: paired.accountTail,
        shop_name: shop.name,
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    console.error('[bank-notify pair] failed:', (e as Error)?.message)
    return NextResponse.json({ error: 'Không kết nối được iPhone, thử lại sau' }, { status: 500, headers: NO_STORE })
  }
}
