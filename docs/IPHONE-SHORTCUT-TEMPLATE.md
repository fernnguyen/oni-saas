# Phím tắt mẫu ONI cho iPhone (thông báo chuyển khoản)

Quyết định 2026-12-15: ONI phát hành Phím tắt mẫu cho mọi shop. Phím tắt mẫu **không chứa bí mật**: khoá thiết bị
chỉ được tạo khi chủ shop quét mã kết nối, và được lưu trong một tệp trên iPhone.

Ai dựng mẫu: một người của ONI, trên iPhone iOS 17+, rồi *Chia sẻ › Sao chép liên kết iCloud* cho từng Phím tắt.
Đặt hai liên kết vào biến môi trường của web để trang Cài đặt hiển thị nút tải:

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
| 6 | Lưu tệp | Vào `Shortcuts/ONI/device.json`, **Ghi đè nếu tệp tồn tại**, tắt *Hỏi nơi lưu* |
| 7 | Hiện thông báo | `Đã kết nối với [shop_name], tài khoản …[account_tail]` |

## 2. "ONI – Gửi thông báo chuyển khoản"

Nhận đầu vào là văn bản (nội dung thông báo).

| # | Hành động | Cấu hình |
|---|---|---|
| 1 | Lấy tệp từ thư mục | `Shortcuts/ONI/device.json`; nếu không có → Dừng phím tắt |
| 2 | Lấy từ điển từ đầu vào | từ tệp ở bước 1 |
| 3 | Tạo hàm băm | SHA256 của *Đầu vào phím tắt* |
| 4 | Nhận nội dung của URL | URL = giá trị `url`; **POST**; Tiêu đề `X-Oni-Device-Key` = giá trị `key`, `Content-Type` = `application/json`; Nội dung JSON: `event_id` = *Hàm băm*, `app` = tên app ngân hàng, `message` = *Đầu vào phím tắt* |

Không hiện thông báo khi thành công (tránh làm phiền mỗi lần tiền về).

## 3. Tự động hoá (chủ shop tự tạo trên máy, mỗi app ngân hàng một lần)

1. Phím tắt › Tự động hoá › **+** › *Ứng dụng nhận được thông báo* (iOS 18+: "Khi tôi nhận được thông báo từ").
2. Chọn app ngân hàng (TPBank Mobile, VCB Digibank, MB Bank…), **Chạy ngay**, tắt *Thông báo khi chạy*.
3. Hành động: *Chạy phím tắt* "ONI – Gửi thông báo chuyển khoản", đầu vào = **Nội dung thông báo**.

## Lưu ý an toàn cho chủ shop

- Chỉ quét mã kết nối bằng Phím tắt ONI, không bằng Camera; mã dùng một lần, hết hạn sau 10 phút.
- Nếu dùng chung Apple ID với người khác, tắt đồng bộ iCloud Drive cho thư mục Phím tắt: tệp `device.json` có thể
  đồng bộ sang máy khác.
- Mất máy / đổi máy: *Thu hồi* thiết bị trong Oni, rồi kết nối lại.
- Tin từ iPhone chỉ là **gợi ý** trong Oni; tiền chưa được ghi sổ cho tới khi thu ngân xác nhận (P3).

## Số dư tài khoản

Tin ngân hàng thường kèm số dư. ONI **che số dư trước khi lưu** (ví dụ `SD: ***VND`), không lưu số dư ở cột
nào, và không hiển thị số dư ở đâu. Các mã hash lưu trong ONI cũng được tính sao cho không suy ngược ra số dư.
