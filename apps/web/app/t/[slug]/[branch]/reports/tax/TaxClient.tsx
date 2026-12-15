'use client'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { PageHeader } from '@/app/components/ui/PageHeader'
import { TKNForm } from './TKNForm'
import { CNKDForm } from './CNKDForm'
import {
  estimateRevenueMethodTax,
  getTaxIndustryGroup,
  getTaxPeriodRange,
  requiresPeriodicCnkd,
  revenueBeforeMonth,
  TAX_EXEMPT_REVENUE_THRESHOLD,
  TAX_INDUSTRY_CONFIG,
  type AnnualTaxData,
  type TaxPeriodType,
  type TaxProfile,
} from '@/lib/taxReporting'
import {
  buildRevenueBookLines,
  exportRevenueBookXlsx,
  REVENUE_BOOK_META,
  type BookLine,
  monthlyRevenueOf,
  summarizeTaxPeriod,
  type RevenueBookForm,
} from '@/lib/taxBooks'
import type { TaxYearData } from '@/lib/server/taxYear'
import { requiredCnkdPeriodType } from '@/lib/taxDeclarations'
import { incomeMethodRequiredRevenue } from '@oni/core'

interface Props { shopId: string; hasAccess: boolean }
type TaxProfileWithMethod = TaxProfile & { tax_method_tncn?: string }


function fmtVND(v: number) { return Math.round(v).toLocaleString('vi-VN') + 'đ' }
function fmtRate(rate: number) { return `${(rate * 100).toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%` }

function formatDate(dateStr: string): string {
  const [year, month, day] = dateStr.split('-')
  return year && month && day ? `${day}/${month}/${year}` : dateStr
}

// ── Upgrade gate component ───────────────────────────────────────────────────
function UpgradeGate() {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-blue-200 bg-blue-50 py-16 text-center">
      <div className="mb-4 rounded-full bg-blue-100 p-4">
        <svg className="h-8 w-8 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25zM6.75 12h.008v.008H6.75V12zm0 3h.008v.008H6.75V15zm0 3h.008v.008H6.75V18z" />
        </svg>
      </div>
      <h2 className="mb-2 text-lg font-semibold text-slate-800">Báo cáo thuế</h2>
      <p className="mb-6 max-w-sm text-sm text-slate-500">
        Sổ doanh thu hộ kinh doanh (S1a, S2a, S2b-HKD) gom theo ngày, tờ khai thuế và xuất file Excel
        chỉ dành cho gói <strong>Pro</strong> trở lên.
      </p>
      <button
        onClick={() => window.dispatchEvent(new Event('open-plan-modal'))}
        className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700"
      >
        Nâng cấp lên Pro
      </button>
    </div>
  )
}


function RevenueBookTable({ form, lines }: { form: RevenueBookForm; lines: BookLine[] }) {
  const hasDocNo = form !== 's1a'
  const columnCount = hasDocNo ? 4 : 3
  const rowClass: Record<BookLine['kind'], string> = {
    section: 'bg-slate-50 font-semibold text-slate-700',
    day: 'border-b border-slate-50 hover:bg-slate-50/50 text-slate-600',
    total: 'border-t border-slate-200 bg-slate-50/70 font-semibold text-slate-800',
    tax: 'bg-blue-50/50 text-slate-700',
    grand: 'bg-blue-50 font-semibold text-blue-800',
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100 bg-slate-50 text-left text-xs text-slate-500">
            {hasDocNo && <th className="w-32 px-5 py-3">Số hiệu</th>}
            <th className="w-28 px-5 py-3">{hasDocNo ? 'Ngày, tháng' : 'Ngày tháng'}</th>
            <th className="px-5 py-3">Diễn giải</th>
            <th className="w-44 px-5 py-3 text-right">Số tiền</th>
          </tr>
          {/* Dòng ký hiệu cột theo mẫu sổ: cột chữ (A, B, C) và cột số (1). */}
          <tr className="border-b border-slate-100 text-[10px] font-semibold text-slate-400">
            {(hasDocNo ? ['A', 'B', 'C', '1'] : ['A', 'B', '1']).map((letter, index, letters) => (
              <td key={letter} className={`px-5 py-1 ${index === letters.length - 1 ? 'text-right' : 'text-left'}`}>{letter}</td>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) =>
            line.kind === 'section' ? (
              <tr key={index} className={rowClass.section}>
                <td colSpan={columnCount} className="px-5 py-2.5">{line.description}</td>
              </tr>
            ) : (
              <tr key={index} className={rowClass[line.kind]}>
                {hasDocNo && <td className="px-5 py-2.5 font-mono text-xs">{line.docNo}</td>}
                <td className="px-5 py-2.5 whitespace-nowrap">{line.date}</td>
                <td className={`px-5 py-2.5 ${line.kind === 'day' ? '' : 'text-right'}`}>{line.description}</td>
                <td className={`px-5 py-2.5 text-right whitespace-nowrap ${
                  line.kind === 'day' ? 'font-medium text-slate-800' : ''
                } ${line.amount !== null && line.amount < 0 ? 'text-red-600' : ''}`}>
                  {line.amount === null ? '' : fmtVND(line.amount)}
                </td>
              </tr>
            )
          )}
        </tbody>
      </table>
    </div>
  )
}

export function TaxClient({ shopId, hasAccess }: Props) {
  const now = new Date()
  const [periodAnchor, setPeriodAnchor] = useState(now.toISOString().slice(0, 10))
  const [activeTab, setActiveTab] = useState<'book' | 'declaration' | 'tkn'>('book')
  const [chosenForm, setChosenForm] = useState<RevenueBookForm | null>(null)
  const [exporting, setExporting] = useState(false)

  const { data: taxSettings } = useQuery<TaxProfileWithMethod>({
    queryKey: ['shop-settings', shopId],
    queryFn: async () => {
      const res = await fetch(`/api/shops/${shopId}/settings`)
      if (!res.ok) throw new Error('Lỗi tải cài đặt thuế')
      return res.json()
    },
    enabled: hasAccess,
  })

  const periodYear = Number(periodAnchor.slice(0, 4))
  // Một lần tải cho cả năm; đổi tháng/quý/năm chỉ cắt lại dữ liệu đã có.
  const { data: yearData, isLoading, isError } = useQuery<TaxYearData>({
    queryKey: ['reports-tax-year', shopId, periodYear],
    queryFn: async () => {
      const res = await fetch(`/api/shops/${shopId}/reports/tax?year=${periodYear}`)
      if (!res.ok) throw new Error((await res.json()).error ?? 'Lỗi tải báo cáo')
      return res.json()
    },
    enabled: hasAccess,
    staleTime: 300_000,
  })
  const annualData: AnnualTaxData | undefined = yearData
    ? { year: yearData.year, ...monthlyRevenueOf(yearData.days) }
    : undefined

  // Kỳ mặc định theo doanh thu năm: ≤ 1 tỷ thông báo cả năm, > 1 tỷ khai quý (> 50 tỷ khai tháng).
  const annualRevenue = annualData?.yearToDateRevenue ?? 0
  const defaultPeriodType: TaxPeriodType = requiresPeriodicCnkd(annualRevenue)
    ? requiredCnkdPeriodType(annualRevenue)
    : 'annual'
  const [chosenPeriodType, setChosenPeriodType] = useState<TaxPeriodType | null>(null)
  const periodType = chosenPeriodType ?? defaultPeriodType
  const selectedPeriod = getTaxPeriodRange(periodType, periodAnchor)
  const { from, to } = selectedPeriod

  const data = yearData ? summarizeTaxPeriod(yearData.days, from, to) : undefined

  // Ngưỡng 1 tỷ xét trên doanh thu cả năm (lũy kế), không phải doanh thu của kỳ.
  const periodRevenue = data?.totalRevenue ?? 0
  const yearRevenue = annualData?.yearToDateRevenue ?? periodRevenue
  const percent = Math.min((yearRevenue / TAX_EXEMPT_REVENUE_THRESHOLD) * 100, 100)
  const requiresCnkd = requiresPeriodicCnkd(yearRevenue)
  const usesIncomeMethod = taxSettings?.tax_method_tncn === 'rate_on_income'
  // 2026: trên 3 tỷ; từ 2027 (Luật 33/2026/QH16): trên 10 tỷ.
  const incomeMethodThreshold = incomeMethodRequiredRevenue(periodYear)
  const mustUseIncomeMethod = yearRevenue > incomeMethodThreshold
  const applicableForm: RevenueBookForm = !requiresCnkd
    ? 's1a'
    : usesIncomeMethod || mustUseIncomeMethod ? 's2b' : 's2a'
  const bookForm = chosenForm ?? applicableForm

  const industry = getTaxIndustryGroup(taxSettings?.tax_industry_group)
  const industryConfig = TAX_INDUSTRY_CONFIG[industry]
  const priorRevenue = periodType === 'annual'
    ? 0
    : revenueBeforeMonth(annualData?.monthlyRevenue, Number(from.slice(5, 7)))
  const taxes = estimateRevenueMethodTax(industry, periodRevenue, priorRevenue)

  const days = data?.days ?? []
  const lines = buildRevenueBookLines({
    form: bookForm,
    days,
    industry,
    vatTax: taxes.vatTax,
    pitTax: taxes.pitTax,
  })
  const totalRefundCount = days.reduce((sum, day) => sum + day.return_count, 0)

  useEffect(() => {
    if (requiresCnkd && activeTab === 'tkn') setActiveTab('declaration')
    if (!requiresCnkd && activeTab === 'declaration') setActiveTab('tkn')
  }, [activeTab, requiresCnkd])

  const handleExport = async () => {
    if (!data || !taxSettings) return
    setExporting(true)
    try {
      await exportRevenueBookXlsx(bookForm, lines, taxSettings, {
        from,
        to,
        label: selectedPeriod.label,
      })
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Lỗi xuất file')
    } finally {
      setExporting(false)
    }
  }

  const tabClass = (active: boolean) =>
    `border-b-2 py-3 px-1 text-sm font-medium transition-colors ${
      active
        ? 'border-indigo-600 text-indigo-600'
        : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
    }`

  return (
    <div className="space-y-6">
      <PageHeader title="Báo cáo thuế" />

      {!hasAccess ? (
        <UpgradeGate />
      ) : (
        <>
          {/* Kỳ tính thuế + theo dõi ngưỡng 1 tỷ */}
          <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 pb-4">
              <label className="text-sm text-slate-500" htmlFor="tax-period-type">Kỳ tính thuế</label>
              <select
                id="tax-period-type"
                value={periodType}
                onChange={(e) => setChosenPeriodType(e.target.value as TaxPeriodType)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
              >
                <option value="monthly">Theo tháng</option>
                <option value="quarterly">Theo quý</option>
                <option value="annual">Theo năm</option>
              </select>
              {periodType === 'monthly' ? (
                <input
                  type="month"
                  value={periodAnchor.slice(0, 7)}
                  onChange={(e) => setPeriodAnchor(`${e.target.value}-01`)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
                />
              ) : periodType === 'quarterly' ? (
                <>
                  <select
                    value={selectedPeriod.quarter}
                    onChange={(e) => {
                      const firstMonth = (Number(e.target.value) - 1) * 3 + 1
                      setPeriodAnchor(`${selectedPeriod.year}-${String(firstMonth).padStart(2, '0')}-01`)
                    }}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
                  >
                    {[1, 2, 3, 4].map((quarter) => (
                      <option key={quarter} value={quarter}>Quý {quarter}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="2000"
                    max="2100"
                    value={selectedPeriod.year}
                    onChange={(e) => setPeriodAnchor(`${e.target.value}-${periodAnchor.slice(5, 7)}-01`)}
                    className="w-24 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
                  />
                </>
              ) : (
                <input
                  type="number"
                  min="2000"
                  max="2100"
                  value={selectedPeriod.year}
                  onChange={(e) => setPeriodAnchor(`${e.target.value}-01-01`)}
                  className="w-24 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
                />
              )}
              <span className="text-xs text-slate-400">
                {formatDate(from)} – {formatDate(to)}
              </span>
            </div>
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                  <svg className="h-5 w-5 text-indigo-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  Theo dõi ngưỡng doanh thu 1 tỷ đồng/năm
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Hộ kinh doanh có doanh thu năm không quá 1 tỷ đồng không chịu thuế GTGT và không nộp thuế TNCN
                  (Nghị định 68/2026/NĐ-CP, sửa đổi bởi Nghị định 141/2026/NĐ-CP).
                </p>
              </div>
              <div className="text-right">
                <span className="text-sm font-medium text-slate-500">Doanh thu cả năm {selectedPeriod.year}:</span>
                <p className="text-lg font-bold text-indigo-600">{fmtVND(yearRevenue)}</p>
              </div>
            </div>

            <div>
              <div className="flex justify-between text-xs text-slate-500 mb-1">
                <span>Tích lũy: {percent.toFixed(1)}%</span>
                <span>Ngưỡng: 1.000.000.000đ</span>
              </div>
              <div className="h-3 w-full bg-slate-100 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    requiresCnkd ? 'bg-amber-500' : 'bg-indigo-600'
                  }`}
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>

            {!requiresCnkd ? (
              <div className="flex gap-3 bg-emerald-50 border border-emerald-100 text-emerald-800 rounded-xl p-3.5 text-xs">
                <svg className="h-5 w-5 text-emerald-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <div>
                  <p className="font-semibold mb-0.5">Dưới ngưỡng chịu thuế</p>
                  <p className="text-emerald-700 leading-relaxed">
                    Bạn không phải nộp thuế GTGT và TNCN. Cần ghi <strong>Sổ doanh thu bán hàng hóa, dịch vụ (Mẫu S1a-HKD)</strong> và
                    thông báo doanh thu năm (Mẫu 01/TKN-CNKD) trước ngày 31/01 năm sau.
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex gap-3 bg-amber-50 border border-amber-100 text-amber-800 rounded-xl p-3.5 text-xs">
                <svg className="h-5 w-5 text-amber-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
                <div className="space-y-1">
                  <p className="font-semibold">Vượt ngưỡng 1 tỷ đồng</p>
                  <p className="text-amber-700 leading-relaxed">
                    Khai thuế theo kỳ bằng Mẫu 01/CNKD từ kỳ doanh thu lũy kế vượt 1 tỷ, ghi sổ{' '}
                    <strong>{REVENUE_BOOK_META[applicableForm].code}</strong> và dùng hóa đơn điện tử
                    (có mã của cơ quan thuế hoặc khởi tạo từ máy tính tiền).
                    {applicableForm === 's2a'
                      ? ' Thuế TNCN theo tỷ lệ % chỉ tính trên phần doanh thu năm vượt 1 tỷ.'
                      : ' TNCN tính theo thu nhập (doanh thu − chi phí) nên cần thêm sổ chi phí S2c-HKD.'}
                  </p>
                  {mustUseIncomeMethod && !usesIncomeMethod && (
                    <p className="font-medium text-red-700">
                      Doanh thu năm trên {incomeMethodThreshold / 1_000_000_000} tỷ: bắt buộc tính TNCN theo thu nhập
                      {periodYear >= 2027 ? ' (Luật 33/2026/QH16)' : ' (Nghị định 68/2026/NĐ-CP)'}. Hãy đổi phương pháp tính thuế trong cài đặt.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {isLoading && (
            <div className="py-12 text-center text-sm text-slate-400">Đang tải dữ liệu thuế...</div>
          )}

          {isError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              Không tải được báo cáo. Vui lòng thử lại.
            </div>
          )}

          {data && (
            <>
              {/* Tabs */}
              <div className="border-b border-slate-100">
                <nav className="flex space-x-6" aria-label="Tabs">
                  <button onClick={() => setActiveTab('book')} className={tabClass(activeTab === 'book')}>
                    Sổ doanh thu ({REVENUE_BOOK_META[bookForm].code})
                  </button>
                  {requiresCnkd ? (
                    <button onClick={() => setActiveTab('declaration')} className={tabClass(activeTab === 'declaration')}>
                      Tờ khai kỳ (Mẫu 01/CNKD)
                    </button>
                  ) : (
                    <button onClick={() => setActiveTab('tkn')} className={tabClass(activeTab === 'tkn')}>
                      Thông báo doanh thu năm (Mẫu 01/TKN-CNKD)
                    </button>
                  )}
                </nav>
              </div>

              {activeTab === 'tkn' ? (
                annualData ? <TKNForm shopId={shopId} profile={taxSettings ?? {}} annualData={annualData} /> : <div className="py-8 text-center text-sm text-slate-400">Đang tải dữ liệu năm...</div>
              ) : activeTab === 'book' ? (
                <div className="rounded-xl border border-slate-100 bg-white shadow-sm overflow-hidden">
                  <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-700">
                        Sổ doanh thu bán hàng hóa, dịch vụ – Mẫu {REVENUE_BOOK_META[bookForm].code}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Thông tư 152/2025/TT-BTC · {selectedPeriod.label} · ghi mỗi ngày một dòng
                      </p>
                    </div>
                    <div className="flex rounded-lg border border-slate-200 p-0.5 text-xs">
                      {(['s1a', 's2a', 's2b'] as const).map((form) => (
                        <button
                          key={form}
                          onClick={() => setChosenForm(form === applicableForm ? null : form)}
                          title={REVENUE_BOOK_META[form].usage}
                          className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                            bookForm === form ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {REVENUE_BOOK_META[form].code}
                          {form === applicableForm && (
                            <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] ${
                              bookForm === form ? 'bg-white/20' : 'bg-emerald-100 text-emerald-700'
                            }`}>
                              Áp dụng
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>

                  {bookForm !== applicableForm && (
                    <div className="border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs leading-relaxed text-amber-800">
                      Sổ {REVENUE_BOOK_META[bookForm].code} dành cho: {REVENUE_BOOK_META[bookForm].usage.toLowerCase()}.
                      Với doanh thu năm và phương pháp tính thuế hiện tại, sổ phải ghi là{' '}
                      <strong>{REVENUE_BOOK_META[applicableForm].code}</strong>. Số liệu bên dưới chỉ để tham khảo.
                    </div>
                  )}

                  <div className="flex flex-col border-b border-slate-100 bg-slate-100 lg:flex-row">
                    <div className="grid flex-1 grid-cols-2 gap-px bg-slate-100 md:grid-cols-4">
                      {[
                        { label: 'Ngày có phát sinh', value: `${days.length} ngày` },
                        { label: 'Số đơn bán', value: `${data.totalOrders} đơn` },
                        { label: 'Trả hàng', value: totalRefundCount ? `${totalRefundCount} phiếu · ${fmtVND(data.totalReturns)}` : '—' },
                        { label: 'Doanh thu ghi sổ', value: fmtVND(data.totalRevenue), strong: true },
                      ].map((item) => (
                        <div key={item.label} className="bg-white px-5 py-3">
                          <p className="text-xs text-slate-500">{item.label}</p>
                          <p className={`mt-0.5 text-sm font-semibold ${item.strong ? 'text-indigo-600' : 'text-slate-800'}`}>{item.value}</p>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center border-t border-slate-100 bg-white px-5 py-3 lg:border-l lg:border-t-0">
                      <button
                        onClick={handleExport}
                        disabled={exporting || !taxSettings}
                        className="flex w-full justify-center lg:w-auto items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                      >
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                        {exporting ? 'Đang xuất...' : `Xuất Excel sổ ${REVENUE_BOOK_META[bookForm].code}`}
                      </button>
                    </div>
                  </div>

                  {days.length === 0 ? (
                    <p className="py-8 text-center text-sm text-slate-400">
                      Không có phát sinh doanh thu trong kỳ này
                    </p>
                  ) : (
                    <RevenueBookTable form={bookForm} lines={lines} />
                  )}

                  {bookForm !== 's1a' && (
                    <div className="border-t border-slate-100 px-5 py-3 text-[11px] leading-relaxed text-slate-500">
                      Ngành: {industryConfig.name}. Số thuế là <strong>ước tính</strong>: GTGT = {fmtRate(industryConfig.vatRate)} × doanh thu kỳ
                      {bookForm === 's2a' && (
                        <>; TNCN = {fmtRate(industryConfig.pitRate)} × phần doanh thu lũy kế năm vượt 1 tỷ
                          (lũy kế đầu kỳ {fmtVND(priorRevenue)}, phần vượt trong kỳ {fmtVND(taxes.pitTaxableRevenue)})</>
                      )}
                      . Chưa tính các khoản giảm thuế theo nghị quyết riêng.
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <CNKDForm
                    shopId={shopId}
                    profile={taxSettings ?? {}}
                    period={selectedPeriod}
                    revenue={data.totalRevenue}
                    priorRevenue={priorRevenue}
                    yearRevenue={yearRevenue}
                    onSwitchPeriod={(type) => setChosenPeriodType(type)}
                  />

                  <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                    {[
                      { label: 'Doanh thu kỳ', value: fmtVND(data.totalRevenue) },
                      { label: `Thuế GTGT (${fmtRate(industryConfig.vatRate)})`, value: fmtVND(taxes.vatTax), blue: true },
                      { label: 'Doanh thu chịu TNCN (phần vượt 1 tỷ)', value: fmtVND(taxes.pitTaxableRevenue) },
                      { label: `Thuế TNCN (${fmtRate(industryConfig.pitRate)})`, value: usesIncomeMethod || mustUseIncomeMethod ? 'Theo thu nhập' : fmtVND(taxes.pitTax), blue: true },
                    ].map((item) => (
                      <div key={item.label} className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
                        <p className="text-sm text-slate-500">{item.label}</p>
                        <p className={`mt-1 text-xl font-bold ${item.blue ? 'text-blue-700' : 'text-slate-800'}`}>{item.value}</p>
                      </div>
                    ))}
                  </div>

                  {Object.keys(data.byRate).length > 0 && (
                    <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
                      <h3 className="mb-1 text-sm font-semibold text-slate-700">Thuế đã ghi trên đơn bán, theo thuế suất</h3>
                      <p className="mb-3 text-xs text-slate-500">Số thuế cài trên sản phẩm lúc bán, dùng để đối chiếu với hóa đơn điện tử.</p>
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-slate-100 text-left text-xs text-slate-500">
                            <th className="py-2">Thuế suất</th>
                            <th className="py-2 text-right">Doanh thu trước thuế</th>
                            <th className="py-2 text-right">Tiền thuế</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(data.byRate).sort(([a], [b]) => Number(a) - Number(b)).map(([rate, v]) => (
                            <tr key={rate} className="border-b border-slate-50">
                              <td className="py-2">{rate}%</td>
                              <td className="py-2 text-right">{fmtVND(v.subtotal)}</td>
                              <td className="py-2 text-right font-medium">{fmtVND(v.tax)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
