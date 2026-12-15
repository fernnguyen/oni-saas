import { HOUSEHOLD_TAX_GROUPS, type HouseholdTaxGroupCode } from '@oni/core'

export { SYSTEM_TAX_GROUP_FALLBACK, resolveTaxGroupCode } from '@oni/core'

export const TAX_EXEMPT_REVENUE_THRESHOLD = 1_000_000_000

export type TaxPeriodType = 'monthly' | 'quarterly' | 'semiannual' | 'annual'
export type TaxIndustryGroup = HouseholdTaxGroupCode

export interface TaxPeriod {
  type: TaxPeriodType
  from: string
  to: string
  year: number
  month?: number
  quarter?: number
  /** 1 = 6 tháng đầu năm, 2 = 6 tháng cuối năm. */
  half?: 1 | 2
  label: string
}

export interface TaxProfile {
  shop_name?: string
  tax_owner_name?: string
  tax_id?: string
  tax_email?: string
  phone?: string
  address?: string
  tax_industry_group?: string
  tax_period_type?: string
}

export interface AnnualTaxData {
  year: number
  monthlyRevenue: Record<string, number>
  yearToDateRevenue: number
  totalReturns?: number
}

const TEMPLATE_KEYS: Record<TaxIndustryGroup, string> = {
  phan_phoi: 'pp',
  dich_vu: 'dv',
  san_xuat: 'sx',
  cho_thue: 'ct',
  noi_dung_so: 'nds',
  khac: 'k',
}

/** Tỷ lệ dạng thập phân (0.01 = 1%), sinh từ HOUSEHOLD_TAX_GROUPS trong @oni/core. */
export const TAX_INDUSTRY_CONFIG = Object.fromEntries(
  HOUSEHOLD_TAX_GROUPS.map((group) => [
    group.code,
    {
      name: group.name,
      shortName: group.shortName,
      templateKey: TEMPLATE_KEYS[group.code],
      vatRate: group.vat_rate / 100,
      pitRate: group.pit_rate / 100,
    },
  ])
) as Record<
  TaxIndustryGroup,
  { name: string; shortName: string; templateKey: string; vatRate: number; pitRate: number }
>

function pad2(value: number) {
  return String(value).padStart(2, '0')
}

function lastDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function asTaxPeriodType(value: string | null | undefined): TaxPeriodType {
  return value === 'monthly' || value === 'quarterly' || value === 'semiannual' || value === 'annual'
    ? value
    : 'annual'
}

export function getTaxPeriodRange(type: TaxPeriodType, anchorDate: string): TaxPeriod {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorDate)
  const now = new Date()
  const year = match ? Number(match[1]) : now.getFullYear()
  const month = match ? Math.min(12, Math.max(1, Number(match[2]))) : now.getMonth() + 1

  if (type === 'annual') {
    return {
      type,
      from: `${year}-01-01`,
      to: `${year}-12-31`,
      year,
      label: `Năm ${year}`,
    }
  }

  if (type === 'semiannual') {
    const half: 1 | 2 = month <= 6 ? 1 : 2
    return {
      type,
      from: half === 1 ? `${year}-01-01` : `${year}-07-01`,
      to: half === 1 ? `${year}-06-30` : `${year}-12-31`,
      year,
      half,
      label: `${half === 1 ? '6 tháng đầu năm' : '6 tháng cuối năm'} ${year}`,
    }
  }

  if (type === 'quarterly') {
    const quarter = Math.floor((month - 1) / 3) + 1
    const firstMonth = (quarter - 1) * 3 + 1
    const finalMonth = firstMonth + 2
    return {
      type,
      from: `${year}-${pad2(firstMonth)}-01`,
      to: `${year}-${pad2(finalMonth)}-${pad2(lastDayOfMonth(year, finalMonth))}`,
      year,
      quarter,
      label: `Quý ${quarter}/${year}`,
    }
  }

  return {
    type,
    from: `${year}-${pad2(month)}-01`,
    to: `${year}-${pad2(month)}-${pad2(lastDayOfMonth(year, month))}`,
    year,
    month,
    label: `Tháng ${pad2(month)}/${year}`,
  }
}

export function getTaxIndustryGroup(value: string | undefined): TaxIndustryGroup {
  return value && value in TAX_INDUSTRY_CONFIG
    ? (value as TaxIndustryGroup)
    : 'khac'
}

export function requiresPeriodicCnkd(annualRevenue: number) {
  return annualRevenue > TAX_EXEMPT_REVENUE_THRESHOLD
}

/**
 * Thuế ước tính theo phương pháp tỷ lệ % trên doanh thu (NĐ 68/2026 sửa bởi
 * NĐ 141/2026). GTGT tính trên doanh thu của kỳ; TNCN chỉ tính trên phần
 * doanh thu lũy kế năm vượt ngưỡng 1 tỷ, phân bổ cho kỳ theo lũy kế.
 * `priorRevenue` = doanh thu từ đầu năm đến trước ngày đầu kỳ.
 * Xem docs/TAX-HKD-2026.md.
 */
export function estimateRevenueMethodTax(
  industry: TaxIndustryGroup,
  periodRevenue: number,
  priorRevenue = 0
) {
  const config = TAX_INDUSTRY_CONFIG[industry]
  const revenue = Math.max(0, periodRevenue)
  const prior = Math.max(0, priorRevenue)
  const excessBefore = Math.max(0, prior - TAX_EXEMPT_REVENUE_THRESHOLD)
  const excessAfter = Math.max(0, prior + revenue - TAX_EXEMPT_REVENUE_THRESHOLD)
  const pitTaxableRevenue = excessAfter - excessBefore
  return {
    vatRevenue: revenue,
    vatTax: Math.round(revenue * config.vatRate),
    pitTaxableRevenue,
    pitTax: Math.round(pitTaxableRevenue * config.pitRate),
  }
}

/** Doanh thu từ đầu năm đến trước tháng `fromMonth` (1–12). */
export function revenueBeforeMonth(
  monthlyRevenue: Record<string, number> | undefined,
  fromMonth: number
) {
  if (!monthlyRevenue) return 0
  let sum = 0
  for (let month = 1; month < fromMonth; month += 1) {
    sum += monthlyRevenue[String(month)] ?? 0
  }
  return sum
}

export function getMissingTaxProfileFields(
  profile: TaxProfile,
  options: { requireAddress?: boolean } = {}
) {
  const missing: string[] = []
  if (!profile.tax_owner_name && !profile.shop_name) missing.push('Tên người nộp thuế')
  if (!profile.tax_id) missing.push('Mã số thuế')
  if (!profile.tax_industry_group) missing.push('Ngành nghề tính thuế')
  if (options.requireAddress && !profile.address) missing.push('Trụ sở kinh doanh')
  return missing
}
