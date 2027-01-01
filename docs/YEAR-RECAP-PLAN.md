# Tổng kết năm (Year Recap): kế hoạch

Ngày lập: 01/01/2027. Trạng thái: xong bước 1 đến 4 ở bản desktop, chưa thử với tài khoản thật.
Bản mẫu bấm được: `docs/mockups/year-recap.html` (số liệu minh họa, chọn được 5 ngành).

## 1. Mục tiêu

- Chủ quán xem lại một năm kinh doanh dưới dạng story toàn màn hình, rồi tải một ảnh đẹp để đăng Facebook hoặc Zalo.
- Làm trên web desktop trước. Mobile chỉ bắt đầu khi bản desktop đã ổn.
- Mỗi con số phải đúng và giải thích được. Thiếu dữ liệu thì bỏ màn đó, không hiện số 0.

**Thời điểm:** Tết Đinh Mùi là 06/02/2027. Nên phát hành trong tháng 1 và mở xem đến hết tháng 2.

**Năm đầu chưa tròn:** repo có commit đầu tiên ngày 06/05/2026 nên năm 2026 của các shop đều chưa đủ 12 tháng. Lời dẫn là "từ ngày 15/5", và không so sánh với năm trước. So sánh cùng kỳ bắt đầu từ tổng kết 2027.

## 2. Kịch bản 10 màn

| # | Màn | Dữ liệu | Hiện khi |
|---|---|---|---|
| 1 | Mở đầu | Tên shop, ngày có đơn đầu tiên | Luôn hiện |
| 2 | Số ngày mở cửa, chuỗi ngày dài nhất, lịch chấm màu | Số ngày có đơn trong `orders.created_at` | ≥ 14 ngày |
| 3 | Số đơn, trung bình mỗi ngày | Đếm `orders` | Luôn hiện |
| 4 | Doanh thu theo tháng, tháng cao nhất | `orders.total_amount` trừ hoàn tiền | ≥ 2 tháng |
| 5 | Ngày kỷ lục, gấp mấy lần ngày thường | Ngày có doanh thu cao nhất | ≥ 14 ngày |
| 6 | Top 5 sản phẩm | `order_items` | ≥ 3 sản phẩm |
| 7 | Giờ vàng | Giờ của `orders.created_at` | ≥ 50 đơn |
| 8 | Khách quay lại, 3 khách thân nhất | `orders.customer_id` | ≥ 5 khách quay lại |
| 9 | Danh hiệu của năm | Suy ra từ các số trên | Luôn có danh hiệu dự phòng |
| 10 | Ảnh chia sẻ: doanh thu thuần, lợi nhuận gộp, lượt mua, sản phẩm bán ra (hoặc đêm nghỉ, giờ chơi), kỷ lục bán. Tùy chọn: bán chạy nhất, khách quay lại | Mỗi dòng có icon màu, nút tải PNG | Luôn hiện, dòng thiếu dữ liệu thì bỏ |

Shop dưới 30 đơn hoặc dưới 14 ngày bán không thấy lời mời xem.

### Theo ngành

Khung 10 màn giữ nguyên. Mỗi ngành đổi màu, hoa văn, minh họa, cách gọi và nội dung màn 6, 8, 9.

| Ngành | Màu chủ đạo | Hoa văn | Màn 6 | Màn 8 |
|---|---|---|---|---|
| Cafe, nhà hàng | Cam, vàng nắng | Hạt cà phê, tách, bánh | Món bán chạy | 3 khách thân nhất |
| Nhà nghỉ, khách sạn | Xanh biển, vàng | Chìa khóa, trăng, vali, sóng | Phòng được chọn nhiều nhất | Tổng số đêm nghỉ |
| Sân thể thao (pickle, cầu lông...) | Xanh lá, vàng chanh | Bóng, vợt, cúp | Sân được đặt nhiều nhất | Tổng giờ chơi |
| Nhà thuốc | Xanh ngọc, hồng nhạt | Chữ thập, viên thuốc, lá, lọ | Nhóm hàng, không nêu tên thuốc | Số lượt khách sau 21 giờ |
| Tạp hóa, bán lẻ chung | Hồng đỏ, vàng | Giỏ hàng, trứng, sữa, mì | Sản phẩm bán chạy | 3 khách thân nhất |
| Bi-a (chưa có trong mẫu) | Tím, xanh dương | Bi, cơ, lơ | Bàn được chọn nhiều nhất | Tổng giờ chơi |
| Thời trang (chưa có trong mẫu) | Hồng, tím nhạt | Móc áo, váy, nút áo | Mẫu bán chạy | 3 khách thân nhất |
| Dịch vụ theo giờ (chưa có trong mẫu) | Xanh dương, xanh ngọc | Đồng hồ, tay cầm chơi game | Phòng hoặc máy được chọn nhiều nhất | Tổng giờ sử dụng |

**Nhận diện ngành**
- Lấy từ `shops.industry_type`: `fnb`, `lodging`, `sports_court`, `billiards`, `fashion`, `service_hourly`, `retail`.
- Nhà thuốc và tạp hóa đều là `retail`. Coi là nhà thuốc khi đủ nhiều sản phẩm có thông tin dược trong `products.metadata` (`registration_no`, `medicine_code`, `active_ingredient`). Ngưỡng đề xuất là 20%, cần đo trên production.
- `retail` còn gồm cửa hàng điện thoại, máy tính. Nhóm này dùng hoa văn bán lẻ chung, không dùng hình mì gói hay trứng.
- Chủ shop đổi được chủ đề nếu ONI đoán sai.
- Sân pickle và sân cầu lông cùng là `sports_court`. Đoán môn theo tên sân, không rõ thì dùng hoa văn thể thao chung.

**Quy tắc riêng**
- Câu chữ không giả định địa bàn hay thói quen của khách: không dùng "khu phố", "xóm", "tan làm", "ghé biển". Câu nào cũng phải đúng với shop ở quê lẫn thành phố.
- Nhà thuốc không hiện tên thuốc và tên khách. Mua thuốc gì là thông tin sức khỏe, còn đăng tên thuốc kê đơn có thể bị xem là quảng cáo thuốc. Cần kiểm tra lại quy định trước khi phát hành.
- Nhà nghỉ, khách sạn không hiện tên khách, kể cả viết tắt.

### Danh hiệu (xét danh hiệu riêng của ngành trước, sau đó lấy điều kiện đầu tiên khớp)

Ngưỡng dưới đây là đề xuất, cần chỉnh lại theo phân bố số liệu thật.

| Danh hiệu | Điều kiện |
|---|---|
| Khởi đầu ngày mới | > 30% đơn trước 9 giờ |
| Cú đêm chăm chỉ | > 30% đơn sau 21 giờ |
| Bền bỉ không nghỉ | Mở ≥ 95% số ngày kể từ đơn đầu tiên, tối thiểu 90 ngày |
| Nơi khách luôn quay lại | > 40% đơn có tên khách là của khách quay lại |
| Ngôi sao cuối tuần | > 45% đơn vào thứ Bảy và Chủ nhật |
| Tăng tốc ngoạn mục | Tháng cuối ≥ 1,5 lần trung bình các tháng trước |
| Điểm hẹn mùa hè (lưu trú) | > 45% doanh thu từ tháng 6 đến tháng 8 |
| Sân đấu không ngủ (sân thể thao) | > 40% lượt đặt từ 17 giờ |
| Trạm sạc sức khỏe (nhà thuốc) | Mở ≥ 95% số ngày |
| Điểm đến quen thuộc (tạp hóa) | > 40% đơn từ khách quay lại |
| Một năm đáng nhớ | Dự phòng |

Màn chia sẻ cho chủ shop chọn một trong tối đa 5 danh hiệu: 2 danh hiệu đạt được theo số liệu, còn lại là câu trung tính hợp ngành (`TITLE_CHOICES` trong `recap.ts`). Nhà thuốc có thêm: Điểm tựa an tâm, Tận tâm mỗi ngày, Khỏe cùng bà con.

Shop "Bán lẻ" có ít nhất 3 trong 10 món bán chạy là hàng tạp hóa (mì, sữa, nước, trứng…) sẽ dùng giao diện tạp hóa.

Trang chủ của chi nhánh có popup (một lần cho mỗi shop, mỗi năm, trên từng trình duyệt) và banner để mở lại. Cả hai chỉ hiện với chủ sở hữu (`isTenantOwner`) và chỉ khi shop đủ dữ liệu. Menu Báo cáo vẫn theo quyền `reports.view_shop`.

## 3. Độ tin cậy của dữ liệu

Đo trên DB local `oni_saas_local` (dữ liệu thử, 307 đơn). Cần đo lại trên production trước khi chốt ngưỡng.

| Vấn đề | Số đo được | Cách xử lý |
|---|---|---|
| Đơn hủy vẫn nằm trong bảng đơn | 70/307 đơn | Chỉ tính `completed`, `partially_refunded`, `refunded` |
| Khách lẻ dùng chung một mã khách | 99/196 đơn hợp lệ | Loại mã này khỏi mọi chỉ số về khách |
| Khách nhập hàng loạt từ phần mềm cũ | 8.844/8.882 khách | Không dùng ngày tạo khách. Đếm theo đơn hàng |
| Giá vốn không được lưu lúc bán | 9/662 dòng có giá vốn, 208 dòng phải lấy giá vốn hiện tại | Chỉ hiện lợi nhuận gộp khi ≥ 90% doanh thu hàng hóa có giá vốn. Cách tính giống Báo cáo lợi nhuận |
| Giờ vào/ra thiếu hoặc sai định dạng | 37/68 đơn có giờ ra, 9 giờ vào sai định dạng | Chỉ hiện tổng giờ khi ≥ 80% đơn có đủ giờ |
| Một đơn lớn tạo ra ngày kỷ lục | 1 đơn chiếm 114,8/153,4 triệu của ngày cao nhất | Chủ quán có thể ẩn màn. Kèm số đơn của ngày đó |
| Tiền giờ, tiền phòng lẫn trong sản phẩm | Có | Lọc bằng `isTimeChargeProduct` sẵn có |
| `employee_id` có thể là email | Có trong luồng bàn | Không hiện nhân viên xuất sắc ở bản đầu |

**Lệch với báo cáo hiện tại:** Báo cáo tổng quan (từ 01/2027) và Báo cáo lợi nhuận đều đã loại đơn hủy nhưng vẫn tính đơn đang mở. Tổng kết năm chỉ tính đơn đã hoàn tất, nên có thể thấp hơn Tổng quan. Nếu còn đơn đang mở, số này cũng thấp hơn Báo cáo lợi nhuận. Việc sửa Tổng quan tách riêng vì làm đổi số shop đang thấy.

## 4. Quyền riêng tư

- Ảnh chia sẻ hiện sẵn doanh thu thuần và lợi nhuận gộp. Chủ quán bật hoặc tắt từng dòng trước khi tải.
- Tên khách trong story được viết tắt (nhà thuốc và lưu trú không hiện) và không bao giờ xuất hiện trên ảnh.
- Ảnh được tạo ngay trên trình duyệt. Bản đầu không có link công khai và không tải dữ liệu lên đâu.
- Người xem cần quyền `reports.view_shop`, giống Báo cáo tổng quan.

## 5. Thiết kế kỹ thuật

```
reports/recap/page.tsx
  └─ RecapClient (story, phím mũi tên, Esc)
       └─ GET /api/shops/[shopId]/reports/recap?year=2026
            └─ requireShopAccess → runReport → withReportTx → buildRecap()
```

**Dùng lại**
- `withReportTx`: giao dịch chỉ đọc, giới hạn 5 giây.
- `runReport`: tối đa 3 báo cáo cùng lúc, chống gọi trùng.
- Index `idx_orders_tenant_branch_created_at`.
- Cách vẽ canvas và tải ảnh trong `lib/pos/qrCard.ts`.

**Tạo mới**

| File | Nội dung |
|---|---|
| `apps/web/lib/server/reports/recapQueries.ts` | Các câu SQL gộp theo năm |
| `apps/web/lib/server/reports/loadRecap.ts` | Chạy SQL và ghép thành tổng kết |
| `apps/web/lib/server/reports/recap.ts` | Hàm thuần: chọn màn, chọn danh hiệu |
| `apps/web/app/api/shops/[shopId]/reports/recap/route.ts` | API |
| `apps/web/app/t/[slug]/[branch]/reports/recap/` | Trang, các màn, ảnh chia sẻ |
| `apps/web/lib/recap/themes.ts` | Màu, hoa văn, cách gọi và quy tắc ẩn theo ngành |
| `apps/web/lib/recap/shareCard.ts` | Vẽ PNG 1080×1350 và 1080×1920 |
| `tests/reports/recap*.test.ts` | Test hàm thuần và SQL |

**Quyết định**
- **Không thêm thư viện.** Chuyển động dùng CSS, minh họa dùng SVG, ảnh dùng canvas. Canvas phải chờ font tải xong (`document.fonts.load`) để không lỗi dấu tiếng Việt.
- **Cache 1 giờ, chưa tạo bảng mới.** Đơn cũ vẫn có thể bị sửa hoặc trả hàng.
- **Chỉ hỗ trợ Postgres ở bản đầu.** Shop dùng Google Sheets hoặc MySQL không thấy lời mời, vì phải đọc toàn bộ đơn cả năm.
- **Tổng kết theo chi nhánh.** Gộp cả chuỗi để sau.
- API trả về danh sách màn đã chọn, để mobile dùng lại nguyên vẹn.

**Lối vào:** một dải mời trên trang chủ chi nhánh (đóng được, hiện từ 01/01 đến hết tháng 2) và mục "Tổng kết năm" trong nhóm Báo cáo.

## 6. Các bước

| Bước | Kết quả | Điều kiện xong |
|---|---|---|
| 1. Số liệu (xong) | SQL, hàm chọn màn, API, test | Đã khớp cách tính của Báo cáo lợi nhuận ở 4 chi nhánh local, xét trên đơn đã hoàn tất. Khoảng 0,6 giây với 100.000 đơn trên máy local. Chưa đo trên production |
| 2. Story desktop (xong) | 10 màn cho 5 ngành trong mẫu, phím tắt, chế độ giảm chuyển động | Đúng ở 1280, 1440 và 1920px. Tên shop và tên món dài không vỡ |
| 3. Ảnh chia sẻ (xong) | PNG 4:5 và 9:16, chọn danh hiệu, bật/tắt từng dòng | Dấu tiếng Việt đúng trên Chrome, Safari, Edge |
| 4. Ngành còn lại (xong) | Bi-a, thời trang, dịch vụ theo giờ, bán lẻ chung | Thử mỗi ngành một shop |
| 5. Mở dần | Vài shop trước, sau đó tất cả | Chủ quán xác nhận số liệu hợp lý |
| 6. Mobile | Dùng lại API, chia sẻ bằng bảng chia sẻ của máy | Chỉ làm sau khi bước 5 ổn |

Bước 1 đến 3 là đủ để phát hành lần đầu. Nhánh mới tách từ `main`, không làm trên `fix/mobile-phone-signin`.

## 7. Để sau

- Lưu giá vốn vào đơn lúc bán, để lợi nhuận không đổi khi giá nhập thay đổi.
- Nhân viên của năm: khi có tên hiển thị thay cho email.
- So với năm trước: từ tổng kết 2027.
- Link công khai và so sánh với các quán khác: cần chủ quán đồng ý.
