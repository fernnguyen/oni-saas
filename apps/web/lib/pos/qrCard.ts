'use client'

import { BANKS } from '@/lib/constants/banks'

/** The bank details a VietQR picture needs */
export interface QrBank { bank_name: string; account_number: string; account_name?: string | null }

const toVnd = (v: number | string) => `${Number(v || 0).toLocaleString('vi-VN')}đ`

function vietQrUrl(fund: QrBank, amount: number, content: string, ext: 'png' | 'svg' = 'png') {
  const q = new URLSearchParams()
  if (amount > 0) q.set('amount', String(amount))
  if (content) q.set('addInfo', content)
  if (fund.account_name) q.set('accountName', fund.account_name)
  return `https://img.vietqr.io/image/${fund.bank_name}-${fund.account_number}-qr_only.${ext}?${q.toString()}`
}

function bankLabel(code: string) {
  const t = String(code || '').trim().toUpperCase()
  const b = (BANKS as any[]).find((x) => [x.code, x.shortName, x.short_name].some((v) => String(v || '').toUpperCase() === t))
  return b?.shortName || code
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Không tải được ảnh QR'))
    img.src = src
  })
}

/** QR + amount + transfer content on a white card, as a PNG ready to paste into Zalo / Messenger */
export async function renderQrCard(fund: QrBank, amount: number, content: string): Promise<Blob> {
  // vietqr.io serves the SVG with CORS; drawing it from a blob URL keeps the canvas exportable
  const svg = await fetch(vietQrUrl(fund, amount, content, 'svg')).then((r) => {
    if (!r.ok) throw new Error('Không tải được ảnh QR')
    return r.blob()
  })
  const url = URL.createObjectURL(svg)
  try {
    const img = await loadImage(url)
    const W = 640, QR = 560, pad = 40
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = pad + QR + 150
    const g = canvas.getContext('2d')!
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.imageSmoothingEnabled = false
    g.drawImage(img, (W - QR) / 2, pad, QR, QR)
    g.textAlign = 'center'
    g.fillStyle = '#0f172a'
    g.font = 'bold 36px system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    g.fillText(toVnd(amount), W / 2, pad + QR + 52)
    g.fillStyle = '#334155'
    g.font = '26px system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    g.fillText(`Nội dung CK: ${content}`, W / 2, pad + QR + 92)
    g.fillStyle = '#64748b'
    g.font = '22px system-ui, -apple-system, Segoe UI, Roboto, sans-serif'
    g.fillText(`${bankLabel(fund.bank_name)} · ${fund.account_number} · ${fund.account_name || ''}`.trim(), W / 2, pad + QR + 126)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không tạo được ảnh'))), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}


/**
 * Hands the QR picture to the person: the share sheet on phones (iPhone: "Lưu hình ảnh"), otherwise a download.
 */
export async function saveQrCard(fund: QrBank, amount: number, content: string): Promise<'shared' | 'downloaded'> {
  const blob = await renderQrCard(fund, amount, content)
  const name = `QR-${content || 'thanh-toan'}.png`
  const file = typeof File !== 'undefined' ? new File([blob], name, { type: 'image/png' }) : null
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
  if (file && nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file] })
      return 'shared'
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'shared'
    }
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  return 'downloaded'
}
