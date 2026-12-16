import { NextRequest, NextResponse } from 'next/server'
import { requireShopAccess } from '@/lib/server/shopAccess'
import { invalidate } from '@/lib/server/cache'
import { handleApiError } from '../../../_helpers'
import { dispatchNotification } from '@/lib/server/notifications'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { RollbackContext } from '@oni/adapters'
import { relinkLocalOrderSignals } from '@/lib/server/bankNotify/service'
import crypto from 'crypto'
import { updateCustomerStats } from '@/lib/server/customerStats'
import { getSystemTaxGroupsCached } from '@/app/api/tax-groups/route'
import { SYSTEM_TAX_GROUP_FALLBACK } from '@/lib/taxReporting'

const INBOUND_TYPES = ['purchase_in', 'p2p_purchase_in', 'return_in', 'transfer_in']
const OUTBOUND_TYPES = ['sale_out', 'transfer_out']

import { getGMT7Time, isTimeChargeProduct } from '@oni/core'
import {
  cleanResourceSessionMetadata,
  cancelOrphanedInProgressOrdersForResource,
  parseMetadataSafe,
  preserveStaleTableSession,
  resolveOrderResourceId,
  syncExistingTableOrderLine,
} from '@/lib/server/tableSessionReconciler'

function calcDelta(type: string, qty: number): number {
  if (INBOUND_TYPES.includes(type)) return Math.abs(qty)
  if (OUTBOUND_TYPES.includes(type)) return -Math.abs(qty)
  return qty
}

interface SyncItem {
  product_id: string
  sku?: string
  product_name: string
  qty: number
  unit_price: number
  unit_cost?: number
  original_price?: number
  discount_amount: number
  discount_pct?: number
  line_total: number
  // ── Variant / Modifier context (Sprint 1) ────────────────────────────────
  variant_label?: string    // "Size L" — denormalized, for bill display
  modifiers?: string        // JSON string: [{group, option, price_adj}]
  modifier_total?: number   // Sum of price_adj (default 0)
  // ── Unit Conversion ──────────────────────────────────────────────
  unit_id?: string
  unit_name?: string
  conversion_rate?: number
  tax_rate?: string
  tax_amount?: number
  tax_group?: string
  tax_vat_rate?: string
  tax_pit_rate?: string
}

interface SyncPayment {
  id?: string
  method: string
  amount: number
  reference_no?: string
  note?: string
  fund_id?: string
}

interface SyncMovement {
  type: string
  product_id: string
  qty: number
  branch_id?: string
  reference_no?: string
}

interface SyncOrder {
  status: string
  channel?: string
  customer_id?: string
  customer_name?: string
  branch_id?: string
  employee_id?: string
  subtotal: number
  discount_amount: number
  tax_amount: number
  total_amount: number
  paid_amount: number
  debt_amount?: number
  points_earned?: number
  points_redeemed?: number
  note?: string
  resource_id?: string
  metadata?: string
  payment_method?: string
  shift_id?: string
  created_at?: string
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ shopId: string }> }
) {
  let tx: RollbackContext | undefined;
  try {
    const { shopId } = await params
    const { connector, shop, user } = await requireShopAccess(shopId, 'orders.create')
    tx = new RollbackContext()

    const { checkFeatureAccess } = await import('@/lib/server/features')
    const hasCrmAccess = await checkFeatureAccess(shop.tenant_id, 'crm')

    const admin = getSupabaseAdminClient()
    const { data: settingsData } = await admin
      .from('shop_settings')
      .select('*')
      .eq('shop_id', shopId)
      .maybeSingle()
    const settings = settingsData || {}

    const body = await req.json() as {
      local_order_id: string
      server_order_id?: string
      order: SyncOrder
      items: SyncItem[]
      payments: SyncPayment[]
      stock_movements: SyncMovement[]
      customer?: { name: string }
    }

    // A malformed payload is the client's mistake: answer 400 instead of crashing into a 500.
    if (!body || typeof body !== 'object' || !body.order || typeof body.order !== 'object' || !Array.isArray(body.items)) {
      return NextResponse.json(
        { error: 'Dữ liệu đồng bộ đơn hàng không hợp lệ (thiếu order hoặc items).' },
        { status: 400 }
      )
    }

    const { local_order_id, server_order_id, order, items, payments, stock_movements: rawStockMovements, customer } = body

    if (!order.customer_name && customer?.name) {
      order.customer_name = customer.name;
    }

    let systemTaxGroups = await getSystemTaxGroupsCached().catch(() => [])
    if (!systemTaxGroups || systemTaxGroups.length === 0) {
      systemTaxGroups = SYSTEM_TAX_GROUP_FALLBACK
    }

    // --- KIỂM TRA KHÓA SỔ THUẾ (TAX LOCKDOWN) ---
    const { isDateLocked } = await import('@/lib/server/taxLock')
    const orderDate = order.created_at || getGMT7Time()
    if (await isDateLocked(connector, shopId, orderDate)) {
      return NextResponse.json(
        { error: 'Kỳ thuế của ngày này đã bị khóa sổ. Không thể tạo hoặc đồng bộ đơn hàng!' },
        { status: 400 }
      )
    }

    // Filter out time charge products / non-inventory items from stock movements
    const stock_movements = (rawStockMovements || []).filter((mv: any) => {
      const matchingItem = items.find(it => it.product_id === mv.product_id)
      return !isTimeChargeProduct(mv.product_id, matchingItem?.product_name)
    })

    // ── Step 1: Find or create order ──
    let serverId = server_order_id ?? ''
    let orderNo = ''
    let existingServerOrder: Record<string, any> | null = null

    if (serverId) {
      let actualOrder = null
      try {
        actualOrder = await connector.findById('orders', serverId)
      } catch (e) {
        // Ignore syntax errors for ID format if serverId is actually a local ID
      }

      if (actualOrder) {
        // It's a valid order_id!
        existingServerOrder = actualOrder as Record<string, any>
        orderNo = existingServerOrder.order_no || ''
      } else {
        // It might be a local ID sent as server_order_id. Let's try to find it by reference_no.
        const matched = await connector.list('orders', {
          page: 1, limit: 1,
          filters: { reference_no: serverId },
        })
        if (matched.data.length > 0) {
          existingServerOrder = matched.data[0] as Record<string, any>
          serverId = existingServerOrder.order_id
          orderNo = existingServerOrder.order_no || ''
        } else {
          // If neither order_id nor reference_no matched, it doesn't exist on server.
          serverId = ''
        }
      }
    }

    if (!serverId && local_order_id) {
      // Idempotency check: if a previous call created the order but the client
      // never received the response (e.g. F5 mid-request), find it by reference_no.
      // Requires an Orders tab with a "reference_no" column; silently falls back
      // to creating a new order if the column is absent.
      const existing = await connector.list('orders', {
        page: 1, limit: 1,
        filters: { reference_no: local_order_id },
      })
      if (existing.data.length > 0) {
        const row = existing.data[0] as Record<string, any>
        existingServerOrder = row
        serverId = row.order_id
        orderNo = row.order_no ?? ''
      }
    }

    // GUARD 1: Never allow a delayed/offline `in_progress` sync from another device
    // to downgrade an order that was already `completed` or `cancelled` on the server!
    if (
      existingServerOrder &&
      (existingServerOrder.status === 'completed' || existingServerOrder.status === 'cancelled') &&
      order.status === 'in_progress'
    ) {
      return NextResponse.json({
        ok: true,
        order_id: serverId,
        order_no: orderNo,
        status: existingServerOrder.status,
        skipped_stale_in_progress: true,
      })
    }

    let isNewOrder = false
    let finalCustomerId = order.customer_id ?? ''

    // Auto-create customer if name is provided but no ID
    const isRetailGuest = !order.customer_name || ['khách lẻ', 'khach le', 'khách mua lẻ', 'khach mua le'].includes(order.customer_name.trim().toLowerCase());
    const resolvedDebtAmount = payments && payments.length > 0
      ? Math.max(
          0,
          (Number(order.total_amount) || 0) -
            payments.reduce((sum, payment) => {
              const method = payment.method?.toLowerCase() || ''
              return method !== 'debt' && !method.startsWith('debt-')
                ? sum + (Number(payment.amount) || 0)
                : sum
            }, 0)
        )
      : (Number(order.debt_amount) || 0)
    
    if (isRetailGuest) {
      // SECURITY & DATA INTEGRITY CHECK: 
      // Never allow a Retail Guest to have debt.
      const hasDebtPayment = payments?.some(p => {
        const method = p.method?.toLowerCase() || ''
        return (method === 'debt' || method.startsWith('debt-')) && Number(p.amount) > 0
      })
      if (resolvedDebtAmount > 0 || hasDebtPayment) {
        return NextResponse.json({ 
          error: 'DATA_INTEGRITY_ERROR', 
          message: 'Khách lẻ không được phép ghi nợ. Thiếu thông tin định danh khách hàng.' 
        }, { status: 400 })
      }
      finalCustomerId = 'C-DEFAULT-RETAIL'
      order.customer_name = 'Khách lẻ'
    } else if (finalCustomerId) {
      try {
        const checkCust = await connector.findById('customers', finalCustomerId)
        if (!checkCust) finalCustomerId = '' // Force auto-create if local UUID or missing
      } catch (e) {
        finalCustomerId = '' // Invalid ID format
      }
    }

    if (!isRetailGuest && !finalCustomerId) {
      const meta = typeof order.metadata === 'string' ? JSON.parse(order.metadata || '{}') : (order.metadata || {})
      const newCustomer = await connector.create('customers', {
        name: order.customer_name ?? '',
        phone: meta.customer_phone || ''
      })
      finalCustomerId = (newCustomer as Record<string, string>).customer_id || ''
    }

    // Determine the consolidated payment method
    let paymentMethod = order.payment_method
    if (!paymentMethod) {
      if (payments && payments.length > 0) {
        if (payments.length === 1) {
          paymentMethod = payments[0].method
        } else {
          const uniqueMethods = Array.from(new Set(payments.map(p => p.method).filter(Boolean)))
          paymentMethod = uniqueMethods.join(', ').substring(0, 50)
        }
      } else {
        paymentMethod = 'cash'
      }
    }

    // Tra cứu ca đang mở của nhân viên nếu shift_id không được truyền lên (ví dụ Checkout từ Web POS)
    let resolvedShiftId = order.shift_id || ''
    if (!resolvedShiftId && order.branch_id && order.employee_id) {
      try {
        const shiftsRes = await connector.list('shop-shifts', {
          filters: { branch_id: order.branch_id, user_id: order.employee_id, status: 'open' },
          limit: 1
        })
        if (shiftsRes.total > 0) {
          resolvedShiftId = (shiftsRes.data[0] as Record<string, string>).id || ''
        }
      } catch (err) {
        console.warn('Lỗi tự động tra cứu ca làm việc trong sync-batch:', err)
      }
    }

    const actualDebtAmount = resolvedDebtAmount

    const resolvedResourceId = (() => {
      const directResourceId = order.resource_id?.trim()
      if (directResourceId) return directResourceId
      if (!order.metadata) return ''

      try {
        const metadata = JSON.parse(order.metadata)
        return typeof metadata?.resource_id === 'string' ? metadata.resource_id.trim() : ''
      } catch {
        return ''
      }
    })()

    // Self-healing table order resolution & stale `in_progress` resurrection guard:
    if (resolvedResourceId && !resolvedResourceId.startsWith('takeaway')) {
      try {
        const resourceRow = await connector.findById('location-resources', resolvedResourceId)

        // GUARD 2: Never allow a stale offline `in_progress` order (whose check_in time is BEFORE
        // the table's last checkout/release time) to resurrect a closed table!
        if (order.status === 'in_progress' && resourceRow) {
          const resourceMeta = parseMetadataSafe(resourceRow.metadata)
          const incomingMeta = parseMetadataSafe(order.metadata)
          const lastCheckoutIso = resourceMeta.last_checkout_time || ''
          const incomingCheckInIso = incomingMeta.check_in || order.created_at || ''
          const lastCheckoutMs = lastCheckoutIso ? new Date(lastCheckoutIso).getTime() : 0
          const incomingCheckInMs = incomingCheckInIso ? new Date(incomingCheckInIso).getTime() : 0

          if (lastCheckoutMs > 0 && incomingCheckInMs > 0 && incomingCheckInMs < lastCheckoutMs - 5000) {
            // Never cancel blindly: keep the stale session's items server-side, flagged for review,
            // because the client drops its local copy once it sees `skipped_stale_in_progress`.
            const preservedOrderId = await preserveStaleTableSession(connector, {
              serverOrderId: serverId,
              order,
              items,
              localOrderId: local_order_id || '',
              resourceId: resolvedResourceId,
              isTimeCharge: isTimeChargeProduct,
            }).catch((err) => {
              console.error('[sync-batch] Failed to preserve stale table session:', err)
              return ''
            })
            invalidate(shopId, 'orders')
            invalidate(shopId, 'order-items')
            return NextResponse.json({
              ok: true,
              order_id: serverId || local_order_id || '',
              order_no: orderNo,
              status: 'cancelled',
              skipped_stale_in_progress: true,
              needs_review_order_id: preservedOrderId || undefined,
            })
          }
        }

        // CONFLICT DETECTION: When an offline device tries to create a new in_progress order
        // for a table that already has an active in_progress order from a different session
        if (!serverId && order.status === 'in_progress') {
          const incomingMeta = parseMetadataSafe(order.metadata)
          const incomingCheckInIso = incomingMeta.check_in || ''
          const incomingCheckInMs = incomingCheckInIso ? new Date(incomingCheckInIso).getTime() : 0

          // Find existing in_progress order on this resource
          let existingOrder: Record<string, any> | null = null

          if (resourceRow?.current_order_id) {
            const currentOrd = await connector.findById('orders', String(resourceRow.current_order_id)).catch(() => null)
            if (currentOrd && currentOrd.status === 'in_progress') {
              existingOrder = currentOrd as Record<string, any>
            }
          }
          if (!existingOrder) {
            const inProgList = await connector.list('orders', {
              page: 1,
              limit: 50,
              filters: { status: 'in_progress' },
            })
            existingOrder = ((inProgList.data || []) as Record<string, any>[]).find(
              (o) => resolveOrderResourceId(o) === resolvedResourceId
            ) || null
          }

          if (existingOrder) {
            const existingOrdId = String(existingOrder.order_id || existingOrder.id || '')
            const existingMeta = parseMetadataSafe(existingOrder.metadata)
            const existingCheckInMs = existingMeta.check_in ? new Date(existingMeta.check_in).getTime() : 0

            // Check if this is the SAME table session (check_in within 60s)
            const isSameSession =
              incomingCheckInMs > 0 && existingCheckInMs > 0
                ? Math.abs(incomingCheckInMs - existingCheckInMs) < 60_000
                : true

            if (isSameSession) {
              // Same session — reuse existing order (normal self-healing)
              serverId = existingOrdId
              orderNo = String(existingOrder.order_no || '')
            } else {
              // DIFFERENT session — CONFLICT! Don't auto-cancel, don't auto-create.
              // Fetch existing order items for the conflict response
              let existingItemsSummary: { name: string; qty: number }[] = []
              try {
                const itemsRes = await connector.list('order-items', {
                  page: 1,
                  limit: 20,
                  filters: { order_id: existingOrdId },
                })
                existingItemsSummary = ((itemsRes.data || []) as Record<string, any>[])
                  .filter(it => it.product_name && it.product_id !== 'TIME_CHARGE')
                  .slice(0, 8)
                  .map(it => ({ name: it.product_name, qty: Number(it.qty || 1) }))
              } catch {}

              return NextResponse.json({
                ok: false,
                conflict: true,
                conflict_type: 'table_already_occupied',
                existing_order: {
                  order_id: existingOrdId,
                  order_no: String(existingOrder.order_no || ''),
                  check_in: existingMeta.check_in || existingOrder.created_at || '',
                  customer_name: existingOrder.customer_name || 'Khách lẻ',
                  employee_id: existingOrder.employee_id || '',
                  items_count: existingItemsSummary.length,
                  items_summary: existingItemsSummary,
                  total_amount: Number(existingOrder.total_amount || 0),
                  created_at: existingOrder.created_at || '',
                },
                incoming_order: {
                  local_order_id: local_order_id || '',
                  check_in: incomingCheckInIso || order.created_at || '',
                  resource_id: resolvedResourceId,
                },
              }, { status: 409 })
            }
          }
        }

        // Self-healing for non-conflict cases (completed orders syncing)
        if (!serverId && order.status !== 'in_progress') {
          const incomingMeta = parseMetadataSafe(order.metadata)
          const incomingCheckInIso = incomingMeta.check_in || ''
          const incomingCheckInMs = incomingCheckInIso ? new Date(incomingCheckInIso).getTime() : 0

          const isSameTableSession = (candidateOrd: Record<string, any>) => {
            const candidateMeta = parseMetadataSafe(candidateOrd.metadata)
            const candidateCheckInMs = candidateMeta.check_in ? new Date(candidateMeta.check_in).getTime() : 0
            if (incomingCheckInMs > 0 && candidateCheckInMs > 0) {
              return Math.abs(incomingCheckInMs - candidateCheckInMs) < 60_000
            }
            return true
          }

          if (resourceRow?.current_order_id) {
            const currentOrd = await connector.findById('orders', String(resourceRow.current_order_id)).catch(() => null)
            if (currentOrd && currentOrd.status === 'in_progress' && isSameTableSession(currentOrd as Record<string, any>)) {
              serverId = String((currentOrd as Record<string, string>).order_id || (currentOrd as Record<string, string>).id || resourceRow.current_order_id)
              orderNo = String((currentOrd as Record<string, string>).order_no || '')
            }
          }
          if (!serverId) {
            const inProgList = await connector.list('orders', {
              page: 1,
              limit: 50,
              filters: { status: 'in_progress' },
            })
            const matchedInProg = ((inProgList.data || []) as Record<string, any>[]).find(
              (o) => resolveOrderResourceId(o) === resolvedResourceId && isSameTableSession(o)
            )
            if (matchedInProg) {
              serverId = String(matchedInProg.order_id || matchedInProg.id || '')
              orderNo = String(matchedInProg.order_no || '')
            }
          }
        }
      } catch (err) {
        console.warn('[sync-batch] Table in_progress order lookup warning:', err)
      }
    }

    if (!serverId) {
      isNewOrder = true
      
      const { enforceLimit } = await import('@/lib/server/planLimits')
      await enforceLimit('max_orders_per_month', { tenantId: shop.tenant_id }, shop.tenant_id)
      
      const createData: Record<string, string> = {
        status:          order.status,
        channel:         order.channel ?? 'pos',
        customer_id:     finalCustomerId,
        customer_name:   order.customer_name ?? '',
        branch_id:       order.branch_id     ?? '',
        employee_id:     order.employee_id   ?? '',
        subtotal:        String(order.subtotal),
        discount_amount: String(order.discount_amount),
        tax_amount:      String(order.tax_amount),
        total_amount:    String(order.total_amount),
        paid_amount:     String(
          payments && payments.length > 0
            ? payments.reduce((sum, p) => p.method !== 'debt' && !p.method?.startsWith('debt-') ? sum + Number(p.amount) : sum, 0)
            : order.paid_amount
        ),
        debt_amount:     String(actualDebtAmount),
        points_earned:   String(order.points_earned ?? 0),
        points_redeemed: String(order.points_redeemed ?? 0),
        note:            order.note ?? '',
        payment_method:  paymentMethod ?? 'cash',
        reference_no:    local_order_id ?? '',
        shift_id:        resolvedShiftId,
        created_at:      getGMT7Time(),
      }
      if (resolvedResourceId) {
        createData.resource_id = resolvedResourceId
      }
      if (order.metadata !== undefined) {
        createData.metadata = order.metadata
      }
      const created = await connector.create('orders', createData)
      serverId = (created as Record<string, string>).order_id
      orderNo = (created as Record<string, string>).order_no ?? ''
      
      tx.add(async () => { await connector.delete('orders', serverId) })
    } else {
      // Update existing order totals when checking out from a session (TableMapPOS)
      const updateData: Record<string, string> = {
        status:          order.status,
        customer_id:     finalCustomerId,
        customer_name:   order.customer_name ?? '',
        subtotal:        String(order.subtotal),
        discount_amount: String(order.discount_amount),
        tax_amount:      String(order.tax_amount),
        total_amount:    String(order.total_amount),
        paid_amount:     String(
          payments && payments.length > 0
            ? payments.reduce((sum, p) => p.method !== 'debt' && !p.method?.startsWith('debt-') ? sum + Number(p.amount) : sum, 0)
            : order.paid_amount
        ),
        debt_amount:     String(actualDebtAmount),
        points_earned:   String(order.points_earned ?? 0),
        points_redeemed: String(order.points_redeemed ?? 0),
        note:            order.note ?? '',
        payment_method:  paymentMethod ?? 'cash',
      }
      if (local_order_id) {
        updateData.reference_no = local_order_id
      }
      if (resolvedShiftId) {
        updateData.shift_id = resolvedShiftId
      }
      if (resolvedResourceId) {
        updateData.resource_id = resolvedResourceId
      }
      if (order.metadata !== undefined) {
        updateData.metadata = order.metadata
      }
      await connector.update('orders', serverId, updateData)
    }

    // If we reused an existing order and don't have order_no yet, fetch it
    if (!orderNo && serverId) {
      const row = await connector.list('orders', {
        page: 1, limit: 1,
        filters: { order_id: serverId },
      })
      if (row.data.length > 0) {
        orderNo = (row.data[0] as Record<string, string>).order_no ?? ''
      }
    }

    // ── Step 2: Order items — dedup by product_id ──
    const existingItems = await connector.list('order-items', {
      page: 1, limit: 200,
      filters: { order_id: serverId },
    })
    const existingItemRows = existingItems.data as Record<string, string>[]
    const existingProductIds = new Set(existingItemRows.map((r) => r.product_id))
    const canonicalTimeCharge = items.find(
      (item) =>
        item.product_id !== 'TIME_CHARGE' &&
        !item.product_id.startsWith('TIME_CHARGE_MERGED_') &&
        isTimeChargeProduct(item.product_id, item.product_name)
    )

    // Older mobile builds used the synthetic TIME_CHARGE id while newer builds
    // resolve the shop's canonical time-charge product. They represent the same
    // room charge, so remove the legacy row before the canonical item is deduped.
    if (canonicalTimeCharge) {
      const legacyTimeChargeRows = existingItemRows.filter(
        (row) => row.product_id === 'TIME_CHARGE'
      )

      for (const legacyRow of legacyTimeChargeRows) {
        const legacyItemId = legacyRow.item_id || legacyRow.id
        if (!legacyItemId) continue

        await connector.delete('order-items', legacyItemId)
        const {
          item_id: _legacyItemId,
          id: _legacyId,
          ...legacyRestoreData
        } = legacyRow
        tx.add(async () => {
          await connector.create('order-items', legacyRestoreData)
        })
      }
      existingProductIds.delete('TIME_CHARGE')
    }

    // Table/room sessions only (retail orders never enter this branch): when the order already exists,
    // bring duplicate lines in line with the client cart instead of silently skipping them, so the
    // order total matches its lines. Food lines are only overwritten at checkout; the time-charge
    // line is refreshed on every sync. Server rows absent from the payload are never removed here.
    const isExistingTableSessionOrder =
      !isNewOrder && Boolean(resolvedResourceId) && !resolvedResourceId.startsWith('takeaway')
    const itemsToCreate = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.product_id === 'TIME_CHARGE' && canonicalTimeCharge) continue
      if (existingProductIds.has(it.product_id)) {
        if (isExistingTableSessionOrder) {
          await syncExistingTableOrderLine(connector, {
            item: it,
            existingRows: existingItemRows,
            payloadItems: items,
            orderStatus: order.status,
            isTimeCharge: isTimeChargeProduct,
            onRollback: (fn) => tx?.add(fn),
          })
        }
        continue
      }

      // Fallback calculations for missing tax fields
      let taxRate: string = it.tax_rate || '0'
      let taxGroup: string = it.tax_group || ''
      let taxAmount: number = it.tax_amount || 0
      let unitCost: number = it.unit_cost || 0

      if (!taxRate || !taxGroup || it.unit_cost === undefined) {
        try {
          const product = await connector.findById('products', it.product_id)
          if (product) {
            taxRate = taxRate || product.tax_rate || '0'
            taxGroup = taxGroup || product.tax_group || ''
            if (it.unit_cost === undefined) {
              unitCost = parseFloat(String(product.cost_price || 0))
            }
          }
          if (product && product.category_id && (!taxRate || !taxGroup)) {
            const category = await connector.findById('categories', product.category_id)
            if (category) {
              taxRate = taxRate || category.tax_rate || '0'
              taxGroup = taxGroup || category.tax_group || ''
            }
          }
        } catch (err) {
          console.error('Failed to resolve fallback tax configuration for sync item:', err)
        }
      }

      taxRate = taxRate || '0'
      taxGroup = taxGroup || ''

      if (taxAmount === undefined || taxAmount === null || taxAmount === 0 || String(taxAmount) === '0') {
        const rateVal = parseFloat(taxRate) || 0
        const totalVal = parseFloat(String(it.line_total)) || 0
        taxAmount = (totalVal * rateVal) / 100
      }

      // Resolve tax_vat_rate and tax_pit_rate snapshots
      let taxVatRate = (it.tax_vat_rate !== undefined && it.tax_vat_rate !== null) ? String(it.tax_vat_rate) : undefined
      let taxPitRate = (it.tax_pit_rate !== undefined && it.tax_pit_rate !== null) ? String(it.tax_pit_rate) : undefined

      if (taxGroup && (taxVatRate === undefined || taxPitRate === undefined)) {
        try {
          const matchedGroup = systemTaxGroups.find(
            (g: any) =>
              g.code === taxGroup ||
              g.name === taxGroup ||
              (taxGroup === 'Phân phối, cung cấp hàng hóa' && g.code === 'phan_phoi') ||
              (taxGroup === 'Dịch vụ, xây dựng không bao thầu nguyên vật liệu' && g.code === 'dich_vu') ||
              (taxGroup === 'Sản xuất, vận tải, dịch vụ có gắn với hàng hóa, xây dựng có bao thầu nguyên vật liệu' && g.code === 'san_xuat') ||
              (taxGroup === 'Hoạt động kinh doanh khác' && g.code === 'khac')
          )
          if (matchedGroup) {
            taxGroup = matchedGroup.code // Normalize to code
            taxVatRate = String(matchedGroup.vat_rate)
            taxPitRate = String(matchedGroup.pit_rate)
          }
        } catch (e) {
          console.error('Failed to resolve sync-batch tax group snapshots:', e)
        }
      }

      taxVatRate = taxVatRate && taxVatRate !== 'null' ? taxVatRate : '0'
      taxPitRate = taxPitRate && taxPitRate !== 'null' ? taxPitRate : '0'

      itemsToCreate.push({
        order_id:       serverId,
        order_no:       orderNo,
        line_no:        String(i + 1),
        product_id:     it.product_id,
        sku:            it.sku ?? '',
        product_name:   it.product_name,
        qty:            String(it.qty),
        unit_price:     String(it.unit_price),
        unit_cost:      String(unitCost),
        original_price: String(it.original_price ?? it.unit_price),
        line_discount:  String(it.discount_amount),
        tax_rate:       String(taxRate),
        tax_amount:     String(taxAmount),
        tax_group:      taxGroup,
        tax_vat_rate:   taxVatRate,
        tax_pit_rate:   taxPitRate,
        line_total:     String(it.line_total),
        // ── Variant / Modifier context (Sprint 1) ───────────────────────
        variant_label:  it.variant_label ?? '',
        modifiers:      typeof it.modifiers === 'object' ? JSON.stringify(it.modifiers) : (it.modifiers ?? ''),
        modifier_total: String(it.modifier_total ?? 0),
        // ── Unit Conversion ──────────────────────────────────────────────
        unit_id:        it.unit_id ?? '',
        unit_name:      it.unit_name ?? '',
        conversion_rate:String(it.conversion_rate ?? 1),
      })
      existingProductIds.add(it.product_id)
    }
    if (itemsToCreate.length > 0) {
      const createdItems = await connector.batchCreate('order-items', itemsToCreate)
      tx.add(async () => {
        // delete newly created items
        for (const item of createdItems) {
          await connector.delete('order-items', item.item_id).catch(() => {})
        }
      })
    }

    // ── Step 3: Payments — dedup by id ──
    // Query existing payments only if we have a valid server-side order ID.
    // If serverId is empty at this point (brand-new order), there are no existing payments yet.
    const existingPayIds = new Set<string>()
    const existingPaySemanticCounts = new Map<string, number>()
    const getPaymentSemanticKey = (payment: { method?: string; amount?: string | number }) => {
      const method = payment.method?.trim().toLowerCase() || ''
      const amount = Number(payment.amount) || 0
      return `${method}|${amount.toFixed(2)}`
    }
    if (serverId) {
      const existingPays = await connector.list('payments', {
        page: 1, limit: 100,
        filters: { order_id: serverId },
      })
      ;(existingPays.data as Record<string, string>[]).forEach((r) => {
        if (r.payment_id) existingPayIds.add(r.payment_id)
        if (r.id) existingPayIds.add(r.id)
        const semanticKey = getPaymentSemanticKey(r)
        existingPaySemanticCounts.set(
          semanticKey,
          (existingPaySemanticCounts.get(semanticKey) || 0) + 1
        )
      })
    }

    // Fetch and resolve default payment funds for this branch
    // NOTE: do NOT add branch_id to filters here — the connector already scopes by branchId.
    // Adding it again causes double-filter which can return 0 rows even when funds exist.
    const branchId = order.branch_id ?? ''
    const fundsRes = await connector.list('payment-funds', { limit: 200 })
    let funds = fundsRes.data as Record<string, string>[]

    // Self-healing: auto-seed only missing fund types — never overwrite existing ones.
    // Check per type so a retry can't create duplicates.
    if (branchId) {
      const hasCash   = funds.some(f => f.type === 'cash')
      const hasBank   = funds.some(f => f.type === 'bank')
      const hasWallet = funds.some(f => f.type === 'wallet')
      const anyMissing = !hasCash || !hasBank || !hasWallet

      if (anyMissing) {
        const newFunds: Record<string, string>[] = []

        if (!hasCash) {
          const f = await connector.create('payment-funds', {
            branch_id: branchId,
            name: 'Quỹ tiền mặt tại quầy',
            type: 'cash',
            account_number: '',
            bank_name: '',
            initial_balance: '0',
            current_balance: '0',
            is_default: 'FALSE',
            active: 'TRUE',
          }) as Record<string, string>
          newFunds.push(f)
        }

        if (!hasBank) {
          const f = await connector.create('payment-funds', {
            branch_id: branchId,
            name: 'Tài khoản ngân hàng mặc định',
            type: 'bank',
            account_number: '',
            bank_name: '',
            initial_balance: '0',
            current_balance: '0',
            is_default: 'FALSE',
            active: 'TRUE',
          }) as Record<string, string>
          newFunds.push(f)
        }

        if (!hasWallet) {
          const f = await connector.create('payment-funds', {
            branch_id: branchId,
            name: 'Ví điện tử (Momo, ZaloPay...)',
            type: 'wallet',
            account_number: '',
            bank_name: '',
            initial_balance: '0',
            current_balance: '0',
            is_default: 'FALSE',
            active: 'TRUE',
          }) as Record<string, string>
          newFunds.push(f)
        }

        if (newFunds.length > 0) {
          funds = [...funds, ...newFunds]
          invalidate(shopId, 'payment-funds')
        }
      }
    }

    const defaultCashFund = funds.find(f => f.type === 'cash' && f.is_default === 'TRUE') || funds.find(f => f.type === 'cash')
    const defaultBankFund = funds.find(f => f.type === 'bank' && f.is_default === 'TRUE') || funds.find(f => f.type === 'bank')
    const defaultWalletFund = funds.find(f => f.type === 'wallet' && f.is_default === 'TRUE') || funds.find(f => f.type === 'wallet')
    const fallbackFund = funds.find(f => f.is_default === 'TRUE') || funds[0]

    const paysToCreate = []
    const cashbookToCreate = []
    for (let payIndex = 0; payIndex < payments.length; payIndex++) {
      const pay = payments[payIndex]
      const semanticKey = getPaymentSemanticKey(pay)
      const matchingExistingCount = existingPaySemanticCounts.get(semanticKey) || 0

      if (pay.id && existingPayIds.has(pay.id)) {
        if (matchingExistingCount > 0) {
          existingPaySemanticCounts.set(semanticKey, matchingExistingCount - 1)
        }
        continue
      }
      if (matchingExistingCount > 0) {
        existingPaySemanticCounts.set(semanticKey, matchingExistingCount - 1)
        continue
      }
      
      const fallbackPaymentHash = crypto
        .createHash('sha256')
        .update(`${serverId}|${payIndex}|${semanticKey}|${pay.reference_no || ''}`)
        .digest('hex')
        .substring(0, 12)
        .toUpperCase()
      const newPayId = pay.id || `PAY-${serverId}-${payIndex}-${fallbackPaymentHash}`
      paysToCreate.push({
        id:           newPayId,
        order_id:     serverId,
        order_no:     orderNo,
        method:       pay.method,
        amount:       String(pay.amount),
        reference_no: pay.reference_no ?? '',
        note:         pay.note ?? '',
        paid_at:      getGMT7Time(),
      })

      if (pay.method !== 'debt' && !pay.method?.startsWith('debt-')) {
        const isRefund = Number(pay.amount) < 0
        const amount = Math.abs(Number(pay.amount))
        
        // Find matching payment fund (either explicit fund_id from client, or smart matching by type)
        const targetFund = pay.fund_id
          ? (funds.find(f => f.id === pay.fund_id) || fallbackFund)
          : (pay.method === 'cash' || pay.method?.startsWith('cash-')
              ? (defaultCashFund || fallbackFund)
              : (['momo', 'zalopay', 'vnpay', 'wallet'].includes(pay.method) || pay.method?.startsWith('momo-') || pay.method?.startsWith('zalopay-') || pay.method?.startsWith('vnpay-') || pay.method?.startsWith('prepaid-')
                  ? (defaultWalletFund || defaultBankFund || defaultCashFund || fallbackFund)
                  : (defaultBankFund || defaultCashFund || fallbackFund)))

        let fundId = ''
        let balanceAfter = ''

        if (targetFund) {
          fundId = targetFund.id
          const currentBalance = parseFloat(targetFund.current_balance || '0')
          const nextBalance = isRefund ? currentBalance - amount : currentBalance + amount
          balanceAfter = String(nextBalance)

          // Update local memory balance in case of multiple transactions in same batch
          const oldBalance = targetFund.current_balance || '0'
          targetFund.current_balance = balanceAfter

          // Update fund balance in the database
          await connector.update('payment-funds', targetFund.id, {
            current_balance: balanceAfter
          })

          // Register transaction rollback to restore original balance if error occurs
          tx.add(async () => {
            await connector.update('payment-funds', targetFund!.id, {
              current_balance: oldBalance
            }).catch(() => {})
          })
        }

        cashbookToCreate.push({
          type:           isRefund ? 'expense' : 'receipt',
          amount:         String(amount),
          method:         pay.method,
          category:       isRefund ? 'refund' : 'sales',
          reference_id:   serverId,
          reference_name: order.customer_name ?? '',
          note:           isRefund ? `Hoàn tiền thừa đơn hàng ${orderNo || serverId}` : `Thanh toán đơn hàng ${orderNo || serverId}`,
          employee_id:    order.employee_id ?? '',
          branch_id:      order.branch_id ?? '',
          fund_id:        fundId,
          balance_after_transaction: balanceAfter,
        })
      }
    }
    
    if (paysToCreate.length > 0) {
      const createdPays = await connector.batchCreate('payments', paysToCreate)
      tx.add(async () => {
        for (const p of createdPays) {
          await connector.delete('payments', p.payment_id || p.id).catch(() => {})
        }
      })
    }
    if (cashbookToCreate.length > 0) {
      const createdCb = await connector.batchCreate('cashbook', cashbookToCreate)
      tx.add(async () => {
        for (const cb of createdCb) {
          await connector.delete('cashbook', cb.transaction_id || cb.id).catch(() => {})
        }
      })
    }

    // ── Step 4: Stock movements — dedup then create with movement_no ──
    // reference_no = order_no (ORD-001) so the movement traces back to its source order.
    // Dedup uses the same reference_no that will be written (consistent key).
    const movRef = orderNo || serverId || ''

    const tenantHash = crypto.createHash('sha256').update(shop.tenant_id).digest('hex').substring(0, 8).toUpperCase()
    const searchPrefix = `PX-${tenantHash}-`

    // Pre-count existing PX movements to generate sequential movement_no
    const existingPX = await connector.list('stock-movements', { page: 1, limit: 5000, filters: { type: 'sale_out' } })
    const pxNums = (existingPX.data as Record<string, string>[])
      .map(r => r.movement_no)
      .filter((n): n is string => typeof n === 'string' && n.startsWith(searchPrefix))
      .map(n => parseInt(n.slice(searchPrefix.length), 10))
      .filter(n => !isNaN(n))
    let pxCounter = pxNums.length > 0 ? Math.max(...pxNums) : 0

    const existingMovs = await connector.list('stock-movements', {
      page: 1, limit: 100,
      filters: { reference_no: movRef }
    })
    const existingMovProductIds = new Set(
      (existingMovs.data as Record<string, string>[]).map(r => r.product_id)
    )

    // Resolve standard warehouse IDs for multi-warehouse routing
    const whList = await connector.list('warehouses', { limit: 100 })
    const whs = whList.data as any[]

    let saleWhId = whs.find(w => w.type === 'sale')?.id
    let supplyWhId = whs.find(w => w.type === 'supply')?.id

    // Self-healing: auto-seed standard warehouses on-the-fly if missing
    if (!saleWhId && branchId) {
      const newWh = await connector.create('warehouses', {
        branch_id: branchId,
        name: 'Kho Kinh doanh (Bán lẻ)',
        type: 'sale',
        active: 'TRUE'
      })
      saleWhId = newWh.id
    }
    if (!supplyWhId && branchId) {
      const newWh = await connector.create('warehouses', {
        branch_id: branchId,
        name: 'Kho Vật tư & Tiêu hao',
        type: 'supply',
        active: 'TRUE'
      })
      supplyWhId = newWh.id
    }

    // Fetch product details to identify which ones have BOM activated
    const productIdsInMovements = Array.from(new Set(stock_movements.map(mv => mv.product_id)))
    const productsInMovements: Record<string, any>[] = []
    for (const pid of productIdsInMovements) {
      try {
        const p = await connector.findById('products', pid)
        if (p) {
          productsInMovements.push(p)
        }
      } catch (err) {
        console.error('Failed to fetch product in sync-batch stock-movements step:', err)
      }
    }
    const productMap = new Map<string, Record<string, any>>(
      productsInMovements.map(p => [p.product_id || p.id, p])
    )

    const movsToCreate = []
    for (const mv of stock_movements) {
      const product = productMap.get(mv.product_id)

      if (product?.has_bom === 'TRUE') {
        // Query active BOM components for this parent
        try {
          const bomRes = await connector.list('product-bom', {
            page: 1,
            limit: 1000,
            filters: { parent_product_id: mv.product_id }
          })
          const components = bomRes.data as Record<string, any>[]
          const parentName = product.name || 'Thành phẩm'

          for (const comp of components) {
            const compId = comp.component_product_id
            if (existingMovProductIds.has(compId)) continue

            pxCounter += 1
            const movementNo = `${searchPrefix}${String(pxCounter).padStart(3, '0')}`
            const compQty = Math.abs(mv.qty) * parseFloat(comp.qty || '0')

            // Fetch component SKU
            let compSku = ''
            try {
              const compProd = await connector.findById('products', compId)
              if (compProd) {
                compSku = (compProd.sku as string) || ''
              }
            } catch (skuErr) {
              console.error('Failed to fetch component product for SKU:', skuErr)
            }

            movsToCreate.push({
              type:         mv.type,
              movement_no:  movementNo,
              product_id:   compId,
              sku:          compSku,
              qty:          String(compQty),
              branch_id:    mv.branch_id ?? '',
              warehouse_id: supplyWhId || '', // Decapitate raw materials strictly from WH-SUPPLY
              reference_no: movRef,
              reason:       `Trừ kho nguyên liệu phục vụ món: ${parentName} x ${Math.abs(mv.qty)}`,
              created_at:   getGMT7Time(),
            })
          }
        } catch (bomErr) {
          console.error('Failed to expand BOM stock movements inside sync-batch:', bomErr)
        }
      } else {
        // Standard non-BOM product
        if (existingMovProductIds.has(mv.product_id)) continue

        pxCounter += 1
        const movementNo = `${searchPrefix}${String(pxCounter).padStart(3, '0')}`

        movsToCreate.push({
          type:         mv.type,
          movement_no:  movementNo,
          product_id:   mv.product_id,
          sku:          product?.sku || '',
          qty:          String(Math.abs(mv.qty)),
          branch_id:    mv.branch_id ?? '',
          warehouse_id: saleWhId || '', // Decapitate finished commercial goods strictly from WH-SALE
          reference_no: movRef,
          created_at:   getGMT7Time(),
        })
      }
    }

    if (movsToCreate.length > 0) {
      const createdMovs = await connector.batchCreate('stock-movements', movsToCreate)
      tx.add(async () => {
        for (const mov of createdMovs) {
          await connector.delete('stock-movements', mov.movement_id || mov.id).catch(() => {})
        }
      })

      // Update current stock quantities in the inventory table
      for (const mov of createdMovs) {
        const delta = calcDelta(mov.type, parseFloat(mov.qty || '0'))
        if (delta === 0) continue

        const pid = mov.product_id
        const targetBranchId = mov.branch_id ?? branchId
        const sku = mov.sku ?? ''
        const targetWhId = mov.warehouse_id || saleWhId || ''

        // Query existing inventory for this product and resolved warehouse
        const invListResult = await connector.list('inventory', {
          page: 1, limit: 10,
          filters: { product_id: pid, warehouse_id: targetWhId }
        })
        const allInv = invListResult.data as Record<string, string>[]
        let invRow = allInv.find(i => i.branch_id === targetBranchId) || allInv[0]

        // Self-healing: if no inventory record is found in this specific warehouse, but a legacy 'default' or empty warehouse record exists, upgrade it dynamically on the fly
        if (!invRow && targetWhId) {
          const legacyInvRes = await connector.list('inventory', {
            page: 1, limit: 10,
            filters: { product_id: pid }
          })
          const legacyInvs = legacyInvRes.data as Record<string, string>[]
          const legacyRow = legacyInvs.find(i => !i.warehouse_id || i.warehouse_id === '' || i.warehouse_id === 'default')
          if (legacyRow) {
            console.log(`[SELF-HEALING] Dynamically upgrading inventory row ${legacyRow.id || (legacyRow as any).inventory_id} to warehouse ${targetWhId}`)
            const legacyRowId = legacyRow.id || (legacyRow as any).inventory_id
            await connector.update('inventory', legacyRowId, {
              warehouse_id: targetWhId
            })
            invRow = { ...legacyRow, warehouse_id: targetWhId }
          }
        }

        if (invRow) {
          const oldQty = parseFloat(invRow.stock_qty || '0')
          const newQty = oldQty + delta
          await connector.update('inventory', (invRow.inventory_id || invRow.id) as string, {
            stock_qty: String(newQty)
          })
          tx.add(async () => {
            await connector.update('inventory', (invRow!.inventory_id || invRow!.id) as string, { stock_qty: String(oldQty) }).catch(() => {})
          })
        } else {
          // Create a new inventory record in the resolved warehouse with updated stock
          const createdInv = await connector.create('inventory', {
            product_id: pid,
            branch_id: targetBranchId || '',
            warehouse_id: targetWhId,
            stock_qty: String(delta),
            min_stock: '0',
            sku: sku || ''
          } as Record<string, string>)
          tx.add(async () => {
            await connector.delete('inventory', (createdInv as any).inventory_id || (createdInv as any).id).catch(() => {})
          })
        }

        // ── Update inventory_batches ──
        try {
          const batchesRes = await connector.list('inventory-batches', {
            page: 1, limit: 100,
            filters: { product_id: pid, branch_id: targetBranchId }
          })
          const allBatches = batchesRes.data as Record<string, string>[]

          if (delta < 0) {
            // Deduct FIFO
            const activeBatches = allBatches.filter(b => parseFloat(b.stock_qty || '0') > 0)
            if (activeBatches.length > 0) {
              activeBatches.sort((a, b) => (a.expiry_date || '').localeCompare(b.expiry_date || ''))
              let remainingToSubtract = Math.abs(delta)
              for (const b of activeBatches) {
                if (remainingToSubtract <= 0) break
                const bStock = parseFloat(b.stock_qty || '0')
                const deduct = Math.min(bStock, remainingToSubtract)
                
                const newBStock = bStock - deduct
                await connector.update('inventory-batches', b.id || (b as any).batch_id, {
                  stock_qty: String(newBStock)
                })
                tx.add(async () => {
                  await connector.update('inventory-batches', b.id || (b as any).batch_id, { stock_qty: String(bStock) }).catch(() => {})
                })
                remainingToSubtract -= deduct
              }
            }
          } else if (delta > 0) {
            // Add to default batch
            const defaultBatch = allBatches.find(b => !b.batch_no || b.batch_no === 'MẶC ĐỊNH')
            if (defaultBatch) {
              const newBStock = parseFloat(defaultBatch.stock_qty || '0') + delta
              await connector.update('inventory-batches', defaultBatch.id || (defaultBatch as any).batch_id, {
                stock_qty: String(newBStock)
              })
            } else {
              await connector.create('inventory-batches', {
                tenant_id: shop.tenant_id,
                branch_id: targetBranchId,
                product_id: pid,
                batch_no: 'MẶC ĐỊNH',
                stock_qty: String(delta),
                expiry_date: '',
                active: 'TRUE'
              })
            }
          }
        } catch (batchErr) {
          console.error('Failed to update inventory-batches in sync-batch:', batchErr)
        }
      }
    }

    // ── Step 5: Update Customer CRM, Debt & Fetch Info ──
    let customerPhone = ''
    if (isNewOrder && finalCustomerId && finalCustomerId !== 'C-DEFAULT-RETAIL') {
      try {
        const customer = await connector.findById('customers', finalCustomerId)
        if (customer) {
          customerPhone = (customer.phone as string) || ''
          
          const updates: Record<string, string> = {}
          const targetBranch = branchId || shopId
          const statsRes = await connector.list('customer-branch-stats', {
            filters: { customer_id: finalCustomerId, branch_id: targetBranch }
          })
          const stats = statsRes.data[0]
          
          // 1. Debt amount
          let currentDebt = parseFloat(stats?.debt_amount ?? customer.debt_amount ?? '0') || 0
          try {
            const unpaidOrdersRes = await connector.list('orders', {
              filters: { customer_id: finalCustomerId }
            })
            const totalUnpaidOrdersDebt = unpaidOrdersRes.data
              .filter((o: any) => o.id !== serverId && parseFloat(o.debt_amount || '0') > 0 && o.is_return !== 'TRUE' && o.status !== 'cancelled' && o.status !== 'failed' && o.status !== 'refunded')
              .reduce((sum: number, o: any) => sum + (parseFloat(o.debt_amount || '0') || 0), 0)
            
            currentDebt = Math.max(currentDebt, totalUnpaidOrdersDebt)
          } catch (e) {
            console.error('Failed to self-heal customer debt during order sync:', e)
          }

          if (actualDebtAmount > 0) {
            const newDebt = currentDebt + actualDebtAmount
            updates.debt_amount = String(newDebt)
          }

          // 2. Loyalty points (Tích điểm & Tiêu điểm)
          const currentPoints = parseFloat(stats?.loyalty_points ?? customer.loyalty_points ?? '0') || 0
          const earned = hasCrmAccess ? Number(order.points_earned || 0) : 0
          const redeemed = hasCrmAccess ? Number(order.points_redeemed || 0) : 0
          if (earned > 0 || redeemed > 0) {
            const newPoints = Math.max(0, currentPoints + earned - redeemed)
            updates.loyalty_points = String(newPoints)
          }

          // 3. Prepaid balance
          const currentPrepaid = parseFloat(stats?.prepaid_balance ?? customer.prepaid_balance ?? '0') || 0
          const prepaidSpent = payments
            .filter((p) => p.method === 'prepaid' || p.method?.startsWith('prepaid-'))
            .reduce((s, p) => s + Number(p.amount), 0)
          if (prepaidSpent > 0) {
            const newPrepaid = Math.max(0, currentPrepaid - prepaidSpent)
            updates.prepaid_balance = String(newPrepaid)
          }

          // 4. Automatic Membership Tiers (3 years evaluation)
          // Sum up completed orders in the last N years
          const evaluationYears = Number(settings?.tier_evaluation_years || 3)
          const minDate = new Date()
          minDate.setFullYear(minDate.getFullYear() - evaluationYears)
          const minDateString = minDate.toISOString().split('T')[0] // YYYY-MM-DD

          // Fetch all customer orders
          const customerOrders = await connector.list('orders', {
            page: 1, limit: 1000,
            filters: { customer_id: finalCustomerId, status: 'completed' }
          })
          
          const recentTotal = (customerOrders.data as Record<string, string>[])
            .filter(o => {
              const orderDate = o.created_at || ''
              return orderDate >= minDateString
            })
            .reduce((sum, o) => sum + parseFloat(o.total_amount || '0'), 0)
          
          // Determine new tier
          let newType = 'retail'
          const dynamicTiers = (settings?.membership_tiers || []) as { name: string; threshold: number; discount: number }[]
          const currentType = (customer.customer_type || 'retail').trim()

          // Exclude manual segments (wholesale, staff, vip) and check if CRM is enabled globally
          const isLegacyGroup = ['wholesale', 'staff', 'vip'].includes(currentType.toLowerCase())
          const crmEnabled = settings.loyalty_points_enabled !== false && hasCrmAccess

          if (crmEnabled && !isLegacyGroup) {
            if (dynamicTiers && dynamicTiers.length > 0) {
              // Sort tiers by threshold DESC (highest threshold first)
              const sortedTiers = [...dynamicTiers].sort((a, b) => Number(b.threshold) - Number(a.threshold))
              const matchingTier = sortedTiers.find(t => recentTotal >= Number(t.threshold))
              if (matchingTier) {
                newType = matchingTier.name
              } else {
                newType = 'retail'
              }
            } else {
              // Fallback to legacy hardcoded levels
              const tierGold = Number(settings?.tier_gold_threshold || 35000000)
              const tierSilver = Number(settings?.tier_silver_threshold || 15000000)
              const tierBronze = Number(settings?.tier_bronze_threshold || 5000000)

              if (recentTotal >= tierGold) {
                newType = 'gold'
              } else if (recentTotal >= tierSilver) {
                newType = 'silver'
              } else if (recentTotal >= tierBronze) {
                newType = 'bronze'
              }
            }

            // --- NEVER DOWNGRADE & UPGRADE-ONLY POLICY ---
            // If they are currently at retail, they can be upgraded to any tier.
            // If they are currently at a tier, they can ONLY be upgraded to a tier with a HIGHER threshold.
            if (newType !== currentType) {
              let shouldUpdate = false

              if (currentType.toLowerCase() === 'retail') {
                shouldUpdate = true
              } else {
                // Find threshold of current tier
                const currentTierObj = dynamicTiers.find(t => t.name.toLowerCase() === currentType.toLowerCase())
                const newTierObj = dynamicTiers.find(t => t.name.toLowerCase() === newType.toLowerCase())
                
                if (currentTierObj && newTierObj) {
                  // Upgrade only: new tier threshold must be strictly greater than current tier threshold
                  if (Number(newTierObj.threshold) > Number(currentTierObj.threshold)) {
                    shouldUpdate = true
                  }
                } else if (!currentTierObj && newTierObj) {
                  // If current tier is some custom string but not in list, allow setting newType if it's not retail
                  if (newType !== 'retail') {
                    shouldUpdate = true
                  }
                }
              }

              if (shouldUpdate) {
                updates.customer_type = newType
              }
            }
          }

          // Apply updates to both customers table and customer-branch-stats
          if (Object.keys(updates).length > 0) {
            await updateCustomerStats(connector, finalCustomerId, branchId || shopId, updates, tx)
            invalidate(shopId, 'customers')
          }
        }
      } catch (err) {
        console.error('Failed to update customer CRM:', err)
      }
    }

    // --- Auto Release Table Logic ---
    if (order.status === 'completed' && resolvedResourceId) {
      try {
        const resourceId = resolvedResourceId
        if (resourceId && !resourceId.startsWith('takeaway')) {
          // Cancel any other lingering in_progress orders on this table so zero zombie sessions remain
          const settledCheckIn = parseMetadataSafe(order.metadata).check_in
          await cancelOrphanedInProgressOrdersForResource(connector, shopId, resourceId, serverId, false, settledCheckIn)

          const resource = await connector.findById('location-resources', resourceId)
          if (resource) {
            const isRoomResource = resource.type === 'room' || settings?.industry_type === 'lodging'
            const releaseStatus = (!isRoomResource || settings?.skip_cleaning_process) ? 'available' : 'dirty'
            const cleanedMeta = cleanResourceSessionMetadata(resource.metadata, {
              last_checkout_time: new Date().toISOString(),
            })
            await connector.update('location-resources', resourceId, {
              status: releaseStatus,
              current_order_id: '',
              metadata: cleanedMeta,
            })
            invalidate(shopId, 'location-resources')
          }
        }
      } catch (err) {
        console.error('Failed to auto-release location resource:', err)
      }
    }

    // --- Table sync v2: close the session of a settled table order ---
    // Only orders created through table-sessions/open carry metadata.session_id; retail and
    // legacy table orders skip this entirely. Never blocks or alters the checkout result.
    if (order.status === 'completed' && resolvedResourceId && parseMetadataSafe(order.metadata).session_id) {
      try {
        const { closeTableSessionForOrder } = await import('@/lib/server/tableSync/service')
        await closeTableSessionForOrder(connector, shopId, {
          orderId: serverId,
          orderMetadata: order.metadata,
          clientTimeCharge: items
            .filter((it) => isTimeChargeProduct(it.product_id, it.product_name))
            .reduce((sum, it) => sum + (Number(it.line_total) || 0), 0),
        })
      } catch (err) {
        console.error('[sync-batch] Failed to close table sync v2 session:', err)
      }
    }

    // --- Auto Occupy Table Logic ---
    if (order.status === 'in_progress' && resolvedResourceId) {
      try {
        const metaObj = parseMetadataSafe(order.metadata)
        const resourceId = resolvedResourceId
        if (resourceId && !resourceId.startsWith('takeaway')) {
          await cancelOrphanedInProgressOrdersForResource(connector, shopId, resourceId, serverId, true)

          const resource = await connector.findById('location-resources', resourceId)
          if (resource) {
            const checkInVal = metaObj.check_in || getGMT7Time()
            const cleanedResBase = parseMetadataSafe(cleanResourceSessionMetadata(resource.metadata))
            await connector.update('location-resources', resourceId, {
              status: 'occupied',
              current_order_id: serverId,
              metadata: JSON.stringify({
                ...cleanedResBase,
                ...metaObj,
                check_in: checkInVal,
                guests_list: metaObj.guests_list || [],
                num_guests: metaObj.num_guests || 1,
                rental_type: metaObj.rental_type || 'hourly',
              }),
            })
            invalidate(shopId, 'location-resources')
          }
        }
      } catch (err) {
        console.error('Failed to auto-occupy location resource:', err)
      }
    }

    invalidate(shopId, 'orders')
    invalidate(shopId, 'order-items')
    invalidate(shopId, 'payments')
    invalidate(shopId, 'stock-movements')
    invalidate(shopId, 'cashbook')

    if (isNewOrder) {
      // Format items
      const itemsList = items.map((it, i) => {
        const itemTotal = Number(it.line_total).toLocaleString('vi-VN');
        const unitPrice = Number(it.unit_price).toLocaleString('vi-VN');
        let txt = `${i + 1}. ${it.product_name}\n   ${it.qty} x ${unitPrice}đ = ${itemTotal}đ`;
        
        if ((it as any).variant_label && !((it as any).modifiers?.length)) {
          txt = `${i + 1}. ${it.product_name}\n   • ${(it as any).variant_label}\n   ${it.qty} x ${unitPrice}đ = ${itemTotal}đ`;
        }
        
        if ((it as any).modifiers) {
          try {
             const parsed = typeof (it as any).modifiers === 'string' ? JSON.parse((it as any).modifiers) : (it as any).modifiers;
             if (Array.isArray(parsed) && parsed.length > 0) {
               const mods = parsed.map((m: any) => m.option).join(', ');
               const modTotal = Number((it as any).modifier_total || 0);
               txt = `${i + 1}. ${it.product_name}\n   • ${mods}${modTotal > 0 ? ` (+${modTotal.toLocaleString('vi-VN')}đ)` : ''}\n   ${it.qty} x ${unitPrice}đ = ${itemTotal}đ`;
             }
          } catch {}
        }
        
        if (Number(it.discount_amount) > 0) {
          txt += ` (Giảm: ${Number(it.discount_amount).toLocaleString('vi-VN')}đ)`;
        }
        return txt;
      }).join('\n');

      const paymentMethodMap: Record<string, string> = {
        cash: 'Tiền mặt',
        card: 'Quẹt thẻ',
        bank_transfer: 'Chuyển khoản',
        momo: 'MoMo',
        vnpay: 'VNPay',
        zalopay: 'ZaloPay',
        debt: 'Ghi nợ'
      };

      let paidText = '';
      if (payments.length === 0) {
        paidText = `${Number(order.paid_amount).toLocaleString('vi-VN')}đ`;
      } else if (payments.length === 1) {
        const p = payments[0];
        const methodName = paymentMethodMap[p.method] || p.method;
        paidText = `${Number(p.amount).toLocaleString('vi-VN')}đ (${methodName})`;
      } else {
        paidText = '\n' + payments.map(p => {
          const methodName = paymentMethodMap[p.method] || p.method;
          return `- ${Number(p.amount).toLocaleString('vi-VN')}đ (${methodName})`;
        }).join('\n');
      }

      const customerDisplay = order.customer_name 
        ? `${order.customer_name}${customerPhone ? ` (${customerPhone})` : ''}` 
        : 'Khách lẻ';

      const admin = getSupabaseAdminClient();
      const { data: tenant } = await admin.from('tenants').select('slug').eq('id', shop.tenant_id).maybeSingle();
      const domainName = tenant?.slug ? `${tenant.slug}.oni.vn` : 'oni.vn';
      const creatorEmail = user?.email || 'Unknown';

      const message = `Mã đơn: #${orderNo || serverId}
Khách hàng: ${customerDisplay}
${order.note ? `Ghi chú: ${order.note}\n` : ''}
🛍 MẶT HÀNG:
${itemsList}

💰 THANH TOÁN:
Tiền hàng: ${Number(order.subtotal).toLocaleString('vi-VN')}đ
Giảm giá: ${Number(order.discount_amount).toLocaleString('vi-VN')}đ
Tổng cộng: ${Number(order.total_amount).toLocaleString('vi-VN')}đ
Đã thu: ${paidText}
Còn nợ: ${Number(order.debt_amount || 0).toLocaleString('vi-VN')}đ

📝 Người tạo phiếu: ${creatorEmail} (${domainName})`;

      // Dispatch notification asynchronously without blocking response
      const path = `/${shop.slug}/orders?search=${orderNo || serverId}`;
      dispatchNotification(shop.tenant_id, shopId, 'ORDER_CREATED', {
        title: `📦 Đơn hàng mới (POS) - ${shop.name}`,
        message,
        url: path,
        data: {
          order_id: serverId,
          order_no: orderNo || serverId
        }
      }).catch(console.error);
    }

    // A transfer paid with the bill's LORD-… code before this order existed on the server: link it now
    if (local_order_id) {
      try { await relinkLocalOrderSignals(connector, shopId, local_order_id) } catch (e) { console.error('[sync-batch] relink LORD notices failed', e) }
    }
    return NextResponse.json({ order_id: serverId, order_no: orderNo || serverId }, { status: 201 })
  } catch (e) {
    if (tx) {
      await tx.rollback()
    }
    return handleApiError(e, 'POST orders/sync-batch')
  }
}
