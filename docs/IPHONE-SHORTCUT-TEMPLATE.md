# Phím tắt mẫu ONI cho iPhone (thông báo chuyển khoản)

**Cập nhật 2026-12-15: chỉ còn một Phím tắt**, "ONI – Gửi thông báo chuyển khoản" (`/shortcuts/oni-gui-thong-bao-chuyen-khoan.shortcut`,
sinh bởi `scripts/shortcuts/build_shortcuts.py`). Nó mang sẵn trigger "Khi tôi nhận được thông báo từ" (chưa chọn app) và tự làm:

- **Bấm ▶, chưa kết nối:** lấy link kết nối từ bộ nhớ tạm (nút "Sao chép link kết nối" trong ONI, cho người chỉ có iPhone) hoặc quét
  mã QR "Kết nối iPhone", POST để lấy khoá, lưu `ONI/device.txt`, rồi gửi tin thử.
- **Bấm ▶, đã kết nối:** gửi tin với nội dung rỗng; ONI coi đó là tin thử và trả `message` ("Kết nối thành công") hoặc
  `alert_error` (lý do, kèm OK để kết nối lại). Phím tắt chỉ hiện hộp thông báo khi có một trong hai trường này. iOS có thể coi văn
  bản rỗng là "có giá trị", nên Phím tắt không tự phân biệt chạy tay và chạy từ tự động hoá.
- **Tự động hoá chạy (có thông báo):** gửi thông báo tới ONI, im lặng (ONI không trả hai trường trên cho tin thật).
- Lần đầu gửi, iOS hỏi cho phép gửi văn bản tới `<shop>.oni.vn`: chọn **Luôn cho phép**. Hộp này hiện cả khoá thiết bị, không chụp gửi.

Cài đặt › Đối soát tự động hướng dẫn 3 bước có nút Tiếp: tải phím tắt → chọn ngân hàng và kết nối → bật tự động hoá.
Các mục dưới đây mô tả thiết kế cũ (hai Phím tắt) để tham khảo.

Quyết định 2026-12-15: ONI phát hành Phím tắt mẫu cho mọi shop. Phím tắt mẫu **không chứa bí mật**: khoá thiết bị
chỉ được tạo khi chủ shop quét mã kết nối, và được lưu trong một tệp trên iPhone.

**Tệp mẫu được sinh từ code** (2026-12-15): `scripts/shortcuts/build_shortcuts.py` dựng hai Phím tắt dưới đây,
ký bằng `shortcuts sign --mode anyone` (cần một máy Mac đăng nhập iCloud) và ghi vào `apps/web/public/shortcuts/`:

- `/shortcuts/oni-ket-noi-iphone.shortcut`
- `/shortcuts/oni-gui-thong-bao-chuyen-khoan.shortcut`

Trang *Cài đặt › Đối soát tự động* (khi chọn iPhone) có link tải và mã QR của hai tệp để quét bằng Camera iPhone.
Sửa Phím tắt thì sửa script rồi chạy lại:

```
python3 scripts/shortcuts/build_shortcuts.py
```

Nếu muốn dùng bản dựng tay trên iPhone (*Chia sẻ › Sao chép liên kết iCloud*), đặt hai biến dưới đây; chúng được ưu
tiên hơn tệp trong `public/shortcuts`. Đây là biến `NEXT_PUBLIC_*`, phải có lúc build (thêm vào `deploy.yml`):

```
NEXT_PUBLIC_ONI_SHORTCUT_PAIR_URL=https://www.icloud.com/shortcuts/…
NEXT_PUBLIC_ONI_SHORTCUT_NOTIFY_URL=https://www.icloud.com/shortcuts/…
```

## 1. "ONI – Kết nối iPhone"

| # | Hành động | Cấu hình |
|---|---|---|
| 1 | Quét mã QR hoặc mã vạch | — |
| 2 | Nhận nội dung của URL | URL = *Mã QR*; Phương thức **POST**; Nội dung yêu cầu JSON rỗng |
| 3 | Lấy giá trị từ điển | Khoá `device_key` từ *Nội dung URL* |
| 4 | Nếu *Giá trị từ điển* không có giá trị | Hiện thông báo `error` của phản hồi, Dừng phím tắt |
| 5 | Văn bản | `{"key":"[device_key]","url":"[ingest_url]"}` (hai biến lấy từ phản hồi) |
| 6 | Lưu tệp | Vào `Shortcuts/ONI/device.txt` (iOS lưu văn bản thành `.txt`), **Ghi đè nếu tệp tồn tại**, tắt *Hỏi nơi lưu* |
| 7 | Hiện thông báo | `Đã kết nối với [shop_name], tài khoản …[account_tail]` |

## 2. "ONI – Gửi thông báo chuyển khoản"

Nhận đầu vào là thông báo hoặc văn bản (tự động hoá truyền vào).

| # | Hành động | Cấu hình |
|---|---|---|
| 1 | Lấy tệp | `ONI/device.txt`; không có → thông báo "ONI chưa kết nối", Dừng phím tắt |
| 2 | Lấy từ điển từ đầu vào | từ tệp ở bước 1; lấy giá trị `key`, `url` |
| 3 | Lấy văn bản từ đầu vào | *Đầu vào phím tắt*; rỗng (chạy tay) → gửi **tin thử** `ONI-KIEM-TRA-KET-NOI`, hiện câu trả lời của ONI ("Kết nối thành công" hoặc lỗi), Dừng phím tắt |
| 4 | Tạo hàm băm | SHA256 của văn bản ở bước 3 |
| 5 | Nhận nội dung của URL | URL = `url`; **POST**; Tiêu đề `X-Oni-Device-Key` = `key`; Nội dung JSON: `event_id` = *Hàm băm*, `message` = văn bản ở bước 3 |

Không hiện thông báo khi thành công (tránh làm phiền mỗi lần tiền về).

## 3. Tự động hoá (chủ shop tự tạo trên máy, mỗi app ngân hàng một lần)

1. Phím tắt › Tự động hoá › **+** › *Ứng dụng nhận được thông báo* (iOS 18+: "Khi tôi nhận được thông báo từ").
2. Chọn app ngân hàng (TPBank Mobile, VCB Digibank, MB Bank…), **Chạy ngay**, tắt *Thông báo khi chạy*.
3. Hành động: *Chạy phím tắt* "ONI – Gửi thông báo chuyển khoản", đầu vào = **Nội dung thông báo**.

## Lưu ý an toàn cho chủ shop

- Chỉ quét mã kết nối bằng Phím tắt ONI, không bằng Camera; mã dùng một lần, hết hạn sau 10 phút.
- Nếu dùng chung Apple ID với người khác, tắt đồng bộ iCloud Drive cho thư mục Phím tắt: tệp `device.txt` có thể
  đồng bộ sang máy khác.
- Mất máy / đổi máy: *Thu hồi* thiết bị trong Oni, rồi kết nối lại.
- Tin từ iPhone chỉ là **gợi ý** trong Oni; tiền chưa được ghi sổ cho tới khi thu ngân xác nhận (P3).

## Số dư tài khoản

Tin ngân hàng thường kèm số dư. ONI **che số dư trước khi lưu** (ví dụ `SD: ***VND`), không lưu số dư ở cột
nào, và không hiển thị số dư ở đâu. Các mã hash lưu trong ONI cũng được tính sao cho không suy ngược ra số dư.

## Tin thử kết nối

Chạy tay "ONI – Gửi thông báo chuyển khoản" gửi `message` rỗng (server đổi thành `ONI-KIEM-TRA-KET-NOI`; gửi thẳng chuỗi này cũng được).
ONI kiểm tra khoá và chế độ của chi nhánh, chỉ cập nhật `last_seen_at` của thiết bị (không tạo tin, không ghi sổ) và trả
`{"status":"test","message":"iPhone … đã kết nối với ONI – <shop>…"}`. Khoá sai/thu hồi/tạm khoá trả 401, chi nhánh đang dùng
SePay trả 403, cả hai kèm `error` để Phím tắt hiện cho chủ shop. Bước 4 trong Cài đặt › Đối soát tự động chờ `last_seen_at`
thay đổi để báo "Kết nối thành công" trên web.

## Tự động hoá gắn sẵn (iOS 26 trở lên)

Phím tắt chia sẻ từ iOS 26 giữ được trigger (`WFWorkflowTriggers`). "ONI – Gửi thông báo chuyển khoản" mang sẵn trigger
`WFNotificationTrigger` *chưa chọn ứng dụng*: sau khi tải, chủ shop mở Phím tắt, chọn app ngân hàng và bật tự động hoá
(nhập về ở trạng thái tắt). Phím tắt đọc thông báo từ đầu ra của trigger, hoặc từ đầu vào khi một tự động hoá tạo tay gọi nó
(iOS cũ). Chưa thử trên iPhone: nếu iOS không nhận trigger chưa chọn app, phải gắn một app mặc định hoặc phát hành theo từng ngân hàng.

