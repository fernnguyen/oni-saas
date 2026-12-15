'use client'

// iPhone setup as a 3-step wizard (Next / Back), written for owners who rarely use the Shortcuts app.
// One Shortcut does everything: the first ▶ connects the iPhone (pairing link copied or QR scanned) and sends ONI's
// connection test; its attached automation then forwards bank notifications. Step 2 turns green when the test arrives
// (a connected device with last_seen_at, see CONNECTION_TEST_MESSAGE on the server).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, CheckCircle2, Download, Loader2, Plus, Search } from 'lucide-react'
import QRCode from 'qrcode'
import type { Device } from './shared'

// Signed template built by scripts/shortcuts/build_shortcuts.py and served from public/shortcuts (next.config.mjs
// names the download). An iCloud link in NEXT_PUBLIC_ONI_SHORTCUT_NOTIFY_URL takes precedence.
const templateUrl = process.env.NEXT_PUBLIC_ONI_SHORTCUT_NOTIFY_URL || '/shortcuts/oni-gui-thong-bao-chuyen-khoan.shortcut'
const NAME = 'ONI – Gửi thông báo chuyển khoản'
const STEPS = ['Tải phím tắt', 'Chọn ngân hàng và kết nối', 'Bật tự động gửi'] as const
const WAIT_MS = 5 * 60 * 1000

/** QR of the download link, so the owner can open it on the iPhone from a computer screen */
function DownloadQr({ href }: { href: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    const abs = new URL(href, window.location.origin).toString()
    QRCode.toDataURL(abs, { margin: 1, width: 240, errorCorrectionLevel: 'M' }).then(setSrc).catch(() => setSrc(''))
  }, [href])
  return (
    <a href={href} className="flex w-44 flex-col items-center gap-1 rounded-xl border border-slate-200 bg-white p-2 text-center hover:border-orange-300">
      {src ? <img src={src} alt={`Mã QR tải ${NAME}`} className="h-32 w-32" /> : <span className="h-32 w-32 animate-pulse rounded bg-slate-100" />}
      <span className="text-xs font-medium text-slate-700">
        <Download className="mr-1 inline h-3 w-3" />
        {NAME}
      </span>
    </a>
  )
}

/** Screenshot of the iPhone screen for a step (public/guide/bank-notify), opens full size on click */
function Shot({ src, alt }: { src: string; alt: string }) {
  return (
    <a href={src} target="_blank" rel="noreferrer" className="mt-2 block w-full max-w-sm">
      <img src={src} alt={alt} loading="lazy" className="w-full rounded-lg border border-slate-200 shadow-sm" />
    </a>
  )
}

/** Name of a button or option as it appears on the iPhone */
const Ui = ({ children }: { children: ReactNode }) => <b className="font-semibold text-slate-900">“{children}”</b>

interface Props {
  devices: Device[]
  isOwner: boolean
  onPair: () => void
  refreshDevices: () => void
  reconcileHref?: string
}

export function ShortcutGuide({ devices, isOwner, onPair, refreshDevices, reconcileHref }: Props) {
  const active = devices.filter((d) => !d.revoked_at && !d.suspended_at)
  // Connected and the connection test (or a notice) has reached ONI
  const tested = active.find((d) => d.last_seen_at)
  const [step, setStep] = useState(() => (tested ? 2 : 0))

  // While on step 2, refresh the device list until the test arrives
  const refreshRef = useRef(refreshDevices)
  refreshRef.current = refreshDevices
  const waiting = step === 1 && !tested
  useEffect(() => {
    if (!waiting) return
    const poll = setInterval(() => refreshRef.current(), 3000)
    const stop = setTimeout(() => clearInterval(poll), WAIT_MS)
    return () => { clearInterval(poll); clearTimeout(stop) }
  }, [waiting])

  const done = [step > 0, !!tested, false]
  const canNext = step === 0 || (step === 1 && !!tested)

  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <h3 className="font-semibold text-slate-800">Cài đặt trên iPhone của chủ shop (làm 1 lần, khoảng 3 phút)</h3>
      <p className="mt-1 text-sm text-slate-600">Cần iPhone đã cài app ngân hàng và bật thông báo của app đó.</p>

      {/* Progress */}
      <ol className="my-4 flex flex-wrap items-center gap-2">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setStep(i)}
              className={`flex items-center gap-2 rounded-full px-3 py-1 text-sm ${
                i === step ? 'bg-orange-500 text-white' : done[i] ? 'bg-emerald-100 text-emerald-800' : 'bg-white text-slate-600 ring-1 ring-slate-200'
              }`}
            >
              {done[i] && i !== step ? <CheckCircle2 className="h-4 w-4" /> : <span className="font-semibold">{i + 1}</span>}
              {label}
            </button>
            {i < STEPS.length - 1 && <span className="h-px w-6 bg-slate-300" />}
          </li>
        ))}
      </ol>

      <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        {step === 0 && (
          <div className="space-y-3">
            <p>
              Tải phím tắt <Ui>{NAME}</Ui> về iPhone. Đang xem trên máy tính: mở <Ui>Camera</Ui> của iPhone quét mã dưới đây. Đang xem trên iPhone:
              chạm vào ô dưới đây.
            </p>
            <DownloadQr href={templateUrl} />
            <p>
              App Phím tắt mở ra và hỏi có thêm không: chạm <Ui>Thêm phím tắt</Ui>.
            </p>
            <Shot src="/guide/bank-notify/01-them-phim-tat.jpg" alt="Màn hình “Thêm phím tắt” của ONI – Gửi thông báo chuyển khoản" />
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            <ol className="list-[lower-alpha] space-y-2 pl-5">
              <li>
                Trong app <Ui>Phím tắt</Ui>, chạm dấu <b>…</b> ở góc ô <Ui>{NAME}</Ui> để mở phím tắt.
              </li>
              <li>
                Ở dòng trên cùng <Ui>Khi tôi nhận được thông báo từ</Ui>, chạm chỗ chọn ứng dụng, chọn app ngân hàng của bạn (ví dụ VCB Digibank,
                Agribank Plus, TPBank Mobile), chạm <Ui>Xong</Ui>. Nhiều app ngân hàng: chạm dấu <b>+</b> cạnh tên app để thêm.
                <div className="flex flex-wrap gap-3">
                  <Shot src="/guide/bank-notify/02-chon-ngan-hang.jpg" alt="Dòng “Khi tôi nhận được thông báo từ Ứng dụng”: chạm “Ứng dụng” để chọn app ngân hàng" />
                  <Shot src="/guide/bank-notify/02b-danh-sach-app.jpg" alt="Danh sách ứng dụng: chọn app ngân hàng, ví dụ VCB Digibank" />
                </div>
              </li>
              <li>
                Trên trang này, bấm{' '}
                {isOwner ? (
                  <button type="button" onClick={onPair} className="inline-flex items-center gap-1 rounded-md bg-orange-500 px-2 py-0.5 text-xs font-medium text-white hover:bg-orange-600">
                    <Plus className="h-3 w-3" /> Kết nối iPhone
                  </button>
                ) : (
                  <b>Kết nối iPhone</b>
                )}{' '}
                và chọn tài khoản nhận tiền. Màn hình hiện mã QR. Nếu bạn đang mở trang này trên chính iPhone đó, bấm <b>Sao chép link kết nối</b>{' '}
                thay vì quét.
              </li>
              <li>
                Trong phím tắt, bấm nút <b>▶</b> ở góc dưới. Lần đầu iPhone hỏi quyền Camera hoặc quyền dán, và hỏi cho phép kết nối vào trang
                <Ui>….oni.vn</Ui> của shop: chạm <Ui>Cho phép</Ui>, rồi quét mã QR trên màn hình máy tính.
                <Shot src="/guide/bank-notify/02d-cho-phep-ket-noi.jpg" alt="Hộp hỏi cho phép phím tắt kết nối vào trang …oni.vn của shop: chạm “Cho phép”" />
              </li>
              <li>
                iPhone hỏi <Ui>Cho phép … gửi 1 mục văn bản đến …oni.vn?</Ui>: chạm <Ui>Luôn cho phép</Ui>. Nếu chọn “Cho phép một lần”, mỗi lần có
                chuyển khoản iPhone sẽ dừng lại để hỏi. Không chụp hay gửi màn hình này cho ai: nó hiện khoá của iPhone.
                <Shot src="/guide/bank-notify/02c-luon-cho-phep.jpg" alt="Hộp xin quyền gửi văn bản: chạm “Luôn cho phép”" />
              </li>
              <li>
                iPhone hiện <Ui>Kết nối thành công</Ui>, và bước này trên trang chuyển màu xanh. iPhone đã từng kết nối với ONI thì phím tắt bỏ qua
                bước quét mã và báo thành công luôn.
              </li>
            </ol>
            {tested ? (
              <p className="rounded-lg bg-emerald-100 px-3 py-2 font-medium text-emerald-800">
                Kết nối thành công: ONI đã nhận tin thử từ “{tested.name}”.
              </p>
            ) : (
              <p className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin" /> Đang chờ iPhone gửi tin thử…
              </p>
            )}
            <p className="text-xs text-slate-500">
              iPhone báo “Chưa kết nối được ONI”: đọc lý do trên màn hình, bấm OK rồi quét mã mới (bấm lại Kết nối iPhone để lấy mã).
            </p>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <ol className="list-[lower-alpha] space-y-2 pl-5">
              <li>
                Mở phím tắt <Ui>{NAME}</Ui>. Phía trên có dòng <Ui>Mục tự động hóa bị tắt</Ui>: đây là bình thường.
                <Shot src="/guide/bank-notify/03a-tu-dong-hoa-tat.jpg" alt="Dòng “Mục tự động hóa bị tắt” phía trên “Khi tôi nhận được thông báo từ VCB Digibank”" />
              </li>
              <li>
                Chạm <b>nút mũi tên tròn ›</b> ngay cạnh tên app ngân hàng. Hiện ra 2 công tắc: bật <Ui>Tự động hóa</Ui> (màu xanh), tắt{' '}
                <Ui>Thông báo</Ui>. Chạm <Ui>Xong</Ui>.
                <Shot src="/guide/bank-notify/03b-bat-tu-dong-hoa.jpg" alt="Công tắc “Tự động hóa” bật, “Thông báo” tắt" />
              </li>
              <li>
                Chuyển thử một khoản nhỏ vào tài khoản đã chọn. Vài giây sau, khoản tiền hiện ở{' '}
                {reconcileHref ? (
                  <a href={reconcileHref} className="font-medium text-orange-600 hover:underline">Tài chính › Đối soát chuyển khoản</a>
                ) : (
                  'Tài chính › Đối soát chuyển khoản'
                )}
                .
              </li>
            </ol>
            <details className="text-xs text-slate-500">
              <summary className="cursor-pointer font-medium text-slate-600">
                Không thấy dòng “Khi tôi nhận được thông báo từ” (iOS cũ), hoặc ngân hàng chỉ gửi SMS?
              </summary>
              <ol className="mt-1 list-decimal space-y-1 pl-5">
                <li>Trong app <Ui>Phím tắt</Ui>, chạm tab <Ui>Tự động hoá</Ui> ở dưới cùng, rồi chạm dấu <Ui>+</Ui>.</li>
                <li>
                  Chọn <Ui>Thông báo</Ui> rồi chọn app ngân hàng (ngân hàng gửi SMS: chọn <Ui>Tin nhắn</Ui>, người gửi là tên ngân hàng, nội dung chứa
                  dấu <b>+</b>). Chọn <Ui>Chạy ngay</Ui>, tắt <Ui>Thông báo khi chạy</Ui>, chạm <Ui>Tiếp</Ui>.
                </li>
                <li>
                  Ở ô <Search className="inline h-3 w-3" /> <Ui>Tìm kiếm</Ui> cuối màn hình, gõ <b>chạy phím tắt</b>, chạm <Ui>Chạy phím tắt</Ui>, chọn{' '}
                  <Ui>{NAME}</Ui>. Ở <Ui>Đầu vào</Ui> chọn thông báo (hoặc tin nhắn), chạm <Ui>Xong</Ui>.
                </li>
              </ol>
            </details>
          </div>
        )}

        <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0}
            className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-slate-600 hover:bg-slate-50 disabled:invisible"
          >
            <ArrowLeft className="h-4 w-4" /> Quay lại
          </button>
          <span className="text-xs text-slate-400">Bước {step + 1}/{STEPS.length}</span>
          {step < STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => s + 1)}
              disabled={!canNext}
              className="inline-flex items-center gap-1 rounded-lg bg-orange-500 px-4 py-1.5 font-medium text-white hover:bg-orange-600 disabled:opacity-50"
            >
              {step === 0 ? 'Đã thêm phím tắt, tiếp' : 'Tiếp'} <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 text-emerald-700">
              <CheckCircle2 className="h-4 w-4" /> Xong
            </span>
          )}
        </div>
      </div>

      <p className="mt-3 text-xs text-slate-500">
        Không gửi tệp ONI/device.txt trên iPhone cho ai. Mất máy hoặc đổi máy: thu hồi iPhone ở danh sách “iPhone đã kết nối”, rồi làm lại bước 2 trên máy mới.
      </p>
    </section>
  )
}
