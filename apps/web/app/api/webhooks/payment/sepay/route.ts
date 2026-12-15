export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin';
import { getConnectorForShop } from '@/lib/server/connectorFactory';
import { invalidate } from '@/lib/server/cache';
import { dispatchNotification } from '@/lib/server/notifications';
import { extractOrderRefs, extractRequestCodes, orderNoVariants } from '@/lib/server/paymentRequests/codes';
import { findOrderRequestByRefsTx, PaymentRequestError, settlePaymentRequestTx, type SettleResult } from '@/lib/server/paymentRequests/service';
import {
  extractOrderRef,
  parseSepayPayload,
  sepayPaymentId,
  postSepayPaymentLegacy,
  postSepayPaymentTx,
  SepayPostError,
  verifySepayAuth,
  type PostResult,
  type SepayTransfer,
} from '@/lib/server/sepay/webhook';

const MAX_BODY_BYTES = 64 * 1024;

function getGMT7Time() {
  const d = new Date();
  d.setUTCHours(d.getUTCHours() + 7);
  return d.toISOString().replace('Z', '');
}

export async function POST(req: NextRequest) {
  const admin = getSupabaseAdminClient();
  let shopId = '';
  let shopConnector: any = null;
  let transfer: SepayTransfer | null = null;
  let resolvedOrderNo = '';

  // Never logs the token, keys or the raw payload.
  async function writeLog(status: string, errMsg?: string) {
    if (!shopConnector) return;
    try {
      await shopConnector.create('sepay-webhook-logs', {
        id: `SWL-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        branch_id: shopId,
        transaction_id: transfer?.reference || '',
        bank_account: transfer?.accountNumber || '',
        transfer_amount: String(transfer?.amount ?? 0),
        transfer_type: transfer?.direction || '',
        content: transfer?.content || '',
        gateway: transfer?.gateway || '',
        reference_code: resolvedOrderNo || '',
        status,
        error_message: errMsg || '',
      });
    } catch (logErr) {
      console.error('[SEPAY Webhook] Failed to write database log:', logErr);
    }
  }

  async function afterRequestSettled(r: Extract<SettleResult, { kind: 'posted' }> & { code: string }) {
    const t = transfer!;
    const order = r.order;
    if (r.request.kind === 'order' && r.orderFullyPaid && order?.metadata) {
      try {
        const meta = typeof order.metadata === 'string' ? JSON.parse(order.metadata) : order.metadata;
        const resourceId = meta?.resource_id || meta?.table_id;
        if (resourceId) {
          await shopConnector.update('location-resources', resourceId, { status: 'available', current_order_id: undefined, session_start: undefined });
          invalidate(shopId, 'location-resources');
        }
      } catch (e) {
        console.error('[SEPAY Webhook] Failed to clear linked session resource:', e);
      }
    }
    for (const key of ['orders', 'payments', 'cashbook', 'payment-funds', 'customers', 'customer-branch-stats']) invalidate(shopId, key);

    const vnd = (x: number) => `${x.toLocaleString('vi-VN')}đ`;
    const target = r.request.kind === 'order' ? `Đơn #${r.request.order_no}` : `Thu nợ ${r.request.customer_name || ''}`.trim();
    const progress = r.request.kind === 'order'
      ? (r.orderFullyPaid ? 'Đơn đã thanh toán đủ.' : `Đơn còn phải trả ${vnd(r.remainingDebt)}.`)
      : (r.remainingDebt > 0 ? `Khách còn nợ ${vnd(r.remainingDebt)}.` : 'Khách đã hết nợ.');
    const excess = r.excess > 0
      ? `\n⚠️ Chuyển dư ${vnd(r.excess)}: ${r.excessTo === 'prepaid' ? 'đã ghi vào tài khoản trả trước của khách' : 'chưa phân bổ, cần kiểm tra'}.`
      : '';
    await dispatchNotification(tenantIdForNotify, shopId, 'PAYMENT_RECEIVED', {
      title: `⚡️ Nhận chuyển khoản ${vnd(t.amount)} - ${shopNameForNotify}`,
      message: `${target} · QR ${r.code}\nNgân hàng: ${t.gateway}\nMã GD: ${t.reference}\n${progress}${excess}`,
      url: r.request.kind === 'order' ? `/${shopSlugForNotify}/orders?search=${r.request.order_no}` : `/${shopSlugForNotify}/debt`,
      data: { payment_request_id: r.request.id, order_id: r.request.order_id || '', order_no: r.request.order_no || '' },
    });
    await writeLog('success', r.excess > 0 ? `QR ${r.code}: excess ${r.excess} -> ${r.excessTo}` : `QR ${r.code}`);
  }

  let tenantIdForNotify = '';
  let shopNameForNotify = '';
  let shopSlugForNotify = '';

  try {
    // 1. Resolve the shop by its webhook token
    const token = req.nextUrl.searchParams.get('token') || '';
    if (!token) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { data: settings } = await admin
      .from('shop_settings')
      .select('shop_id, sepay_auth_method, sepay_webhook_token, sepay_api_key, sepay_hmac_key, sepay_transaction_type, sepay_bank_filter')
      .eq('sepay_webhook_token', token)
      .maybeSingle();

    if (!settings) {
      console.warn('[SEPAY Webhook] Rejected request with unknown token.');
      return NextResponse.json({ success: false, error: 'Webhook is disabled or invalid token' }, { status: 403 });
    }
    shopId = settings.shop_id;

    // 2. Read the raw body ONCE (HMAC needs the exact bytes) and authenticate before any work
    const rawBody = await req.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 });
    }

    const isSimulation = process.env.NODE_ENV !== 'production'
      && req.headers.get('X-SePay-Signature') === 'mock-signature-for-settings-simulation';
    const auth = isSimulation ? { ok: true as const } : verifySepayAuth(settings, req.headers, rawBody);

    const { data: shop } = await admin
      .from('shops')
      .select('id, tenant_id, name, slug')
      .eq('id', shopId)
      .maybeSingle();
    if (!shop) {
      return NextResponse.json({ success: false, error: 'Shop not found' }, { status: 404 });
    }
    const tenantId = shop.tenant_id;
    tenantIdForNotify = tenantId;
    shopNameForNotify = shop.name;
    shopSlugForNotify = shop.slug;
    shopConnector = await getConnectorForShop(shopId, tenantId);

    if (!auth.ok) {
      console.warn(`[SEPAY Webhook] Auth failed for shop ${shopId}: ${auth.reason}`);
      await writeLog('failed', `Unauthorized: ${auth.reason}`);
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    // 3. Parse
    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      await writeLog('failed', 'Invalid JSON payload');
      return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
    }
    transfer = parseSepayPayload(body, rawBody);

    // 4. Filters: only inbound money, on the configured account
    if (transfer.direction !== 'in' || transfer.amount <= 0) {
      await writeLog('ignored', 'Non-inbound or zero-amount transaction ignored');
      return NextResponse.json({ success: true, message: 'Ignore non-inbound transaction' });
    }
    if (settings.sepay_transaction_type === 'out_only') {
      await writeLog('ignored', 'Ignored: Filter configured for Outbound only');
      return NextResponse.json({ success: true, message: 'Ignored: Filter configured for Outbound only' });
    }
    const bankFilter = String(settings.sepay_bank_filter || '').trim();
    if (bankFilter && transfer.accountNumber !== bankFilter) {
      await writeLog('ignored', `Ignored: account ${transfer.accountNumber} does not match filter`);
      return NextResponse.json({ success: true, message: 'Ignored: account does not match filter' });
    }

    // 5a. Payment request QR: the ONI code of a debt/order QR, else the order number of an order QR
    //     (the order's live QR). One QR may take several transfers.
    const requestCodes = extractRequestCodes(transfer.content);
    const orderRefs = extractOrderRefs(transfer.content);
    if ((requestCodes.length > 0 || orderRefs.length > 0) && typeof shopConnector.withTransaction === 'function') {
      const t = transfer;
      const incoming = { receiptId: sepayPaymentId(t.txKey), amount: t.amount, reference: t.reference, gateway: t.gateway, source: 'sepay' as const };
      type Settled = Exclude<SettleResult, { kind: 'no_request' }> & { code: string };
      let settled: Settled | null = null;
      try {
        for (const code of requestCodes) {
          const r: SettleResult = await shopConnector.withTransaction((tx: any) => settlePaymentRequestTx(tx, {
            shopId, code, transfer: incoming, paidAt: getGMT7Time(),
          }));
          if (r.kind !== 'no_request') { settled = { ...r, code }; break; }
        }
        if (!settled && orderRefs.length > 0) {
          settled = await shopConnector.withTransaction(async (tx: any): Promise<Settled | null> => {
            // An order that still owes money but has no live QR (old invoice, expired QR) gets one opened
            const m = await findOrderRequestByRefsTx(tx, shopId, orderRefs, {});
            if (m.kind !== 'request') return null;
            const r: SettleResult = await settlePaymentRequestTx(tx, { shopId, code: m.request.code, transfer: incoming, paidAt: getGMT7Time() });
            return r.kind === 'no_request' ? null : { ...r, code: m.orderNo };
          });
        }
      } catch (err) {
        if (err instanceof PaymentRequestError) {
          await writeLog('ignored', err.message);
          return NextResponse.json({ success: false, error: err.message }, { status: err.status });
        }
        throw err;
      }
      if (settled) {
        resolvedOrderNo = settled.code;
        if (settled.kind === 'duplicate') {
          await writeLog('ignored', `Duplicate delivery for QR ${settled.code}`);
          return NextResponse.json({ success: true, message: 'Duplicate transaction ignored', duplicate: true });
        }
        if (settled.kind === 'closed') {
          await writeLog('ignored', `QR ${settled.code} was cancelled; transfer needs manual handling`);
          return NextResponse.json({ success: true, message: 'Payment request is closed; recorded for manual review' });
        }
        await afterRequestSettled(settled);
        return NextResponse.json({ success: true, message: `Payment applied to ${settled.code}`, amount: t.amount });
      }
    }

    // 5b. Order number without a live QR (old invoices, non-Postgres shops): post to the order (this branch only)
    if (orderRefs.length === 0) {
      await writeLog('ignored', 'Could not resolve order reference from transaction content');
      return NextResponse.json({ success: false, error: 'Could not resolve order reference from content' }, { status: 400 });
    }

    let foundOrder: any = null;
    // As written (ORD-E007393D-10223), then the spellings a bank may have reduced it to
    const lookups = [...new Set([extractOrderRef(transfer.content), ...orderRefs.flatMap(orderNoVariants)].filter(Boolean))];
    for (const value of lookups) {
      if (foundOrder) break;
      foundOrder = await shopConnector.findById('orders', value).catch(() => null);
      for (const field of ['order_no', 'reference_no']) {
        if (foundOrder) break;
        const res = await shopConnector.list('orders', { page: 1, limit: 1, filters: { [field]: value } });
        if (res.total > 0) foundOrder = res.data[0];
      }
    }
    resolvedOrderNo = foundOrder ? String(foundOrder.order_no || foundOrder.id) : orderRefs[0];
    if (foundOrder && foundOrder.branch_id && foundOrder.branch_id !== shopId) foundOrder = null;

    if (!foundOrder) {
      await writeLog('ignored', `Order ${resolvedOrderNo} not found in this branch`);
      return NextResponse.json({ success: false, error: `Order ${resolvedOrderNo} not found` }, { status: 404 });
    }
    const orderId = String(foundOrder.order_id || foundOrder.id);

    // 6. Post idempotently: atomic on Postgres, claim-first elsewhere
    const postInput = { shopId, orderId, orderNo: resolvedOrderNo, transfer, paidAt: getGMT7Time() };
    let result: PostResult;
    try {
      result = typeof shopConnector.withTransaction === 'function'
        ? await shopConnector.withTransaction((tx: any) => postSepayPaymentTx(tx, postInput))
        : await postSepayPaymentLegacy(shopConnector, { ...postInput, order: foundOrder });
    } catch (err) {
      if (err instanceof SepayPostError) {
        await writeLog('ignored', err.message);
        return NextResponse.json({ success: false, error: err.message }, { status: err.status });
      }
      throw err;
    }

    if (result.kind === 'duplicate') {
      await writeLog('ignored', `Duplicate delivery of an already processed transfer (${result.paymentId})`);
      // 200 so SePay stops retrying; nothing was credited again.
      return NextResponse.json({ success: true, message: 'Duplicate transaction ignored', duplicate: true });
    }

    const { settlement } = result;

    // 7. Free the table/room only when the order is now fully paid
    if (settlement.fullyPaid && foundOrder.metadata) {
      try {
        const meta = typeof foundOrder.metadata === 'string' ? JSON.parse(foundOrder.metadata) : foundOrder.metadata;
        const resourceId = meta?.resource_id || meta?.table_id;
        if (resourceId) {
          await shopConnector.update('location-resources', resourceId, {
            status: 'available',
            current_order_id: undefined,
            session_start: undefined,
          });
          invalidate(shopId, 'location-resources');
        }
      } catch (e) {
        console.error('[SEPAY Webhook] Failed to clear linked session resource:', e);
      }
    }

    invalidate(shopId, 'orders');
    invalidate(shopId, 'payments');
    invalidate(shopId, 'cashbook');
    invalidate(shopId, 'payment-funds');

    // 8. Notify
    const amountText = `+${transfer.amount.toLocaleString('vi-VN')}đ`;
    const statusText = settlement.fullyPaid
      ? 'Hoàn tất đơn.'
      : `Thanh toán một phần, còn nợ ${settlement.newDebt.toLocaleString('vi-VN')}đ.`;
    const overText = settlement.overpaid > 0
      ? `\n⚠️ Khách chuyển dư ${settlement.overpaid.toLocaleString('vi-VN')}đ, cần kiểm tra.`
      : '';
    await dispatchNotification(tenantId, shopId, 'PAYMENT_RECEIVED', {
      title: `⚡️ Đối soát SEPay thành công - ${shop.name}`,
      message: `Đơn hàng #${resolvedOrderNo} đã nhận chuyển khoản.\nSố tiền: ${amountText}\nNgân hàng: ${transfer.gateway}\nMã GD: ${transfer.reference}\nTrạng thái: ${statusText}${overText}`,
      url: `/${shop.slug}/orders?search=${resolvedOrderNo}`,
      data: { order_id: orderId, order_no: resolvedOrderNo },
    });

    await writeLog('success', settlement.overpaid > 0 ? `Overpaid by ${settlement.overpaid}` : undefined);

    return NextResponse.json({
      success: true,
      message: `Successfully processed payment for order ${resolvedOrderNo}`,
      amount: transfer.amount,
      order_id: orderId,
    });
  } catch (e: any) {
    console.error('[SEPAY Webhook] Fatal error:', e?.message || e);
    await writeLog('failed', e?.message || 'Internal server error');
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
