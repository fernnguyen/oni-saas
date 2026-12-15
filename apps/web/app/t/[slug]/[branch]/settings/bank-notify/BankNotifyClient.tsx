'use client'

// iPhone Shortcut bank notifications — P2 (docs/IPHONE-SHORTCUT-PAYMENT-PLAN.md §5–8).
// Owner pairs devices with a one-time QR; everyone allowed sees the inbox of reported transfers.
// Reports are self-declared by the phone: nothing here posts money (confirmation comes in P3).

import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Smartphone, ShieldCheck, ShieldOff, Inbox, Plus, Download, Info, RefreshCw } from 'lucide-react'
import { SlideOver } from '@/app/components/ui/SlideOver'
import { EmptyState } from '@/app/components/ui/EmptyState'
import { useConfirm } from '@/app/components/ui/ConfirmProvider'
import { confirmBankSignal, rejectBankSignal, type PaymentRequestDTO } from '@/lib/pos/paymentRequestClient'

interface Props {
  shopId: string
  shopName: string
  isOwner: boolean
  templatePairUrl: string
  templateNotifyUrl: string
}

interface Device {
  id: string
  name: string
  fund_name: string | null
  bank_name: string | null
  account_tail: string
  created_at: string
  last_seen_at: string | null
  revoked_at: string | null
  suspended_at: string | null
  signal_count: number
}

interface Signal {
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
}

interface Pairing {
  pair_url: string
  qr_svg: string
  expires_at: string
  fund: { id: string; name: string; account_tail: string }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json?.error ?? 'Có lỗi xảy ra')
  return json as T
}

const vnd = (v: string | number | null) => (v === null || v === '' ? '—' : `${Number(v).toLocaleString('vi-VN')}đ`)
const when = (v: string | null) => (v ? new Date(v).toLocaleString('vi-VN', { hour12: false }) : '—')

const MATCH_LABEL: Record<string, { label: string; cls: string }> = {
  suggested: { label: 'Gợi ý khớp', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  unmatched: { label: 'Chưa khớp', cls: 'bg-slate-50 text-slate-600 ring-slate-200' },
  possible_duplicate: { label: 'Có thể trùng', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  confirmed: { label: 'Đã xác nhận', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
  rejected: { label: 'Đã bỏ qua', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
}

/** Seconds left until a GMT+7 naive timestamp ("YYYY-MM-DD HH:mm:ss") */
function secondsUntil(gmt7: string, now: number) {
  const t = Date.parse(gmt7.replace(' ', 'T') + '+07:00')
  return Number.isFinite(t) ? Math.max(0, Math.round((t - now) / 1000)) : 0
}

export function BankNotifyClient({ shopId, shopName, isOwner, templatePairUrl, templateNotifyUrl }: Props) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [pairOpen, setPairOpen] = useState(false)
  const [name, setName] = useState('')
  const [fundId, setFundId] = useState('')
  const [pairing, setPairing] = useState<Pairing | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [statusFilter, setStatusFilter] = useState('')
  const [busySignal, setBusySignal] = useState<string | null>(null)
  const [assigningId, setAssigningId] = useState<string | null>(null)
  const [assignTo, setAssignTo] = useState('')

  const devicesQ = useQuery({
    queryKey: ['bank-notify-devices', shopId],
    enabled: isOwner,
    queryFn: () => fetchJson<{ data: Device[] }>(`/api/shops/${shopId}/bank-notify/devices`).then((r) => r.data),
    refetchInterval: pairing ? 3000 : false,
  })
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

  async function actOnSignal(s: Signal, action: 'confirm' | 'reject', requestId?: string) {
    setBusySignal(s.id)
    try {
      if (action === 'confirm') {
        const r = await confirmBankSignal(shopId, s.id, requestId)
        toast.success(r.status === 'posted' ? `Đã ghi sổ ${vnd(s.amount)}` : (r.reason || 'Khoản này đã được ghi sổ'))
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

  async function askConfirm(s: Signal) {
    await confirm({
      title: `Ghi sổ ${vnd(s.amount)} vào ${s.request_code}?`,
      description:
        'Tin này do iPhone tự báo. Chỉ xác nhận khi đã thấy tiền về trong app ngân hàng. ' +
        (s.match_status === 'possible_duplicate' ? 'Lưu ý: tin có thể trùng với tin từ thiết bị khác. ' : '') +
        'Khoản tiền sẽ được gạch vào đơn / công nợ ngay.',
      confirmLabel: 'Ghi sổ',
      variant: 'success',
      onConfirm: () => actOnSignal(s, 'confirm'),
    })
  }

  const fundsQ = useQuery({
    queryKey: ['payment-funds', shopId, 'active'],
    enabled: isOwner && pairOpen,
    queryFn: () => fetchJson<{ data: Record<string, any>[] }>(`/api/shops/${shopId}/payment-funds?active=TRUE`),
  })
  const bankFunds = useMemo(
    () => (fundsQ.data?.data ?? []).filter((f) => f.type === 'bank' && String(f.account_number || '').trim()),
    [fundsQ.data],
  )
  useEffect(() => {
    if (!fundId && bankFunds[0]) setFundId(String(bankFunds[0].id))
  }, [bankFunds, fundId])

  const devices = devicesQ.data ?? []
  const activeDevices = devices.filter((d) => !d.revoked_at)
  const pairingCount = pairing ? activeDevices.length : 0

  // Countdown, and close the QR once the phone has paired (a new active device appears)
  const [baseline, setBaseline] = useState<number | null>(null)
  useEffect(() => {
    if (!pairing) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [pairing])
  useEffect(() => {
    if (pairing && baseline !== null && pairingCount > baseline) {
      toast.success('Đã kết nối iPhone')
      setPairing(null)
      setPairOpen(false)
      setBaseline(null)
    }
  }, [pairing, pairingCount, baseline])
  const secondsLeft = pairing ? secondsUntil(pairing.expires_at, now) : 0

  const createPairing = useMutation({
    mutationFn: () =>
      fetchJson<{ data: Pairing }>(`/api/shops/${shopId}/bank-notify/pairings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), fund_id: fundId }),
      }).then((r) => r.data),
    onSuccess: (p) => {
      setBaseline(activeDevices.length)
      setNow(Date.now())
      setPairing(p)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  function openPair() {
    setName(activeDevices.length ? `iPhone ${activeDevices.length + 1}` : 'iPhone chủ shop')
    setPairing(null)
    setPairOpen(true)
  }

  async function revoke(d: Device) {
    await confirm({
      title: `Thu hồi "${d.name}"?`,
      description: 'Thiết bị này sẽ không gửi được thông báo giao dịch nữa. Muốn dùng lại phải kết nối lại từ đầu.',
      confirmLabel: 'Thu hồi',
      variant: 'danger',
      onConfirm: async () => {
        try {
          await fetchJson(`/api/shops/${shopId}/bank-notify/devices/${d.id}/revoke`, { method: 'POST' })
          toast.success('Đã thu hồi thiết bị')
          queryClient.invalidateQueries({ queryKey: ['bank-notify-devices', shopId] })
        } catch (e) {
          toast.error((e as Error).message)
          throw e
        }
      },
    })
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900">
            <Smartphone className="h-5 w-5 text-orange-500" /> Thông báo giao dịch
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            iPhone của chủ shop chuyển tiếp thông báo giao dịch ngân hàng về {shopName} qua Phím tắt ONI.
          </p>
        </div>
        {isOwner && (
          <button
            type="button"
            onClick={openPair}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-medium text-white hover:bg-orange-600"
          >
            <Plus className="h-4 w-4" /> Kết nối iPhone
          </button>
        )}
      </div>

      <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          Tin từ iPhone là thông tin máy tự báo, <b>chưa được ghi sổ</b> cho tới khi có người bấm <b>Xác nhận</b> (ở đây hoặc
          trên màn QR của POS). Chỉ xác nhận khi đã thấy tiền trong app ngân hàng. Nếu SePay cũng báo cùng khoản, ONI chỉ ghi sổ
          một lần.
        </p>
      </div>

      {isOwner && (
        <section className="rounded-xl border border-slate-200 bg-white">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="font-medium text-slate-800">iPhone đã kết nối</h2>
            <span className="text-xs text-slate-500">Tối đa 5 thiết bị / chi nhánh · chỉ chủ shop quản lý</span>
          </header>
          {devicesQ.isLoading ? (
            <p className="p-4 text-sm text-slate-500">Đang tải…</p>
          ) : devicesQ.isError ? (
            <p className="p-4 text-sm text-rose-600">{(devicesQ.error as Error).message}</p>
          ) : devices.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<Smartphone className="h-6 w-6" />}
                title="Chưa có thiết bị nào"
                description="Bấm “Kết nối iPhone”, rồi quét mã QR bằng Phím tắt ONI trên iPhone nhận thông báo ngân hàng."
              />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {devices.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-medium text-slate-800">
                      {d.revoked_at ? <ShieldOff className="h-4 w-4 text-slate-400" /> : <ShieldCheck className="h-4 w-4 text-emerald-500" />}
                      {d.name}
                      {d.revoked_at && <span className="rounded bg-slate-100 px-1.5 text-xs font-normal text-slate-500">Đã thu hồi</span>}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {d.fund_name || 'Quỹ'} {d.bank_name ? `· ${d.bank_name}` : ''} · …{d.account_tail} · kết nối {when(d.created_at)} · tin gần nhất{' '}
                      {when(d.last_seen_at)} · {d.signal_count} tin
                    </p>
                  </div>
                  {!d.revoked_at && (
                    <button
                      type="button"
                      onClick={() => revoke(d)}
                      className="rounded-lg border border-rose-200 px-3 py-1.5 text-sm text-rose-600 hover:bg-rose-50"
                    >
                      Thu hồi
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h2 className="flex items-center gap-2 font-medium text-slate-800">
            <Inbox className="h-4 w-4 text-slate-500" /> Thông báo giao dịch từ iPhone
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
                  const m = MATCH_LABEL[s.match_status] ?? MATCH_LABEL.unmatched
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
                            {s.request_code}
                            {s.request_order_no ? ` · ${s.request_order_no}` : ''}
                            {s.request_customer_name ? ` · ${s.request_customer_name}` : ''}
                          </p>
                        )}
                        {s.match_reason && <p className="mt-1 text-xs text-slate-400">{s.match_reason}</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-slate-500">{s.device_name || '—'}</td>
                      <td className="px-4 py-2 text-right">
                        {['suggested', 'unmatched', 'possible_duplicate'].includes(s.match_status) && s.parse_status === 'ok' && s.direction === 'in' ? (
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
                                    {r.code} · {r.kind === 'order' ? `Đơn ${r.order_no}` : `Nợ ${r.customer_name || ''}`} · còn{' '}
                                    {vnd(Number(r.amount) - Number(r.paid_amount))}
                                  </option>
                                ))}
                              </select>
                              <div className="flex gap-1">
                                <button type="button" onClick={() => setAssigningId(null)} className="rounded border border-slate-200 px-2 py-1 text-xs">
                                  Huỷ
                                </button>
                                <button
                                  type="button"
                                  disabled={!assignTo || busySignal === s.id}
                                  onClick={() => actOnSignal(s, 'confirm', assignTo)}
                                  className="rounded bg-emerald-600 px-2 py-1 text-xs text-white disabled:opacity-50"
                                >
                                  Gán & ghi sổ
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex justify-end gap-1">
                              {s.payment_request_id ? (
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
                                  onClick={() => { setAssignTo(''); setAssigningId(s.id) }}
                                  className="rounded border border-emerald-300 px-2 py-1 text-xs text-emerald-700 hover:bg-emerald-50"
                                >
                                  Gán QR
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busySignal === s.id}
                                onClick={() => actOnSignal(s, 'reject')}
                                className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Bỏ qua
                              </button>
                            </div>
                          )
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

      <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        <h2 className="mb-2 font-medium text-slate-800">Cài Phím tắt ONI trên iPhone</h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>
            Tải 2 Phím tắt mẫu của ONI:{' '}
            {templatePairUrl ? (
              <a className="text-orange-600 underline" href={templatePairUrl} target="_blank" rel="noreferrer">
                <Download className="mr-1 inline h-3.5 w-3.5" />ONI – Kết nối iPhone
              </a>
            ) : (
              <b>ONI – Kết nối iPhone</b>
            )}{' '}
            và{' '}
            {templateNotifyUrl ? (
              <a className="text-orange-600 underline" href={templateNotifyUrl} target="_blank" rel="noreferrer">
                <Download className="mr-1 inline h-3.5 w-3.5" />ONI – Gửi thông báo giao dịch
              </a>
            ) : (
              <b>ONI – Gửi thông báo giao dịch</b>
            )}
            .
          </li>
          <li>Ở máy tính, bấm “Kết nối iPhone”. Trên iPhone, chạy “ONI – Kết nối iPhone” và quét mã QR (không quét bằng Camera).</li>
          <li>
            Trong ứng dụng Phím tắt › Tự động hoá, tạo “Khi tôi nhận được thông báo từ” ứng dụng ngân hàng, chọn chạy ngay, và gọi
            “ONI – Gửi thông báo giao dịch”.
          </li>
          <li>Không dán khoá thiết bị vào nơi khác. Mất máy hoặc đổi máy: thu hồi thiết bị ở trang này.</li>
        </ol>
      </section>

      <SlideOver
        open={pairOpen}
        onClose={() => {
          setPairOpen(false)
          setPairing(null)
        }}
        title="Kết nối iPhone nhận thông báo giao dịch"
        width={460}
      >
        {!pairing ? (
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="text-slate-600">Tên thiết bị</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={64}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
              />
            </label>
            <label className="block text-sm">
              <span className="text-slate-600">Tài khoản nhận tiền (thông báo phải từ đúng tài khoản này)</span>
              <select
                value={fundId}
                onChange={(e) => setFundId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
              >
                {bankFunds.length === 0 && <option value="">Chưa có quỹ ngân hàng có số tài khoản</option>}
                {bankFunds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} · {f.bank_name || ''} …{String(f.account_number).slice(-4)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!name.trim() || !fundId || createPairing.isPending}
              onClick={() => createPairing.mutate()}
              className="w-full rounded-lg bg-orange-500 px-4 py-2 text-sm font-medium text-white hover:bg-orange-600 disabled:opacity-50"
            >
              {createPairing.isPending ? 'Đang tạo…' : 'Tạo mã kết nối'}
            </button>
          </div>
        ) : secondsLeft > 0 ? (
          <div className="space-y-3 text-center">
            <div
              className="mx-auto w-64 rounded-xl border border-slate-200 bg-white p-3 [&>svg]:h-auto [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: pairing.qr_svg }}
            />
            <p className="text-sm text-slate-700">
              Mở <b>ONI – Kết nối iPhone</b> trên iPhone và quét mã này.
            </p>
            <p className="text-xs text-slate-500">
              Dùng một lần · tài khoản …{pairing.fund.account_tail} · còn {Math.floor(secondsLeft / 60)}:
              {String(secondsLeft % 60).padStart(2, '0')}
            </p>
            <p className="text-xs text-slate-400">Không chụp hay gửi mã này cho người khác.</p>
          </div>
        ) : (
          <div className="space-y-3 text-center text-sm text-slate-600">
            <p>Mã đã hết hạn.</p>
            <button
              type="button"
              onClick={() => setPairing(null)}
              className="rounded-lg border border-slate-200 px-4 py-2 hover:bg-slate-50"
            >
              Tạo mã mới
            </button>
          </div>
        )}
      </SlideOver>
    </div>
  )
}
