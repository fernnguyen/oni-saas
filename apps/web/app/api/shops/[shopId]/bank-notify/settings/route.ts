export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getBankNotifySettings, saveBankNotifySettings } from '@/lib/server/bankNotify/settings'
import { isTenantOwner } from '@/lib/server/bankNotify/owner'
import { handleApiError } from '../../../_helpers'
import { requireOwner } from '../_shared'
import { signalAccess } from '../signals/_access'

/** Settings › Đối soát tự động: which source confirms transfers, and the auto-post policy. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const a = await signalAccess(shopId)
    const owner = await isTenantOwner(a.userId, a.shop.tenant_id)
    const canSee = a.canViewInbox || a.permissions.includes('settings.view') || a.permissions.includes('settings.manage')
    if (!canSee) return NextResponse.json({ error: 'Không có quyền' }, { status: 403 })
    return NextResponse.json({ data: { ...(await getBankNotifySettings(shopId)), is_owner: owner } })
  } catch (e) {
    return handleApiError(e, 'GET bank-notify settings')
  }
}

const schema = z.object({
  enabled: z.boolean().optional(),
  auto_post: z.boolean().optional(),
  auto_max_amount: z.number().min(10_000).max(1_000_000_000).optional(),
})

/**
 * Owner only. enabled=true switches the branch to iPhone confirmation and turns SePay off (its webhook token
 * is cleared); enabled=false stops accepting iPhone notices (paired devices are kept, to switch back later).
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { denied } = await requireOwner(shopId)
    if (denied) return denied
    const body = schema.parse(await req.json())
    return NextResponse.json({ data: { ...(await saveBankNotifySettings(shopId, body)), is_owner: true } })
  } catch (e) {
    return handleApiError(e, 'PUT bank-notify settings')
  }
}
