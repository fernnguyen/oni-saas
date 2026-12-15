-- migration: 20261215020000_system_tax_groups_hkd_2026
-- Đồng bộ nhóm thuế hộ kinh doanh với HOUSEHOLD_TAX_GROUPS (packages/core/src/householdTax.ts).
-- Tỷ lệ TNCN trên doanh thu: cho thuê tài sản 5%, nội dung thông tin số 5%
-- (Luật Thuế TNCN 109/2025/QH15 Điều 7). Migration 20260728100001 ghi nhầm 2% và 1,5%.
-- Đơn cũ giữ nguyên tỷ lệ đã chụp lúc bán (tax_vat_rate, tax_pit_rate trên order-items).
-- Xem docs/TAX-HKD-2026.md.

INSERT INTO public.system_tax_groups (code, name, vat_rate, pit_rate) VALUES
  ('phan_phoi',   'Phân phối, cung cấp hàng hóa', 1.0, 0.5),
  ('dich_vu',     'Dịch vụ, xây dựng không bao thầu nguyên vật liệu', 5.0, 2.0),
  ('san_xuat',    'Sản xuất, vận tải, dịch vụ có gắn với hàng hóa, xây dựng có bao thầu nguyên vật liệu', 3.0, 1.5),
  ('cho_thue',    'Hoạt động cho thuê tài sản (trừ bất động sản)', 5.0, 5.0),
  ('noi_dung_so', 'Nội dung thông tin số (game, phim, nhạc số, quảng cáo số)', 3.0, 5.0),
  ('khac',        'Hoạt động kinh doanh khác', 2.0, 1.0)
ON CONFLICT (code) DO UPDATE
SET name       = EXCLUDED.name,
    vat_rate   = EXCLUDED.vat_rate,
    pit_rate   = EXCLUDED.pit_rate,
    active     = true,
    updated_at = now();
