'use client'
import { useState } from 'react'
import { TaxProfileForm } from './TaxProfileForm'
import {
  getMissingTaxProfileFields,
  getTaxIndustryGroup,
  getTaxPeriodRange,
  TAX_INDUSTRY_CONFIG,
  type AnnualTaxData,
  type TaxProfile,
} from '@/lib/taxReporting'
import { buildTknTemplateData, renderDocxTemplate } from '@/lib/taxDeclarations'

interface Props {
  shopId: string
  profile: TaxProfile
  annualData: AnnualTaxData
}

function fmtVND(v: number) { return Math.round(v).toLocaleString('vi-VN') + 'đ' }

function firstHalfRevenue(monthlyRevenue: Record<string, number>) {
  let sum = 0
  for (let month = 1; month <= 6; month += 1) sum += monthlyRevenue[String(month)] ?? 0
  return sum
}

/**
 * Hộ ≤ 1 tỷ thông báo doanh thu cả năm ([01a], hạn 31/01 năm sau).
 * Riêng hộ mới ra kinh doanh trong 6 tháng đầu năm thông báo [01b] trước 31/07;
 * sau mốc đó hộ này cũng thông báo theo năm.
 */
export function TKNForm({ shopId, profile, annualData }: Props) {
  const [firstHalf, setFirstHalf] = useState(false)
  const [newBusiness, setNewBusiness] = useState(false)
  const [exporting, setExporting] = useState(false)
  const semiannual = newBusiness && firstHalf
  const tknPeriod = getTaxPeriodRange(semiannual ? 'semiannual' : 'annual', `${annualData.year}-01-01`)
  const revenue = semiannual ? firstHalfRevenue(annualData.monthlyRevenue) : annualData.yearToDateRevenue
  const periodCode = semiannual ? '[01b]' : '[01a]'
  const fileSuffix = semiannual ? `${annualData.year}-6-thang-dau` : String(annualData.year)
  const deadline = semiannual ? `31/07/${annualData.year}` : `31/01/${annualData.year + 1}`
  const missing = getMissingTaxProfileFields(profile)
  const industry = TAX_INDUSTRY_CONFIG[getTaxIndustryGroup(profile.tax_industry_group)]

  const handleExport = async () => {
    setExporting(true)
    try {
      if (missing.length) throw new Error(`Vui lòng bổ sung: ${missing.join(', ')}`)
      await renderDocxTemplate(
        '01_TKN_CNKD.docx',
        buildTknTemplateData(profile, tknPeriod, revenue, { newBusiness }),
        `01-TKN-CNKD-${fileSuffix}.docx`
      )
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Lỗi xuất file')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-6">
      <TaxProfileForm shopId={shopId} />

      <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="font-semibold text-slate-800">Thông báo doanh thu {tknPeriod.label.toLowerCase()} — Mẫu 01/TKN-CNKD</h3>
            <p className="text-xs text-slate-500 mt-1">
              Thông tư 89/2026/TT-BTC · hộ kinh doanh có doanh thu năm từ 1 tỷ đồng trở xuống · nộp trước {deadline}
            </p>
          </div>
          <button
            onClick={handleExport}
            disabled={exporting}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {exporting ? 'Đang xuất...' : 'Tải tờ khai DOCX'}
          </button>
        </div>

        {missing.length > 0 && (
          <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
            Thiếu thông tin người nộp thuế: {missing.join(', ')}. Bổ sung ở khung phía trên trước khi xuất.
          </p>
        )}

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div className="space-y-3">
            <h4 className="text-sm font-medium text-slate-700">Số liệu sẽ điền vào tờ khai</h4>
            <table className="w-full text-sm">
              <tbody>
                {[
                  { code: periodCode, label: 'Kỳ tính thuế', value: tknPeriod.label },
                  { code: '[08]', label: 'Nhóm ngành nghề', value: industry.name },
                  { code: '[08]', label: 'Tổng doanh thu', value: fmtVND(revenue) },
                  { code: '[13.1]', label: 'Tổng cộng doanh thu', value: fmtVND(revenue), strong: true },
                ].map((row, index) => (
                  <tr key={index} className="border-b border-slate-50">
                    <td className="w-16 py-2 pr-3 font-mono text-xs text-slate-400">{row.code}</td>
                    <td className="py-2 text-slate-600">{row.label}</td>
                    <td className={`py-2 text-right ${row.strong ? 'font-semibold text-blue-700' : 'text-slate-800'}`}>{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <label className="flex items-start gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={newBusiness}
                onChange={(e) => setNewBusiness(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              Hộ kinh doanh mới ra kinh doanh trong năm {annualData.year}
            </label>
            {newBusiness && (
              <div className="ml-6 space-y-1.5 text-sm text-slate-600">
                <label className="flex items-center gap-2">
                  <input type="radio" checked={firstHalf} onChange={() => setFirstHalf(true)} />
                  Thông báo 6 tháng đầu năm (mở trong 6 tháng đầu năm, hạn 31/07)
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" checked={!firstHalf} onChange={() => setFirstHalf(false)} />
                  Thông báo cả năm (hạn 31/01 năm sau)
                </label>
              </div>
            )}
            <p className="text-xs leading-relaxed text-slate-500">
              Theo ghi chú của mẫu, hộ từ 1 tỷ đồng trở xuống chỉ thông báo doanh thu, không khai số thuế GTGT, TNCN;
              các chỉ tiêu [13.2]–[13.15] và mục B, C để trống.
            </p>
          </div>

          <div>
            <h4 className="text-sm font-medium text-slate-700 mb-3">Doanh thu theo tháng</h4>
            <div className="max-h-[240px] overflow-y-auto pr-2 text-sm">
              <table className="w-full text-left">
                <tbody>
                  {Object.entries(annualData.monthlyRevenue).map(([month, val]) => (
                    <tr key={month} className="border-b border-slate-50">
                      <td className="py-1.5 text-slate-500">Tháng {month}</td>
                      <td className="py-1.5 text-right font-medium text-slate-700">{fmtVND(val as number)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
