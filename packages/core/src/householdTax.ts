/**
 * Tỷ lệ thuế GTGT và TNCN tính trên doanh thu của hộ kinh doanh, theo nhóm
 * ngành. Đây là nguồn duy nhất cho web (báo cáo thuế, POS, đồng bộ đơn, tính
 * lại thuế) và mobile; bảng `system_tax_groups` trong database phải khớp bảng
 * này. Căn cứ và ghi chú: docs/TAX-HKD-2026.md.
 *
 * Tỷ lệ tính bằng phần trăm (1 = 1%).
 */
export const HOUSEHOLD_TAX_GROUPS = [
  {
    code: 'phan_phoi',
    name: 'Phân phối, cung cấp hàng hóa',
    shortName: 'Phân phối',
    vat_rate: 1,
    pit_rate: 0.5,
  },
  {
    code: 'dich_vu',
    name: 'Dịch vụ, xây dựng không bao thầu nguyên vật liệu',
    shortName: 'Dịch vụ',
    vat_rate: 5,
    pit_rate: 2,
  },
  {
    code: 'san_xuat',
    name: 'Sản xuất, vận tải, dịch vụ có gắn với hàng hóa, xây dựng có bao thầu nguyên vật liệu',
    shortName: 'Sản xuất',
    vat_rate: 3,
    pit_rate: 1.5,
  },
  {
    code: 'cho_thue',
    name: 'Hoạt động cho thuê tài sản (trừ bất động sản)',
    shortName: 'Cho thuê',
    vat_rate: 5,
    pit_rate: 5,
  },
  {
    code: 'noi_dung_so',
    name: 'Nội dung thông tin số (game, phim, nhạc số, quảng cáo số)',
    shortName: 'Nội dung số',
    vat_rate: 3,
    pit_rate: 5,
  },
  {
    code: 'khac',
    name: 'Hoạt động kinh doanh khác',
    shortName: 'Khác',
    vat_rate: 2,
    pit_rate: 1,
  },
] as const

export type HouseholdTaxGroupCode = (typeof HOUSEHOLD_TAX_GROUPS)[number]['code']

/** Dạng bản ghi `system_tax_groups`, dùng khi không đọc được database/cache. */
export const SYSTEM_TAX_GROUP_FALLBACK = HOUSEHOLD_TAX_GROUPS.map((group, index) => ({
  id: String(index + 1),
  code: group.code as string,
  name: group.name as string,
  vat_rate: group.vat_rate as number,
  pit_rate: group.pit_rate as number,
  active: true,
}))

const LEGACY_TAX_GROUP_NAMES: Record<string, HouseholdTaxGroupCode> = {
  'Sản xuất, vận tải, dịch vụ có gắn với hàng hóa': 'san_xuat',
  'Nội dung thông tin số': 'noi_dung_so',
}

/** Đổi tên nhóm thuế (cũ hoặc mới) về mã nhóm; giữ nguyên nếu không nhận ra. */
export function resolveTaxGroupCode(value?: string | null): string {
  if (!value) return ''
  const group = HOUSEHOLD_TAX_GROUPS.find((g) => g.code === value || g.name === value)
  return group?.code ?? LEGACY_TAX_GROUP_NAMES[value] ?? value
}

/**
 * Doanh thu năm mà từ đó hộ kinh doanh bắt buộc tính thuế TNCN theo thu nhập
 * (doanh thu − chi phí) thay vì tỷ lệ % trên doanh thu.
 * - Kỳ 2026: trên 3 tỷ đồng (NĐ 68/2026/NĐ-CP, sửa bởi NĐ 141/2026/NĐ-CP).
 * - Từ kỳ 2027: hộ trên 1 tỷ đến 10 tỷ được chọn phương pháp, nên mốc bắt buộc là
 *   trên 10 tỷ đồng (Luật 33/2026/QH16 sửa khoản 3, 5 Điều 7 Luật Thuế TNCN,
 *   hiệu lực 01/01/2027). Chi tiết chờ nghị định hướng dẫn.
 */
export function incomeMethodRequiredRevenue(taxYear: number): number {
  return taxYear >= 2027 ? 10_000_000_000 : 3_000_000_000;
}
