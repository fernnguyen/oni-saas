import { redirect } from 'next/navigation'

interface Props {
  params: Promise<{ slug: string; branch: string }>
}

// Old address of the iPhone transfer-notice screen (links in Telegram messages already sent).
// The inbox moved to Tài chính › Đối soát chuyển khoản; setup moved to Settings › Đối soát tự động.
export default async function BankNotifyMovedPage({ params }: Props) {
  const { branch } = await params
  redirect(`/${branch}/reconcile`)
}
