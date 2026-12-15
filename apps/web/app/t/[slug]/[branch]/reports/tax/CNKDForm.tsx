'use client'
import { useState } from 'react'
import { TaxProfileForm } from './TaxProfileForm'
import {
  getMissingTaxProfileFields,
  TAX_INDUSTRY_CONFIG,
  type TaxPeriod,
  type TaxProfile,
} from '@/lib/taxReporting'
import {
  buildCnkdTemplateData,
  computeCnkdFigures,
  renderDocxTemplate,
  requiredCnkdPeriodType,
} from '@/lib/taxDeclarations'

interface Props {
  shopId: string
  profile: TaxProfile & { tax_method_tncn?: string }
  period: TaxPeriod
  /** Doanh thu của kỳ khai. */
  revenue: number
  /** Doanh thu từ đầu năm đến trước kỳ khai. */
  priorRevenue: number
  yearRevenue: number
  onSwitchPeriod: (type: 'monthly' | 'quarterly') => void
}

function fmtVND(v: number) { return Math.round(v).toLocaleString('vi-VN') + 'đ' }
function fmtRate(rate: number) { return `${(rate * 100).toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%` }

export function CNKDForm({ shopId, profile, period, revenue, priorRevenue, yearRevenue, onSwitchPeriod }: Props) {
  const [exporting, setExporting] = useState(false)
  const requiredType = requiredCnkdPeriodType(yearRevenue)
  const periodUnsupported = period.type === 'annual' || period.type === 'semiannual'
  const periodMismatch = !periodUnsupported && period.type !== requiredType
  const figures = computeCnkdFigures(profile, revenue, priorRevenue)
  const config = TAX_INDUSTRY_CONFIG[figures.industry]
  const byRevenue = figures.method === 'rate_on_revenue'
  const missing = getMissingTaxProfileFields(profile, { requireAddress: true })

  const handleExport = async () => {
    setExporting(true)
    try {
      if (periodUnsupported) throw new Error('Mẫu 01/CNKD chỉ khai theo tháng hoặc quý')
      if (missing.length) throw new Error(`Vui lòng bổ sung: ${missing.join(', ')}`)
      const suffix = period.type === 'monthly'
        ? `T${String(period.month).padStart(2, '0')}-${period.year}`
        : `Q${period.quarter}-${period.year}`
      await renderDocxTemplate(
        '01_CNKD.docx',
        buildCnkdTemplateData(profile, period, figures),
        `01-CNKD-${suffix}.docx`
      )
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Lỗi xuất file')
    } finally {
      setExporting(false)
    }
  }

  const rows: Array<{ code: string; label: string; value: string; strong?: boolean }> = [
    { code: '[01]', label: 'Kỳ tính thuế', value: period.label },
    { code: '', label: 'Người nộp thuế TNCN', value: byRevenue ? '☒ trên doanh thu tính thuế' : '☒ trên thu nhập tính thuế' },
    { code: '', label: `Nhóm ngành (dòng I.1)`, value: config.name },
    { code: 'Cột 1', label: 'Tổng doanh thu (GTGT)', value: fmtVND(figures.revenue) },
    { code: 'Cột 4', label: `Số thuế GTGT phải nộp (${fmtRate(config.vatRate)})`, value: fmtVND(figures.vatTax), strong: true },
    ...(byRevenue
      ? [
          { code: 'Cột 5', label: 'Doanh thu chịu thuế TNCN', value: fmtVND(figures.revenue) },
          { code: 'Cột 6', label: 'Doanh thu được trừ (mức trừ 1 tỷ còn lại)', value: fmtVND(figures.pitDeduction) },
          { code: 'Cột 7', label: `Số thuế TNCN phải nộp (${fmtRate(config.pitRate)})`, value: fmtVND(figures.pitTax), strong: true },
          { code: '', label: 'Còn được tiếp tục trừ cho kỳ sau', value: fmtVND(figures.remainingDeduction) },
        ]
      : [{ code: 'Cột 5–7', label: 'TNCN theo thu nhập', value: 'Không khai trên tờ khai kỳ; tạm nộp tại trụ sở' }]),
    { code: '[20]', label: 'Số thuế còn phải nộp', value: `GTGT ${fmtVND(figures.vatTax)}${byRevenue ? ` · TNCN ${fmtVND(figures.pitTax)}` : ''}`, strong: true },
  ]

  return (
    <div className="space-y-6">
      <TaxProfileForm shopId={shopId} />

      <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="font-semibold text-slate-800">Tờ khai thuế Mẫu 01/CNKD — {period.label}</h3>
            <p className="text-xs text-slate-500 mt-1">
              Thông tư 50/2026/TT-BTC · hộ kinh doanh có doanh thu năm trên 1 tỷ đồng · khai theo{' '}
              {requiredType === 'monthly' ? 'tháng (doanh thu năm trên 50 tỷ)' : 'quý'}
            </p>
          </div>
          <button
            onClick={handleExport}
            disabled={periodUnsupported || exporting}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 flex items-center gap-2"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {exporting ? 'Đang xuất...' : 'Tải tờ khai DOCX'}
          </button>
        </div>

        {(periodUnsupported || periodMismatch) && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            <span className="flex-1">
              {periodUnsupported
                ? 'Mẫu 01/CNKD khai theo kỳ tháng hoặc quý. Hãy chọn kỳ để xuất tờ khai.'
                : `Với doanh thu năm hiện tại, kỳ khai đúng quy định là theo ${requiredType === 'monthly' ? 'tháng' : 'quý'}.`}
            </span>
            <button
              onClick={() => onSwitchPeriod(requiredType)}
              className="rounded-md bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700"
            >
              Chuyển sang khai theo {requiredType === 'monthly' ? 'tháng' : 'quý'}
            </button>
          </div>
        )}

        {missing.length > 0 && (
          <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
            Thiếu thông tin người nộp thuế: {missing.join(', ')}. Bổ sung ở khung phía trên trước khi xuất.
          </p>
        )}

        {!periodUnsupported && (
          <div>
            <h4 className="mb-2 text-sm font-medium text-slate-700">Số liệu sẽ điền vào tờ khai (mục A, dòng I.1 – trụ sở kinh doanh)</h4>
            <table className="w-full text-sm">
              <tbody>
                {rows.map((row, index) => (
                  <tr key={index} className="border-b border-slate-50">
                    <td className="w-20 py-2 pr-3 font-mono text-xs text-slate-400">{row.code}</td>
                    <td className="py-2 text-slate-600">{row.label}</td>
                    <td className={`py-2 text-right ${row.strong ? 'font-semibold text-blue-700' : 'text-slate-800'}`}>{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
              Lũy kế doanh thu năm trước kỳ: {fmtVND(priorRevenue)}. Mức trừ 1 tỷ đồng (chỉ tiêu &quot;Doanh thu được trừ&quot;) dùng
              dần theo lũy kế, nên kỳ vượt ngưỡng chỉ chịu TNCN trên phần vượt. Các mục thuế TTĐB, tài nguyên, BVMT và
              địa điểm kinh doanh khác để trống. Chưa áp dụng các khoản giảm thuế theo nghị quyết riêng.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
