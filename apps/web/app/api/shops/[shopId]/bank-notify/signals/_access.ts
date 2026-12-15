import { requireShopAccess } from '@/lib/server/shopAccess'
import { isTenantOwner } from '@/lib/server/bankNotify/owner'
import { canCollectDebt } from '../../payment-requests/_shared'

/**
 * Inbox: owner or debt/cashbook staff. Acting on a report tied to an order QR is also open to
 * cashiers (pos.use), like the POS "Xác nhận thủ công" button; a debt QR still needs debt rights.
 */
export async function signalAccess(shopId: string) {
  const access = await requireShopAccess(shopId)
  const owner = await isTenantOwner(access.userId, access.shop.tenant_id)
  const debt = owner || canCollectDebt(access.permissions)
  return {
    ...access,
    canViewInbox: debt,
    canCollectDebt: debt,
    canAct: debt || access.permissions.includes('pos.use'),
  }
}
