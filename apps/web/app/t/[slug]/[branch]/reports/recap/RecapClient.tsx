'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { PageHeader } from '@/app/components/ui/PageHeader'
import type { Recap } from '@/lib/server/reports/recap'
import { RecapStory } from './RecapStory'

interface Props { shopId: string; shopName: string; closeHref: string; year?: string }

export function RecapClient({ shopId, shopName, closeHref, year }: Props) {
  const router = useRouter()
  const { data, isLoading, error, refetch } = useQuery<Recap>({
    queryKey: ['reports-recap', shopId, year ?? 'default'],
    queryFn: async () => {
      const res = await fetch(`/api/shops/${shopId}/reports/recap${year ? `?year=${year}` : ''}`)
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error || 'Không tải được tổng kết năm')
      return body
    },
    staleTime: 600_000,
    refetchOnWindowFocus: false,
  })

  if (data?.eligible) {
    return <RecapStory recap={data} shopName={shopName} onClose={() => router.push(closeHref)} />
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Tổng kết năm" />
      <div className="rounded-xl border border-slate-100 bg-white px-6 py-14 text-center shadow-sm">
        {isLoading ? (
          <p className="text-slate-500" role="status">Đang gom lại một năm của cửa hàng…</p>
        ) : error ? (
          <>
            <p className="text-slate-700">{(error as Error).message}</p>
            <button onClick={() => refetch()} className="mt-4 rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Thử lại
            </button>
          </>
        ) : (
          <>
            <p className="font-medium text-slate-800">
              {data?.reason === 'unsupported'
                ? 'Cửa hàng này chưa dùng được Tổng kết năm'
                : `Năm ${data?.year} chưa có đủ dữ liệu để tổng kết`}
            </p>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              {data?.reason === 'unsupported'
                ? 'Tính năng hiện chỉ hỗ trợ cửa hàng lưu dữ liệu trên máy chủ ONI.'
                : 'Cần ít nhất 30 đơn đã hoàn tất trong 14 ngày bán hàng khác nhau.'}
            </p>
            <Link href={closeHref} className="mt-4 inline-block text-sm font-medium text-blue-600 hover:underline">
              Xem báo cáo tổng quan
            </Link>
          </>
        )}
      </div>
    </div>
  )
}
