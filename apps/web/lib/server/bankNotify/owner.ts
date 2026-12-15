import { getSupabaseAdminClient } from '../supabaseAdmin'

/**
 * Pairing/revoking bank-notify devices is reserved to the tenant owner (decision 2026-12-15).
 * Owners get every permission code, so a permission check cannot tell them apart from a role
 * with all permissions: look at the tenant-level role itself.
 */
export async function isTenantOwner(userId: string, tenantId: string): Promise<boolean> {
  const admin = getSupabaseAdminClient()
  const { data: role } = await admin.from('roles').select('id').eq('code', 'owner').maybeSingle()
  if (!role) return false
  const { count } = await admin
    .from('user_tenants')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('tenant_id', tenantId)
    .eq('role_id', role.id)
  return (count ?? 0) > 0
}

/** Public origin of this request (behind the reverse proxy) for links handed to devices */
export function requestOrigin(headers: Headers, fallbackUrl: string): string {
  const url = new URL(fallbackUrl)
  const host = headers.get('x-forwarded-host') || headers.get('host') || url.host
  const proto = headers.get('x-forwarded-proto') || url.protocol.replace(':', '')
  return `${proto}://${host}`
}
