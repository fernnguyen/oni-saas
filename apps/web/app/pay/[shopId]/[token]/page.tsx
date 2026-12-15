import type { Metadata } from 'next'
import PayClient from './PayClient'

export const metadata: Metadata = {
  title: 'Thanh toán chuyển khoản',
  robots: { index: false, follow: false },
}

export default async function PayPage({ params }: { params: Promise<{ shopId: string; token: string }> }) {
  const { shopId, token } = await params
  return <PayClient shopId={shopId} token={token} />
}
