'use client'

// Tài chính › Đối soát chuyển khoản: transfer notices from the owner's iPhones. Confirm / assign to a QR / dismiss,
// undo a posting made by mistake, and the day reconciliation below.

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Inbox, RefreshCw } from 'lucide-react'
import { useConfirm } from '@/app/components/ui/ConfirmProvider'
import { confirmBankSignal, rejectBankSignal, reverseBankSignal, type PaymentRequestDTO } from '@/lib/pos/paymentRequestClient'
import { ReconcileCard } from './ReconcileCard'
import { fetchJson, MATCH_LABEL, vnd, when, type Signal } from './shared'

export function ReconcileInbox({ shopId }: { shopId: string }) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [statusFilter, setStatusFilter] = useState('')
  const [busySignal, setBusySignal] = useState<string | null>(null)
  const [assigningId, setAssigningId] = useState<string | null>(null)
  const [assignTo, setAssignTo] = useState('')
  const [assignNote, setAssignNote] = useState('')
  const signalsQ = useQuery({
    queryKey: ['bank-notify-signals', shopId, statusFilter],
    queryFn: () =>
      fetchJson<{ data: Signal[] }>(
        `/api/shops/${shopId}/bank-notify/signals?limit=100${statusFilter ? `&status=${statusFilter}` : ''}`,
      ).then((r) => r.data),
    refetchInterval: 15000,
  })
  const openRequestsQ = useQuery({
    queryKey: ['payment-requests-open', shopId],
    enabled: !!assigningId,
    queryFn: () =>
      fetchJson<{ data: PaymentRequestDTO[] }>(`/api/shops/${shopId}/payment-requests?open=1&limit=100`).then((r) => r.data),
  })

  async function actOnSignal(s: Signal, action: 'confirm' | 'reject' | 'reverse', requestId?: string, note?: string) {
    setBusySignal(s.id)
    try {
      if (action === 'confirm') {
        const r = await confirmBankSignal(shopId, s.id, requestId, note)
        toast.success(r.status === 'posted' ? `Đã ghi sổ ${vnd(s.amount)}` : (r.reason || 'Khoản này đã được ghi sổ'))
      } else if (action === 'reverse') {
        const r = await reverseBankSignal(shopId, s.id)
        toast.success(r.amount > 0 ? `Đã hoàn tác ${vnd(r.amount)}, tin chờ gán lại` : 'Đã bỏ xác nhận, tin chờ gán lại')
      } else {
        await rejectBankSignal(shopId, s.id)
        toast.success('Đã bỏ qua')
      }
      setAssigningId(null)
      queryClient.invalidateQueries({ queryKey: ['bank-notify-signals', shopId] })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusySignal(null)
    }
  }

  async function askConfirm(s: Signal, requestId?: string, note?: string) {
    const target = requestId ? (openRequestsQ.data ?? []).find((r) => r.id === requestId) : null
    const code = target
      ? (target.kind === 'order' && target.order_no ? `đơn ${target.order_no}` : target.code)
      : (s.request_order_no ? `đơn ${s.request_order_no}` : s.request_code)
    await confirm({
      title: `Ghi sổ ${vnd(s.amount)} vào ${code}?`,
      description:
        (s.match_status === 'possible_duplicate' ? 'Tin này có thể trùng với tin từ iPhone khác. ' : '') +
        'Tiền sẽ được gạch vào đơn / công nợ và cộng vào quỹ ngay. Nếu nhầm, có thể Hoàn tác.',
      confirmLabel: 'Ghi sổ',
      variant: 'success',
      onConfirm: () => actOnSignal(s, 'confirm', requestId, note),
    })
  }

  async function askReverse(s: Signal) {
    await confirm({
      title: `Hoàn tác ghi sổ ${vnd(s.amount)}${s.request_order_no ? ` khỏi đơn ${s.request_order_no}` : s.request_code ? ` khỏi ${s.request_code}` : ''}?`,
      description:
        'ONI trừ lại số đã trả của đơn / trả lại công nợ khách, trừ quỹ và lập phiếu chi cân bằng trong sổ quỹ ' +
        '(phiếu thu cũ vẫn giữ để đối chiếu). Tin quay lại hộp tin để gán đúng QR. ' +
        'Bàn/phòng đã trả sẽ không tự mở lại.',
      confirmLabel: 'Hoàn tác',
      variant: 'danger',
      onConfirm: () => actOnSignal(s, 'reverse'),
    })
  }

  return (
    <div className="space-y-6">
      <ReconcileCard shopId={shopId} />

      <section className="rounded-xl border border-slate-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h2 className="flex items-center gap-2 font-medium text-slate-800">
            <Inbox className="h-4 w-4 text-slate-500" /> Thông báo chuyển khoản từ iPhone
          </h2>
          <div className="flex items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-200 px-2 py-1 text-sm"
            >
              <option value="">Tất cả</option>
              {Object.entries(MATCH_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => signalsQ.refetch()}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
              aria-label="Tải lại"
            >
              <RefreshCw className={`h-4 w-4 ${signalsQ.isFetching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>
        {signalsQ.isLoading ? (
          <p className="p-4 text-sm text-slate-500">Đang tải…</p>
        ) : signalsQ.isError ? (
          <p className="p-4 text-sm text-rose-600">{(signalsQ.error as Error).message}</p>
        ) : (signalsQ.data ?? []).length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">Chưa có tin nào.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2">Nhận lúc</th>
                  <th className="px-4 py-2 text-right">Số tiền</th>
                  <th className="px-4 py-2">Nội dung</th>
                  <th className="px-4 py-2">Khớp</th>
                  <th className="px-4 py-2">Thiết bị</th>
                  <th className="px-4 py-2 text-right">Xử lý</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(signalsQ.data ?? []).map((s) => {
                  const m = s.match_status === 'confirmed' && s.resolved_by === 'auto'
                    ? { label: 'Tự ghi sổ', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' }
                    : MATCH_LABEL[s.match_status] ?? MATCH_LABEL.unmatched
                  return (
                    <tr key={s.id} className="align-top">
                      <td className="whitespace-nowrap px-4 py-2 text-slate-600">{when(s.received_at)}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right font-medium text-slate-900">
                        {s.parse_status === 'ok' ? vnd(s.amount) : <span className="text-rose-600">Không đọc được</span>}
                      </td>
                      <td className="max-w-md px-4 py-2 text-slate-700">
                        <p className="line-clamp-2 break-words">{s.content || s.message || '—'}</p>
                        <p className="text-xs text-slate-400">
                          {s.bank || ''} {s.account_tail ? `…${s.account_tail}` : ''} {s.occurred_at ? `· ${s.occurred_at}` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-2">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-xs ring-1 ${m.cls}`}>{m.label}</span>
                        {s.request_code && (
                          <p className="mt-1 text-xs text-slate-500">
                            {s.request_order_no ? `Đơn ${s.request_order_no}` : s.request_code}
                            {s.request_customer_name ? ` · ${s.request_customer_name}` : ''}
                          </p>
                        )}
                        {s.match_reason && <p className="mt-1 text-xs text-slate-400">{s.match_reason}</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-slate-500">{s.device_name || '—'}</td>
                      <td className="px-4 py-2 text-right">
                        {['suggested', 'unmatched', 'possible_duplicate', 'rejected'].includes(s.match_status) && s.parse_status === 'ok' && s.direction === 'in' ? (
                          assigningId === s.id ? (
                            <div className="flex min-w-56 flex-col items-end gap-1">
                              <select
                                value={assignTo}
                                onChange={(e) => setAssignTo(e.target.value)}
                                className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs"
                              >
                                <option value="">{openRequestsQ.isLoading ? 'Đang tải…' : 'Chọn QR đang mở'}</option>
                                {(openRequestsQ.data ?? []).map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {r.kind === 'order' ? `Đơn ${r.order_no}` : `${r.code} · Nợ ${r.customer_name || ''}`} · còn{' '}
                                    {vnd(Number(r.amount) - Number(r.paid_amount))}
                                  </option>
                                ))}
                              </select>
                              <input
                                value={assignNote}
                                onChange={(e) => setAssignNote(e.target.value)}
                                maxLength={200}
                                placeholder="Ghi chú (không bắt buộc)"
                                aria-label="Ghi chú khi gán QR"
                                className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs"
                              />
                              <div className="flex gap-1">
                                <button type="button" onClick={() => setAssigningId(null)} className="rounded border border-slate-200 px-2 py-1 text-xs">
                                  Huỷ
                                </button>
                                <button
                                  type="button"
                                  disabled={!assignTo || busySignal === s.id}
                                  onClick={() => askConfirm(s, assignTo, assignNote)}
                                  className="rounded bg-emerald-600 px-2 py-1 text-xs text-white disabled:opacity-50"
                                >
                                  Gán & ghi sổ
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex justify-end gap-1">
                              {s.payment_request_id && s.match_status !== 'rejected' ? (
                                <button
                                  type="button"
                                  disabled={busySignal === s.id}
                                  onClick={() => askConfirm(s)}
                                  className="rounded bg-emerald-600 px-2 py-1 text-xs text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  Xác nhận
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => { setAssignTo(s.payment_request_id ?? ''); setAssignNote(''); setAssigningId(s.id) }}
                                  className="rounded border border-emerald-300 px-2 py-1 text-xs text-emerald-700 hover:bg-emerald-50"
                                >
                                  Gán QR
                                </button>
                              )}
                              {s.match_status !== 'rejected' && <button
                                type="button"
                                disabled={busySignal === s.id}
                                onClick={() => actOnSignal(s, 'reject')}
                                className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Bỏ qua
                              </button>}
                            </div>
                          )
                        ) : s.match_status === 'confirmed' ? (
                          <button
                            type="button"
                            disabled={busySignal === s.id}
                            onClick={() => askReverse(s)}
                            className="rounded border border-rose-200 px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                          >
                            Hoàn tác
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

    </div>
  )
}
