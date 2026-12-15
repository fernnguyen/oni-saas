import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { handleApiError } from '../../_helpers'
import { BANKS } from '@/lib/constants/banks'

/** "VCB", "VCB · iPhone", "Vietcombank" → "Vietcombank"; unknown names pass through */
function bankName(gateway: string | null): string {
  const token = String(gateway || '').split('·')[0].trim()
  if (!token || /^iphone$/i.test(token)) return ''
  const t = token.toUpperCase()
  const b = (BANKS as any[]).find((x) => [x.code, x.shortName, x.short_name].some((v) => String(v || '').toUpperCase() === t))
  return b?.shortName || token
}

/**
 * Cheap "anything new in this branch?" probe for open ONI tabs (no realtime service needed).
 * GET ?since=<v from the previous answer> →
 *   { v: string | null, events: [{ kind: 'order' | 'debt', label, amount, source }] }
 * v: latest order / transfer posting / undo time of the branch. Tabs refresh their data when it moves.
 * events: transfers posted after `since` by SePay / the iPhone / a confirmation, for a toast, only of
 * the kinds this user may see (orders → orders.view or pos.use, debt → debt.view).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { connector, permissions } = await requireShopAccess(shopId)
    const seeOrders = permissions.includes('orders.view') || permissions.includes('pos.use')
    const seeDebt = permissions.includes('debt.view')
    const c = connector as any
    if ((!seeOrders && !seeDebt) || typeof c.withTransaction !== 'function') {
      return NextResponse.json({ v: null, events: [] }, { headers: { 'Cache-Control': 'no-store' } })
    }

    const since = req.nextUrl.searchParams.get('since') || ''
    const out = await c.withTransaction(async (tx: any) => {
      const tenantId = tx.tenantId ?? ''
      // Text, not a Date: the columns have no time zone, so the value goes back to SQL exactly as stored
      const [row] = await tx.query(
        `SELECT to_char(GREATEST(
            (SELECT MAX(created_at) FROM orders WHERE tenant_id = $1 AND branch_id = $2),
            (SELECT MAX(created_at) FROM payment_request_receipts WHERE tenant_id = $1 AND branch_id = $2),
            (SELECT MAX(reversed_at) FROM payment_request_receipts WHERE tenant_id = $1 AND branch_id = $2)
          ), 'YYYY-MM-DD"T"HH24:MI:SS.US') AS v`,
        [tenantId, shopId],
      )
      const v: string | null = row?.v || null
      let events: Array<{ kind: 'order' | 'debt'; label: string; amount: number; source: string; bank: string }> = []
      if (since && v && v > since && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/.test(since)) {
        const kinds = [seeOrders ? 'order' : '', seeDebt ? 'debt' : ''].filter(Boolean)
        const rows = await tx.query(
          `SELECT pr.kind, pr.order_no, pr.customer_name, r.applied, r.source, r.gateway FROM payment_request_receipts r
             JOIN payment_requests pr ON pr.tenant_id = r.tenant_id AND pr.id = r.request_id
            WHERE r.tenant_id = $1 AND r.branch_id = $2 AND r.created_at > $3::timestamp
              AND pr.kind = ANY($4::varchar[]) AND r.twin_of IS NULL AND r.reversed_at IS NULL AND r.applied > 0
            ORDER BY r.created_at DESC LIMIT 5`,
          [tenantId, shopId, since, kinds],
        )
        events = rows.map((r: any) => ({
          kind: r.kind === 'debt' ? 'debt' : 'order',
          label: r.kind === 'debt' ? (r.customer_name || 'Khách hàng') : (r.order_no || ''),
          amount: Number(r.applied) || 0,
          source: r.source,
          bank: bankName(r.gateway),
        }))
      }
      return { v, events }
    })
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return handleApiError(err, 'GET changes')
  }
}
