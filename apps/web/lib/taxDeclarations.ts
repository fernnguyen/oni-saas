/**
 * Số liệu điền vào tờ khai thuế hộ kinh doanh (docxtemplater). Ô giữ chỗ được
 * gắn vào mẫu chính thức bằng apps/web/scripts/patch-tax-templates.py.
 *
 * - Mẫu 01/CNKD (TT 50/2026/TT-BTC): hộ doanh thu năm trên 1 tỷ, khai theo
 *   tháng (trên 50 tỷ) hoặc quý.
 * - Mẫu 01/TKN-CNKD (TT 89/2026/TT-BTC): hộ từ 1 tỷ trở xuống chỉ thông báo
 *   doanh thu năm, không khai số thuế.
 * Quy định: docs/TAX-HKD-2026.md.
 */
import {
  getTaxIndustryGroup,
  TAX_EXEMPT_REVENUE_THRESHOLD,
  TAX_INDUSTRY_CONFIG,
  type TaxIndustryGroup,
  type TaxPeriod,
  type TaxProfile,
} from './taxReporting'

export const CHECKED = '☒'
export const UNCHECKED = '☐'

export type PitMethod = 'rate_on_revenue' | 'rate_on_income'

const CNKD_COLUMNS = ['rev', 'vat_free', 'vat_zero', 'vat', 'pit_rev', 'pit_ded', 'pit'] as const

/** Số thứ tự nhóm ngành theo ghi chú của Mẫu 01/TKN-CNKD. */
const TKN_INDUSTRY_ORDER: Record<TaxIndustryGroup, number> = {
  phan_phoi: 1,
  dich_vu: 2,
  cho_thue: 3,
  san_xuat: 4,
  noi_dung_so: 5,
  khac: 6,
}

function money(value: number) {
  return Math.round(value).toLocaleString('vi-VN')
}

function signDateFields(date: Date) {
  return {
    sign_place: '……….',
    sign_day: String(date.getDate()).padStart(2, '0'),
    sign_month: String(date.getMonth() + 1).padStart(2, '0'),
    sign_year: String(date.getFullYear()),
  }
}

export interface CnkdFigures {
  industry: TaxIndustryGroup
  method: PitMethod
  revenue: number
  vatTax: number
  /** Doanh thu được trừ trong kỳ (phần còn lại của mức trừ 1 tỷ). */
  pitDeduction: number
  pitTax: number
  /** Mức trừ 1 tỷ còn lại cho các kỳ sau. */
  remainingDeduction: number
}

/**
 * Tính số liệu Mẫu 01/CNKD cho một kỳ. `priorRevenue` là doanh thu từ đầu năm
 * đến trước kỳ: mức trừ 1 tỷ (chỉ tiêu "Doanh thu được trừ") được dùng dần
 * theo lũy kế, nên kỳ vượt ngưỡng chỉ chịu TNCN trên phần vượt.
 */
export function computeCnkdFigures(
  profile: TaxProfile & { tax_method_tncn?: string },
  revenue: number,
  priorRevenue: number
): CnkdFigures {
  const industry = getTaxIndustryGroup(profile.tax_industry_group)
  const config = TAX_INDUSTRY_CONFIG[industry]
  const method: PitMethod = profile.tax_method_tncn === 'rate_on_income' ? 'rate_on_income' : 'rate_on_revenue'
  const periodRevenue = Math.max(0, revenue)
  const deductionLeft = Math.max(0, TAX_EXEMPT_REVENUE_THRESHOLD - Math.max(0, priorRevenue))
  const pitDeduction = method === 'rate_on_revenue' ? Math.min(periodRevenue, deductionLeft) : 0
  return {
    industry,
    method,
    revenue: periodRevenue,
    vatTax: Math.round(periodRevenue * config.vatRate),
    pitDeduction,
    pitTax: method === 'rate_on_revenue' ? Math.round((periodRevenue - pitDeduction) * config.pitRate) : 0,
    remainingDeduction: method === 'rate_on_revenue' ? deductionLeft - pitDeduction : 0,
  }
}

export function buildCnkdTemplateData(
  profile: TaxProfile & { tax_method_tncn?: string },
  period: TaxPeriod,
  figures: CnkdFigures,
  signDate = new Date()
) {
  const data: Record<string, string> = {
    tax_owner_name: profile.tax_owner_name || profile.shop_name || '',
    tax_id: profile.tax_id || '',
    tru_so_kinh_doanh: profile.address || '',
    tax_month: period.type === 'monthly' ? String(period.month).padStart(2, '0') : '....',
    tax_month_year: period.type === 'monthly' ? String(period.year) : '....',
    tax_quarter: period.type === 'quarterly' ? String(period.quarter) : '....',
    tax_quarter_year: period.type === 'quarterly' ? String(period.year) : '....',
    cb_pit_revenue: figures.method === 'rate_on_revenue' ? CHECKED : UNCHECKED,
    cb_pit_income: figures.method === 'rate_on_income' ? CHECKED : UNCHECKED,
    cb_first: CHECKED,
    exempt_vat: '',
    exempt_pit: '',
    ...signDateFields(signDate),
  }

  for (const config of Object.values(TAX_INDUSTRY_CONFIG)) {
    for (const column of CNKD_COLUMNS) data[`${config.templateKey}_${column}`] = ''
  }

  const byPit = figures.method === 'rate_on_revenue'
  const values: Record<(typeof CNKD_COLUMNS)[number], string> = {
    rev: money(figures.revenue),
    vat_free: '',
    vat_zero: '',
    vat: money(figures.vatTax),
    pit_rev: byPit ? money(figures.revenue) : '',
    pit_ded: byPit ? money(figures.pitDeduction) : '',
    pit: byPit ? money(figures.pitTax) : '',
  }
  const key = TAX_INDUSTRY_CONFIG[figures.industry].templateKey
  for (const column of CNKD_COLUMNS) {
    data[`${key}_${column}`] = values[column]
    data[`sum_${column}`] = values[column]
  }
  data.due_vat = values.vat
  data.due_pit = values.pit
  data.remaining_deduction = byPit ? money(figures.remainingDeduction) : '….'
  return data
}

/**
 * Mẫu 01/TKN-CNKD: [01a] năm, hoặc [01b]/[01c] 6 tháng đầu/cuối năm
 * (hộ mới ra kinh doanh thông báo theo 6 tháng — NĐ 68/2026 Điều 9).
 */
export function buildTknTemplateData(
  profile: TaxProfile,
  period: TaxPeriod,
  periodRevenue: number,
  options: { newBusiness?: boolean; signDate?: Date } = {}
) {
  const year = period.year
  const blank = '....'
  const industry = getTaxIndustryGroup(profile.tax_industry_group)
  const revenue = money(Math.max(0, periodRevenue))
  const data: Record<string, string> = {
    tax_owner_name: profile.tax_owner_name || profile.shop_name || '',
    tax_id: profile.tax_id || '',
    tax_year: period.type === 'semiannual' ? blank : String(year),
    tax_h1_year: period.type === 'semiannual' && period.half === 1 ? String(year) : blank,
    tax_h2_year: period.type === 'semiannual' && period.half === 2 ? String(year) : blank,
    tax_industry_group_name: `(${TKN_INDUSTRY_ORDER[industry]}) ${TAX_INDUSTRY_CONFIG[industry].name}`,
    cb_under_threshold: options.newBusiness ? UNCHECKED : CHECKED,
    cb_new_business: options.newBusiness ? CHECKED : UNCHECKED,
    cb_first: CHECKED,
    tkn_08_total_revenue: revenue,
    tkn_13_1_total_revenue: revenue,
    ...signDateFields(options.signDate ?? new Date()),
  }
  // Hộ từ 1 tỷ trở xuống chỉ thông báo doanh thu: không khai các chỉ tiêu thuế.
  for (let indicator = 2; indicator <= 15; indicator += 1) data[`tkn_13_${indicator}`] = ''
  return data
}

/** Kỳ khai đúng quy định: tháng nếu doanh thu năm trên 50 tỷ, còn lại theo quý. */
export function requiredCnkdPeriodType(yearRevenue: number): 'monthly' | 'quarterly' {
  return yearRevenue > 50_000_000_000 ? 'monthly' : 'quarterly'
}

export async function renderDocxTemplate(
  templateName: string,
  data: Record<string, string>,
  fileName: string
) {
  const [{ default: PizZip }, { default: Docxtemplater }, { saveAs }] = await Promise.all([
    import('pizzip'),
    import('docxtemplater'),
    import('file-saver'),
  ])
  const response = await fetch(`/api/templates/${templateName}`)
  if (!response.ok) throw new Error('Không tìm thấy file mẫu tờ khai')
  const zip = new PizZip(await response.arrayBuffer())
  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true, nullGetter: () => '' })
  doc.render(data)
  const blob = doc.getZip().generate({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  })
  saveAs(blob, fileName)
}
