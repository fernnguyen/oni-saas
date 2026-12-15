// Shared types and helpers for the iPhone transfer-notice screens (settings + reconciliation).

export interface Device {
  id: string
  name: string
  fund_name: string | null
  bank_name: string | null
  account_tail: string
  created_at: string
  last_seen_at: string | null
  revoked_at: string | null
  suspended_at: string | null
  suspended_reason: string | null
  signal_count: number
}

export interface Signal {
  id: string
  device_name: string | null
  bank: string | null
  account_tail: string | null
  amount: string | null
  content: string | null
  occurred_at: string | null
  parse_status: 'ok' | 'failed'
  match_status: string
  request_code: string | null
  request_order_no: string | null
  request_customer_name: string | null
  match_reason: string | null
  message: string | null
  received_at: string
  direction: 'in' | 'out' | null
  payment_request_id: string | null
  resolved_by: string | null
}

/** Shop-level switch and auto-post policy (shop_settings), plus whether the caller is the owner */
export interface BankNotifySettingsDTO {
  enabled: boolean
  auto_post: boolean
  auto_max_amount: number
  is_owner?: boolean
}

export interface Pairing {
  pair_url: string
  qr_svg: string
  expires_at: string
  fund: { id: string; name: string; account_tail: string }
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error ?? json?.message ?? 'Có lỗi xảy ra')
  return json as T
}

export const vnd = (v: string | number | null) => (v === null || v === '' ? '—' : `${Number(v).toLocaleString('vi-VN')}đ`)
export const when = (v: string | null) => (v ? new Date(v).toLocaleString('vi-VN', { hour12: false }) : '—')

export const MATCH_LABEL: Record<string, { label: string; cls: string }> = {
  suggested: { label: 'Gợi ý khớp', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  unmatched: { label: 'Chưa khớp', cls: 'bg-slate-50 text-slate-600 ring-slate-200' },
  possible_duplicate: { label: 'Có thể trùng', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  confirmed: { label: 'Đã xác nhận', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
  rejected: { label: 'Đã bỏ qua', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
}

/** Seconds left until a GMT+7 naive timestamp ("YYYY-MM-DD HH:mm:ss") */
export function secondsUntil(gmt7: string, now: number) {
  const t = Date.parse(gmt7.replace(' ', 'T') + '+07:00')
  return Number.isFinite(t) ? Math.max(0, Math.round((t - now) / 1000)) : 0
}

export const settingsKey = (shopId: string) => ['bank-notify-settings', shopId] as const

export function useSettingsQueryFn(shopId: string) {
  return () => fetchJson<{ data: BankNotifySettingsDTO }>(`/api/shops/${shopId}/bank-notify/settings`).then((r) => r.data)
}
