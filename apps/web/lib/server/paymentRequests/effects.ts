import type { IDataConnector } from '@oni/adapters'
import { invalidate } from '../cache'
import type { SettleResult } from './service'

type Posted = Extract<SettleResult, { kind: 'posted' }>

/**
 * What has to happen outside the ledger transaction once a payment request was settled:
 * free the table/room of a fully paid order and drop the cached lists the posting changed.
 * (The SePay webhook does the same inline.)
 */
export async function applySettlementEffects(connector: IDataConnector, shopId: string, r: Posted) {
  const order = r.order
  if (r.request.kind === 'order' && r.orderFullyPaid && order?.metadata) {
    try {
      const meta = typeof order.metadata === 'string' ? JSON.parse(order.metadata) : order.metadata
      const resourceId = meta?.resource_id || meta?.table_id
      if (resourceId) {
        await connector.update('location-resources', resourceId, { status: 'available', current_order_id: undefined, session_start: undefined })
        invalidate(shopId, 'location-resources')
      }
    } catch (e) {
      console.error('[payment-request effects] failed to free linked resource:', (e as Error)?.message)
    }
  }
  for (const key of ['orders', 'payments', 'cashbook', 'payment-funds', 'customers', 'customer-branch-stats']) invalidate(shopId, key)
}
