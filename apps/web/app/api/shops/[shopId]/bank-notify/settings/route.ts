export const dynamic = 'force-dynamic'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getBankNotifySettings, saveBankNotifySettings } from '@/lib/server/bankNotify/settings'
import { handleApiError } from '../../../_helpers'
import { requireOwner } from '../_shared'
import { signalAccess } from '../signals/_access'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const a = await signalAccess(shopId)
    if (!a.canViewInbox) return NextResponse.json({ error: 'Không có quyền' }, { status: 403 })
    return NextResponse.json({ data: await getBankNotifySettings(shopId) })
  } catch (e) {
    return handleApiError(e, 'GET bank-notify settings')
  }
}

const schema = z.object({
  auto_post: z.boolean(),
  auto_max_amount: z.number().min(10_000).max(1_000_000_000),
})

/** Owner only: whether matched notices are posted at once, and up to which amount. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { denied } = await requireOwner(shopId)
    if (denied) return denied
    const body = schema.parse(await req.json())
    return NextResponse.json({ data: await saveBankNotifySettings(shopId, body) })
  } catch (e) {
    return handleApiError(e, 'PUT bank-notify settings')
  }
}
