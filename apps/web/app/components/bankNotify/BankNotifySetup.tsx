'use client'

// iPhone transfer notices: setup inside Settings › Đối soát tự động (shown when the shop chose iPhone over SePay).
// Owner connects iPhones with a one-time QR, chooses auto-post or manual approval, resumes / revokes devices.

import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Smartphone, ShieldCheck, ShieldOff, ShieldAlert, Plus, Download, Zap, Hand } from 'lucide-react'
import QRCode from 'qrcode'
import { SlideOver } from '@/app/components/ui/SlideOver'
import { EmptyState } from '@/app/components/ui/EmptyState'
import { useConfirm } from '@/app/components/ui/ConfirmProvider'
import {
  fetchJson, secondsUntil, settingsKey, useSettingsQueryFn, vnd, when,
  type BankNotifySettingsDTO, type Device, type Pairing,
} from './shared'

interface Props {
  shopId: string
  isOwner: boolean
  /** Where the reconciliation page lives, for the hint under the device list */
  reconcileHref?: string
}

// Signed templates built by scripts/shortcuts/build_shortcuts.py and served from public/shortcuts.
// An iCloud link in NEXT_PUBLIC_ONI_SHORTCUT_* (a template rebuilt on an iPhone) takes precedence.
const templatePairUrl = process.env.NEXT_PUBLIC_ONI_SHORTCUT_PAIR_URL || '/api/public/shortcuts/oni-ket-noi-iphone'
const templateNotifyUrl = process.env.NEXT_PUBLIC_ONI_SHORTCUT_NOTIFY_URL || '/api/public/shortcuts/oni-gui-thong-bao-chuyen-khoan'

/** QR of a download link, so the owner can open it on the iPhone from a computer screen */
function DownloadQr({ href, label }: { href: string; label: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    const abs = new URL(href, window.location.origin).toString()
    QRCode.toDataURL(abs, { margin: 1, width: 240, errorCorrectionLevel: 'M' }).then(setSrc).catch(() => setSrc(''))
  }, [href])
  return (
    <a href={href} className="flex w-36 flex-col items-center gap-1 rounded-xl border border-slate-200 p-2 text-center hover:border-orange-300">
      {src ? <img src={src} alt={`Mã QR tải ${label}`} className="h-28 w-28" /> : <span className="h-28 w-28 animate-pulse rounded bg-slate-100" />}
      <span className="text-xs font-medium text-slate-700">{label}</span>
    </a>
  )
}

export function BankNotifySetup({ shopId, isOwner, reconcileHref }: Props) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [pairOpen, setPairOpen] = useState(false)
  const [name, setName] = useState('')
  const [fundId, setFundId] = useState('')
  const [pairing, setPairing] = useState<Pairing | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [maxDraft, setMaxDraft] = useState('')

  const settingsQ = useQuery({ queryKey: settingsKey(shopId), queryFn: useSettingsQueryFn(shopId) })
  const settings = settingsQ.data
  useEffect(() => {
    if (settings) setMaxDraft(String(settings.auto_max_amount))
  }, [settings])
  const saveSettings = useMutation({
    mutationFn: (v: Partial<BankNotifySettingsDTO>) =>
      fetchJson<{ data: BankNotifySettingsDTO }>(`/api/shops/${shopId}/bank-notify/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(v),
      }).then((r) => r.data),
    onSuccess: (v) => {
      queryClient.setQueryData(settingsKey(shopId), (old: BankNotifySettingsDTO | undefined) => ({ ...old, ...v }))
      toast.success(v.auto_post ? 'Đã bật tự ghi sổ' : 'Đã chuyển sang duyệt tay')
    },
    onError: (e: Error) => toast.error(e.message),
  })
  function toggleAuto() {
    if (!settings) return
    saveSettings.mutate({ auto_post: !settings.auto_post, auto_max_amount: settings.auto_max_amount })
  }
  function saveMax() {
    if (!settings) return
    const v = Number(String(maxDraft).replace(/[^\d]/g, ''))
    if (!v || v === settings.auto_max_amount) return
    saveSettings.mutate({ auto_post: settings.auto_post, auto_max_amount: v })
  }

  const devicesQ = useQuery({
    queryKey: ['bank-notify-devices', shopId],
    enabled: isOwner,
    queryFn: () => fetchJson<{ data: Device[] }>(`/api/shops/${shopId}/bank-notify/devices`).then((r) => r.data),
    refetchInterval: pairing ? 3000 : false,
  })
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
      description: 'Thiết bị này sẽ không gửi được thông báo chuyển khoản nữa. Muốn dùng lại phải kết nối lại từ đầu.',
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

  async function resume(d: Device) {
    await confirm({
      title: `Mở khoá "${d.name}"?`,
      description:
        `ONI đã tạm khoá máy này: ${d.suspended_reason || 'hoạt động bất thường'}. ` +
        'Chỉ mở khoá khi bạn biết vì sao (ví dụ Phím tắt bị lỗi và đã sửa). Nếu nghi máy bị người khác dùng, hãy Thu hồi.',
      confirmLabel: 'Mở khoá',
      onConfirm: async () => {
        try {
          await fetchJson(`/api/shops/${shopId}/bank-notify/devices/${d.id}/resume`, { method: 'POST' })
          toast.success('Đã mở khoá thiết bị')
          queryClient.invalidateQueries({ queryKey: ['bank-notify-devices', shopId] })
          queryClient.invalidateQueries({ queryKey: ['bank-notify-report', shopId] })
        } catch (e) {
          toast.error((e as Error).message)
          throw e
        }
      },
    })
  }

  return (
    <div className="space-y-4">
      <section
        className={`flex flex-wrap items-start gap-4 rounded-xl border p-4 ${
          settings?.auto_post === false ? 'border-slate-200 bg-white' : 'border-emerald-200 bg-emerald-50/60'
        }`}
      >
        <div className="flex min-w-0 flex-1 gap-3">
          {settings?.auto_post === false
            ? <Hand className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" />
            : <Zap className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />}
          <div className="min-w-0 text-sm">
            <p className="font-medium text-slate-900">
              {settings?.auto_post === false ? 'Duyệt tay' : 'Tự ghi sổ'}
            </p>
            {settings?.auto_post === false ? (
              <p className="mt-0.5 text-slate-600">Mọi giao dịch chờ người bấm <b>Xác nhận</b> (ở Tài chính › Đối soát chuyển khoản hoặc trên màn QR của POS).</p>
            ) : (
              <p className="mt-0.5 text-slate-600">
                Tiền vào đúng mã ONI của một QR đang mở, tối đa{' '}
                {isOwner ? (
                  <input
                    inputMode="numeric"
                    value={maxDraft ? Number(maxDraft.replace(/[^\d]/g, '') || 0).toLocaleString('vi-VN') : ''}
                    onChange={(e) => setMaxDraft(e.target.value.replace(/[^\d]/g, ''))}
                    onBlur={saveMax}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                    className="mx-0.5 w-28 rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-right text-sm font-semibold text-slate-900"
                    aria-label="Ngưỡng tự ghi sổ mỗi giao dịch"
                  />
                ) : (
                  <b>{vnd(settings?.auto_max_amount ?? 10000000)}</b>
                )}
                {isOwner ? 'đ' : ''} mỗi giao dịch, được ghi sổ ngay. Còn lại chờ xác nhận.
              </p>
            )}
          </div>
        </div>
        {isOwner ? (
          <button
            type="button"
            role="switch"
            aria-checked={settings?.auto_post !== false}
            aria-label="Tự ghi sổ"
            disabled={!settings || saveSettings.isPending}
            onClick={toggleAuto}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
              settings?.auto_post === false ? 'bg-slate-300' : 'bg-emerald-500'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                settings?.auto_post === false ? 'translate-x-0.5' : 'translate-x-5'
              }`}
            />
          </button>
        ) : (
          <span className="text-xs text-slate-500">Chỉ chủ shop đổi được</span>
        )}
      </section>

      {isOwner ? (
        <section className="rounded-xl border border-slate-200 bg-white">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <div>
              <h3 className="font-medium text-slate-800">iPhone đã kết nối</h3>
              <p className="text-xs text-slate-500">Tối đa 5 thiết bị / chi nhánh · chỉ chủ shop quản lý</p>
            </div>
            <button
              type="button"
              onClick={openPair}
              className="inline-flex items-center gap-2 rounded-lg bg-orange-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-orange-600"
            >
              <Plus className="h-4 w-4" /> Kết nối iPhone
            </button>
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
                      {d.revoked_at ? <ShieldOff className="h-4 w-4 text-slate-400" />
                        : d.suspended_at ? <ShieldAlert className="h-4 w-4 text-rose-500" />
                        : <ShieldCheck className="h-4 w-4 text-emerald-500" />}
                      {d.name}
                      {d.revoked_at && <span className="rounded bg-slate-100 px-1.5 text-xs font-normal text-slate-500">Đã thu hồi</span>}
                      {!d.revoked_at && d.suspended_at && (
                        <span className="rounded bg-rose-50 px-1.5 text-xs font-normal text-rose-600 ring-1 ring-rose-200">Tạm khoá</span>
                      )}
                    </p>
                    {!d.revoked_at && d.suspended_at && (
                      <p className="mt-0.5 text-xs text-rose-600">
                        Tạm khoá lúc {when(d.suspended_at)}: {d.suspended_reason || 'hoạt động bất thường'}. Máy không gửi được tin cho tới khi mở khoá.
                      </p>
                    )}
                    <p className="mt-0.5 text-xs text-slate-500">
                      {d.fund_name || 'Quỹ'} {d.bank_name ? `· ${d.bank_name}` : ''} · …{d.account_tail} · kết nối {when(d.created_at)} · tin gần nhất{' '}
                      {when(d.last_seen_at)} · {d.signal_count} tin
                    </p>
                  </div>
                  {!d.revoked_at && (
                    <div className="flex gap-2">
                    {d.suspended_at && isOwner && (
                      <button
                        type="button"
                        onClick={() => resume(d)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
                      >
                        Mở khoá
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => revoke(d)}
                      className="rounded-lg border border-rose-200 px-3 py-1.5 text-sm text-rose-600 hover:bg-rose-50"
                    >
                      Thu hồi
                    </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500">
          Chỉ chủ shop kết nối và quản lý iPhone.
        </p>
      )}
      {reconcileHref && (
        <p className="text-xs text-slate-500">
          Xem và xử lý các thông báo đã nhận ở{' '}
          <a href={reconcileHref} className="font-medium text-orange-600 hover:underline">Tài chính › Đối soát chuyển khoản</a>.
        </p>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        <h3 className="mb-2 font-medium text-slate-800">Cài Phím tắt ONI trên iPhone</h3>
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
                <Download className="mr-1 inline h-3.5 w-3.5" />ONI – Gửi thông báo chuyển khoản
              </a>
            ) : (
              <b>ONI – Gửi thông báo chuyển khoản</b>
            )}
            .
          </li>
          <li>Ở máy tính, bấm “Kết nối iPhone”. Trên iPhone, chạy “ONI – Kết nối iPhone” và quét mã QR (không quét bằng Camera).</li>
          <li>
            Trong ứng dụng Phím tắt › Tự động hoá, tạo “Khi tôi nhận được thông báo từ” ứng dụng ngân hàng, chọn chạy ngay, và gọi
            “ONI – Gửi thông báo chuyển khoản”.
          </li>
          <li>Không dán khoá thiết bị vào nơi khác. Mất máy hoặc đổi máy: thu hồi thiết bị ở mục iPhone đã kết nối.</li>
        </ol>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <DownloadQr href={templatePairUrl} label="ONI – Kết nối iPhone" />
          <DownloadQr href={templateNotifyUrl} label="ONI – Gửi thông báo chuyển khoản" />
          <p className="max-w-xs text-xs text-slate-500">
            Đang xem trên máy tính? Mở Camera iPhone quét từng mã để tải Phím tắt, rồi bấm “Thêm phím tắt”.
          </p>
        </div>
      </section>

      <SlideOver
        open={pairOpen}
        onClose={() => {
          setPairOpen(false)
          setPairing(null)
        }}
        title="Kết nối iPhone nhận thông báo chuyển khoản"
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
