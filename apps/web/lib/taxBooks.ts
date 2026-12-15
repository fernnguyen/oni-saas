/**
 * Sổ doanh thu hộ kinh doanh theo Thông tư 152/2025/TT-BTC, ghi mỗi ngày một
 * dòng. Dùng chung cho màn hình Báo cáo thuế và file Excel xuất ra.
 * Quy định và bố cục mẫu: docs/TAX-HKD-2026.md.
 */
import {
  TAX_INDUSTRY_CONFIG,
  type TaxIndustryGroup,
  type TaxProfile,
} from './taxReporting'

export type RevenueBookForm = 's1a' | 's2a' | 's2b'

export interface TaxDay {
  date: string
  order_count: number
  return_count: number
  gross_sales: number
  refunds: number
  revenue: number
  tax_amount: number
  /** Giá trị trước thuế và thuế GTGT theo mức thuế suất (%), dùng cho bảng tổng hợp tờ khai. */
  rates?: Record<string, { subtotal: number; tax: number }>
}

export interface TaxPeriodSummary {
  days: TaxDay[]
  totalOrders: number
  totalRevenue: number
  totalTax: number
  totalSubtotal: number
  totalReturns: number
  byRate: Record<string, { subtotal: number; tax: number }>
}

/** Cắt dữ liệu cả năm theo kỳ đang xem (from/to dạng YYYY-MM-DD, tính cả hai đầu). */
export function summarizeTaxPeriod(days: TaxDay[], from: string, to: string): TaxPeriodSummary {
  const inPeriod = days.filter((day) => day.date >= from && day.date <= to)
  const byRate: TaxPeriodSummary['byRate'] = {}
  let totalOrders = 0
  let totalRevenue = 0
  let totalTax = 0
  let totalReturns = 0
  for (const day of inPeriod) {
    totalOrders += day.order_count
    totalRevenue += day.revenue
    totalTax += day.tax_amount
    totalReturns += day.refunds
    for (const [rate, value] of Object.entries(day.rates ?? {})) {
      byRate[rate] ??= { subtotal: 0, tax: 0 }
      byRate[rate].subtotal += value.subtotal
      byRate[rate].tax += value.tax
    }
  }
  return {
    days: inPeriod,
    totalOrders,
    totalRevenue,
    totalTax,
    totalSubtotal: totalRevenue - totalTax,
    totalReturns,
    byRate,
  }
}

/** Doanh thu ghi sổ theo tháng ("1".."12") và lũy kế cả năm. */
export function monthlyRevenueOf(days: TaxDay[]) {
  const monthlyRevenue: Record<string, number> = {}
  for (let month = 1; month <= 12; month += 1) monthlyRevenue[String(month)] = 0
  let total = 0
  for (const day of days) {
    monthlyRevenue[String(Number(day.date.slice(5, 7)))] += day.revenue
    total += day.revenue
  }
  return { monthlyRevenue, yearToDateRevenue: total }
}

export type BookLineKind = 'section' | 'day' | 'total' | 'tax' | 'grand'

export interface BookLine {
  kind: BookLineKind
  docNo: string
  date: string
  description: string
  amount: number | null
}

export const REVENUE_BOOK_META: Record<
  RevenueBookForm,
  { code: string; usage: string }
> = {
  s1a: {
    code: 'S1a-HKD',
    usage: 'Hộ doanh thu năm không quá 1 tỷ đồng (không chịu GTGT, không nộp TNCN)',
  },
  s2a: {
    code: 'S2a-HKD',
    usage: 'Hộ trên 1 tỷ đồng nộp GTGT và TNCN theo tỷ lệ % trên doanh thu',
  },
  s2b: {
    code: 'S2b-HKD',
    usage: 'Hộ trên 1 tỷ đồng nộp GTGT theo tỷ lệ %, TNCN theo thu nhập',
  },
}

const CIRCULAR_NOTE =
  '(Kèm theo Thông tư số 152/2025/TT-BTC ngày 31 tháng 12 năm 2025 của Bộ trưởng Bộ Tài chính)'

export function formatBookDate(date: string) {
  const [year, month, day] = date.split('-')
  return year && month && day ? `${day}/${month}/${year}` : date
}

function formatMoney(value: number) {
  return Math.round(value).toLocaleString('vi-VN')
}

function formatPercent(rate: number) {
  return `${(rate * 100).toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%`
}

export function describeDay(day: TaxDay) {
  if (day.order_count === 0) {
    return `Giảm trừ doanh thu hàng bán bị trả lại trong ngày (${day.return_count} phiếu trả hàng)`
  }
  const parts = [`${day.order_count} đơn`]
  if (day.return_count > 0) {
    parts.push(`trừ ${day.return_count} phiếu trả hàng ${formatMoney(day.refunds)}`)
  }
  return `Doanh thu bán hàng hóa, dịch vụ trong ngày (${parts.join('; ')})`
}

export function bookDocNo(date: string) {
  return `BK-${date.replaceAll('-', '')}`
}

export interface RevenueBookInput {
  form: RevenueBookForm
  days: TaxDay[]
  industry: TaxIndustryGroup
  vatTax: number
  pitTax: number
}

export function buildRevenueBookLines({
  form,
  days,
  industry,
  vatTax,
  pitTax,
}: RevenueBookInput): BookLine[] {
  const total = days.reduce((sum, day) => sum + day.revenue, 0)
  const dayLines: BookLine[] = days.map((day) => ({
    kind: 'day',
    docNo: form === 's1a' ? '' : bookDocNo(day.date),
    date: formatBookDate(day.date),
    description: describeDay(day),
    amount: day.revenue,
  }))

  if (form === 's1a') {
    return [
      ...dayLines,
      { kind: 'total', docNo: '', date: '', description: 'Tổng cộng', amount: total },
    ]
  }

  const config = TAX_INDUSTRY_CONFIG[industry]
  const line = (kind: BookLineKind, description: string, amount: number | null): BookLine => ({
    kind,
    docNo: '',
    date: '',
    description,
    amount,
  })

  const lines: BookLine[] = [
    line('section', `1. Ngành nghề: ${config.name}`, null),
    ...dayLines,
    line('total', 'Tổng cộng (1)', total),
    line('tax', `Thuế GTGT (${formatPercent(config.vatRate)})`, vatTax),
  ]
  if (form === 's2a') {
    lines.push(
      line('tax', `Thuế TNCN (${formatPercent(config.pitRate)})`, pitTax)
    )
  }
  lines.push(line('grand', 'Tổng số thuế GTGT phải nộp', vatTax))
  if (form === 's2a') lines.push(line('grand', 'Tổng số thuế TNCN phải nộp', pitTax))
  return lines
}

type ExcelJSModule = typeof import('exceljs')
type Worksheet = import('exceljs').Worksheet

const FONT = 'Times New Roman'
const THIN = { style: 'thin' as const, color: { argb: 'FF000000' } }
const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN }

function styleRow(
  sheet: Worksheet,
  row: number,
  from: number,
  to: number,
  style: { bold?: boolean; italic?: boolean; size?: number; align?: 'left' | 'center' | 'right'; border?: boolean; wrap?: boolean }
) {
  for (let col = from; col <= to; col += 1) {
    const cell = sheet.getCell(row, col)
    cell.font = { name: FONT, size: style.size ?? 12, bold: style.bold, italic: style.italic }
    cell.alignment = {
      horizontal: style.align ?? 'left',
      vertical: 'middle',
      wrapText: style.wrap ?? false,
    }
    if (style.border) cell.border = BORDER
  }
}

/**
 * Dựng workbook đúng bố cục mẫu sổ (TT 152/2025/TT-BTC): đầu sổ, tên sổ,
 * bảng có cột chữ (A, B, 1…), dòng tổng và phần ký của người đại diện.
 */
export function buildRevenueBookWorkbook(
  ExcelJS: ExcelJSModule,
  form: RevenueBookForm,
  lines: BookLine[],
  profile: TaxProfile,
  periodLabel: string
) {
  const meta = REVENUE_BOOK_META[form]
  const hasDocNo = form !== 's1a'
  const width = hasDocNo ? 4 : 3
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'ONI'
  const sheet = workbook.addWorksheet(meta.code, {
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.6, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    },
    views: [{ showGridLines: false }],
  })
  sheet.columns = hasDocNo
    ? [{ width: 15 }, { width: 13 }, { width: 52 }, { width: 30 }]
    : [{ width: 15 }, { width: 58 }, { width: 30 }]

  const last = width
  const ownerName = profile.tax_owner_name || profile.shop_name || ''

  // Đầu sổ: thông tin hộ bên trái, mẫu số bên phải.
  const left = [
    `HỘ, CÁ NHÂN KINH DOANH: ${ownerName}`,
    `Địa chỉ: ${profile.address || ''}`,
    `Mã số thuế: ${profile.tax_id || ''}`,
  ]
  left.forEach((text, index) => {
    const row = index + 1
    sheet.mergeCells(row, 1, row, last - 1)
    sheet.getCell(row, 1).value = text
    styleRow(sheet, row, 1, last - 1, { bold: true })
  })
  sheet.getCell(1, last).value = `Mẫu số ${meta.code}`
  styleRow(sheet, 1, last, last, { bold: true, align: 'center' })
  sheet.mergeCells(2, last, 4, last)
  sheet.getCell(2, last).value =
    '(Kèm theo Thông tư số 152/2025/TT-BTC ngày 31 tháng 12 năm 2025 của Bộ trưởng Bộ Tài chính)'
  styleRow(sheet, 2, last, last, { italic: true, align: 'center', wrap: true })

  // Tên sổ.
  const titleRows: Array<[string, { bold?: boolean; size?: number }]> = [
    ['SỔ DOANH THU BÁN HÀNG HÓA, DỊCH VỤ', { bold: true, size: 13 }],
    [`Địa điểm kinh doanh: ${profile.address || ''}`, {}],
    [`Kỳ kê khai: ${periodLabel}`, {}],
  ]
  titleRows.forEach(([text, style], index) => {
    const row = 6 + index
    sheet.mergeCells(row, 1, row, last)
    sheet.getCell(row, 1).value = text
    styleRow(sheet, row, 1, last, { ...style, align: 'center' })
  })
  sheet.getCell(10, last).value = 'Đơn vị tính: đồng'
  styleRow(sheet, 10, last, last, { italic: true, align: 'right' })

  // Bảng.
  const header = hasDocNo ? ['Số hiệu', 'Ngày, tháng', 'Diễn giải', 'Số tiền'] : ['Ngày tháng', 'Diễn giải', 'Số tiền']
  const letters = hasDocNo ? ['A', 'B', 'C', '1'] : ['A', 'B', '1']
  let row = 11
  sheet.getRow(row).values = header
  styleRow(sheet, row, 1, last, { bold: true, align: 'center', border: true, wrap: true })
  sheet.getRow(row).height = 22
  row += 1
  sheet.getRow(row).values = letters
  styleRow(sheet, row, 1, last, { bold: true, align: 'center', border: true })

  for (const line of lines) {
    row += 1
    const values = hasDocNo
      ? [line.docNo, line.date, line.description, line.amount]
      : [line.date, line.description, line.amount]
    sheet.getRow(row).values = values.map((value) => (value === null || value === '' ? null : value))
    const bold = line.kind !== 'day'
    styleRow(sheet, row, 1, last, { bold, border: true, wrap: true })
    for (let col = 1; col < last - 1; col += 1) {
      sheet.getCell(row, col).alignment = { horizontal: 'center', vertical: 'middle' }
    }
    if (line.kind !== 'day') {
      sheet.getCell(row, last - 1).alignment = { horizontal: line.kind === 'section' ? 'left' : 'right', vertical: 'middle', wrapText: true }
    }
    const amount = sheet.getCell(row, last)
    amount.numFmt = '#,##0;-#,##0'
    amount.alignment = { horizontal: 'right', vertical: 'middle' }
  }

  // Ký tên.
  row += 2
  const signature: Array<[string, { bold?: boolean; italic?: boolean }]> = [
    ['Ngày ..... tháng ..... năm .........', { italic: true }],
    ['NGƯỜI ĐẠI DIỆN HỘ KINH DOANH/', { bold: true }],
    ['CÁ NHÂN KINH DOANH', { bold: true }],
    ['(Ký, ghi rõ họ tên, đóng dấu (nếu có))', { italic: true }],
  ]
  for (const [text, style] of signature) {
    sheet.getCell(row, last).value = text
    styleRow(sheet, row, last, last, { ...style, align: 'center' })
    row += 1
  }

  sheet.pageSetup.printTitlesRow = '11:12'
  return workbook
}

export async function exportRevenueBookXlsx(
  form: RevenueBookForm,
  lines: BookLine[],
  profile: TaxProfile,
  period: { from: string; to: string; label: string }
) {
  const [ExcelJS, { saveAs }] = await Promise.all([import('exceljs'), import('file-saver')])
  const workbook = buildRevenueBookWorkbook(ExcelJS.default ?? ExcelJS, form, lines, profile, period.label)
  const buffer = await workbook.xlsx.writeBuffer()
  saveAs(
    new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `so-doanh-thu-${REVENUE_BOOK_META[form].code}-${period.from}_${period.to}.xlsx`
  )
}
