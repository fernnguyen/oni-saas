import type { RecapSlide } from '@/lib/server/reports/recap'
import { awning, g, lineIcon, type LineIcon } from './art'
import { fmtCount, fmtDay, fmtMoney, type RecapLook } from './looks'

export type ShareSlide = Extract<RecapSlide, { type: 'share' }>
export type ShareRowKey = 'revenue' | 'profit' | 'orders' | 'volume' | 'record' | 'favorite' | 'returning'
export interface ShareRow { key: ShareRowKey; icon: LineIcon; label: string; value: string; note?: string }
export type ShareSize = '4:5' | '9:16'

/** Lines shown until the owner changes them */
export const DEFAULT_ROWS: ShareRowKey[] = ['revenue', 'profit', 'orders', 'volume', 'record']

/** Lines this shop has enough data for */
export function shareRows(s: ShareSlide, look: RecapLook, year: number): ShareRow[] {
  const rows: (ShareRow | null)[] = [
    s.netRevenue > 0 ? { key: 'revenue', icon: 'rev', label: 'Doanh thu thuần', value: fmtMoney(s.netRevenue) } : null,
    // A loss is not something to offer for bragging
    s.grossProfit !== null && s.grossProfit > 0 ? { key: 'profit', icon: 'gp', label: 'Lợi nhuận gộp', value: fmtMoney(s.grossProfit) } : null,
    { key: 'orders', icon: 'buy', label: look.ordersLabel, value: fmtCount(s.orders) },
    s.volume ? { key: 'volume', icon: look.volume.icon, label: look.volume.label, value: fmtCount(s.volume.value) } : null,
    s.record ? { key: 'record', icon: 'rec', label: 'Kỷ lục bán', value: fmtMoney(s.record.revenue), note: `${fmtDay(s.record.day)}/${year}` } : null,
    s.favorite ? { key: 'favorite', icon: 'best', label: look.favoriteLabel, value: s.favorite } : null,
    s.returning ? { key: 'returning', icon: 'ret', label: 'Khách quay lại', value: fmtCount(s.returning) } : null,
  ]
  return rows.filter((r): r is ShareRow => r !== null)
}

export const RECAP_FONT = '"Be Vietnam Pro", Inter, system-ui, sans-serif'
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700;800;900&display=swap'
let fontCss: Promise<void> | null = null

/** Adds the recap font once. Resolves without it after 4s, or offline: the fallback also draws Vietnamese. */
export function loadRecapFont(): Promise<void> {
  fontCss ??= new Promise((resolve) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = FONT_CSS
    link.onload = link.onerror = () => resolve()
    setTimeout(resolve, 4000)
    document.head.appendChild(link)
  })
  return fontCss
}

const W = 1080
/** Baselines and boxes of the two sizes */
const LAYOUT = {
  '4:5': { H: 1350, name: 96, kicker: 180, year: 350, yearSize: 190, pill: 380, awn: 484, awnH: 88, body: 1240, foot: 1304, fName: 44, fKicker: 66, fPill: 38, pillH: 72, fRow: 40 },
  '9:16': { H: 1920, name: 180, kicker: 296, year: 540, yearSize: 250, pill: 584, awn: 800, awnH: 120, body: 1730, foot: 1830, fName: 50, fKicker: 84, fPill: 46, pillH: 86, fRow: 44 },
}

/**
 * Draws the picture the owner downloads; the preview is this same canvas. The artwork is
 * one SVG, the words are drawn on the canvas so they use the page's Vietnamese font.
 */
export async function drawShareCard(o: {
  look: RecapLook; year: number; shopName: string; title: string; rows: ShareRow[]; size: ShareSize
}): Promise<HTMLCanvasElement> {
  const { look: t, rows, size } = o
  const L = LAYOUT[size]
  const top = L.awn + L.awnH + 24 + 960 / 14
  const rowH = (L.body - 16 - top) / Math.max(rows.length, 1)
  const icon = Math.min(66, rowH * 0.58)
  const textX = 140 + icon + 30

  const spots: [number, number, number, number, number][] = [
    [70, L.year - 60, 210, -14, 0.9], [1020, L.year - 40, 230, 20, 0.9], [960, 80, 130, 14, 0.85], [110, 90, 120, -16, 0.85],
    [250, L.kicker + 10, 70, 20, 0.9], [850, L.kicker + 30, 64, -14, 0.9], [30, L.body - 40, 300, 16, 0.4], [1070, L.body - 160, 320, -18, 0.4],
  ]
  if (size === '9:16') spots.push([210, 735, 96, 18, 0.9], [880, 725, 104, -16, 0.9])
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${L.H}" viewBox="0 0 ${W} ${L.H}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${t.v}"/><stop offset=".75" stop-color="${t.v2}"/></linearGradient></defs>
<path d="M0 0h${W}v${L.H}H0z" fill="url(#bg)"/>
<g fill="none" stroke="#fff" stroke-width="3" opacity=".2">${[300, 430, 560, 690, 820, 950].map((r) => `<circle cx="540" cy="${L.year - 60}" r="${r}"/>`).join('')}</g>
${spots.map(([x, y, s, r, op], i) => g(t.motifs[i % t.motifs.length], ['#fff', t.hi, t.pk][i % 3], t.v, x, y, s, r, op)).join('')}
<path d="M96 ${L.awn + L.awnH}h888v${L.body - L.awn - L.awnH - 44}a44 44 0 0 1-44 44H140a44 44 0 0 1-44-44z" fill="#fff"/>
${awning(t, 60, L.awn, 960, L.awnH, 7)}
${rows.map((r, i) => lineIcon(r.icon, 140, top + rowH * i + (rowH - icon) / 2, icon) + (i ? `<path d="M${textX} ${top + rowH * i}H940" stroke="#eef0f3" stroke-width="3"/>` : '')).join('')}
</svg>`

  const img = new Image()
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  // Until the stylesheet is in, document.fonts.load() finds no face and returns at once
  await loadRecapFont()
  await Promise.all([
    img.decode(),
    ...[500, 600, 800, 900].map((w) => document.fonts.load(`${w} 40px "Be Vietnam Pro"`, 'Tổng kết ảữ').catch(() => [])),
  ])

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = L.H
  const c = canvas.getContext('2d')
  if (!c) throw new Error('Trình duyệt không vẽ được ảnh')
  c.drawImage(img, 0, 0, W, L.H)

  /** Shrinks to fit `max`, then cuts with "…"; returns the drawn width */
  const put = (text: string, x: number, y: number, weight: number, px: number, color: string, align: CanvasTextAlign = 'left', max = 900) => {
    const min = px * 0.65
    c.textAlign = align
    c.fillStyle = color
    c.font = `${weight} ${px}px ${RECAP_FONT}`
    while (c.measureText(text).width > max && px > min) c.font = `${weight} ${--px}px ${RECAP_FONT}`
    let out = text
    while (c.measureText(out).width > max && out.length > 1) out = `${out.replace(/…$/, '').slice(0, -1).trimEnd()}…`
    c.fillText(out, x, y)
    return c.measureText(out).width
  }

  put(o.shopName, 540, L.name, 600, L.fName, '#fff', 'center', 640)
  put('Tổng kết', 540, L.kicker, 800, L.fKicker, '#fff', 'center')
  put(String(o.year), 540, L.year, 900, L.yearSize, '#fff', 'center')

  c.font = `800 ${L.fPill}px ${RECAP_FONT}`
  const pillW = Math.min(900, c.measureText(o.title).width + 76)
  c.fillStyle = t.hi
  c.beginPath()
  c.roundRect(540 - pillW / 2, L.pill, pillW, L.pillH, L.pillH / 2)
  c.fill()
  put(o.title, 540, L.pill + L.pillH / 2 + L.fPill * 0.35, 800, L.fPill, t.ink, 'center', pillW - 60)

  const px = Math.min(L.fRow, rowH * 0.4)
  rows.forEach((r, i) => {
    const mid = top + rowH * i + rowH / 2
    const valueW = put(r.value, 940, mid + px * 0.38, 800, px * 1.08, '#16181d', 'right', 430)
    put(r.label, textX, r.note ? mid - px * 0.02 : mid + px * 0.36, 500, px, '#16181d', 'left', 940 - textX - valueW - 24)
    if (r.note) put(r.note, textX, mid + px * 0.84, 500, px * 0.68, '#757c87')
  })
  put('oni.vn', 540, L.foot, 800, 34, '#fff', 'center')
  return canvas
}

export async function saveShareCard(canvas: HTMLCanvasElement, shopName: string, year: number) {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không tạo được ảnh'))), 'image/png'))
  const slug = shopName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `tong-ket-${year}-${slug || 'cua-hang'}.png`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}
