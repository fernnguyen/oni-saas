import { useQuery } from '@tanstack/react-query'
import type { DayPeriod } from './PeriodPicker'

/** reports/overview for a chosen period: kpi.month and kpi.returns hold the totals of the period. */
export function useOverviewPeriod<T>(shopId: string, period: DayPeriod | null) {
  return useQuery<T>({
    queryKey: ['reports-overview', shopId, period?.from, period?.to],
    queryFn: async () => {
      const res = await fetch(`/api/shops/${shopId}/reports/overview?from=${period!.from}&to=${period!.to}`)
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error || 'Không tải được số liệu của khoảng ngày này')
      return body
    },
    enabled: !!period,
    staleTime: 120_000,
  })
}
