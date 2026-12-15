# Thuế & sổ sách hộ kinh doanh (áp dụng từ 2026)

> Tài liệu nghiệp vụ cho màn hình **Báo cáo thuế** (`/reports/tax`).
> Cập nhật: 15/12/2026. Nguồn là các trang tổng hợp pháp luật (liệt kê cuối
> trang), **chưa đối chiếu với văn bản gốc trên Công báo**. Trước khi đổi số
> liệu trong code, kiểm tra lại văn bản gốc trên vanban.chinhphu.vn.

## 1. Khung pháp lý

| Văn bản | Nội dung dùng trong ONI |
|---|---|
| Nghị quyết 198/2025/QH15 | Bỏ thuế khoán từ 01/01/2026, hộ kinh doanh chuyển sang tự kê khai |
| Luật Thuế TNCN 109/2025/QH15 (Điều 7) | Thuế suất TNCN của hộ kinh doanh |
| Nghị định 68/2026/NĐ-CP (05/3/2026) | Quản lý thuế hộ, cá nhân kinh doanh; ban đầu ngưỡng 500 triệu |
| Nghị định 141/2026/NĐ-CP (29/4/2026) | Sửa NĐ 68: **ngưỡng nâng lên 1 tỷ đồng/năm**, áp dụng từ 01/01/2026 |
| Thông tư 152/2025/TT-BTC (31/12/2025) | Chế độ kế toán hộ kinh doanh, mẫu sổ S1a…S3a-HKD (thay TT 88/2021) |
| Luật Thuế GTGT 48/2024/QH15 | Tỷ lệ % GTGT trên doanh thu |
| Thông tư 18/2026/TT-BTC (05/3/2026) | Hồ sơ, thủ tục quản lý thuế hộ kinh doanh, các mẫu tờ khai |
| Thông tư 50/2026/TT-BTC (13/5/2026) | Sửa TT 18: ban hành lại mẫu 01/CNKD, 01/TKN-CNKD, 01/BĐS, 02/BK-KTBĐS cho khớp ngưỡng 1 tỷ. **Không** quy định tỷ lệ thuế |
| Thông tư 89/2026/TT-BTC (30/6/2026) | Ban hành mẫu 01/TKN-CNKD đang dùng (template `01_TKN_CNKD.docx` ghi rõ TT 89) |
| Luật 33/2026/QH16 (thông qua 20/11/2026, hiệu lực 01/01/2027) | Sửa khoản 3, 5 Điều 7 Luật Thuế TNCN: từ **kỳ tính thuế 2027**, hộ có doanh thu năm trên 1 tỷ **đến 10 tỷ** được chọn tính TNCN theo % doanh thu hoặc theo thu nhập (2026: chỉ đến 3 tỷ). Mức doanh thu chi tiết và thời gian giữ ổn định phương pháp do Chính phủ quy định — nghị định hướng dẫn mới ở dạng dự thảo (01/12/2026) |

Các nguồn cũ (trước NĐ 141) vẫn ghi ngưỡng 500 triệu và công thức
`(doanh thu − 500 triệu)`. Đó là quy định đã bị thay thế.

## 2. Nhóm hộ kinh doanh theo doanh thu năm

Ngưỡng tính trên **tổng doanh thu của cá nhân** (mọi địa điểm, mọi cửa hàng),
không phải từng chi nhánh.

| Doanh thu năm | GTGT | TNCN | Sổ phải mở (TT 152) | Khai thuế |
|---|---|---|---|---|
| ≤ 1 tỷ | Không chịu | Không nộp | **S1a-HKD** | Thông báo doanh thu năm trước 31/01 năm sau (Mẫu 01/TKN-CNKD) |
| > 1 tỷ – 3 tỷ | % × doanh thu | Chọn 1: tỷ lệ % × (DT − 1 tỷ) **hoặc** 15% × (DT − chi phí) | **S2a-HKD** (theo %) hoặc S2b + S2c (+S2d, S2e) (theo thu nhập) | Mẫu 01/CNKD theo quý (tháng nếu > 50 tỷ) |
| > 3 tỷ | % × doanh thu | Bắt buộc theo thu nhập: 17% (≤ 50 tỷ), 20% (> 50 tỷ) | S2b + S2c (+S2d, S2e) | Như trên, quyết toán TNCN trước 31/03 |

**Từ kỳ tính thuế 2027 (Luật 33/2026/QH16):** mốc "> 3 tỷ" ở bảng trên thành
**> 10 tỷ** — hộ trên 1 tỷ đến 10 tỷ được chọn phương pháp; trên 10 tỷ tính theo
thu nhập. Ngưỡng 1 tỷ, tỷ lệ % theo ngành và cách tính TNCN trên phần vượt 1 tỷ
không thấy thay đổi trong các bài đã đọc. Code: `incomeMethodRequiredRevenue(year)`
trong `packages/core/src/householdTax.ts` (2026 → 3 tỷ, từ 2027 → 10 tỷ).

Chưa chắc chắn (chờ nghị định sửa NĐ 68/2026, dự thảo công bố 01/12/2026):
- Trên 10 tỷ có bắt buộc theo thu nhập không: luật chỉ nói "đến 10 tỷ được chọn";
  ONI coi trên 10 tỷ là bắt buộc.
- Chuyển tiếp: theo dự thảo, hộ năm 2026 trên 3 tỷ đến 10 tỷ đang tính theo thu
  nhập, nếu năm 2027 vẫn trong ngưỡng thì không phải giữ phương pháp đủ 2 năm.
- Bậc thuế suất theo thu nhập (15% / 17% / 20%) cho 2027 chưa thấy nguồn mới.

- Hộ đã chọn phương pháp thu nhập phải giữ tối thiểu 2 năm liên tiếp (NĐ 68/2026;
  Luật 33/2026 giao Chính phủ quy định lại thời gian này).
- Hộ vượt 1 tỷ trong năm bắt đầu khai từ quý có doanh thu lũy kế vượt 1 tỷ.
- Hộ > 1 tỷ phải dùng hóa đơn điện tử có mã của CQT hoặc khởi tạo từ máy tính
  tiền (đăng ký trong 30 ngày sau kỳ vượt ngưỡng). Nguồn không thống nhất
  "trên 1 tỷ" hay "từ 1 tỷ"; ONI dùng "trên 1 tỷ" cho thống nhất với ngưỡng thuế.

### Thuế TNCN theo tỷ lệ % — chỉ tính trên phần vượt ngưỡng

```
TNCN năm = (Doanh thu năm − 1.000.000.000) × tỷ lệ TNCN theo ngành
```

Ví dụ: phân phối hàng hóa, doanh thu 2,4 tỷ → (2,4 tỷ − 1 tỷ) × 0,5% = 7 triệu.

Khi khai theo quý/tháng, ONI phân bổ theo **lũy kế**: thuế của kỳ = thuế trên
lũy kế đến cuối kỳ − thuế trên lũy kế đến đầu kỳ. Nhờ đó quý vượt ngưỡng chỉ
chịu thuế trên phần vượt, các quý sau chịu thuế trên toàn bộ doanh thu quý.

GTGT tính trên toàn bộ doanh thu của kỳ (tỷ lệ % × doanh thu). Các nguồn chưa
nói rõ GTGT có truy lại các quý trước khi chưa vượt ngưỡng hay không; ONI hiển
thị số này là **ước tính**.

### Tỷ lệ % theo ngành — một nguồn duy nhất

Bảng tỷ lệ nằm ở `HOUSEHOLD_TAX_GROUPS` trong `packages/core/src/householdTax.ts`
(web và mobile cùng import). Các nơi còn lại sinh ra từ bảng này:

- `TAX_INDUSTRY_CONFIG` (`apps/web/lib/taxReporting.ts`) — báo cáo thuế, tờ khai.
- `SYSTEM_TAX_GROUP_FALLBACK` — dự phòng khi không đọc được bảng
  `system_tax_groups` (POS web, đồng bộ đơn, tính lại thuế, app mobile).
- Bảng `system_tax_groups` trong database phải khớp: đổi tỷ lệ thì viết thêm
  migration giống `20261215020000_system_tax_groups_hkd_2026.sql`.

Mỗi dòng đơn chụp lại `tax_vat_rate`/`tax_pit_rate` lúc bán; đổi tỷ lệ không
sửa đơn cũ. Báo cáo thuế không dùng các số chụp này mà tính theo ngành của
cửa hàng.

| Ngành | GTGT | TNCN |
|---|---|---|
| Phân phối, cung cấp hàng hóa | 1% | 0,5% |
| Dịch vụ, xây dựng không bao thầu nguyên vật liệu | 5% | 2% |
| Sản xuất, vận tải, dịch vụ gắn với hàng hóa; xây dựng có bao thầu NVL | 3% | 1,5% |
| Cho thuê tài sản | 5% | 5% |
| Cung cấp nội dung thông tin số | 3% (chưa kiểm chứng) | 5% |
| Hoạt động kinh doanh khác | 2% | 1% |

Lưu ý: đến 31/12/2026 một số hàng hóa, dịch vụ được giảm 20% mức tỷ lệ GTGT
theo NĐ 174/2025/NĐ-CP. Nghị quyết 43/2026/QH16 (giảm 30% TNCN 2026–2027) chưa
có nghị định hướng dẫn tại thời điểm viết. ONI **chưa** áp dụng hai khoản giảm
này; người dùng tự điều chỉnh khi khai.

## 3. Mẫu sổ (Thông tư 152/2025/TT-BTC)

Phần đầu chung của các sổ:

```
HỘ, CÁ NHÂN KINH DOANH: ……            Mẫu số S..-HKD
Địa chỉ: ……                           (Kèm theo Thông tư số 152/2025/TT-BTC
Mã số thuế: ……                         ngày 31/12/2025 của Bộ trưởng Bộ Tài chính)

              SỔ DOANH THU BÁN HÀNG HÓA, DỊCH VỤ
Địa điểm kinh doanh: ……
Kỳ kê khai: ……
                                                    Đơn vị tính: đồng
```

Phần cuối chung:

```
                                     Ngày … tháng … năm …
                     NGƯỜI ĐẠI DIỆN HỘ KINH DOANH/CÁ NHÂN KINH DOANH
                       (Ký, ghi rõ họ tên, đóng dấu (nếu có))
```

### S1a-HKD — hộ ≤ 1 tỷ

| Ngày tháng | Diễn giải | Số tiền |
|---|---|---|
| A | B | 1 |
| … | … | … |
| | **Tổng cộng** | |

Hướng dẫn ghi: hộ "có thể ghi theo từng nghiệp vụ phát sinh **hoặc theo định
kỳ**". ONI ghi **một dòng cho mỗi ngày** (tổng doanh thu thuần của ngày) — đúng
cách hộ bán lẻ ghi sổ tay, và giữ sổ ngắn gọn. Chi tiết từng đơn vẫn xem ở màn
hình Đơn hàng.

### S2a-HKD — hộ > 1 tỷ, GTGT và TNCN cùng theo tỷ lệ %

| Số hiệu | Ngày, tháng | Diễn giải | Số tiền |
|---|---|---|---|
| A | B | C | 1 |
| | | 1. Ngành nghề: … | |
| BK-yyyymmdd | dd/mm/yyyy | Doanh thu bán hàng hóa, dịch vụ ngày … | … |
| | | Tổng cộng (1) | |
| | | Thuế GTGT | |
| | | Thuế TNCN | |
| | | Tổng số thuế GTGT phải nộp | |
| | | Tổng số thuế TNCN phải nộp | |

- Sổ mở theo từng nhóm ngành có cùng tỷ lệ %; mỗi nhóm một khối "n. Ngành nghề".
- Chứng từ ghi sổ khi gom theo ngày là **bảng kê bán lẻ trong ngày**; ONI đặt
  số hiệu `BK-yyyymmdd`.

### S2b-HKD — GTGT theo %, TNCN theo thu nhập

Giống S2a nhưng mỗi khối chỉ có "Tổng cộng (n)" và "Thuế GTGT", cuối sổ chỉ có
"Tổng số thuế GTGT phải nộp". Đi kèm S2c-HKD (sổ chi tiết doanh thu, chi phí),
S2d-HKD (vật liệu, hàng hóa), S2e-HKD (sổ chi tiết tiền) — ONI chưa lập các sổ
này vì cần dữ liệu chi phí có chứng từ.

## 4. Cách ONI tính doanh thu ghi sổ

- Đơn đã bán: trạng thái `completed`, `partially_refunded` hoặc `refunded`, không
  phải đơn trả (`is_return` ≠ TRUE). Đơn bị trả vẫn là doanh thu tại ngày bán;
  phần trả được trừ bằng phiếu trả. (Trước 15/12/2026 code bỏ qua đơn đã trả nên
  phiếu trả bị trừ hai lần.)
- Ngày ghi sổ là ngày tạo đơn (`created_at`) theo giờ Việt Nam. Không dùng
  `updated_at` vì nó đổi khi sửa đơn hoặc xử lý trả hàng, kéo doanh thu sang kỳ
  khác. Giá trị có múi giờ (`Z`) đổi sang GMT+7; giá trị không có múi giờ
  (`getGMT7Time`) đã là giờ Việt Nam.
- Phiếu trả `processed` trừ vào doanh thu của **ngày xử lý phiếu trả**.
- Doanh thu ghi sổ = tổng tiền khách trả (đã gồm thuế nếu có), sau chiết khấu.
- Ngày có doanh thu thuần ≤ 0 vẫn được ghi để sổ khớp tổng.

### Đọc dữ liệu

`apps/web/lib/server/taxYear.ts` đọc **một năm** một lần (đơn, dòng hàng, phiếu
trả), gom theo ngày, cache 5 phút với khóa `reports-tax-year` dùng chung cho
`/reports/tax` và `/reports/tax/annual`. Màn hình tự cắt theo tháng/quý/năm nên
đổi kỳ không gọi lại server. Connector Postgres lọc ngày ngay trong truy vấn
(`date_range` trên `created_at`, có chỉ mục tenant/branch/created_at); Google
Sheets và MySQL chưa hỗ trợ `date_range` nên vẫn đọc cả bảng rồi lọc trong bộ nhớ.

## 5. Bản đồ code

| Phần | File |
|---|---|
| Bảng tỷ lệ ngành (nguồn duy nhất) | `packages/core/src/householdTax.ts` |
| Hằng số, tính thuế ước tính | `apps/web/lib/taxReporting.ts` |
| Dựng dòng sổ S1a/S2a/S2b + xuất Excel có định dạng (exceljs) | `apps/web/lib/taxBooks.ts` |
| Số liệu từng chỉ tiêu tờ khai + render docx | `apps/web/lib/taxDeclarations.ts` |
| Vá template docx (chèn placeholder, font) — chạy một lần | `apps/web/scripts/patch-tax-templates.py` |
| API gom doanh thu theo ngày | `apps/web/app/api/shops/[shopId]/reports/tax/route.ts` |
| API doanh thu theo tháng của năm | `apps/web/app/api/shops/[shopId]/reports/tax/annual/route.ts` |
| Màn hình | `apps/web/app/t/[slug]/[branch]/reports/tax/TaxClient.tsx` |
| Tờ khai 01/CNKD (docx) | `CNKDForm.tsx` + template `apps/web/public/templates/01_CNKD.docx` |
| Thông báo 01/TKN-CNKD (docx) | `TKNForm.tsx` + template `apps/web/public/templates/01_TKN_CNKD.docx` |

### Tờ khai 01/CNKD — chỉ tiêu ONI điền

- Kỳ: [01a] tháng hoặc [01b] quý theo kỳ người dùng chọn trên màn hình (khai tháng khi doanh thu năm > 50 tỷ, còn lại khai quý). Kỳ năm không xuất 01/CNKD.
- Ô chọn: "nộp thuế TNCN trên doanh thu" hoặc "trên thu nhập" theo phương pháp trong hồ sơ thuế; [02] Lần đầu.
- Mục A, dòng 1.x theo ngành của cửa hàng (placeholder `{pp_*}`, `{dv_*}`, `{ct_*}`, `{sx_*}`, `{nds_*}`, `{k_*}`): `_rev` [11], `_vat` [14], `_pit_rev` [15], `_pit_ded` [16] = phần còn lại của mức trừ 1 tỷ sau lũy kế các kỳ trước, `_pit` [17]. Dòng IV `{sum_*}`, dòng VI `{due_vat}`/`{due_pit}`.
- "Bạn còn được tiếp tục trừ … đồng" = `{remaining_deduction}`; ngày ký `{sign_day}`/`{sign_month}`/`{sign_year}`.
- Phương pháp thu nhập: để trống các cột TNCN.
- Chưa điền: [12] không chịu thuế, [13] thuế suất 0%, mục B–D (TTĐB, tài nguyên, BVMT), địa điểm kinh doanh khác, các khoản giảm thuế.

### Thông báo 01/TKN-CNKD

- Ô chọn "doanh thu năm từ 1 tỷ trở xuống" hoặc "mới ra kinh doanh" (người dùng tick trên màn hình), [02] Lần đầu.
- Kỳ: mặc định [01a] cả năm, hạn 31/01 năm sau — áp dụng cho mọi hộ ≤ 1 tỷ. Riêng hộ **mới ra kinh doanh trong 6 tháng đầu năm** thông báo [01b] 6 tháng đầu năm, hạn 31/07; sau mốc đó hộ này cũng thông báo theo năm. ONI không dùng [01c]. Nguồn: einvoice.vn (20/7/2026), baophapluat.vn (29/11/2026), dẫn NĐ 68/2026 Điều 9 — chưa đối chiếu văn bản gốc.
- Trên màn hình: tick "Hộ mới ra kinh doanh" mới hiện lựa chọn 6 tháng đầu năm (doanh thu tháng 1–6).

### Kỳ mặc định của màn hình

Hồ sơ thuế không còn ô chọn kỳ khai; kỳ tự xác định theo doanh thu năm: ≤ 1 tỷ → năm, > 1 tỷ → quý, > 50 tỷ → tháng. Người dùng vẫn đổi được tháng / quý / năm để xem sổ. 01/CNKD chỉ xuất được kỳ tháng hoặc quý.
- [08] nhóm ngành + tổng doanh thu, [13.1] tổng cộng. [13.2]–[13.15] và mục B, C để trống vì hộ ≤ 1 tỷ không khai số thuế.

## Nguồn

- https://vnen.vn/bai-viet/thue-ho-kinh-doanh-2026-nguong-1-ty
- https://luatvietnam.vn/bieu-mau/mau-so-doanh-thu-ban-hang-hoa-dich-vu-cua-ho-kinh-doanh-571-106407-article.html
- https://xcyber.vn/mau-so-s1a-va-s2a-ho-kinh-doanh/
- https://tuvanketoanaz.com/nghi-dinh-68-2026-nd-cp-huong-dan-chi-tiet-cach-tinh-thue-04-nhom-ho-kinh-doanh-nam-2026/ (đã cũ: còn ngưỡng 500 triệu)
- Luật 33/2026/QH16: https://man.net.vn/luat-33-2026-qh16 ;
  https://thanhnien.vn/ho-kinh-doanh-doanh-thu-vuot-3-ti-nam-2026-se-tinh-thue-ra-sao-tu-2027-185261205121004836.htm ;
  https://nhandan.vn/go-vuong-khi-ho-kinh-doanh-doi-cach-tinh-thue-nam-2027-post1008531.html ;
  https://doanhnhan.baophapluat.vn/ho-kinh-doanh-doanh-thu-den-10-ty-dong-khong-phai-cho-du-2-nam-de-doi-cach-tinh-thue-tu-nam-2027.html
