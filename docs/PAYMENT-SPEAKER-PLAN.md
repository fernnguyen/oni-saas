# Loa thông báo chuyển khoản trên ONI Web POS — thiết kế

> Trạng thái: **đề xuất, chưa có code tính năng**. Thuộc khu vực "Thông báo chuyển khoản".
> Liên quan: [IPHONE-SHORTCUT-PAYMENT-PLAN.md](IPHONE-SHORTCUT-PAYMENT-PLAN.md), [SEPAY_PAYMENT_WORKFLOW.md](SEPAY_PAYMENT_WORKFLOW.md), [REALTIME_SYNC.md](REALTIME_SYNC.md), [TELEGRAM_NOTIFICATIONS.md](TELEGRAM_NOTIFICATIONS.md).
> Không đụng luồng SePay nâng cấp gói (Supabase functions `create-sepay-order`, `check-sepay-order`, `sepay-webhook`, `PlanBadge`).

## 1. Mục tiêu

Khi server **đã ghi sổ** một khoản chuyển khoản (đơn được thanh toán, khách được gạch nợ) từ SePay hoặc iPhone của chủ shop, một tab ONI đang mở của **đúng chi nhánh đó** đọc to, giống loa thanh toán ở quầy:

> "Đã nhận một trăm năm mươi nghìn đồng, đơn số hai hai ba."

Lý do: nhân viên không phải lúc nào cũng nhìn điện thoại hay Telegram. Loa phải:

- chỉ đọc tiền **đã ghi sổ** (không đọc tin chưa khớp như thể đã nhận tiền);
- đọc **một lần** cho mỗi khoản, dù chi nhánh mở nhiều tab / nhiều máy, dù SePay và iPhone cùng báo một giao dịch;
- không đọc số tài khoản, số dư, số điện thoại, tên khách (mặc định);
- chạy được không cần plan Supabase cho DB tenant (nhiều shop dùng Postgres riêng).

Ngoài phạm vi MVP: app mobile (Expo) — để giai đoạn sau (§9).

## 2. Hiện trạng trong code

### 2.1 Nơi tiền được ghi sổ

Mọi khoản qua QR (yêu cầu thanh toán) đều đi qua **một hàm**: `settlePaymentRequestTx` (`apps/web/lib/server/paymentRequests/service.ts`). Kết quả `SettleResult`:

| `kind` | Ý nghĩa | Loa |
|---|---|---|
| `posted` | Đã ghi sổ: `applied`, `excess`, `excessTo`, `allocations`, `orderFullyPaid`, `remainingDebt`, `request.kind` = `order`/`debt` | **Đọc** |
| `duplicate` | SePay gửi lại, hoặc "twin": cùng tiền báo từ nguồn kia (`findTwinReceipt`, ±30 phút) | Không |
| `closed` / `no_request` | QR đã huỷ / không có yêu cầu | Không (có thể là sự kiện "chờ xác nhận", §5) |

Mỗi lần ghi sổ có **một dòng** `payment_request_receipts` (khoá `(tenant_id, id)`, `id` lấy từ giao dịch ngân hàng → idempotent; `twin_of` cho bản trùng; `reversed_at` khi hoàn tác).

Các đường gọi:

1. **SePay webhook** `apps/web/app/api/webhooks/payment/sepay/route.ts`
   - Có QR → `settlePaymentRequestTx` trong `withTransaction`, rồi `afterRequestSettled` (giải phóng bàn, `invalidate`, `dispatchNotification('PAYMENT_RECEIVED')`).
   - **Đường cũ (5b)**: mã đơn không có QR (hoá đơn cũ, shop không phải Postgres) → `postSepayPaymentTx` / `postSepayPaymentLegacy` (`lib/server/sepay/webhook.ts`), cũng gửi `PAYMENT_RECEIVED`.
2. **iPhone ingest** `apps/web/app/api/ingest/bank-notify/route.ts` → `ingestNotification` (`lib/server/bankNotify/service.ts`): nếu khớp đúng một QR, đúng tài khoản, dưới ngưỡng `auto_max_amount` (mặc định 10tr) và bật `auto_post` → `confirmSignalTx(by: 'auto')` → `settlePaymentRequestTx`. Sau đó route gọi `applySettlementEffects` và gửi `BANK_NOTIFY_RECEIVED`. Tin không khớp / vượt ngưỡng → nằm chờ trong Tài chính › Đối soát chuyển khoản.
3. **Người xác nhận** `POST /api/shops/[shopId]/bank-notify/signals/[signalId]/confirm` → `confirmSignal` (người dùng) → `settlePaymentRequestTx` + `applySettlementEffects`.
4. **Hoàn tác** `.../signals/[signalId]/reverse` → `reversePaymentReceiptTx` (đặt `reversed_at`, bút toán đối ứng).

Lưu ý: mỗi chi nhánh dùng **SePay hoặc iPhone**, không cả hai (`saveBankNotifySettings` xoá cấu hình SePay khi bật iPhone), nhưng twin dedupe vẫn có sẵn nếu chuyển đổi giữa chừng.

Đã có điểm gom hậu xử lý: `applySettlementEffects` (`lib/server/paymentRequests/effects.ts`) cho iPhone/confirm; SePay làm tương tự inline trong `afterRequestSettled`.

### 2.2 Đường realtime đến trình duyệt

| Cơ chế | Ở đâu | Nhận xét cho loa |
|---|---|---|
| `in_app_notifications` + `postgres_changes` | `lib/server/realtime.ts` (`SupabaseRealtimeAdapter`), client `app/components/notifications/NotificationContext.tsx` | Bảng nằm ở **Supabase chính**, không phụ thuộc DB tenant. Nhưng client subscribe **toàn bảng, lọc ở client** (tenant/branch/recipient), chỉ chạy khi plan có `can_use_push_notify` và sự kiện được bật; có Expo push kèm. Gắn loa vào đây sẽ phụ thuộc gói thông báo và log debug ra console. Không nên dùng làm nguồn chính. |
| Supabase **Broadcast** qua REST từ server | `lib/server/kitchen/broadcast.ts` (`kitchen_<shopId>`), `lib/server/tableSync/broadcast.ts` (`table_sync_<shopId>`) | Mẫu tốt nhất: server POST `/realtime/v1/api/broadcast`, payload **chỉ là gợi ý**, client gọi API có xác thực để lấy dữ liệu thật (`GET table-sessions/changes?since=`). Không đụng DB tenant, không cần `postgres_changes`. |
| Broadcast client↔client | `pos_sync_<slug>_<shopId>` (`TableMapPOS.tsx`) | Không dùng: server mới là nơi biết tiền đã ghi sổ. |
| Polling | `CheckoutModal.tsx` poll trạng thái mỗi 2 giây khi màn QR đang mở | Chỉ khi đang chờ một đơn cụ thể. Không đủ cho loa. |
| `BroadcastChannel('oni-pos')` giữa các tab | `lib/localDb/tabSync.ts` (`broadcastOrderSynced`…), `navigator.locks` trong `lib/pos/syncWorker.ts` | Dùng lại ý tưởng để **chỉ một tab đọc** (§4.3). |

Kênh Broadcast hiện dùng là kênh **public** (ai biết `shopId` và anon key đều nghe được). Vì vậy payload loa **không được chứa số tiền / mã đơn**, chỉ chứa con trỏ `seq`.

`REALTIME_PROVIDER=socketio` (Redis) chỉ áp cho `realtimeEngine`; kitchen/table sync luôn gửi Supabase broadcast → loa theo cùng cách, không phát sinh hạ tầng mới.

## 3. Kiến trúc đề xuất

```
SePay webhook ─┐
iPhone ingest ─┼─► settlePaymentRequestTx (tx) ──► INSERT payment_speaker_events (cùng tx, seq tăng dần)
Người xác nhận ┘                                   │
                                                   ▼ sau commit
                              broadcastPaymentSpeaker(shopId, { seq })   (Supabase REST broadcast, best-effort)
                                                   │
          ┌────────────────────────────────────────┘
          ▼
 Tab ONI (đã bật loa, giữ khoá leader) ── GET /api/shops/:shopId/payment-speaker/events?since=<seq>
          │                                (xác thực + quyền; trả câu đọc đã dựng sẵn)
          ▼
 Hàng đợi đọc ─► chuông ngắn ─► speechSynthesis (vi-VN)  |  dự phòng: ghép clip ghi âm sẵn
```

### 3.1 Nguồn sự kiện: bảng `payment_speaker_events` (DB tenant)

Thêm vào `packages/adapters/src/schema_pg.ts` (chỉ Postgres; cùng điều kiện `supportsPaymentRequests`):

| Cột | Ghi chú |
|---|---|
| `tenant_id`, `branch_id` | |
| `seq` | `bigserial`, con trỏ tăng dần (không dùng `created_at`: `paidAt` là giờ ngân hàng/GMT+7 do caller truyền, không đơn điệu) |
| `receipt_id` | `payment_request_receipts.id`; **unique** `(tenant_id, receipt_id, kind)` → mỗi khoản một sự kiện |
| `kind` | `order_paid` \| `order_partial` \| `debt_collected` \| `pending_confirm` \| `reversed` |
| `amount` | tiền nhận (`transfer.amount`) |
| `short_ref` | mã ngắn để đọc (vd. 3–4 số cuối mã đơn, hoặc tên bàn) — **không** tên khách |
| `excess_unassigned` | bool, để đọc "cần kiểm tra" |
| `source` | `sepay` \| `iphone`; `actor` = `auto` \| user id |
| `created_at` | giờ server |

Ghi **trong cùng transaction** với `settlePaymentRequestTx` (nhánh `posted`) → không thể có sự kiện cho khoản bị rollback, và không mất sự kiện khi khoản đã commit. Twin/duplicate không vào nhánh `posted` nên không sinh sự kiện → **chống đọc trùng SePay + iPhone ngay từ server**.

Các điểm ghi khác:
- `postSepayPaymentTx` (đường cũ không QR, Postgres) → `order_paid`/`order_partial`.
- `ingestNotification` khi tin có số tiền nhưng **chưa ghi sổ** → `pending_confirm` (tuỳ chọn, §5).
- `reversePaymentReceiptTx` → `reversed` (để client bỏ khoản còn trong hàng đợi chưa đọc; không đọc to mặc định).
- Shop Google Sheets / MySQL: không có loa ở MVP (cũng không có QR theo yêu cầu thanh toán).

Dọn dẹp: xoá sự kiện > 7 ngày (cùng job dọn `bank_signals` 90 ngày, hoặc khi insert).

### 3.2 Đẩy gợi ý: `broadcastPaymentSpeaker`

File mới `lib/server/paymentSpeaker/broadcast.ts`, sao chép mẫu `broadcastKitchen`: topic `payment_speaker_<shopId>`, event `changes`, payload `{ seq }`. Gọi **sau commit**: trong `afterRequestSettled` (SePay), cuối đường 5b, trong `applySettlementEffects` (iPhone + confirm) và route reverse. Timeout 2s, lỗi không làm hỏng webhook.

### 3.3 API đọc: `GET /api/shops/[shopId]/payment-speaker/events?since=<seq>`

- `requireShopAccess(shopId)`; cho phép nếu owner, có quyền thu nợ, hoặc `pos.use` (giống `signalAccess.canAct`). Sự kiện `debt_collected` chỉ trả cho người có quyền thu nợ hoặc owner? → câu hỏi mở (§10), mặc định: trả cho mọi người có `pos.use` vì câu đọc không chứa tên khách.
- Trả tối đa 20 sự kiện, kèm `text` đã dựng sẵn ở server (một nguồn câu chữ cho web và mobile sau này) và `latest_seq`.
- `since` bỏ trống → chỉ trả `latest_seq` (tab mới mở **không đọc lại lịch sử**).
- Lọc theo cài đặt chi nhánh (loại sự kiện bật/tắt) ở server.

### 3.4 So sánh cách đưa sự kiện xuống trình duyệt

| Cách | Ưu | Nhược | Kết luận |
|---|---|---|---|
| **Supabase Broadcast (gợi ý) + API feed** | Độ trễ < 1s; đã dùng cho bếp/bàn; độc lập DB tenant; payload không lộ dữ liệu | Kênh public (chỉ lộ "có sự kiện"); socket có thể rớt ở tab nền | **Chọn** |
| `postgres_changes` | Không cần gọi broadcast | Chỉ chạy với bảng trên Supabase; DB tenant thường không phải Supabase; RLS/filter phức tạp | Loại |
| SSE endpoint riêng | Không phụ thuộc Supabase | Next.js trên VPS phải giữ kết nối dài cho mọi tab; cần pub/sub giữa nhiều instance (Redis) | Để dành nếu bỏ Supabase |
| Short polling (15–30s) | Đơn giản, luôn đúng | Trễ, tải API | **Dự phòng** khi socket rớt + khi tab hiện lại |

Client: subscribe `payment_speaker_<shopId>`; khi nhận `{seq}` > `lastSeq` → gọi feed. Thêm poll 20s **chỉ khi** kênh không ở trạng thái `SUBSCRIBED`, và gọi feed ngay khi `visibilitychange` → visible / `online`. Có thể bật `worker: true` của realtime-js để heartbeat không bị throttle ở tab nền (cần kiểm tra phiên bản supabase-js đang dùng).

## 4. Phía trình duyệt

### 4.1 Đọc bằng giọng nói

**Phương án chính: Web Speech API `speechSynthesis`** với `lang = 'vi-VN'`.

| Môi trường | Giọng vi-VN | Ghi chú (cần kiểm chứng trong spike, §8 P0) |
|---|---|---|
| Chrome desktop (Win/mac) | "Google Tiếng Việt" (online) | Cần mạng; giọng Google có lỗi cũ dừng giữa chừng với câu dài (~15s) → giữ câu ngắn |
| Edge desktop | "Microsoft HoaiMy / NamMinh Online (Natural)" | Chất lượng tốt nhất; online |
| Windows offline | "Microsoft An" | Chỉ khi cài gói giọng nói tiếng Việt |
| macOS / iOS Safari | "Linh" | Có thể phải tải trong Cài đặt › Trợ năng › Nội dung được đọc |
| Android Chrome | Google TTS hệ thống | Cần dữ liệu giọng tiếng Việt đã cài |

Cách chọn giọng: chờ `voiceschanged`, ưu tiên `lang` bắt đầu bằng `vi`, ưu tiên tên chứa "Natural"/"Online"/"Google"; cho người dùng chọn và lưu theo máy. Không có giọng vi → dùng clip (bên dưới) và hiện cảnh báo "Máy này chưa có giọng tiếng Việt".

**Dự phòng: clip ghi âm sẵn** (~40 file nhỏ trong `public/sounds/speaker/`: "đã nhận", 0–9, "mười", "mươi", "mốt", "lăm", "tư", "linh", "trăm", "nghìn", "triệu", "tỷ", "đồng", "đơn số", "thu nợ", "cần kiểm tra", chuông "ting"). Hàm `vndToWords(150000)` → `['một','trăm','năm','mươi','nghìn','đồng']` dùng chung cho cả TTS (đọc chữ, tránh TTS đọc sai "150.000") và clip. Ghép bằng Web Audio API (`AudioBuffer` nối tiếp) để không hở giữa các clip. Ưu: offline, giống loa thật, giọng đồng nhất. Nhược: phải thu âm/ tạo; đọc mã đơn chữ-số dài kém tự nhiên.

**Không đề xuất ở MVP**: TTS phía server (Google Cloud / FPT.AI / Zalo AI) — tốn phí, gửi số tiền ra bên thứ ba.

### 4.2 Quy tắc autoplay, tab nền, khoá màn hình

- Chrome chặn `speechSynthesis.speak()` khi trang chưa có thao tác người dùng; Safari/iOS tương tự cho audio. → **Mỗi lần tải trang cần một lần bấm**. UX: nút loa trên thanh POS; khi cài đặt "máy này là loa" đang bật mà chưa mở khoá âm thanh, hiện dải nhắc "Bấm để bật loa thông báo chuyển khoản". Lần bấm đó: phát chuông nhỏ + `speak('')` để mở khoá, tạo `AudioContext`.
- Tab nền: WebSocket vẫn nhận; timer bị giới hạn (Chrome "intensive throttling" sau 5 phút ẩn → 1 lần/phút) → không dựa vào `setInterval` để phát hiện sự kiện; dựa vào message socket. Chrome *Memory Saver* / Edge *Sleeping tabs* có thể **ngủ/discard tab** → hướng dẫn thêm domain ONI vào "Luôn giữ các trang này hoạt động". Khi tab bị discard và tải lại, cần bấm lại (xem gạch đầu dòng thứ nhất).
- Khoá màn hình điện thoại/tablet: JS bị treo → **không có tiếng**. Web không giải quyết được triệt để; khuyến nghị máy POS để bàn/laptop, hoặc tablet dùng **Screen Wake Lock API** (`navigator.wakeLock.request('screen')`) khi bật chế độ loa. Điện thoại khoá màn hình → giai đoạn app mobile (§9).
- Watchdog: nếu `speechSynthesis.speaking` kẹt > 10s → `cancel()` rồi đọc tiếp; giới hạn câu ≤ ~8 giây.

### 4.3 Chỉ đọc một lần

Ba tầng:

1. **Server**: một sự kiện cho mỗi receipt (unique `receipt_id`+`kind`); twin không sinh sự kiện.
2. **Trong một trình duyệt (nhiều tab)**: bầu leader bằng `navigator.locks.request('oni-speaker-<shopId>', …)` — giữ khoá suốt đời tab, tự nhả khi tab đóng/crash; tab khác xếp hàng chờ. Chỉ tab **đã mở khoá âm thanh** mới xin khoá. `lastSpokenSeq` lưu `localStorage` (`oni-speaker:<shopId>:seq`) → leader mới tiếp tục đúng chỗ, tải lại trang không đọc lại. Dùng `BroadcastChannel('oni-speaker')` để các tab hiện trạng thái "Tab khác đang làm loa" và nút "Chuyển loa về tab này". Fallback khi không có Web Locks (Safari cũ): leader qua `BroadcastChannel` + heartbeat trong `localStorage`.
3. **Nhiều máy trong chi nhánh**: cài đặt **theo máy** "Máy này là loa" (localStorage), mặc định **tắt**; chỉ máy được bật mới đọc. Bật ở máy thứ hai → hiện cảnh báo nếu server thấy đã có máy loa khác hoạt động trong 2 phút (tuỳ chọn P2: bảng `payment_speaker_devices` nhẹ, heartbeat qua lần gọi feed). Không cố bầu leader giữa các máy ở MVP — hai quầy xa nhau có thể đều muốn nghe.

Thêm: bỏ qua sự kiện cũ hơn 3 phút sau khi mất kết nối, thay bằng một câu tóm tắt "Có 3 khoản chuyển khoản đã nhận trong lúc mất kết nối". Nhận `reversed` cho receipt còn trong hàng đợi → bỏ khỏi hàng đợi.

## 5. Câu đọc

Dựng ở server (`lib/server/paymentSpeaker/text.ts`), số tiền viết bằng chữ:

| Sự kiện | Câu đọc mặc định |
|---|---|
| `order_paid` | "Đã nhận một trăm năm mươi nghìn đồng, đơn số hai hai ba." |
| `order_partial` | "Đã nhận một trăm nghìn đồng, đơn số hai hai ba, còn thiếu năm mươi nghìn." |
| `debt_collected` | "Đã nhận năm trăm nghìn đồng tiền thu nợ." |
| tiền dư chưa phân bổ | thêm "Có tiền chuyển dư, cần kiểm tra." |
| `pending_confirm` (tuỳ chọn) | "Có chuyển khoản hai trăm nghìn đồng chờ xác nhận." |
| `reversed` | Không đọc (chỉ hiện toast). |

Mã đơn: chỉ đọc **3–4 số cuối** (`ORD-E007393D-10223` → "hai hai ba"), hoặc tên bàn/phòng nếu đơn gắn bàn ("bàn năm") — câu hỏi mở. Không đọc: tên khách, SĐT, số tài khoản, ngân hàng, mã giao dịch, số dư quỹ. Tránh từ "số dư", "báo tiền" trong UI; tính năng tên **"Loa thông báo chuyển khoản"**.

## 6. Cài đặt & UX

**Theo chi nhánh** (owner / quyền cài đặt; lưu `shop_settings` cạnh `bank_notify_*`):
- `payment_speaker_enabled` (mặc định bật khi chi nhánh đã có SePay hoặc iPhone).
- `payment_speaker_events`: `order_paid` ✓, `debt_collected` ✓, `pending_confirm` ✗.
- `payment_speaker_ref`: đọc `last_digits` | `table` | `none`.

Giao diện ở trang Cài đặt › Đối soát tự động (`settings/bank-notify`), mục "Loa thông báo chuyển khoản".

**Theo máy** (localStorage, không lên server): "Máy này là loa" on/off, giọng, âm lượng (`utterance.volume`), tốc độ, chuông trước câu đọc, nút **"Nghe thử"** (đọc câu mẫu "Đã nhận một trăm năm mươi nghìn đồng, đơn số một hai ba" — không dùng dữ liệu thật).

**Trên POS**: icon loa ở thanh trên với 4 trạng thái: tắt · cần bấm để bật · đang làm loa · tab khác đang làm loa. Mỗi lần đọc kèm toast nhỏ (để người khiếm thính / ồn vẫn thấy). Có thể mount trong layout chi nhánh (`app/t/[slug]/[branch]/layout.tsx`) để tab Đơn hàng, Đối soát… cũng đọc, không chỉ màn POS.

## 7. Bảo mật & riêng tư

- Payload broadcast chỉ `{ seq }`; dữ liệu qua API có xác thực, kiểm quyền chi nhánh.
- Câu đọc không chứa PII hay số liệu tài khoản; không log `text` ra console; không log device key (đã là quy tắc của ingest).
- Feed giới hạn 20 sự kiện / 7 ngày; không trả `reference`, `gateway`, `effects`.
- Người không có quyền `pos.use` / thu nợ / owner: API trả 403, nút loa ẩn.
- Rủi ro còn lại: người ngoài biết `shopId` có thể nghe kênh public để biết **thời điểm** có tiền vào (không biết số tiền). Chấp nhận ở MVP; P3 chuyển sang kênh private (Realtime Authorization, RLS trên `realtime.messages`) nếu cần.

## 8. Kế hoạch theo giai đoạn

| Giai đoạn | Nội dung | Xong khi |
|---|---|---|
| **P0 — Spike (1–2 ngày)** | Trang thử nội bộ: liệt kê giọng vi-VN, đọc câu mẫu trên Chrome/Edge (Win, mac), Safari mac, iPad, Android; đo tab nền 30 phút, Memory Saver, khoá màn hình; thử `vndToWords` | Bảng tương thích thực tế, chốt TTS hay clip làm mặc định |
| **P1 — MVP** | Bảng `payment_speaker_events` + ghi trong `settlePaymentRequestTx`/`postSepayPaymentTx`; `broadcastPaymentSpeaker`; API feed; hook `usePaymentSpeaker` (Web Locks leader, localStorage seq, poll dự phòng); nút loa trên POS; cài đặt theo máy + Nghe thử; câu `order_paid`/`order_partial`/`debt_collected` | Thanh toán QR bằng SePay (mô phỏng) và iPhone → đúng một tab đọc một lần; twin không đọc; tải lại không đọc lại |
| **P2** | Cài đặt chi nhánh (loại sự kiện, cách đọc mã); `pending_confirm`; `reversed` gỡ hàng đợi; clip ghi âm dự phòng; Wake Lock; câu tóm tắt sau mất kết nối; cảnh báo nhiều máy loa | Owner tự cấu hình; máy không có giọng vi vẫn có tiếng |
| **P3** | Kênh private; app mobile (§9); tuỳ chọn TTS server | |

Kiểm thử: unit test `vndToWords` (0, 1.005, 15.000, 105.000, 1.000.000, 1.250.000.000; "mốt", "lăm", "tư", "linh"); test transaction: twin/duplicate không tạo sự kiện, rollback không để lại sự kiện; e2e mô phỏng SePay (`mock-signature-for-settings-simulation` ở dev).

## 9. App mobile (sau)

`apps/mobile` đã có `expo-av` và Expo push (`sendExpoPushNotifications`). Hai hướng:
- App mở (foreground): nghe cùng kênh `payment_speaker_<shopId>`, đọc bằng `expo-speech` (giọng TTS hệ thống, offline nếu đã cài).
- App nền / máy khoá: chỉ push notification có **âm thanh tuỳ chỉnh** (chuông "ting") + tiêu đề số tiền; đọc số tiền khi khoá màn hình cần Notification Service Extension (iOS) / foreground service (Android) — chi phí lớn, chỉ làm nếu shop thật sự dùng điện thoại làm loa.

## 10. Quyết định cần chủ shop chốt

1. Đọc mã đơn thế nào: 3–4 số cuối, tên bàn/phòng, hay không đọc?
2. Có đọc khoản **người xác nhận tay** (Đối soát chuyển khoản / "Xác nhận thủ công") không, hay chỉ khoản tự ghi sổ (SePay, iPhone `auto`)? Đề xuất: đọc tất cả, vì người khác trong quán cũng cần biết.
3. Có đọc tin **chờ xác nhận** (chưa ghi sổ) không? Đề xuất: tắt mặc định, câu đọc phải nói rõ "chờ xác nhận".
4. Nhân viên chỉ có `pos.use` có nghe khoản **thu nợ** không? Đề xuất: có (không đọc tên khách).
5. Giọng mặc định: TTS trình duyệt hay clip thu âm sẵn (cần người thu âm / chọn giọng)?
6. Tính năng thuộc gói nào (miễn phí cho mọi shop có SePay/iPhone, hay gắn plan như thông báo Telegram)?
7. Mặc định "Máy này là loa": tắt trên mọi máy (an toàn, tránh hai máy cùng đọc) hay bật cho máy đầu tiên bấm?

## 11. Rủi ro

| Rủi ro | Giảm thiểu |
|---|---|
| Máy không có giọng vi-VN / giọng online mất mạng | Kiểm tra khi bật, cảnh báo; clip dự phòng (P2) |
| Quên bấm sau khi tải lại → im lặng, nhân viên tưởng chưa có tiền | Dải nhắc nổi bật; icon loa đỏ; Telegram vẫn chạy song song |
| Tab bị ngủ / discard, socket rớt | Poll dự phòng, feed khi tab hiện lại, hướng dẫn loại trừ Memory Saver; Wake Lock |
| Đọc trùng (nhiều tab, nhiều máy, SePay + iPhone) | Unique server + Web Locks + seq localStorage + cài đặt theo máy |
| Đọc nhầm số tiền (TTS đọc "150.000" sai) | Server gửi số đã viết bằng chữ; test `vndToWords` |
| Đọc tiền rồi bị hoàn tác | Hoàn tác là thao tác hiếm, có toast; Đối soát vẫn là nguồn đúng; không đọc "đã huỷ" để tránh rối |
| Lộ thông tin trong quán (khách khác nghe) | Không tên/SĐT/số dư; cho tắt đọc mã đơn |
| Kênh public lộ thời điểm có tiền | Payload chỉ `seq`; P3 kênh private |
| Shop không phải Postgres | Không hỗ trợ ở MVP (giống yêu cầu thanh toán) |
