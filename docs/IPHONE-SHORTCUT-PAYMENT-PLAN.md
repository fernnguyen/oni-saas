# Nhận thông báo chuyển khoản từ Phím tắt iPhone (iPhone Shortcut) — Thiết kế

> Trạng thái: **bản thiết kế, chưa triển khai**. Phụ thuộc PR #16 (webhook SePay: chống trùng + ghi sổ nguyên tử).
> Tham khảo: dự án mã nguồn mở `ptn1411/pay-personal` (mô hình khóa riêng từng máy + hộp tin chờ đối chiếu).

## 1. Mục tiêu và phạm vi

Chủ shop không dùng SePay vẫn có thể tự động **gạch nợ đơn hàng** và **thu nợ khách** từ thông báo chuyển khoản ngân hàng
trên iPhone của mình. iOS (bản mới) có tự động hóa **"Khi tôi nhận được thông báo từ [ứng dụng]"**. Phím tắt
gửi nội dung thông báo của app ngân hàng (TPBank Mobile, VCB Digibank, MB Bank…) lên Oni.

Ngoài phạm vi: đọc SMS/OTP, đọc ảnh biên lai, thay thế SePay cho shop đã dùng SePay.

## 2. Nguyên tắc tin cậy (quan trọng nhất)

Tin từ iPhone là **bằng chứng do máy tự khai**. Ai có khóa máy (nhân viên chép Phím tắt, máy bị mượn, Phím tắt
bị chia sẻ, iCloud đồng bộ sang máy khác) đều có thể POST một chuỗi `"+5,000,000 VND … ORD-xxx"` tự soạn.
Server không phân biệt được tin giả với tin thật. Phím tắt không giữ bí mật an toàn được, nên ký số (HMAC)
cũng không giải quyết được chuyện này.

Vì vậy Oni phân cấp theo nguồn:

| Nguồn | Cấp tin cậy | Hành vi mặc định |
|---|---|---|
| SePay / API ngân hàng | `verified` | Tự gạch nợ (như hiện tại) |
| iPhone Shortcut | `self_reported` | **Hộp tin chờ đối chiếu** và gợi ý khớp đơn. Thu ngân bấm *Xác nhận*. Chỉ tự gạch nợ khi chủ shop bật và tin thỏa mọi điều kiện ở §7.3 |
| Thu ngân nhập tay | `manual` | Như hiện tại |

Một khoản tiền chỉ được ghi sổ **một lần**, dù có báo từ nhiều nguồn (§7.4).

## 3. Luồng nghiệp vụ: tạo đơn → gửi QR → khách trả → tự cập nhật

Nghiệp vụ thực tế luôn là **có khoản cần thu trước, QR sau**. Oni nắm trước số tiền và mã, nên khi tiền về chỉ cần
khớp đúng **mã + số tiền**, không phải đoán. Đây là trục chính của thiết kế.

### 3.1 Đối tượng chung: Yêu cầu thanh toán (`payment_requests`)
Mỗi lần tạo QR, Oni tạo một yêu cầu thanh toán:

| Trường | Ý nghĩa |
|---|---|
| `code` | Mã nội dung chuyển khoản, **ngẫu nhiên và khó đoán**: `ONI` + 7 ký tự `[A-Z0-9]` không nhầm lẫn (bỏ O/0/I/1). Ví dụ `ONIK7Q2X9M` |
| `kind` | `order` (thu tiền đơn) hoặc `debt` (thu nợ khách) |
| `order_id` / `customer_id` | Đối tượng cần thu |
| `amount` | Số tiền **cố định** nhúng vào QR |
| `allocations` | Với `debt`: ảnh chụp danh sách đơn còn nợ và số tiền phân bổ (FIFO), chốt tại lúc tạo |
| `fund_id` | Tài khoản nhận (quyết định STK trên QR) |
| `status` | `pending` → `paid` / `partially_paid` / `expired` / `cancelled` |
| `expires_at` | Mặc định 24h cho đơn, 7 ngày cho thu nợ. Hết hạn thì không còn tự khớp |
| `share_token` | Token ngẫu nhiên 192-bit cho link gửi khách `/pay/{shopId}/{token}`. Lưu nguyên văn (để thu ngân gửi lại link). Token chỉ mở được số tiền và tài khoản nhận, không lộ dữ liệu khác |

Nội dung chuyển khoản trên VietQR là `code`. Mã cũ `ORD-…` vẫn được khớp để tương thích, nhưng **chỉ ở chế độ
gợi ý** vì mã này đoán được.

### 3.2 Luồng A: thu tiền đơn hàng
1. Thu ngân tạo đơn (POS / đơn online / đơn giao hàng). Đơn ở trạng thái **chờ thanh toán**, còn nợ = tổng tiền.
2. Bấm *Thanh toán QR* (CheckoutModal hiện đang dùng `addInfo = order_no`). Oni tạo `payment_request(kind=order)`
   với `amount = số còn nợ` và hiện VietQR. Có thể *Gửi cho khách* bằng link `/pay/{shopId}/{share_token}` (Zalo/SMS).
3. Khách chuyển khoản. Thông báo TPBank về iPhone chủ shop, Phím tắt gửi lên Oni (§6).
4. Oni tìm `code` trong nội dung và kiểm tra số tiền:
   - **Đúng mã, đúng số tiền, đúng tài khoản** → `paid`: ghi payment, đơn chuyển **Hoàn tất / Đã thanh toán**,
     ghi quỹ và sổ quỹ, giải phóng bàn nếu có. Chạy tự động hay chờ một chạm *Xác nhận* tùy chính sách §7.3.
   - **Thiếu tiền** → ghi số đã nhận, đơn còn nợ phần chênh, yêu cầu ở `partially_paid`. Có thể tạo QR mới cho
     phần còn lại.
   - **Thừa tiền** → đơn hoàn tất, phần dư ghi vào **tiền trả trước** của khách (`prepaid_balance`), có cảnh báo.
5. POS / trang đơn nhận realtime *"Đã nhận 150.000đ — ONIK7Q2X9M"* rồi đóng màn chờ QR. Trang link của khách cũng
   chuyển sang *Đã thanh toán*.

### 3.3 Luồng B: thu nợ khách
1. Ở **Công nợ → Khách**, chọn khách → *Tạo QR thu nợ*. Mặc định là toàn bộ nợ, có thể nhập số tiền hoặc tick
   chọn đơn.
2. Oni tạo `payment_request(kind=debt)`, chốt `allocations` FIFO (đơn cũ nhất trước), rồi hiện QR và link gửi khách.
3. Tiền về đúng mã → phân bổ vào từng đơn theo `allocations`: mỗi đơn một payment, trừ `debt_amount` của khách
   và `customer_branch_stats`, ghi một phiếu thu sổ quỹ. Khách trả thiếu thì phân bổ FIFO đến hết tiền; trả dư
   thì phần dư vào `prepaid_balance`.
4. Nếu đơn trong `allocations` đã được trả bằng cách khác trước đó (tiền mặt tại quầy), phần tiền đó chuyển sang
   đơn nợ kế tiếp. Không còn đơn nợ thì vào `prepaid_balance` và có cảnh báo.

### 3.4 Trang link thanh toán cho khách (`/pay/{shopId}/{share_token}`)
- Công khai và không cần đăng nhập. Chỉ hiện: tên shop, số tiền, nội dung CK, VietQR, trạng thái. **Không** hiện
  SĐT, danh sách món, công nợ chi tiết hay thông tin khách khác.
- `share_token` tách biệt với `code`. Hết hạn cùng yêu cầu thanh toán.
- `noindex`, có rate-limit. Khách chỉ đọc trạng thái, không làm thay đổi được gì.

## 4. Luồng kỹ thuật

```
[App ngân hàng] --thông báo--> [iOS Automation "Khi nhận thông báo từ TPBank"]
      --> Phím tắt "ONI – Gửi thông báo chuyển khoản": đọc khóa máy, tạo event_id, POST
      --> POST /api/ingest/bank-notify (header X-Oni-Device-Key)
            1. xác thực khóa máy (hash) + rate-limit
            2. chống trùng (device_id, event_id)
            3. parse theo mẫu ngân hàng -> amount, direction, account_tail, content, ref
            4. kiểm tra tài khoản khớp quỹ đã gắn với máy
            5. lưu vào bank_signals (hộp tin)
            6. khớp đơn / khách -> match_status
            7. auto-apply (nếu policy cho phép) HOẶC đẩy realtime gợi ý ra POS
      --> 202 { status: received | duplicate | ignored }
[POS / Thu ngân] --Xác nhận--> POST /api/shops/{shopId}/bank-signals/{id}/confirm
      --> postBankTransferTx() (dùng chung với SePay) -> payment + order + quỹ + sổ quỹ + công nợ khách
```

## 5. Kết nối thiết bị (QR một lần)

### 5.1 Vì sao không nhúng khóa vào QR
QR bị chụp màn hình, chia sẻ, lưu trong ảnh. pay-personal cũng không nhúng khóa vào QR. Oni dùng **mã kết nối
một lần**:

1. **Chỉ chủ shop** (vai trò `owner` trong `user_tenants`) vào **Quản lý chi nhánh → Thông báo chuyển khoản**
   (`/settings/bank-notify`) và bấm *Kết nối iPhone*. Chọn **quỹ ngân hàng** (`payment_funds` loại `bank`, phải có `account_number`) và đặt tên máy.
2. Server tạo `pairing_code` 192-bit, **sống 10 phút, dùng 1 lần**, gắn với `(tenant, branch, fund, tên máy, người tạo)`.
   Lưu dạng hash.
3. Màn hình hiện QR chứa `https://<app>/api/public/bank-notify/pair?s=<shopId>&c=<pairing_code>`. QR được vẽ
   **trên server Oni** (thư viện `qrcode`), không qua dịch vụ QR bên ngoài. Phím tắt mẫu chia sẻ qua iCloud và
   **không chứa bí mật nào** (xem `docs/IPHONE-SHORTCUT-TEMPLATE.md`).
4. Phím tắt "ONI – Gửi thông báo chuyển khoản" (bấm ▶) *Quét mã QR*, rồi `POST` đúng URL đó (GET trả 405 để mở nhầm bằng Camera
   không kết nối được). Server trả `device_key` dạng `oni_dev.<shopId>.<32 byte base64url>` **đúng một lần**, đánh dấu
   mã đã dùng và chỉ lưu `sha256(device_key)`. `shopId` nằm trong khoá để endpoint công khai tìm được CSDL của shop.
5. Phím tắt lưu khóa vào tệp `Shortcuts/Oni/device-key.txt`. Automation đọc khóa từ tệp này.
6. Oni phát sự kiện `BANK_DEVICE_PAIRED` (Telegram/push, bật trong Cài đặt thông báo) mỗi khi có máy mới kết nối.

> Hạn chế đã biết: tệp trong iCloud Drive/Shortcuts đồng bộ sang các thiết bị cùng Apple ID. Hướng dẫn chủ shop
> tắt đồng bộ iCloud Drive cho Phím tắt nếu dùng chung Apple ID. Rủi ro còn lại được chặn bởi §2 và §7.3:
> lộ khóa **không** đủ để tự gạch nợ vượt ngưỡng.

### 5.2 Vòng đời thiết bị
- Mỗi chi nhánh tối đa 5 máy đang hoạt động.
- Thu hồi: chỉ cần 1 click, có hiệu lực ngay, giữ nguyên lịch sử. Đổi khóa = thu hồi rồi kết nối lại.
- *(Chưa làm — P4)* Tự **tạm khóa** máy khi: hơn 20 tin không parse được trong 1 giờ, hoặc có tin báo tài khoản khác tài khoản đã
  gắn, hoặc vượt rate-limit liên tục. Owner phải bật lại.
- Đổi `account_number` của quỹ, hoặc xoá quỹ, sẽ vô hiệu hoá mọi máy gắn với quỹ đó.

## 6. API nhận tin

### 6.1 `POST /api/ingest/bank-notify`
- Header: `X-Oni-Device-Key: oni_dev_…`. **Không** nhận khóa qua query string hoặc body.
- Body JSON, tối đa 8 KB (nội dung `message` dưới đây chỉ minh họa, định dạng thật lấy từ mẫu tin TPBank):

```json
{
  "event_id": "20261215193105123-48213",
  "app": "TPBank",
  "title": "TPBank Mobile",
  "message": "(TPBank): 15/12/26;19:31 TK: xxxx1234 PS:+150,000VND SD: 2,350,000VND ND: ONIK7Q2X9M chuyen tien",
  "received_at": "2026-12-15T19:31:05+07:00"
}
```

- `event_id`: Phím tắt mẫu dùng *Tạo hàm băm* SHA-256 của `message` (thông báo ngân hàng có giờ và số dư nên
  hai giao dịch khác nhau cho hai hash khác nhau; một thông báo chạy automation hai lần cho cùng hash → `duplicate`).
  Dài 8–100 ký tự `[A-Za-z0-9._:-]`.
- Khoá cũng nhận qua `Authorization: Bearer …`.
- `app` do Phím tắt cấu hình tĩnh, mỗi automation dùng cho một app ngân hàng. Server chỉ dùng `app` để chọn parser
  và **không tin** giá trị này để xác thực.
- `message` tối đa 2.000 ký tự.

Phản hồi:

| Mã | Ý nghĩa |
|---|---|
| 202 `received` | Đã nhận. **Không** có nghĩa là đã thanh toán |
| 202 `duplicate` | Trùng `event_id` và cùng nội dung |
| 202 `ignored` | Tin ghi nợ / tiền ra, tin OTP, hoặc tin không phải thông báo chuyển khoản. Không lưu nội dung |
| 401 | Khóa sai, máy đã thu hồi hoặc đang tạm khóa (thông báo lỗi giống nhau, không cho biết lý do) |
| 409 | Cùng `event_id` nhưng khác nội dung, đánh dấu để rà soát |
| 413 / 415 / 400 | Quá lớn / không phải JSON / sai cấu trúc |
| 422 | Tài khoản trong tin không khớp tài khoản đã gắn với máy |
| 429 | Vượt rate-limit |

### 6.2 Bảo vệ endpoint
- Tra khóa bằng `sha256(key)` qua index unique, sau đó so sánh lại bằng `timingSafeEqual`.
- Rate-limit: 60 tin/phút/máy (đếm trên `bank_signals`); vượt là máy bị **tạm khoá**.
- Sai khoá / sai mã kết nối: 20 lần trong 10 phút mỗi IP thì trả 429 (P4). Đếm trong bảng có sẵn
  `rate_limit_events` (Supabase); IP lấy từ `X-Real-IP` do nginx ghi đè, khách không giả được. Không biết IP thì
  không chặn, tránh một bộ đếm chung chặn nhầm mọi máy.
- Tự tạm khoá máy (P4) khi trong 1 giờ: 10 tin không đọc được, 3 tin của tài khoản khác, hoặc 3 lần dùng lại
  `event_id` với nội dung khác. Máy tạm khoá nhận 401 như khoá sai; chỉ chủ shop **Mở khoá** hoặc **Thu hồi**.
- **Không log** khóa, header, body. Chỉ log `device_id`, mã kết quả và độ dài body.
- Lọc OTP: tin chứa `OTP|mã xác thực|ma xac thuc|không chia sẻ` sẽ trả `ignored` và **không lưu**.

## 7. Xử lý phía server

### 7.1 Parser theo ngân hàng
`apps/web/lib/server/bankNotify/parsers/<bank>.ts`. Mỗi ngân hàng một parser thuần, có test bằng mẫu tin
**đã ẩn danh** (chủ shop gửi). Kết quả:

```ts
type ParsedNotice = {
  bank: 'TPB' | 'VCB' | 'MB' | 'ACB' | 'TCB' | ...
  direction: 'in' | 'out'
  amount: number                    // VND, số nguyên
  accountTail: string               // 3–6 số cuối như trong tin
  balanceAfter?: number
  content: string                   // nội dung chuyển khoản
  bankRef?: string                  // mã GD ngân hàng nếu có
  occurredAt?: string               // thời điểm trong tin (GMT+7)
}
```

Không parse được: lưu `parse_status = 'failed'` (cho owner xem để bổ sung mẫu) và không khớp đơn. Đợt đầu làm
TPBank (theo ảnh chụp), VCB và MB. Các ngân hàng khác bổ sung khi có mẫu tin.

### 7.2 Bảng dữ liệu (Postgres, migration mới)

```sql
bank_notify_devices (
  id, tenant_id, branch_id, fund_id, name,
  key_hash char(64) UNIQUE, created_by, created_at,
  last_seen_at, revoked_at, suspended_at, suspended_reason
)
bank_notify_pairings (
  code_hash char(64) PRIMARY KEY, tenant_id, branch_id, fund_id, name,
  created_by, expires_at, used_at
)
payment_requests (
  id, tenant_id, branch_id, kind ('order'|'debt'),
  code varchar(16), UNIQUE (tenant_id, code),
  order_id, customer_id, amount numeric, allocations jsonb,
  fund_id, status ('pending'|'paid'|'partially_paid'|'expired'|'cancelled'),
  paid_amount numeric, expires_at, share_token UNIQUE,
  created_by, created_at, paid_at
)
bank_signals (
  id, tenant_id, branch_id, source ('iphone'|'sepay'), device_id,
  event_hash char(64), payload_hash char(64),
  UNIQUE (device_id, event_hash),
  bank, account_tail, direction, amount numeric,
  content, bank_ref, occurred_at, received_at,
  parse_status ('ok'|'failed'),
  match_status ('unmatched'|'suggested'|'auto_applied'|'confirmed'|'rejected'|'possible_duplicate'),
  payment_request_id, match_kind ('order'|'debt'|null), match_target_id, match_reason,
  payment_id, decided_by, decided_at,
  message text                 -- đã che số dư (redactBalance); giữ 90 ngày rồi xoá nội dung, giữ số liệu
)
```

Shop dùng Google Sheets / MySQL **không** được bật nguồn iPhone (cần transaction và unique constraint). Màn cài
đặt hiện lý do.

### 7.3 Khớp và chính sách tự gạch nợ
Thứ tự khớp:
1. **Mã yêu cầu thanh toán** (`ONI…`) trong nội dung, còn hạn, đúng chi nhánh, đúng tài khoản nhận (`fund_id`).
   Đây là đường chính cho cả thu tiền đơn (§3.2) lẫn thu nợ (§3.3).
2. **Mã đơn cũ** (`ORD-…`, dùng chung `extractOrderRef`): đơn thuộc chi nhánh và còn nợ. Chỉ để **gợi ý**.
3. Không có mã: gợi ý theo **số tiền khớp đúng** với các yêu cầu `pending` tạo trong 30 phút gần nhất. Chỉ
   gợi ý, **không bao giờ** tự áp dụng.

**Đã chốt (P3b, 2026-12-15):** chủ shop chọn một trong hai chế độ ở *Cài đặt › Đối soát tự động*,
lưu trong `shop_settings.bank_notify_auto_post` / `bank_notify_auto_max_amount` (Supabase, không thêm bảng):

- **Tự ghi sổ** (mặc định BẬT, ngưỡng 10.000.000đ/giao dịch). Tin được ghi sổ ngay (`resolved_by='auto'`) khi
  *tất cả* đúng: khớp đúng **một** mã `ONI…`, QR còn hạn và đang mở, tin có đuôi tài khoản (đã khớp quỹ gắn với máy
  ở bước nhận), không bị đánh `possible_duplicate`, số tiền ≤ ngưỡng. Thiếu/thừa vẫn được ghi (thiếu → còn nợ,
  thừa → trả trước) như khi thu ngân bấm Xác nhận. Còn lại → `suggested`, chờ xác nhận.
- **Duyệt tay**: mọi tin chờ người bấm *Xác nhận* (hộp tin hoặc màn QR của POS), luôn có modal xác nhận.

Lý do mặc định bật: iPhone là của chủ shop và đã kết nối bằng QR một lần; rủi ro còn lại (§10) được giới hạn bởi
ngưỡng, điều kiện khớp mã và **Hoàn tác**.

**Hoàn tác** (`reversePaymentReceiptTx`): mỗi lần ghi sổ lưu nhật ký tác động vào cột JSON
`payment_request_receipts.effects` (bảng có sẵn). Hoàn tác trừ lại `paid_amount`/trả lại `debt_amount` của đơn
(khôi phục trạng thái và phương thức thanh toán nếu chưa ai sửa), trả lại công nợ / trừ trả trước của khách, xoá
dòng `payments` đã tạo, trừ quỹ và lập **phiếu chi cân bằng** `CB-REV-…` (phiếu thu cũ giữ nguyên để đối chiếu).
Tin quay về `unmatched` để gán lại. Từ chối khi: SePay cũng đã ghi khoản này, tiền trả trước đã được dùng, hoặc
khoản ghi sổ trước khi có nhật ký. Bàn/phòng đã trả không tự mở lại.

### 7.4 Chống trùng giữa các nguồn
- Trong cùng máy: `UNIQUE(device_id, event_hash)`.
- Giữa nhiều máy, hoặc giữa iPhone và SePay: nếu có `bank_ref`, khóa chống trùng là
  `(branch, bank, account_tail, bank_ref)`. Nếu không có, coi là **có thể trùng** khi cùng tài khoản, cùng số
  tiền, cùng nội dung, chênh `occurred_at` dưới 5 phút, và gán `possible_duplicate` (không tự áp dụng).
- Khi ghi sổ: payment id tạo từ `bank_signals.id`, dùng `ON CONFLICT DO NOTHING` (cùng cơ chế PR #16).
  Webhook SePay cũng sẽ ghi một dòng `bank_signals` (`source='sepay'`), để tin iPhone đến sau thấy được và đánh
  `possible_duplicate`.

### 7.5 Ghi sổ dùng chung
Tách `postSepayPaymentTx` (PR #16) thành `postBankTransferTx(tx, { source, signalId, ... })`. Hàm này thêm:
- Cập nhật **công nợ khách** (`customers.debt_amount`, `customer_branch_stats`). Đây cũng là lỗ hổng hiện tại
  của webhook SePay: chưa gọi `updateCustomerStats`.
- Phân bổ nhiều đơn khi thu nợ khách theo `allocations` của yêu cầu (nhiều payment, một phiếu thu sổ quỹ).
- Phần dư ghi vào `prepaid_balance` của khách. Đánh dấu yêu cầu `paid` / `partially_paid` trong cùng transaction.
- Ghi `payments.note` / `cashbook.note` kèm nguồn (`iPhone: <tên máy>` hoặc `SePay`) và cấp tin cậy.
- Hoàn tác: `POST /bank-signals/{id}/reverse` (quyền manager) tạo bút toán đảo (payment âm + cashbook chi) và đặt
  lại `match_status`. Không xoá dữ liệu.

## 8. Giao diện

- **POS / Checkout modal** (khi đang chờ QR): QR dùng mã yêu cầu thanh toán, kèm nút *Gửi cho khách*. Hiện
  realtime *"Tiền về 150.000đ · TPBank · iPhone của chủ shop · khớp ONIK7Q2X9M"* với nhãn **Chưa xác minh** (iPhone) hoặc **Đã xác minh** (SePay). Có nút *Xác nhận* /
  *Không phải đơn này*. Kênh realtime dùng cơ chế sẵn có (`REALTIME_SYNC.md`).
- **Chi tiết đơn / Công nợ khách**: nút *Tạo QR thanh toán* / *Tạo QR thu nợ*, danh sách yêu cầu đã gửi kèm
  trạng thái, huỷ yêu cầu.
- **Tài chính › Đối soát chuyển khoản** (`/reconcile`, dưới Sổ quỹ, Công nợ): đối soát trong ngày và hộp thông báo
  chuyển khoản: lọc theo trạng thái, xác nhận, gán thủ công vào đơn/khách, từ chối,
  hoàn tác. Xem tin `failed` để gửi mẫu cho đội Oni.
- **Cài đặt › Đối soát tự động** (cùng mục tài khoản VietQR): chọn **một** cách xác nhận tiền về, SePay hoặc iPhone
  (`shop_settings.bank_notify_enabled`; bật iPhone thì xoá khoá webhook SePay, lưu khoá SePay thì tắt iPhone; chi
  nhánh đang dùng SePay từ chối tin iPhone với 403 và từ chối kết nối máy mới). Khi chọn iPhone: danh sách máy (tên, quỹ, 4 số cuối TK, lần cuối gửi, trạng thái), kết nối
  bằng QR, thu hồi, ngưỡng tự gạch nợ.
- **Báo cáo đối soát cuối ngày**: tổng tiền vào theo nguồn và theo trạng thái, kèm danh sách tin chưa xử lý.
  Gửi Telegram/Push cho owner (`TELEGRAM_NOTIFICATIONS.md`).

## 9. Cảnh báo bất thường (gửi owner)
Sự kiện `BANK_DEVICE_ALERT` (mặc định bật, Telegram/Push):
- Máy gửi tin của tài khoản khác (lần đầu trong 1 giờ), và khi máy bị tạm khoá (kèm lý do).
- Máy mới kết nối: `BANK_DEVICE_PAIRED`. Mỗi lần tiền về / tự ghi sổ: `BANK_NOTIFY_RECEIVED`.

**Đối soát** (P4): mục *Đối soát trong ngày* trên trang cài đặt (chọn ngày): số tin iPhone báo, tự ghi sổ, xác
nhận tay, chưa xử lý, đã hoàn tác, không đọc được; tiền đã ghi vào QR theo nguồn (SePay / iPhone, khoản trùng tính
một lần); danh sách tin chờ xử lý và máy đang tạm khoá. Cron `daily-scan` gửi bản tóm tắt qua sự kiện
`BANK_NOTIFY_DIGEST` (mặc định tắt, chủ shop bật trong cài đặt thông báo).

Chưa làm: ngưỡng tổng tự ghi sổ theo ngày; cảnh báo tin iPhone không có tín hiệu SePay tương ứng (cần P5).
Bỏ: đối chiếu số dư giữa các tin (ONI không lưu số dư, quyết định 2026-12-15).

## 10. Giới hạn cần nói rõ với chủ shop
- iPhone phải bật, có mạng, và app ngân hàng phải hiện **nội dung** trong thông báo. Một số ngân hàng ẩn nội dung
  khi khóa màn hình.
- Phím tắt gửi thất bại sẽ **không tự gửi lại**. Đối soát cuối ngày (§8) bù cho trường hợp này.
- Đây không phải xác nhận từ ngân hàng. Với đơn giá trị cao, vẫn kiểm tra app ngân hàng hoặc dùng SePay.

## 11. Lộ trình

| Giai đoạn | Nội dung | Kết quả |
|---|---|---|
| P0 | PR #16 webhook SePay | ✅ đã mở PR |
| P1 ✅ | `payment_requests` + QR theo mã `ONI…` ở CheckoutModal và công nợ khách, trang `/pay/{token}` gửi khách. SePay khớp theo mã mới | Luồng tạo đơn → gửi QR chạy được với SePay |
| P2 ✅ | Kết nối iPhone, `POST /api/ingest/bank-notify`, parser lấy từ pay-personal (MIT, `bankNotify/vendor/payPersonal`, kiểm bằng 176 tin mẫu của họ), `bank_signals`, hộp tin | Chủ shop thấy tiền về trong Oni |
| P3 ✅ | Gợi ý trên màn QR của POS + nút Xác nhận; hộp tin: Xác nhận / Gán QR / Bỏ qua; ghi sổ qua `settlePaymentRequestTx` (chung với SePay); SePay và iPhone cùng báo một khoản chỉ ghi một lần (`twin_of`). Tự ghi sổ (bật/tắt, ngưỡng) và Hoàn tác (§7.3) | Tiền về đúng mã là xong, nhầm thì hoàn tác |
| P4 ✅ | Cảnh báo bất thường, tự khoá máy gửi tin lạ, giới hạn thử khoá sai theo IP, báo cáo đối soát (§6.2, §9) | Giảm rủi ro khi máy bị lạm dụng |
| P5 | SePay ghi vào `bank_signals`, chống trùng chéo nguồn | Một hộp tin cho mọi nguồn |

## 12. Kiểm thử
- Unit: từng parser với mẫu tin thật đã ẩn danh. Lọc OTP. Logic khớp và chính sách auto-apply (bảng quyết định).
- Integration Postgres (mẫu `tests/sepay/pg.integration.test.ts`): gửi trùng, gửi song song, máy bị thu hồi,
  tài khoản lệch, chéo nguồn SePay + iPhone, hoàn tác.
- Thử thực tế trên iPhone thật với TPBank trước khi mở cho shop khác.

## 13. Quyết định đã chốt (2026-12-15)
1. **Ngưỡng tự gạch nợ mặc định: 10.000.000đ / giao dịch** (chủ shop chỉnh được). Mọi sự kiện tiền về / gạch nợ
   phát ra một **link broadcast** (webhook đi) để sau này gắn Telegram hoặc bot.
2. **Chỉ chủ shop** (owner) được kết nối và thu hồi thiết bị iPhone.
3. **Một QR trả được nhiều lần** cho đến khi đủ hoặc dư: yêu cầu ở `partially_paid` và vẫn nhận tiền cho tới khi
   `paid_amount ≥ amount`. Phần dư ghi vào tài khoản khách (`prepaid_balance`, đã có). Khách lẻ không có tài
   khoản thì phần dư chỉ được ghi nhận và cảnh báo, chờ thu ngân xử lý.
4. **Oni phát hành Phím tắt mẫu chính thức** (link iCloud) cho mọi shop, hướng dẫn kèm trong app.

## Lọc tin trên server (2026-12-15)

Phím tắt gửi mọi thông báo của app ngân hàng; server quyết định giữ hay bỏ, không lọc trên iPhone (mỗi ngân hàng viết tin một kiểu, lọc bằng điều kiện đơn giản dễ bỏ sót tin chuyển khoản).

| Tin | Xử lý |
|---|---|
| OTP, quảng cáo, nhắc nhở, giao dịch thất bại, tiền ra | Bỏ, không lưu |
| Không có số tiền nào (chúc mừng, thông báo đăng nhập…) | Bỏ, không lưu, không tính vào ngưỡng khoá máy |
| Có dạng số tiền nhưng không đọc được | Lưu "Không đọc được", tính vào ngưỡng khoá máy |
| Tiền vào có mã ONI hoặc mã đơn | Khớp và xử lý (tự ghi sổ hoặc chờ duyệt) |
| Tiền vào không mã, số tiền bằng đúng số còn chờ của **một** QR đang mở | Lưu làm gợi ý, luôn phải bấm xác nhận |
| Tiền vào không mã, không khớp hoặc khớp nhiều QR | Bỏ, không lưu (thường là tiền riêng của chủ shop) |

Công nợ không có mã trong nội dung: gạch tay ở trang Công nợ. Không đoán theo tổng nợ của khách (shop lớn có nhiều khách cùng số nợ tròn).
