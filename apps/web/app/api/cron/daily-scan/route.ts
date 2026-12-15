import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '../../../../lib/server/supabaseAdmin';
import { dispatchNotification } from '../../../../lib/server/notifications';
import { getConnectorForShop } from '../../../../lib/server/connectorFactory';
import { startOfDay, endOfDay, format } from 'date-fns';
import { getReconciliation } from '../../../../lib/server/bankNotify/service';
import { gmt7, supportsPaymentRequests } from '../../../../lib/server/paymentRequests/service';

export async function GET(req: NextRequest) {
  return handleCron(req);
}

export async function POST(req: NextRequest) {
  return handleCron(req);
}

async function handleCron(req: NextRequest) {
  // 1. Verify Authorization
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const admin = getSupabaseAdminClient();
  
  // 2. Fetch all shops with their tenant slug
  const { data: shops, error: shopError } = await admin
    .from('shops')
    .select(`
      id, name, slug, tenant_id,
      tenants:tenant_id ( slug )
    `);

  if (shopError || !shops) {
    return NextResponse.json({ message: 'Failed to fetch shops', error: shopError }, { status: 500 });
  }

  if (shops.length === 0) {
    return NextResponse.json({ success: true, results: [] });
  }

  const shopIds = shops.map((s: any) => s.id);

  // 3. Fetch all events and settings at once to avoid n+1 queries
  const { data: allEvents } = await admin
    .from('tenant_notification_events')
    .select('shop_id, event_name, is_enabled')
    .in('shop_id', shopIds);

  const { data: allSettings } = await admin
    .from('tenant_shop_settings')
    .select('shop_id, allow_negative_stock')
    .in('shop_id', shopIds);

  // 4. Process all shops in parallel
  const promises = shops.map(async (shop) => {
    try {
      const shopEvents = allEvents?.filter((e: any) => e.shop_id === shop.id) || [];
      const shopSettings = allSettings?.find((s: any) => s.shop_id === shop.id) || {};
      const shopResult = await processShopDailyScan(admin, shop, shopEvents, shopSettings);
      return { shopId: shop.id, ...shopResult };
    } catch (err: any) {
      console.error(`Error processing shop ${shop.id}:`, err);
      return { shopId: shop.id, error: err.message };
    }
  });

  const allResults = await Promise.all(promises);
  const results = allResults.filter(
    (r: any) => r.error || r.dailyDigestSent || r.bankNotifyDigestSent || r.expiringBatchesAlertsSent > 0 || r.outOfStockAlertsSent > 0
  );

  return NextResponse.json({ success: true, processedShops: allResults.length, results });
}

async function processShopDailyScan(admin: any, shop: any, events: any[], settings: any) {
  const result = {
    dailyDigestSent: false,
    bankNotifyDigestSent: false,
    expiringBatchesAlertsSent: 0,
    outOfStockAlertsSent: 0,
  };

  const { id: shopId, tenant_id: tenantId, name: shopName, slug: shopSlug } = shop;
  const tenantSlug = shop.tenants?.slug || 'app';

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://oni.vn';
  const protocol = baseUrl.startsWith('https') ? 'https://' : 'http://';
  const domain = baseUrl.replace(protocol, '');
  const shopDomainUrl = `${protocol}${tenantSlug}.${domain}/${shopSlug}`;

  // Check which events are enabled for this shop
  const isDailyDigestEnabled = events?.find((e: any) => e.event_name === 'DAILY_DIGEST')?.is_enabled;
  const isExpiringBatchesEnabled = events?.find((e: any) => e.event_name === 'EXPIRING_BATCHES')?.is_enabled ?? true; // Default true
  const isLowStockEnabled = events?.find((e: any) => e.event_name === 'LOW_STOCK')?.is_enabled ?? true; // Default true
  
  // -- 1. DAILY DIGEST --
  if (isDailyDigestEnabled) {
    const todayStart = startOfDay(new Date()).toISOString();
    const todayEnd = endOfDay(new Date()).toISOString();

    // Fetch orders via connector instead of admin
    let connector;
    try {
      connector = await getConnectorForShop(shopId, tenantId);
    } catch (e) {
      console.error(`Failed to get connector for shop ${shopId}`, e);
    }

    if (connector) {
      const { data: orders } = await connector.list('orders', { limit: 10000 });
      // Filter locally for today
      const todayOrders = orders.filter((o: any) => {
        if (o.status !== 'completed') return false;
        const oDate = new Date(o.created_at);
        return oDate >= new Date(todayStart) && oDate <= new Date(todayEnd);
      });

      if (todayOrders.length > 0) {
        const totalOrders = todayOrders.length;
        const totalRevenue = todayOrders.reduce((sum: number, order: any) => {
          return sum + (Number(order.total_amount) || 0);
        }, 0);

      const formattedRevenue = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(totalRevenue);

        await dispatchNotification(tenantId, shopId, 'DAILY_DIGEST', {
          title: `📊 Báo cáo cuối ngày - ${shopName}`,
          message: `Tổng kết doanh thu ngày ${format(new Date(), 'dd/MM/yyyy')}:\n\n- Số đơn hàng: ${totalOrders}\n- Tổng doanh thu: ${formattedRevenue}`,
          url: `${shopDomainUrl}/reports`
        });
        result.dailyDigestSent = true;
      }
    }
  }

  // -- 1b. IPHONE TRANSFER NOTICES: day reconciliation (only shops that turned the event on) --
  if (events?.find((e: any) => e.event_name === 'BANK_NOTIFY_DIGEST')?.is_enabled) {
    try {
      result.bankNotifyDigestSent = await sendBankNotifyDigest(shop, shopDomainUrl);
    } catch (e: any) {
      console.error(`[daily-scan] bank-notify digest failed for ${shopId}:`, e?.message);
    }
  }

  // -- 2. EXPIRING BATCHES --
  if (isExpiringBatchesEnabled) {
    const in30Days = new Date();
    in30Days.setDate(in30Days.getDate() + 30);
    const expiryThreshold = format(in30Days, 'yyyy-MM-dd');

    let connector;
    try {
      connector = await getConnectorForShop(shopId, tenantId);
    } catch (e) {
      console.error(`Failed to get connector for shop ${shopId}`, e);
    }

    if (connector) {
      const { data: inventoryBatches } = await connector.list('inventory-batches', { limit: 10000 });
      const { data: products } = await connector.list('products', { limit: 10000 });
      const activeProducts = new Set(
        (products || []).filter((p: any) => p.active !== 'FALSE' && p.active !== false && p.active !== 0).map((p: any) => p.id)
      );
      
      const expiringBatches = inventoryBatches.filter((b: any) => {
        if (!b.expiry_date) return false;
        if (b.expiry_date > expiryThreshold) return false;
        if (!b.product_id || !activeProducts.has(b.product_id)) return false;
        return Number(b.stock_qty || 0) > 0;
      });

      if (expiringBatches.length > 0) {
        await dispatchNotification(tenantId, shopId, 'EXPIRING_BATCHES', {
          title: `⚠️ Cảnh báo Hết hạn - ${shopName}`,
          message: `Có ${expiringBatches.length} lô hàng sắp hết hạn trong 30 ngày tới. Vui lòng kiểm tra và có kế hoạch xử lý.`,
          url: `${shopDomainUrl}/inventory/expiring-batches`
        });
        result.expiringBatchesAlertsSent = expiringBatches.length;
      }
    }
  }

  // -- 3. OUT OF STOCK (LOW STOCK) --
  if (isLowStockEnabled) {
    const allowNegativeStock = settings?.allow_negative_stock === true || settings?.allow_negative_stock === 'TRUE';

    if (!allowNegativeStock) {
      let connector;
      try {
        connector = await getConnectorForShop(shopId, tenantId);
      } catch (e) {
        console.error(`Failed to get connector for shop ${shopId}`, e);
      }

      if (connector) {
        const { data: inventoryData } = await connector.list('inventory', { limit: 10000 });
        const { data: products } = await connector.list('products', { limit: 10000 });
        const activeProducts = new Set(
          (products || []).filter((p: any) => p.active !== 'FALSE' && p.active !== false && p.active !== 0).map((p: any) => p.id)
        );

        const lowStockItems = inventoryData.filter((inv: any) => {
          if (!inv.product_id || !activeProducts.has(inv.product_id)) return false;
          const stock = Number(inv.stock_qty || 0);
          const min = Number(inv.min_stock || 0);
          return stock <= min && min > 0;
        });

        if (lowStockItems.length > 0) {
          await dispatchNotification(tenantId, shopId, 'LOW_STOCK', {
            title: `📦 Cảnh báo Hết hàng - ${shopName}`,
            message: `Có ${lowStockItems.length} sản phẩm sắp hoặc đã hết hàng (dưới định mức tối thiểu).`,
            url: `${shopDomainUrl}/inventory`
          });
          result.outOfStockAlertsSent = lowStockItems.length;
        }
      }
    }
  }

  return result;
}

const vnd = (n: number) => `${n.toLocaleString('vi-VN')}đ`;

/** Summary of what the paired iPhones reported today and what is still waiting for a person. */
async function sendBankNotifyDigest(shop: any, shopDomainUrl: string): Promise<boolean> {
  const connector = await getConnectorForShop(shop.id, shop.tenant_id);
  if (!supportsPaymentRequests(connector)) return false;
  const date = gmt7().slice(0, 10);
  const r = await getReconciliation(connector, shop.id, date);
  if (r.received.count === 0 && r.suspended_devices.length === 0) return false;
  const lines = [
    `Ngày ${date.split('-').reverse().join('/')}:`,
    `- iPhone báo: ${r.received.count} tin, ${vnd(r.received.amount)}`,
    `- Tự ghi sổ: ${r.auto_posted.count} (${vnd(r.auto_posted.amount)})`,
    `- Đã xác nhận tay: ${r.confirmed.count} (${vnd(r.confirmed.amount)})`,
    `- Chưa xử lý: ${r.pending.count} (${vnd(r.pending.amount)})`,
  ];
  if (r.reversed.count) lines.push(`- Đã hoàn tác: ${r.reversed.count} (${vnd(r.reversed.amount)})`);
  if (r.unreadable.count) lines.push(`- Không đọc được: ${r.unreadable.count} tin`);
  if (r.suspended_devices.length) lines.push(`- iPhone đang tạm khoá: ${r.suspended_devices.map((d) => d.name).join(', ')}`);
  await dispatchNotification(shop.tenant_id, shop.id, 'BANK_NOTIFY_DIGEST', {
    title: `🧾 Đối soát chuyển khoản - ${shop.name}`,
    message: lines.join('\n'),
    url: `${shopDomainUrl}/settings/bank-notify`,
  });
  return true;
}
