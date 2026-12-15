'use client'

// Step-by-step setup of the ONI Shortcuts on the owner's iPhone, written for people who rarely use the Shortcuts app.
// Steps 2 and 4 show live status: a connected iPhone, and the connection test the Shortcut sends when run by hand
// (ONI answers it and records only the time, see CONNECTION_TEST_MESSAGE on the server).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, Circle, Download, Loader2, Plus, Search } from 'lucide-react'
import QRCode from 'qrcode'
import type { Device } from './shared'

// Signed templates built by scripts/shortcuts/build_shortcuts.py and served from public/shortcuts.
// An iCloud link in NEXT_PUBLIC_ONI_SHORTCUT_* (a template rebuilt on an iPhone) takes precedence.
const templatePairUrl = process.env.NEXT_PUBLIC_ONI_SHORTCUT_PAIR_URL || '/api/public/shortcuts/oni-ket-noi-iphone'
const templateNotifyUrl = process.env.NEXT_PUBLIC_ONI_SHORTCUT_NOTIFY_URL || '/api/public/shortcuts/oni-gui-thong-bao-chuyen-khoan'
const PAIR_NAME = 'ONI – Kết nối iPhone'
const NOTIFY_NAME = 'ONI – Gửi thông báo chuyển khoản'
const TEST_WAIT_MS = 3 * 60 * 1000

/** QR of a download link, so the owner can open it on the iPhone from a computer screen */
function DownloadQr({ href, label }: { href: string; label: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    const abs = new URL(href, window.location.origin).toString()
    QRCode.toDataURL(abs, { margin: 1, width: 240, errorCorrectionLevel: 'M' }).then(setSrc).catch(() => setSrc(''))
  }, [href])
  return (
    <a href={href} className="flex w-40 flex-col items-center gap-1 rounded-xl border border-slate-200 bg-white p-2 text-center hover:border-orange-300">
      {src ? <img src={src} alt={`Mã QR tải ${label}`} className="h-28 w-28" /> : <span className="h-28 w-28 animate-pulse rounded bg-slate-100" />}
      <span className="text-xs font-medium text-slate-700">
        <Download className="mr-1 inline h-3 w-3" />
        {label}
      </span>
    </a>
  )
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className={`rounded-xl border p-4 ${done ? 'border-emerald-200 bg-emerald-50/40' : 'border-slate-200 bg-white'}`}>
      <div className="mb-2 flex items-center gap-2">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${done ? 'bg-emerald-500 text-white' : 'bg-orange-100 text-orange-700'}`}>
          {done ? <CheckCircle2 className="h-4 w-4" /> : n}
        </span>
        <h4 className="font-semibold text-slate-800">{title}</h4>
        {done && <span className="text-xs font-medium text-emerald-700">Đã xong</span>}
      </div>
      <div className="space-y-2 pl-9 text-sm text-slate-700">{children}</div>
    </li>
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
  const connected = active.length > 0

  // Step 4: wait for a connection test, i.e. a device's last_seen_at moving past what it was when the owner started
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState<Device | null>(null)
  const baseline = useRef<Record<string, string>>({})
  const refreshRef = useRef(refreshDevices)
  refreshRef.current = refreshDevices
  function startTest() {
    baseline.current = Object.fromEntries(active.map((d) => [d.id, d.last_seen_at || '']))
    setTested(null)
    setTesting(true)
  }
  useEffect(() => {
    if (!testing) return
    const poll = setInterval(() => refreshRef.current(), 3000)
    const stop = setTimeout(() => setTesting(false), TEST_WAIT_MS)
    return () => { clearInterval(poll); clearTimeout(stop) }
  }, [testing])
  useEffect(() => {
    if (!testing) return
    const hit = active.find((d) => (d.last_seen_at || '') > (baseline.current[d.id] ?? ''))
    if (hit) {
      setTested(hit)
      setTesting(false)
    }
  }, [testing, active])

  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <h3 className="font-semibold text-slate-800">Cài đặt trên iPhone của chủ shop (làm 1 lần, khoảng 5 phút)</h3>
      <p className="mb-3 mt-1 text-sm text-slate-600">
        Làm lần lượt 4 bước. Cần iPhone đã cài app ngân hàng và bật thông báo của app đó. Máy tính và iPhone mở cùng lúc sẽ dễ làm hơn.
      </p>
      <ol className="space-y-3">
        <Step n={1} title="Tải 2 Phím tắt của ONI về iPhone">
          <p>
            Trên máy tính: mở <Ui>Camera</Ui> của iPhone, quét lần lượt 2 mã dưới đây. Trên iPhone: chạm thẳng vào 2 ô dưới đây.
          </p>
          <div className="flex flex-wrap gap-3">
            <DownloadQr href={templatePairUrl} label={PAIR_NAME} />
            <DownloadQr href={templateNotifyUrl} label={NOTIFY_NAME} />
          </div>
          <p>
            iPhone mở app Phím tắt và hỏi có thêm không: chạm <Ui>Thêm phím tắt</Ui>. Làm như vậy cho cả 2 Phím tắt.
          </p>
        </Step>

        <Step n={2} title="Kết nối iPhone với ONI" done={connected}>
          <ol className="list-[lower-alpha] space-y-1 pl-5">
            <li>
              Trên trang này, bấm{' '}
              {isOwner ? (
                <button type="button" onClick={onPair} className="inline-flex items-center gap-1 rounded-md bg-orange-500 px-2 py-0.5 text-xs font-medium text-white hover:bg-orange-600">
                  <Plus className="h-3 w-3" /> Kết nối iPhone
                </button>
              ) : (
                <b>Kết nối iPhone</b>
              )}
              , chọn tài khoản ngân hàng nhận tiền. Màn hình hiện một mã QR.
            </li>
            <li>Trên iPhone, mở app <Ui>Phím tắt</Ui>, chạm vào <Ui>{PAIR_NAME}</Ui>.</li>
            <li>
              iPhone hỏi quyền dùng Camera, chạm <Ui>Cho phép</Ui>, rồi đưa camera vào mã QR trên màn hình. Không quét bằng app Camera thường.
            </li>
            <li>iPhone báo <Ui>Đã kết nối ONI</Ui>, trang này tự hiện iPhone trong danh sách “iPhone đã kết nối”.</li>
          </ol>
          {connected && <p className="text-emerald-700">Đã có iPhone kết nối: {active.map((d) => d.name).join(', ')}.</p>}
        </Step>

        <Step n={3} title="Chọn app ngân hàng và bật tự động gửi">
          <ol className="list-[lower-alpha] space-y-1 pl-5">
            <li>
              Trong app <Ui>Phím tắt</Ui>, chạm vào dấu <b>…</b> ở góc ô <Ui>{NOTIFY_NAME}</Ui> để mở Phím tắt.
            </li>
            <li>
              Ở dòng trên cùng <Ui>Khi tôi nhận được thông báo từ</Ui>, chạm chỗ chọn ứng dụng, chọn app ngân hàng của bạn (ví dụ VCB Digibank, Agribank
              Plus, TPBank Mobile), chạm <Ui>Xong</Ui>. Có nhiều app ngân hàng: chạm dấu <b>+</b> cạnh tên app để thêm.
            </li>
            <li>
              Dòng báo tự động hoá đang tắt: chạm vào để bật, chọn <Ui>Chạy ngay</Ui> và tắt <Ui>Thông báo khi chạy</Ui>.
            </li>
            <li>Chạm <Ui>Xong</Ui>.</li>
          </ol>
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer font-medium text-slate-600">Không thấy dòng “Khi tôi nhận được thông báo từ” (iOS cũ)? Tạo tự động hoá bằng tay</summary>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>Trong app <Ui>Phím tắt</Ui>, chạm tab <Ui>Tự động hoá</Ui> ở dưới cùng, rồi chạm dấu <Ui>+</Ui>.</li>
              <li>Chọn <Ui>Thông báo</Ui> (chuông đỏ), chọn app ngân hàng, chọn <Ui>Chạy ngay</Ui>, tắt <Ui>Thông báo khi chạy</Ui>, chạm <Ui>Tiếp</Ui>.</li>
              <li>
                Ở ô <Search className="inline h-3 w-3" /> <Ui>Tìm kiếm</Ui> cuối màn hình, gõ <b>chạy phím tắt</b>, chạm <Ui>Chạy phím tắt</Ui>, chọn{' '}
                <Ui>{NOTIFY_NAME}</Ui>. Ở <Ui>Đầu vào</Ui> chọn <Ui>Thông báo</Ui>, chạm <Ui>Xong</Ui>.
              </li>
            </ol>
          </details>
          <p className="text-xs text-slate-500">
            Ngân hàng chỉ gửi SMS, không gửi thông báo trong app: tạo tự động hoá bằng tay như trên, nhưng chọn <Ui>Tin nhắn</Ui>, người gửi là tên ngân
            hàng, nội dung chứa dấu <b>+</b>.
          </p>
        </Step>

        <Step n={4} title="Gửi thử để kiểm tra" done={!!tested}>
          <ol className="list-[lower-alpha] space-y-1 pl-5">
            <li>Bấm nút <b>Bắt đầu kiểm tra</b> dưới đây.</li>
            <li>
              Trên iPhone, mở app <Ui>Phím tắt</Ui>, chạm vào <Ui>{NOTIFY_NAME}</Ui> (hoặc nút ▶ khi đang mở nó). Phím tắt gửi một tin thử (không
              phải tiền thật) tới ONI.
            </li>
            <li>iPhone hiện <Ui>Kết nối thành công</Ui> và trang này chuyển sang màu xanh.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={startTest}
              disabled={testing || !connected}
              className="inline-flex items-center gap-2 rounded-lg border border-orange-300 bg-white px-3 py-1.5 text-sm font-medium text-orange-700 hover:bg-orange-50 disabled:opacity-50"
            >
              {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Circle className="h-4 w-4" />}
              {testing ? 'Đang chờ tin thử từ iPhone…' : tested ? 'Kiểm tra lại' : 'Bắt đầu kiểm tra'}
            </button>
            {!connected && <span className="text-xs text-slate-500">Làm bước 2 trước.</span>}
          </div>
          {tested && (
            <p className="rounded-lg bg-emerald-100 px-3 py-2 font-medium text-emerald-800">
              Kết nối thành công: ONI đã nhận tin thử từ “{tested.name}”. Từ giờ, khi app ngân hàng báo tiền về, ONI sẽ tự nhận.
            </p>
          )}
          {!testing && !tested && Object.keys(baseline.current).length > 0 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
              Chưa nhận được tin thử sau 3 phút. Xem thông báo trên iPhone: nếu báo “Chưa kết nối được ONI”, làm lại bước 2. Bấm “Kiểm tra lại” để thử tiếp.
            </p>
          )}
          <p className="text-xs text-slate-500">
            Tin thử kiểm tra Phím tắt và kết nối. Để chắc bước 3 chạy đúng, chuyển một khoản nhỏ vào tài khoản đã chọn và xem ở{' '}
            {reconcileHref ? (
              <a href={reconcileHref} className="font-medium text-orange-600 hover:underline">Tài chính › Đối soát chuyển khoản</a>
            ) : (
              'Tài chính › Đối soát chuyển khoản'
            )}
            .
          </p>
        </Step>
      </ol>
      <p className="mt-3 text-xs text-slate-500">
        Không gửi tệp ONI/device.txt trên iPhone cho ai. Mất máy hoặc đổi máy: thu hồi iPhone ở danh sách “iPhone đã kết nối”, rồi kết nối máy mới.
      </p>
    </section>
  )
}
