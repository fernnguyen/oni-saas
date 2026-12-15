import { NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { isTenantOwner } from '@/lib/server/bankNotify/owner'

/** Shop access + tenant owner. Returns a response to send back when the caller is not the owner. */
export async function requireOwner(shopId: string) {
  const access = await requireShopAccess(shopId)
  const owner = await isTenantOwner(access.userId, access.shop.tenant_id)
  if (!owner) {
    return { access, denied: NextResponse.json({ error: 'Chỉ chủ shop được quản lý iPhone nhận thông báo chuyển khoản' }, { status: 403 }) }
  }
  return { access, denied: null }
}
