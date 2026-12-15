import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { handleApiError } from '../../../_helpers'

/**
 * Cheap "anything new?" probe for open order lists (no realtime service needed).
 * GET ?since=<v from the previous answer> →
 *   { v: string | null, paid: [{ order_no, amount, source }] }
 * v is the latest order / transfer-posting time of the branch: the page refetches when it changes.
 * paid lists order transfers posted after `since` (SePay / iPhone / confirmed), for a toast.
 * Two indexed MAX() queries and one small read; nothing on shops not on Postgres.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ shopId: string }> }) {
  try {
    const { shopId } = await params
    const { connector } = await requireShopAccess(shopId, 'orders.view')
    const c = connector as any
    if (typeof c.withTransaction !== 'function') return NextResponse.json({ v: null, paid: [] })

    const since = req.nextUrl.searchParams.get('since') || ''
    const out = await c.withTransaction(async (tx: any) => {
      const tenantId = tx.tenantId ?? ''
      const [row] = await tx.query(
        // Text, not a Date: the columns have no time zone, so the value goes back to SQL exactly as stored
        `SELECT to_char(GREATEST(
            (SELECT MAX(created_at) FROM orders WHERE tenant_id = $1 AND branch_id = $2),
            (SELECT MAX(created_at) FROM payment_request_receipts WHERE tenant_id = $1 AND branch_id = $2),
            (SELECT MAX(reversed_at) FROM payment_request_receipts WHERE tenant_id = $1 AND branch_id = $2)
          ), 'YYYY-MM-DD"T"HH24:MI:SS.US') AS v`,
        [tenantId, shopId],
      )
      const v: string | null = row?.v || null
      let paid: Array<{ order_no: string; amount: number; source: string }> = []
      if (since && v && v > since && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/.test(since)) {
        const rows = await tx.query(
          `SELECT pr.order_no, r.applied, r.source FROM payment_request_receipts r
             JOIN payment_requests pr ON pr.tenant_id = r.tenant_id AND pr.id = r.request_id
            WHERE r.tenant_id = $1 AND r.branch_id = $2 AND r.created_at > $3::timestamp
              AND pr.kind = 'order' AND r.twin_of IS NULL AND r.reversed_at IS NULL AND r.applied > 0
            ORDER BY r.created_at DESC LIMIT 5`,
          [tenantId, shopId, since],
        )
        paid = rows.map((r: any) => ({ order_no: r.order_no || '', amount: Number(r.applied) || 0, source: r.source }))
      }
      return { v, paid }
    })
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return handleApiError(err, 'GET orders/changes')
  }
}
