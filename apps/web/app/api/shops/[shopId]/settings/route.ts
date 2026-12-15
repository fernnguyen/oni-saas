import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseServerClient } from '../../../../../lib/server/supabaseServer';
import { getSupabaseAdminClient } from '../../../../../lib/server/supabaseAdmin';
import { assertUserShopAccess } from '../../../../../lib/server/shops';
import { getUserPermissions } from '../../../../../lib/server/permissions';
import { getShopsForTenant } from '../../../../../lib/server/shops';
import { getTenantForUser } from '../../../../../lib/server/tenants';
import { INDUSTRY_TYPES } from '@oni/core';

const DEFAULT_SETTINGS = {
  shop_name: '',
  currency: 'VND',
  timezone: 'Asia/Ho_Chi_Minh',
  tax_rate: 0,
  invoice_prefix: 'ORD',
  low_stock_threshold: 5,
  allow_negative_stock: true,
  auto_print_receipt: true,
  mute_pos_sound: false,
  skip_cleaning_process: false,
  skip_return_confirmation: true,
  housekeeping_workflow_mode: 'SIMPLE',
  default_price_type: 'retail',
  qr_auto_approve_session: false,
  qr_ordering_type: 'web',
  enable_shift_management: false,
  strict_shift_lock: false,
  // Manual entries are intentionally opt-out for existing shops. The API still
  // enforces this value so hiding the UI cannot be bypassed.
  enable_manual_orders: true,
  print_bilingual: false,
  show_brand_attribution: true,
  sepay_webhook_token: '',
  sepay_auth_method: 'token_query',
  sepay_hmac_key: '',
  sepay_api_key: '',
  sepay_bank_filter: '',
  sepay_transaction_type: 'all',
  default_max_debt_days: 30,
  default_max_debt_amount: 10000000,
  allow_sell_over_debt_limit: true,
  synced_from_sheet_at: null as string | null,
  loyalty_points_enabled: true,
  loyalty_money_to_point: 100000,
  loyalty_point_to_money: 1000,
  tier_evaluation_years: 3,
  tier_reward_type: 'discount_bill',
  membership_tiers: [
    { name: 'Đồng', threshold: 5000000, discount: 2, color: 'slate' },
    { name: 'Bạc', threshold: 15000000, discount: 5, color: 'sapphire' },
    { name: 'Vàng', threshold: 35000000, discount: 10, color: 'gold' }
  ],
  tax_owner_name: '',
  tax_email: '',
  tax_industry_group: 'phan_phoi',
  tax_period_type: 'annual',
  tax_method_tncn: 'rate_on_revenue',
  updated_at: new Date().toISOString(),
};

const putSchema = z.object({
  shop_name: z.string().max(100).optional(),
  tax_id: z.string().max(50).optional(),
  wifi_info: z.string().max(100).optional(),
  bank_code: z.string().max(20).optional(),
  bank_account_number: z.string().max(50).optional(),
  bank_account_name: z.string().max(100).optional(),
  qr_template: z.enum(['compact', 'compact2', 'qr_only', 'print']).optional(),
  industry_type: z.enum(INDUSTRY_TYPES).optional(),
  sepay_webhook_token: z.string().max(255).optional(),
  sepay_auth_method: z.enum(['token_query', 'hmac', 'api_key', 'oauth', 'none']).optional(),
  sepay_hmac_key: z.string().max(255).optional().nullable(),
  sepay_api_key: z.string().max(255).optional().nullable(),
  sepay_bank_filter: z.string().max(100).optional().nullable(),
  sepay_transaction_type: z.enum(['all', 'in_only', 'out_only']).optional(),
  receipt_footer: z.string().max(500).optional(),
  address: z.string().max(255).optional(),
  phone: z.string().max(20).optional(),
  currency: z.string().max(10).optional(),
  timezone: z.string().max(60).optional(),
  tax_rate: z.number().min(0).max(100).optional(),
  invoice_prefix: z.string().max(20).optional(),
  low_stock_threshold: z.number().int().min(0).optional(),
  allow_negative_stock: z.boolean().optional(),
  auto_print_receipt: z.boolean().optional(),
  mute_pos_sound: z.boolean().optional(),
  skip_cleaning_process: z.boolean().optional(),
  skip_return_confirmation: z.boolean().optional(),
  housekeeping_workflow_mode: z.enum(['SIMPLE', 'ENTERPRISE']).optional(),
  default_price_type: z.enum(['retail', 'wholesale', 'vip', 'staff']).optional(),
  resource_sub_types: z.string().optional(),
  qr_auto_approve_session: z.boolean().optional(),
  qr_ordering_type: z.enum(['web', 'zalo']).optional(),
  enable_shift_management: z.boolean().optional(),
  strict_shift_lock: z.boolean().optional(),
  enable_manual_orders: z.boolean().optional(),
  print_bilingual: z.boolean().optional(),
  show_brand_attribution: z.boolean().optional(),
  default_max_debt_days: z.number().int().min(0).optional(),
  default_max_debt_amount: z.number().min(0).optional(),
  allow_sell_over_debt_limit: z.boolean().optional(),
  loyalty_points_enabled: z.boolean().optional(),
  loyalty_money_to_point: z.number().min(1).optional(),
  loyalty_point_to_money: z.number().min(0).optional(),
  tier_evaluation_years: z.number().int().min(1).optional(),
  tier_reward_type: z.enum(['discount_bill', 'price_list']).optional(),
  membership_tiers: z.array(z.object({
    name: z.string().min(1),
    threshold: z.number().min(0),
    discount: z.number().min(0).max(100),
    color: z.string().optional()
  })).optional(),
  tax_owner_name: z.string().max(100).optional().nullable(),
  tax_email: z.string().max(100).optional().nullable(),
  tax_industry_group: z.string().max(50).optional(),
  tax_period_type: z.enum(['monthly', 'quarterly', 'annual']).optional(),
  tax_method_tncn: z.enum(['rate_on_revenue', 'rate_on_income']).optional(),
});


async function resolveAuth(req: NextRequest, shopId: string) {
  const supabase = await getSupabaseServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  const hasAccess = await assertUserShopAccess(auth.user.id, shopId);
  if (!hasAccess) return null;

  const tenant = await getTenantForUser(auth.user.id);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let tenantId = (tenant as any)?.id as string | undefined;
  if (!tenantId) {
    const admin = getSupabaseAdminClient();
    const { data: shop } = await admin
      .from('shops')
      .select('tenant_id')
      .eq('id', shopId)
      .maybeSingle();
    tenantId = shop?.tenant_id;
  }
  if (!tenantId) return null;

  const permissions = await getUserPermissions(auth.user.id, tenantId, shopId);
  return { user: auth.user, permissions, tenantId };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;

  const ctx = await resolveAuth(req, shopId);
  if (!ctx) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const admin = getSupabaseAdminClient();
  const { data: settingsData } = await admin
    .from('shop_settings')
    .select('*')
    .eq('shop_id', shopId)
    .maybeSingle();

  const { data: shopData } = await admin
    .from('shops')
    .select('address, phone, industry_type')
    .eq('id', shopId)
    .maybeSingle();

  // Return defaults if no row yet — don't insert until user saves
  const settings = settingsData ?? { ...DEFAULT_SETTINGS, shop_id: shopId };
  if (shopData) {
    settings.address = shopData.address;
    settings.phone = shopData.phone;
    settings.industry_type = shopData.industry_type || 'retail';
  }
  
  // Inject CRM access flag
  const { checkFeatureAccess } = await import('@/lib/server/features');
  settings.has_crm_access = ctx.tenantId ? await checkFeatureAccess(ctx.tenantId, 'crm') : false;
  settings.permissions = ctx.permissions;

  // Inject system global settings
  const { data: systemSettings } = await admin
    .from('system_settings')
    .select('config')
    .eq('id', 'global')
    .maybeSingle();
  settings.enable_realtime_sync = systemSettings?.config?.enable_realtime_sync ?? false;

  // Fetch share_customers from tenants table
  let shareCustomers = false;
  if (ctx.tenantId) {
    const { data: tenantData } = await admin
      .from('tenants')
      .select('share_customers')
      .eq('id', ctx.tenantId)
      .maybeSingle();
    shareCustomers = tenantData?.share_customers ?? false;
  }
  settings.share_customers = shareCustomers;
  
  return NextResponse.json(settings);
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  const { shopId } = await params;

  const ctx = await resolveAuth(req, shopId);
  if (!ctx) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  if (!ctx.permissions.includes('shops.manage') && !ctx.permissions.includes('settings.manage')) {
    return NextResponse.json({ message: 'Không có quyền thay đổi cài đặt' }, { status: 403 });
  }

  const json = await req.json();
  const parsed = putSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dữ liệu không hợp lệ', errors: parsed.error.flatten() }, { status: 400 });
  }

  // Check CRM Access
  const { checkFeatureAccess } = await import('@/lib/server/features');
  const hasCrmAccess = ctx.tenantId ? await checkFeatureAccess(ctx.tenantId, 'crm') : false;

  const now = new Date().toISOString();
  const admin = getSupabaseAdminClient();

  const { address, phone, industry_type, ...settingsData } = parsed.data;
  let finalSettingsData = { ...settingsData };
  if (!hasCrmAccess) {
    finalSettingsData = {
      ...finalSettingsData,
      loyalty_points_enabled: false,
    };
    delete finalSettingsData.membership_tiers;
    delete finalSettingsData.loyalty_money_to_point;
    delete finalSettingsData.loyalty_point_to_money;
    delete finalSettingsData.tier_evaluation_years;
    delete finalSettingsData.tier_reward_type;
  }

  // One source confirms transfers: turning SePay on (a webhook token) turns the iPhone source off
  if (typeof finalSettingsData.sepay_webhook_token === 'string' && finalSettingsData.sepay_webhook_token.trim()) {
    (finalSettingsData as Record<string, unknown>).bank_notify_enabled = false;
  }

  let retryCount = 0;
  let currentPayload = { shop_id: shopId, ...finalSettingsData, updated_at: now };
  let error: any = null;

  while (retryCount < 12) {
    const res = await admin
      .from('shop_settings')
      .upsert(currentPayload, { onConflict: 'shop_id' });

    if (!res.error) {
      error = null;
      break;
    }

    error = res.error;

    // If it's a missing column error (Postgres 42703 or column not found in message)
    if (error.code === '42703' || error.message?.includes('column')) {
      const match = error.message.match(/column "([^"]+)"/);
      if (match && match[1]) {
        const missingCol = match[1];
        console.warn(`[settings PUT] Column "${missingCol}" does not exist in shop_settings. Filtering it out and retrying.`);
        delete (currentPayload as any)[missingCol];
        retryCount++;
        continue;
      } else {
        // Backup: if regex doesn't match but we have a known set of potential missing columns,
        // we can try removing them sequentially.
        let found = false;
        const advancedColumns = [
          'sepay_webhook_token',
          'sepay_auth_method',
          'sepay_hmac_key',
          'sepay_api_key',
          'sepay_bank_filter',
          'sepay_transaction_type'
        ];
        for (const col of advancedColumns) {
          if ((currentPayload as any)[col] !== undefined && (error.message.includes(col) || error.message.includes(`"${col}"`))) {
            console.warn(`[settings PUT] Fallback column match: "${col}" does not exist. Removing and retrying.`);
            delete (currentPayload as any)[col];
            found = true;
          }
        }
        if (found) {
          retryCount++;
          continue;
        }
      }
    }
    break;
  }


  if (address !== undefined || phone !== undefined || parsed.data.shop_name !== undefined || industry_type !== undefined) {
    const shopUpdate: any = {};
    if (address !== undefined) shopUpdate.address = address;
    if (phone !== undefined) shopUpdate.phone = phone;
    if (parsed.data.shop_name !== undefined) shopUpdate.name = parsed.data.shop_name;
    if (industry_type !== undefined) shopUpdate.industry_type = industry_type;

    const { error: shopError } = await admin
      .from('shops')
      .update(shopUpdate)
      .eq('id', shopId);

    if (shopError) {
      console.error('[shop address PUT]', shopError.message);
    }
  }

  if (error) {
    console.error('[shop settings PUT]', error.message);
    return NextResponse.json({ message: 'Lưu cài đặt thất bại' }, { status: 500 });
  }

  const { data: updated } = await admin
    .from('shop_settings')
    .select('*')
    .eq('shop_id', shopId)
    .single();

  const responseData = {
    ...updated,
    share_customers: (await admin
      .from('tenants')
      .select('share_customers')
      .eq('id', ctx.tenantId)
      .maybeSingle()
    ).data?.share_customers ?? false
  };

  return NextResponse.json(responseData);
}
