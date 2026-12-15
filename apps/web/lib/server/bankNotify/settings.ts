import { getSupabaseAdminClient } from '../supabaseAdmin'
import { DEFAULT_SETTINGS, type BankNotifySettings } from './service'

/**
 * Per-branch settings in shop_settings (migrations 20261215000000 and 20261215010000):
 * - bank_notify_enabled: the branch confirms transfers with paired iPhones instead of SePay (one or the other);
 * - bank_notify_auto_post / bank_notify_auto_max_amount: post matched notices at once, up to a limit.
 * Columns not there yet → defaults (iPhone off).
 */
export async function getBankNotifySettings(shopId: string): Promise<BankNotifySettings> {
  const { data } = await getSupabaseAdminClient().from('shop_settings').select('*').eq('shop_id', shopId).maybeSingle()
  const row = (data ?? {}) as Record<string, unknown>
  const max = Number(row.bank_notify_auto_max_amount)
  return {
    enabled: row.bank_notify_enabled === true,
    auto_post: typeof row.bank_notify_auto_post === 'boolean' ? row.bank_notify_auto_post : DEFAULT_SETTINGS.auto_post,
    auto_max_amount: Number.isFinite(max) && max > 0 ? max : DEFAULT_SETTINGS.auto_max_amount,
  }
}

/** SePay webhook settings, cleared when the branch switches to iPhone (only one source confirms money). */
const SEPAY_OFF = {
  sepay_webhook_token: null,
  sepay_auth_method: 'token_query',
  sepay_hmac_key: null,
  sepay_api_key: null,
  sepay_bank_filter: null,
  sepay_transaction_type: 'all',
}

export async function saveBankNotifySettings(shopId: string, value: Partial<BankNotifySettings>): Promise<BankNotifySettings> {
  const patch: Record<string, unknown> = { shop_id: shopId, updated_at: new Date().toISOString() }
  if (value.auto_post !== undefined) patch.bank_notify_auto_post = value.auto_post
  if (value.auto_max_amount !== undefined) patch.bank_notify_auto_max_amount = Math.round(value.auto_max_amount)
  if (value.enabled !== undefined) {
    patch.bank_notify_enabled = value.enabled
    if (value.enabled) Object.assign(patch, SEPAY_OFF)
  }
  const { error } = await getSupabaseAdminClient().from('shop_settings').upsert(patch, { onConflict: 'shop_id' })
  if (error) throw new Error(error.message)
  return getBankNotifySettings(shopId)
}
