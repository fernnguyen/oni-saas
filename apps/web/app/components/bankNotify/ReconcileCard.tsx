'use client'

// Day reconciliation of iPhone transfer notices: KPI cards only (the notices themselves are in the table below).
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { LucideIcon } from 'lucide-react'
import { CalendarDays, Clock, FileQuestion, Hand, Smartphone, Undo2, Zap } from 'lucide-react'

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
}

const vnd = (n: number) => `${n.toLocaleString('vi-VN')}đ`
const todayGmt7 = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)

async function load(shopId: string, date: string): Promise<Reconciliation> {
  const res = await fetch(`/api/shops/${shopId}/bank-notify/report?date=${date}`)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error || 'Không tải được đối soát')
  return json.data
}

const TONES = {
  slate: { icon: 'bg-slate-100 text-slate-600', ring: 'border-slate-200' },
  emerald: { icon: 'bg-emerald-100 text-emerald-700', ring: 'border-emerald-200' },
  sky: { icon: 'bg-sky-100 text-sky-700', ring: 'border-sky-200' },
  amber: { icon: 'bg-amber-100 text-amber-700', ring: 'border-amber-300' },
  rose: { icon: 'bg-rose-100 text-rose-700', ring: 'border-rose-200' },
} as const

function Kpi({ icon: Icon, label, b, tone, hint, hideAmount }: {
  icon: LucideIcon; label: string; b?: Bucket; tone: keyof typeof TONES; hint?: string; hideAmount?: boolean
}) {
  const t = TONES[tone]
  return (
    <div className={`flex flex-col gap-3 rounded-2xl border bg-white p-4 shadow-xs ${t.ring}`}>
      <div className="flex items-center gap-2">
        <span className={`inline-flex h-8 w-8 items-center justify-center rounded-xl ${t.icon}`}>
          <Icon className="h-4 w-4" />
        </span>
        <span className="text-sm font-medium text-slate-600">{label}</span>
      </div>
      <div>
        <p className="text-2xl font-semibold tabular-nums text-slate-900">{b ? b.count : '—'}</p>
        <p className="mt-0.5 text-xs tabular-nums text-slate-500">
          {hideAmount ? (hint ?? ' ') : b ? vnd(b.amount) : ' '}
        </p>
      </div>
    </div>
  )
}

export function ReconcileCard({ shopId }: { shopId: string }) {
  const [date, setDate] = useState(todayGmt7)
  const q = useQuery({ queryKey: ['bank-notify-report', shopId, date], queryFn: () => load(shopId, date), refetchInterval: 30000 })
  const r = q.data

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium text-slate-800">Đối soát trong ngày</h2>
        <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-600">
          <CalendarDays className="h-4 w-4 text-slate-400" />
          <input
            type="date"
            value={date}
            max={todayGmt7()}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="bg-transparent outline-none"
            aria-label="Ngày đối soát"
          />
        </label>
      </div>
      {q.isError ? (
        <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{(q.error as Error).message}</p>
      ) : (
        <div className={`grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6 ${!r ? 'animate-pulse' : ''}`}>
          <Kpi icon={Smartphone} label="iPhone báo" b={r?.received} tone="slate" />
          <Kpi icon={Zap} label="Tự ghi sổ" b={r?.auto_posted} tone="emerald" />
          <Kpi icon={Hand} label="Xác nhận tay" b={r?.confirmed} tone="sky" />
          <Kpi icon={Clock} label="Chưa xử lý" b={r?.pending} tone={r?.pending.count ? 'amber' : 'slate'} />
          <Kpi icon={Undo2} label="Đã hoàn tác" b={r?.reversed} tone="slate" />
          <Kpi
            icon={FileQuestion}
            label="Không đọc được"
            b={r?.unreadable}
            tone={r?.unreadable.count ? 'rose' : 'slate'}
            hideAmount
            hint="Tin không có số tiền"
          />
        </div>
      )}
    </section>
  )
}
