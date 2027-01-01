import type { RecapTheme } from '@/lib/server/reports/recap'
import type { Glyph, LineIcon } from './art'

/** Colours, motifs and words of the year recap for one trade */
export interface RecapLook {
  theme: RecapTheme
  art: 'shop' | 'pharmacy' | 'grocery' | 'hotel' | 'court'
  /** Main colour and the end of its gradient */
  v: string
  v2: string
  /** Accents: highlight, pink, soft */
  hi: string
  pk: string
  so: string
  ink: string
  sunny: [string, string]
  light: [string, string]
  motifs: Glyph[]
  /** What the owner calls the place, mid-sentence */
  place: string
  served: string
  /** What one order is, and who makes it */
  visit: string
  guest: string
  ordersLabel: string
  volume: { icon: LineIcon; label: string }
  favoriteIntro: string
  favoriteUnit: string
  favoriteLabel: string
  favoriteGlyph: Glyph
  regulars: string
}

const shopWords = {
  served: 'đã phục vụ', visit: 'đơn hàng', guest: 'đơn', ordersLabel: 'Lượt mua',
  volume: { icon: 'box', label: 'Sản phẩm bán ra' } as const,
  favoriteIntro: 'Sản phẩm bán chạy nhất', favoriteUnit: 'sản phẩm đã được bán ra', favoriteLabel: 'Bán chạy nhất',
  regulars: 'khách quen đã ghé từ hai lần trở lên.',
}
const courtWords = {
  place: 'sân', served: 'đã đón', visit: 'lượt đặt sân', guest: 'lượt đặt', ordersLabel: 'Lượt đặt sân',
  volume: { icon: 'clock', label: 'Giờ chơi' } as const,
  favoriteIntro: 'Sân được chọn nhiều nhất', favoriteUnit: 'lượt đặt trong năm', favoriteLabel: 'Sân hot nhất',
  favoriteGlyph: 'court' as const,
  regulars: 'người chơi đã quay lại từ hai lần trở lên.',
}

const LOOKS: Record<RecapTheme, Omit<RecapLook, 'theme'>> = {
  fnb: {
    ...shopWords, art: 'shop', v: '#e04a00', v2: '#ff9a3d', hi: '#ffc93c', pk: '#ffb39c', so: '#ffdcb0', ink: '#5a1d00',
    sunny: ['#ffcf4d', '#ffe9a8'], light: ['#fff', '#ffe8d2'], motifs: ['flower', 'bean', 'cup', 'star', 'bread'],
    place: 'quán', favoriteIntro: 'Ngôi sao của quán là', favoriteUnit: 'phần đã được bán ra', favoriteGlyph: 'glass',
  },
  lodging: {
    art: 'hotel', v: '#0a6fe0', v2: '#5cc0ff', hi: '#ffd84a', pk: '#ffb3c7', so: '#a9dcff', ink: '#06356e',
    sunny: ['#8fd6ff', '#d8f2ff'], light: ['#fff', '#fff3c9'], motifs: ['flower', 'key', 'moon', 'bag', 'wave', 'star'],
    place: 'chỗ nghỉ', served: 'đã đón', visit: 'lượt nhận phòng', guest: 'lượt khách', ordersLabel: 'Lượt nhận phòng',
    volume: { icon: 'moon', label: 'Đêm nghỉ' },
    favoriteIntro: 'Căn phòng được yêu thích nhất', favoriteUnit: 'lượt khách đã chọn phòng này', favoriteLabel: 'Phòng yêu thích', favoriteGlyph: 'bed',
    regulars: 'khách đã quay lại từ hai lần trở lên.',
  },
  pickleball: {
    ...courtWords, art: 'court', v: '#078a5a', v2: '#6fdc7c', hi: '#eef84a', pk: '#ffb08a', so: '#a8f0c0', ink: '#044a35',
    sunny: ['#e6f54e', '#f8fcb4'], light: ['#fff', '#d6f6ff'], motifs: ['ball', 'paddle', 'flower', 'ball', 'cupw', 'star'],
  },
  sports: {
    ...courtWords, art: 'court', v: '#1f8f3a', v2: '#8fd94f', hi: '#ffe14a', pk: '#ffb08a', so: '#c4efae', ink: '#0d4420',
    sunny: ['#ffe45c', '#fff6bd'], light: ['#fff', '#def7e3'], motifs: ['soccer', 'racket', 'flower', 'cupw', 'star'],
  },
  pharmacy: {
    ...shopWords, art: 'pharmacy', v: '#007f86', v2: '#52d6c3', hi: '#ffe071', pk: '#ffb3c0', so: '#a5ecdc', ink: '#03484c',
    sunny: ['#9eeed8', '#dffbf2'], light: ['#fff', '#ffe9ee'], motifs: ['cross', 'pill', 'leaf', 'flower', 'jar', 'star'],
    place: 'nhà thuốc', visit: 'lượt khách', guest: 'lượt khách', ordersLabel: 'Lượt khách',
    favoriteIntro: 'Nhóm hàng được tìm mua nhiều nhất', favoriteUnit: 'sản phẩm đã đến tay khách', favoriteLabel: 'Nhóm hàng số 1', favoriteGlyph: 'jar',
    regulars: 'khách đã quay lại từ hai lần trở lên.',
  },
  grocery: {
    ...shopWords, art: 'grocery', v: '#dc2f55', v2: '#ff9a86', hi: '#ffd23f', pk: '#ffc0b0', so: '#ffd9a3', ink: '#6b0f2a',
    sunny: ['#ffd64a', '#ffeea6'], light: ['#fff', '#ffe2e4'], motifs: ['flower', 'basket', 'egg', 'milk', 'star', 'bowl'],
    place: 'cửa hàng', favoriteGlyph: 'basket',
  },
  retail: {
    ...shopWords, art: 'shop', v: '#d6336c', v2: '#ff9a9e', hi: '#ffd23f', pk: '#ffc2d1', so: '#ffd9c2', ink: '#650f33',
    sunny: ['#ffd64a', '#ffeea6'], light: ['#fff', '#ffe4ec'], motifs: ['flower', 'shopbag', 'gift', 'tag', 'star'],
    place: 'cửa hàng', favoriteGlyph: 'shopbag',
  },
  billiards: {
    ...courtWords, art: 'shop', v: '#0b7a75', v2: '#4fd1a5', hi: '#ffd447', pk: '#ffab91', so: '#aeeed6', ink: '#053f3d',
    sunny: ['#ffd95e', '#fff1b8'], light: ['#fff', '#dcf7ee'], motifs: ['ball8', 'rack', 'flower', 'cue', 'star'],
    place: 'quán', visit: 'lượt chơi', guest: 'lượt chơi', ordersLabel: 'Lượt chơi',
    favoriteIntro: 'Bàn được chọn nhiều nhất', favoriteUnit: 'lượt chơi trong năm', favoriteLabel: 'Bàn hot nhất', favoriteGlyph: 'rack',
  },
  fashion: {
    ...shopWords, art: 'shop', v: '#7b3fe4', v2: '#ff8fc7', hi: '#ffd84d', pk: '#ffc1dd', so: '#dccbff', ink: '#37126f',
    sunny: ['#ffc6e0', '#ffeaf4'], light: ['#fff', '#f1e9ff'], motifs: ['flower', 'shirt', 'hanger', 'star', 'dress', 'shopbag'],
    place: 'cửa hàng', favoriteGlyph: 'shirt',
  },
  service: {
    ...shopWords, art: 'shop', v: '#3457d5', v2: '#7cc4ff', hi: '#ffd54a', pk: '#ffb8c9', so: '#c3d8ff', ink: '#14275f',
    sunny: ['#ffdb66', '#fff2c2'], light: ['#fff', '#e5efff'], motifs: ['flower', 'clock', 'bell', 'star', 'gift'],
    place: 'cửa hàng', visit: 'lượt phục vụ', guest: 'lượt khách', ordersLabel: 'Lượt phục vụ',
    volume: { icon: 'clock', label: 'Giờ phục vụ' },
    favoriteIntro: 'Chỗ được chọn nhiều nhất', favoriteUnit: 'lượt phục vụ trong năm', favoriteLabel: 'Được chọn nhiều nhất', favoriteGlyph: 'bell',
  },
}

export const recapLook = (theme: RecapTheme): RecapLook => ({ theme, ...(LOOKS[theme] ?? LOOKS.retail) })

// ── Numbers, the Vietnamese way ──
const vi = (n: number, digits = 0) => n.toLocaleString('vi-VN', { maximumFractionDigits: digits })
export const fmtCount = (n: number) => vi(Math.round(n))
export const fmtTimes = (n: number) => vi(n, 1)
/** 820 triệu, 1,07 tỷ, 350 nghìn */
export function fmtMoney(n: number) {
  const a = Math.abs(n)
  if (a >= 999_500_000) return `${vi(n / 1e9, 2)} tỷ`
  if (a >= 1e6) return `${vi(n / 1e6, a >= 1e8 ? 0 : 1)} triệu`
  if (a >= 1000) return `${vi(n / 1000)} nghìn`
  return `${vi(n)}đ`
}
/** "2026-09-02" → "2/9" */
export const fmtDay = (day: string) => `${Number(day.slice(8, 10))}/${Number(day.slice(5, 7))}`
