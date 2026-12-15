import { redirect, notFound } from 'next/navigation'
import { getSupabaseServerClient } from '@/lib/server/supabaseServer'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getUserPermissions } from '@/lib/server/permissions'
import { isTenantOwner } from '@/lib/server/bankNotify/owner'
import { BankNotifyClient } from './BankNotifyClient'

interface Props {
  params: Promise<{ slug: string; branch: string }>
}

// iPhone Shortcut bank notifications (docs/IPHONE-SHORTCUT-PAYMENT-PLAN.md P2).
// Owner: pair/revoke devices. Debt/cashbook staff: read the inbox.
export default async function BankNotifySettingsPage({ params }: Props) {
  const { slug, branch } = await params
  const supabase = await getSupabaseServerClient()
  const { data: authData } = await supabase.auth.getUser()
  if (!authData.user) redirect(`/auth/signin?next=${encodeURIComponent('/')}`)

  const admin = getSupabaseAdminClient()
  const { data: tenant } = await admin.from('tenants').select('id').eq('slug', slug).maybeSingle()
  if (!tenant) notFound()
  const { data: shop } = await admin
    .from('shops_view')
    .select('id, name, tenant_id')
    .eq('slug', branch)
    .eq('tenant_id', tenant.id)
    .maybeSingle()
  if (!shop) notFound()

  const [owner, permissions] = await Promise.all([
    isTenantOwner(authData.user.id, shop.tenant_id),
    getUserPermissions(authData.user.id, shop.tenant_id, shop.id).catch(() => [] as string[]),
  ])
  const canViewInbox = owner || permissions.includes('debt.view') || permissions.includes('cashbook.manage')
  if (!canViewInbox) notFound()

  return (
    <BankNotifyClient
      shopId={shop.id}
      shopName={shop.name}
      isOwner={owner}
      templatePairUrl={process.env.NEXT_PUBLIC_ONI_SHORTCUT_PAIR_URL || ''}
      templateNotifyUrl={process.env.NEXT_PUBLIC_ONI_SHORTCUT_NOTIFY_URL || ''}
    />
  )
}
