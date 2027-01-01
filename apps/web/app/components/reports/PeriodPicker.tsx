'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { CalendarDays } from 'lucide-react'

/** A chosen period; both days are included. One day has from === to. */
export interface DayPeriod { from: string; to: string }

const DAY_MS = 86_400_000
const MAX_DAYS = 366
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`)
const vnToday = () => iso(Date.now() + 7 * 3_600_000)

/** 'YYYY-MM-DD' → '5/12/2026', 'YYYY-MM' → '12/2026' */
export const fmtPeriodDay = (day: string) => day.split('-').reverse().map(Number).join('/')

export function periodLabel({ from, to }: DayPeriod) {
  if (from === to) return fmtPeriodDay(from)
  const sameYear = from.slice(0, 4) === to.slice(0, 4)
  return `${sameYear ? fmtPeriodDay(from).replace(/\/\d{4}$/, '') : fmtPeriodDay(from)} – ${fmtPeriodDay(to)}`
}

export const periodDays = ({ from, to }: DayPeriod) => Math.round((ms(to) - ms(from)) / DAY_MS) + 1

function shortcuts(today: string): { label: string; period: DayPeriod }[] {
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7)) - 1
  const yesterday = iso(ms(today) - DAY_MS)
  return [
    { label: 'Hôm qua', period: { from: yesterday, to: yesterday } },
    { label: 'Tháng trước', period: { from: iso(Date.UTC(y, m - 1, 1)), to: iso(Date.UTC(y, m, 0)) } },
    { label: 'Năm nay', period: { from: `${y}-01-01`, to: today } },
    { label: 'Năm trước', period: { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` } },
  ]
}

/**
 * Last button of a period switch: opens a small panel to pick one day or a range of days.
 * On phones the panel lines up with the switch, which must be `relative`.
 */
export function PeriodPicker({ value, onChange }: { value: DayPeriod | null; onChange: (p: DayPeriod) => void }) {
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const today = vnToday()

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = () => {
    setFrom(value?.from ?? today)
    setTo(value && value.to !== value.from ? value.to : '')
    setOpen((o) => !o)
  }
  const apply = (p: DayPeriod) => {
    onChange(p)
    setOpen(false)
    trigger.current?.focus()
  }

  const end = to || from
  const error = !from
    ? 'Hãy chọn ngày bắt đầu.'
    : end < from
      ? 'Ngày kết thúc phải sau ngày bắt đầu.'
      : end > today
        ? 'Chưa có số liệu cho ngày sau hôm nay.'
        : periodDays({ from, to: end }) > MAX_DAYS
          ? 'Mỗi lần xem được tối đa 366 ngày.'
          : ''

  const field = 'mt-1 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 outline-none focus:border-indigo-500'
  return (
    <div ref={root} className="sm:relative">
      <button
        ref={trigger}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
          value ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'
        }`}
      >
        <CalendarDays className="h-3.5 w-3.5" aria-hidden />
        {value ? periodLabel(value) : 'Chọn ngày'}
      </button>

      {open && (
        <div role="dialog" aria-label="Chọn ngày xem số liệu" className="absolute left-0 top-full z-40 sm:left-auto sm:right-0 mt-2 w-72 rounded-2xl border border-slate-100 bg-white p-4 text-left shadow-xl">
          <div className="grid grid-cols-2 gap-1.5">
            {shortcuts(today).map((s) => (
              <button key={s.label} type="button" onClick={() => apply(s.period)} className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-indigo-50 hover:text-indigo-600">
                {s.label}
              </button>
            ))}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); if (!error) apply({ from, to: end }) }}>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="min-w-0 text-xs font-medium text-slate-500">
                Từ ngày
                <input autoFocus type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} className={field} aria-describedby={id} />
              </label>
              <label className="min-w-0 text-xs font-medium text-slate-500">
                Đến ngày
                <input type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} className={field} aria-describedby={id} />
              </label>
            </div>
            <p id={id} className={`mt-2 text-xs ${error ? 'text-red-600' : 'text-slate-400'}`} aria-live="polite">
              {error || 'Để trống "Đến ngày" nếu chỉ xem một ngày.'}
            </p>
            <button type="submit" disabled={!!error} className="mt-3 h-9 w-full rounded-lg bg-indigo-600 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">
              Xem số liệu
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
