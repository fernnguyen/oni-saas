import { redirect, notFound } from 'next/navigation'
import { ClipboardCheck } from 'lucide-react'
import { getSupabaseServerClient } from '@/lib/server/supabaseServer'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { getUserPermissions } from '@/lib/server/permissions'
import { isTenantOwner } from '@/lib/server/bankNotify/owner'
import { ReconcileInbox } from '@/app/components/bankNotify/ReconcileInbox'

interface Props {
  params: Promise<{ slug: string; branch: string }>
}

// Tài chính › Đối soát chuyển khoản: transfer notices from the owner's iPhones and the day reconciliation.
// Owner and debt / cashbook staff. Setup (connect iPhones, auto-post) lives in Settings › Đối soát tự động.
export default async function ReconcilePage({ params }: Props) {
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
  if (!(owner || permissions.includes('debt.view') || permissions.includes('cashbook.manage'))) notFound()

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900">
          <ClipboardCheck className="h-5 w-5 text-orange-500" /> Đối soát chuyển khoản
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Thông báo chuyển khoản iPhone của chủ shop gửi về {shop.name}: xác nhận, gán QR, hoàn tác và đối soát theo ngày.
        </p>
      </div>
      <ReconcileInbox shopId={shop.id} />
    </div>
  )
}
