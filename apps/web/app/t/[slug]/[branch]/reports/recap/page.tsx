import { redirect, notFound } from 'next/navigation'
import { getSupabaseServerClient } from '@/lib/server/supabaseServer'
import { getTenantAndShopBySlugs } from '@/lib/server/shops'
import { RecapClient } from './RecapClient'

interface Props {
  params: Promise<{ slug: string; branch: string }>
  searchParams: Promise<{ year?: string; from?: string }>
}

/** "Chi nhánh 1" says nothing on a shared picture: use the business name instead */
const GENERIC_NAME = /^(chi nhánh|cơ sở|trụ sở|cửa hàng chính|mặc định|main|default)/i

export default async function RecapPage({ params, searchParams }: Props) {
  const { slug, branch } = await params
  const { year, from } = await searchParams
  const supabase = await getSupabaseServerClient()
  const { data: authData } = await supabase.auth.getUser()

  if (!authData.user) {
    redirect(`/auth/signin?next=${encodeURIComponent('/')}`)
  }

  const { tenant, shop } = await getTenantAndShopBySlugs(slug, branch)
  if (!tenant || !shop) notFound()

  const shopName = GENERIC_NAME.test(String(shop.name ?? '').trim()) ? tenant.name : shop.name
  return (
    <RecapClient
      shopId={shop.id}
      shopName={shopName}
      closeHref={from === 'home' ? `/${branch}` : `/${branch}/reports/overview`}
      year={/^\d{4}$/.test(year ?? '') ? year : undefined}
    />
  )
}
