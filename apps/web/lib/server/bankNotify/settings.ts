import { getSupabaseAdminClient } from '../supabaseAdmin'
import { DEFAULT_SETTINGS, type BankNotifySettings } from './service'

/**
 * Auto-post switch and per-transfer limit, kept with the other per-branch settings in shop_settings
 * (migration 20261215000000_shop_settings_bank_notify). Until that migration runs the defaults apply.
 */
export async function getBankNotifySettings(shopId: string): Promise<BankNotifySettings> {
  const { data } = await getSupabaseAdminClient().from('shop_settings').select('*').eq('shop_id', shopId).maybeSingle()
  const row = (data ?? {}) as Record<string, unknown>
  const max = Number(row.bank_notify_auto_max_amount)
  return {
    auto_post: typeof row.bank_notify_auto_post === 'boolean' ? row.bank_notify_auto_post : DEFAULT_SETTINGS.auto_post,
    auto_max_amount: Number.isFinite(max) && max > 0 ? max : DEFAULT_SETTINGS.auto_max_amount,
  }
}

export async function saveBankNotifySettings(shopId: string, value: BankNotifySettings): Promise<BankNotifySettings> {
  const { error } = await getSupabaseAdminClient()
    .from('shop_settings')
    .update({ bank_notify_auto_post: value.auto_post, bank_notify_auto_max_amount: Math.round(value.auto_max_amount) })
    .eq('shop_id', shopId)
  if (error) throw new Error(error.message)
  return getBankNotifySettings(shopId)
}
