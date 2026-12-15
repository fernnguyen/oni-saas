'use client'

// Day reconciliation of iPhone transfer notices: what the phones reported and what became of it.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClipboardCheck } from 'lucide-react'

interface Bucket { count: number; amount: number }
interface Reconciliation {
  date: string
  received: Bucket
  auto_posted: Bucket
  confirmed: Bucket
  pending: Bucket
  unreadable: Bucket
  rejected: Bucket
  reversed: Bucket
  by_source: Record<string, Bucket>
  pending_items: Array<{ id: string; received_at: string; amount: number | null; content: string | null; match_status: string; device_name: string | null }>
  suspended_devices: Array<{ id: string; name: string; reason: string | null; since: string }>
}

const vnd = (n: number) => `${n.toLocaleString('vi-VN')}đ`
const todayGmt7 = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
const SOURCE_LABEL: Record<string, string> = { sepay: 'SePay', iphone: 'iPhone', manual: 'Thủ công' }

async function load(shopId: string, date: string): Promise<Reconciliation> {
  const res = await fetch(`/api/shops/${shopId}/bank-notify/report?date=${date}`)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error || 'Không tải được đối soát')
  return json.data
}

function Tile({ label, b, tone, hideAmount }: { label: string; b: Bucket; tone: string; hideAmount?: boolean }) {
  return (
    <div className={`rounded-lg border px-3 py-2 ${tone}`}>
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-0.5 text-lg font-semibold text-slate-900">{b.count}</p>
      {!hideAmount && <p className="text-xs text-slate-600">{vnd(b.amount)}</p>}
    </div>
  )
}

export function ReconcileCard({ shopId }: { shopId: string }) {
  const [date, setDate] = useState(todayGmt7)
  const q = useQuery({ queryKey: ['bank-notify-report', shopId, date], queryFn: () => load(shopId, date), refetchInterval: 30000 })
  const r = q.data
  const sources = r ? Object.entries(r.by_source) : []

  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="flex items-center gap-2 font-medium text-slate-800">
          <ClipboardCheck className="h-4 w-4 text-slate-500" /> Đối soát trong ngày
        </h2>
        <input
          type="date"
          value={date}
          max={todayGmt7()}
          onChange={(e) => e.target.value && setDate(e.target.value)}
          className="rounded-lg border border-slate-200 px-2 py-1 text-sm"
          aria-label="Ngày đối soát"
        />
      </header>
      {q.isError ? (
        <p className="px-4 py-6 text-sm text-rose-600">{(q.error as Error).message}</p>
      ) : !r ? (
        <p className="px-4 py-6 text-sm text-slate-500">Đang tải…</p>
      ) : (
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="iPhone báo" b={r.received} tone="border-slate-200" />
            <Tile label="Tự ghi sổ" b={r.auto_posted} tone="border-emerald-200 bg-emerald-50/50" />
            <Tile label="Xác nhận tay" b={r.confirmed} tone="border-sky-200 bg-sky-50/50" />
            <Tile label="Chưa xử lý" b={r.pending} tone={r.pending.count ? 'border-amber-300 bg-amber-50' : 'border-slate-200'} />
            <Tile label="Đã hoàn tác" b={r.reversed} tone="border-slate-200" />
            <Tile label="Không đọc được" b={r.unreadable} tone="border-slate-200" hideAmount />
          </div>

          {sources.length > 0 && (
            <p className="text-sm text-slate-600">
              Đã ghi vào QR thanh toán theo nguồn:{' '}
              {sources.map(([s, b], i) => (
                <span key={s}>
                  {i > 0 && ' · '}
                  <b>{SOURCE_LABEL[s] ?? s}</b> {b.count} khoản, {vnd(b.amount)}
                </span>
              ))}
              . Một khoản cả SePay và iPhone cùng báo chỉ tính một lần.
            </p>
          )}

          {r.suspended_devices.length > 0 && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              iPhone đang tạm khoá: {r.suspended_devices.map((d) => `${d.name} (${d.reason ?? 'không rõ lý do'})`).join(', ')}.
              Mở khoá ở mục iPhone đã kết nối.
            </p>
          )}

          {r.pending_items.length > 0 && (
            <div>
              <p className="mb-1 text-sm font-medium text-slate-700">Chờ xử lý</p>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100 text-sm">
                {r.pending_items.map((it) => (
                  <li key={it.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 truncate text-slate-700">
                      {new Date(it.received_at).toLocaleTimeString('vi-VN', { hour12: false })} · {it.content || '—'}
                    </span>
                    <span className="font-semibold text-slate-900">{it.amount == null ? '—' : vnd(it.amount)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-slate-500">Xử lý trong bảng thông báo bên dưới: Xác nhận, Gán QR hoặc Bỏ qua.</p>
            </div>
          )}
          {r.received.count === 0 && <p className="text-sm text-slate-500">Chưa có thông báo nào trong ngày này.</p>}
        </div>
      )}
    </section>
  )
}
