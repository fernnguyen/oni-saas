'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import type { Recap, RecapSlide, RecapTitle } from '@/lib/server/reports/recap'
import { glyphSvg, illustration, pattern, type Tone } from '@/lib/recap/art'
import { fmtCount, fmtDay, fmtMoney, fmtTimes, recapLook, type RecapLook } from '@/lib/recap/looks'
import { loadRecapFont } from '@/lib/recap/shareCard'
import { RecapShare } from './RecapShare'
import s from './recap.module.css'

type Ready = Extract<Recap, { eligible: true }>
interface View { tone: Tone; text: ReactNode; art: ReactNode }

/** Artwork from lib/recap/art: fixed drawings, no shop data inside */
const Art = ({ svg, className }: { svg: string; className?: string }) =>
  <div className={className} dangerouslySetInnerHTML={{ __html: svg }} />

/** Big line kept on one row: it shrinks a little when it almost fits, and wraps only when far too long */
function FitLine({ children }: { children: string }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    const h = ref.current
    const span = h?.firstElementChild as HTMLElement | null
    if (!h || !span) return
    const fit = () => {
      span.style.cssText = ''
      const k = h.clientWidth / span.offsetWidth
      if (k < 1) span.style.cssText = k > 0.7 ? `font-size:${k * 98}%` : `white-space:normal;${k < 0.4 ? 'font-size:62%' : ''}`
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(h)
    document.fonts.ready.then(fit)
    return () => ro.disconnect()
  }, [children])
  return <h1 ref={ref}><span>{children}</span></h1>
}

const capital = (t: string) => t[0].toLocaleUpperCase('vi') + t.slice(1)

/** Why the shop earned the title */
function titleReason(t: RecapTitle, look: RecapLook) {
  const p = t.percent
  switch (t.code) {
    case 'summer_spot': return `${p}% doanh thu cả năm đến từ tháng 6 đến tháng 8.`
    case 'night_court': return `${p}% ${look.visit} bắt đầu từ 17 giờ trở đi.`
    case 'health_keeper':
    case 'tireless': return `Bạn mở cửa ${p}% số ngày. Khách cần là có bạn ở đó.`
    case 'familiar_stop':
    case 'always_back': return `${p}% ${look.visit} đến từ khách đã từng ghé.`
    case 'early_bird': return `${p}% ${look.visit} đến trước 9 giờ sáng.`
    case 'night_owl': return `${p}% ${look.visit} đến sau 21 giờ.`
    case 'weekend_star': return `${p}% ${look.visit} rơi vào thứ bảy và chủ nhật.`
    case 'fast_growth': return 'Tháng gần nhất bán tốt hơn hẳn trung bình những tháng trước.'
    default: return 'Mỗi ngày mở cửa là một ngày đáng nhớ.'
  }
}

function dayGrid(slide: Extract<RecapSlide, { type: 'open_days' }>, since: string, look: RecapLook) {
  const orders = new Map(slide.calendar.map((d) => [d.day, d.orders]))
  const sorted = slide.calendar.map((d) => d.orders).sort((a, b) => a - b)
  const cut = [0.3, 0.6, 0.85].map((q) => sorted[Math.floor(q * (sorted.length - 1))])
  const colors = [look.so, look.pk, look.hi, look.v2]
  const start = Date.parse(`${since}T00:00:00Z`)
  return Array.from({ length: slide.spanDays }, (_, i) => {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10)
    const n = orders.get(day)
    return { day, n, color: n === undefined ? '#eceff2' : colors[cut.filter((c) => n > c).length] }
  })
}

function buildView(slide: RecapSlide, recap: Ready, look: RecapLook, shopName: string): View {
  const big = { color: look.v }
  switch (slide.type) {
    case 'intro': return {
      tone: 'vivid',
      text: <><h2>Năm {recap.year} của</h2><div className={s.gap}><FitLine>{shopName}</FitLine></div>
        <p>{slide.fullYear ? 'Một năm nữa đã đi qua.' : `Bạn đồng hành cùng ONI từ ngày ${fmtDay(slide.since)}.`} Cùng xem {look.place} đã đi được bao xa nhé.</p></>,
      art: <Art className={s.ill} svg={illustration(look, { disc: '#ffffff38' })} />,
    }
    case 'open_days': {
      const intro = recap.slides.find((x) => x.type === 'intro') as Extract<RecapSlide, { type: 'intro' }>
      const grid = dayGrid(slide, intro.since, look)
      return {
        tone: 'light',
        text: <><h2>Bạn đã mở cửa</h2><span className={s.big} style={big}>{fmtCount(slide.openDays)}</span><h2>ngày trong năm</h2>
          <p>{slide.openDays === slide.spanDays ? 'Không nghỉ một ngày nào.' : `Chuỗi dài nhất là ${fmtCount(slide.longestStreak)} ngày liên tục.`} Mỗi ô là một ngày, màu nổi hơn là ngày đông hơn.</p></>,
        art: <div className={s.card}><div className={s.dots} style={{ '--cols': grid.length > 240 ? 26 : grid.length > 90 ? 21 : 12 } as CSSProperties} aria-hidden="true">
          {grid.map((d) => <i key={d.day} style={{ background: d.color }} title={`${fmtDay(d.day)}: ${d.n ? `${fmtCount(d.n)} đơn` : 'nghỉ'}`} />)}
        </div></div>,
      }
    }
    case 'orders': return {
      tone: 'sunny',
      text: <><h2>{capital(look.place)} {look.served}</h2><span className={s.big}>{fmtCount(slide.orders)}</span><h2>{look.visit}</h2>
        {slide.perOpenDay > 1 && <p>Trung bình {fmtCount(slide.perOpenDay)} {look.guest} mỗi ngày mở cửa.</p>}</>,
      art: <Art className={s.ill} svg={illustration(look, { disc: '#ffffff8c' })} />,
    }
    case 'revenue': {
      const max = Math.max(...slide.months.map((m) => m.revenue))
      return {
        tone: 'light',
        text: <><h2>Doanh thu cả năm</h2><span className={`${s.big} ${s.money}`} style={big}>{fmtMoney(slide.total)}</span>
          <p>Tháng {slide.bestMonth} là tháng cao nhất, gấp {fmtTimes(slide.bestVsAverage)} lần mức trung bình mỗi tháng.</p></>,
        art: <div className={s.card}><div className={`${s.months} ${slide.months.length > 8 ? s.tight : ''}`}>
          {slide.months.map((m) => {
            const best = m.month === slide.bestMonth
            return <div key={m.month}><span>T{m.month}</span>
              <b style={{ width: `${Math.max(0, m.revenue / max) * 100}%`, background: best ? look.v : look.so, color: best ? '#fff' : undefined }}>{fmtMoney(m.revenue)}</b></div>
          })}
        </div></div>,
      }
    }
    case 'record_day': return {
      tone: 'vivid',
      text: <><h2>Ngày bùng nổ nhất</h2><span className={s.big}>{fmtDay(slide.day)}</span>
        <p>{fmtCount(slide.orders)} {look.visit}, {fmtMoney(slide.revenue)} đồng trong một ngày. {slide.vsAverage >= 1.2 && `Gấp ${fmtTimes(slide.vsAverage)} lần ngày thường.`}</p></>,
      art: <Art className={s.ill} svg={illustration(look, { disc: '#ffffff38', confetti: true })} />,
    }
    case 'favorites': {
      const colors = [look.v, look.v2, '#ffb020', '#ff8fa3', '#58b7ff']
      return {
        tone: 'sunny',
        text: <><h2>{look.favoriteIntro}</h2><div className={s.gap}><FitLine>{slide.items[0].name}</FitLine></div><p>{fmtCount(slide.items[0].count)} {look.favoriteUnit}.</p></>,
        art: <div className={s.card}>{slide.items.map((p, i) => (
          <div key={i} className={s.rank}>
            <Art svg={glyphSvg(look.favoriteGlyph, colors[i % colors.length], look.favoriteGlyph === 'bed' ? look.ink : '#fff3d0')} />
            <span>{p.name}</span><b>{fmtCount(p.count)}</b>
          </div>))}</div>,
      }
    }
    case 'peak_hour': {
      const byHour = new Map(slide.hours.map((h) => [h.hour, h.percent]))
      const from = Math.min(...byHour.keys())
      const to = Math.max(...byHour.keys())
      const max = Math.max(...byHour.values())
      return {
        tone: 'light',
        text: <><h2>Giờ vàng của {look.place}</h2><span className={s.big} style={big}>{slide.hour} giờ</span>
          <p>{slide.percent}% số {look.visit} cả năm rơi vào khung {slide.hour} đến {slide.hour + 1} giờ.</p></>,
        art: <div className={s.card}><div className={s.hours}>
          {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((h) => (
            <div key={h}><i style={{ height: `${((byHour.get(h) ?? 0) / max) * 88}%`, background: h === slide.hour ? look.v : look.so }} />{h}</div>))}
        </div></div>,
      }
    }
    case 'regulars': {
      const h = slide.highlight
      const fact = h && h.kind !== 'top_customers' ? {
        nights: ['đêm nghỉ ngon đã diễn ra tại đây', 'bed'], hours: ['giờ khách đã ở lại cùng bạn', 'clock'],
        late_orders: ['lần khách tìm đến bạn sau 21 giờ', 'moon'],
      }[h.kind] as [string, 'bed' | 'clock' | 'moon'] : null
      const regular = h?.kind === 'top_customers' && h.customers.length > 0 ? h.customers : null
      const glyph = look.theme === 'fnb' ? 'cup' as const : look.favoriteGlyph
      return {
        tone: 'vivid',
        text: <><h2>Có những người luôn quay lại</h2><span className={s.big}>{fmtCount(slide.returning)}</span>
          <p>{look.regulars} {regular ? 'Đây là những người ghé nhiều nhất.' : 'Cảm ơn họ đã chọn bạn thêm lần nữa.'}</p></>,
        art: regular ? <div className={s.card}>{regular.map((c, i) => (
          <div key={i} className={s.fan}><p><span>{c.name}</span><span>{fmtCount(c.visits)} lần ghé</span></p>
            <div>{Array.from({ length: 10 }, (_, k) => {
              const on = k < Math.max(1, Math.round((c.visits / regular[0].visits) * 10))
              return <Art key={k} svg={glyphSvg(glyph, on ? look.v : '#eceff2', on ? look.hi : '#fff')} />
            })}</div></div>))}</div>
          : fact && h && h.kind !== 'top_customers' ? <div className={`${s.card} ${s.fact}`}>
            <Art svg={glyphSvg(fact[1], look.v2, look.ink)} /><strong>{fmtCount(h.value)}</strong><p>{fact[0]}</p></div>
            : <Art className={s.ill} svg={illustration(look, { disc: '#ffffff38' })} />,
      }
    }
    case 'title': return {
      tone: 'sunny',
      text: <><h2>Danh hiệu năm {recap.year}</h2><div className={s.gap}><FitLine>{slide.title.label}</FitLine></div><p>{titleReason(slide.title, look)}</p></>,
      art: <Art className={s.ill} svg={illustration(look, { disc: '#ffffff8c', confetti: true })} />,
    }
    case 'share': return { tone: 'light', text: null, art: null }
  }
}

export function RecapStory({ recap, shopName, onClose }: { recap: Ready; shopName: string; onClose: () => void }) {
  const look = useMemo(() => recapLook(recap.theme), [recap.theme])
  const views = useMemo(() => recap.slides.map((x) => buildView(x, recap, look, shopName)), [recap, look, shopName])
  const deck = useRef<HTMLDivElement>(null)
  const [cur, setCur] = useState(0)
  const curRef = useRef(0)
  const last = views.length - 1

  const go = useCallback((i: number) => {
    const el = deck.current
    if (!el) return
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ left: Math.max(0, Math.min(last, i)) * el.clientWidth, behavior: calm ? 'auto' : 'smooth' })
  }, [last])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose()
      // Arrow keys move between radio buttons there
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        go(curRef.current + (e.key === 'ArrowRight' ? 1 : -1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, onClose])

  useEffect(() => {
    const el = deck.current
    if (!el) return
    void loadRecapFont()
    el.focus({ preventScroll: true })
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const ro = new ResizeObserver(() => { el.scrollLeft = curRef.current * el.clientWidth })
    ro.observe(el)
    return () => { ro.disconnect(); document.body.style.overflow = before }
  }, [])

  const onScroll = () => {
    const el = deck.current
    if (!el) return
    const i = Math.round(el.scrollLeft / el.clientWidth)
    if (i !== curRef.current) { curRef.current = i; setCur(i) }
  }

  const bg: Record<Tone, string> = {
    vivid: `linear-gradient(115deg,${look.v},${look.v2} 72%)`,
    sunny: `linear-gradient(135deg,${look.sunny[0]},${look.sunny[1]})`,
    light: `linear-gradient(135deg,${look.light[0]} 30%,${look.light[1]})`,
  }
  const vars = { '--ink': look.ink, '--v': look.v, '--fg': views[cur].tone === 'vivid' ? '#fff' : look.ink } as CSSProperties

  return createPortal(
    <div className={s.root} style={vars} role="dialog" aria-modal="true" aria-label={`Tổng kết năm ${recap.year}`}>
      <header className={s.top}>
        <div className={s.progress}>
          {views.map((_, i) => <button key={i} aria-label={`Màn ${i + 1}`} aria-current={i === cur ? 'step' : undefined} className={i <= cur ? s.on : ''} onClick={() => go(i)}><i /></button>)}
        </div>
        <button className={s.close} onClick={onClose} aria-label="Đóng tổng kết năm"><X size={22} aria-hidden="true" /></button>
      </header>
      <div ref={deck} className={s.deck} onScroll={onScroll} tabIndex={-1}>
        {views.map((v, i) => {
          const slide = recap.slides[i]
          return (
            <section key={slide.type} inert={i !== cur} className={i === cur ? s.now : ''} style={{ background: bg[v.tone], color: v.tone === 'vivid' ? '#fff' : look.ink }}>
              <Art className={s.pattern} svg={pattern(look, v.tone, i)} />
              {slide.type === 'share'
                ? <RecapShare slide={slide} look={look} year={recap.year} shopName={shopName} />
                : <><div>{v.text}</div><div>{v.art}</div></>}
            </section>
          )
        })}
      </div>
      <nav className={s.nav}>
        <button onClick={() => go(cur - 1)} disabled={cur === 0}>Trước</button>
        <button onClick={() => go(cur === last ? 0 : cur + 1)}>{cur === last ? 'Xem lại' : 'Tiếp theo'}</button>
      </nav>
    </div>,
    document.body,
  )
}
