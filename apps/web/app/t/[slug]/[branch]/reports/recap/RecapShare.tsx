'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { lineIcon } from '@/lib/recap/art'
import type { RecapLook } from '@/lib/recap/looks'
import { DEFAULT_ROWS, drawShareCard, saveShareCard, shareRows, type ShareRowKey, type ShareSize, type ShareSlide } from '@/lib/recap/shareCard'
import s from './recap.module.css'

const SIZES: { size: ShareSize; box: { x: number; width: number } }[] = [
  { size: '4:5', box: { x: 2.8, width: 10.4 } },
  { size: '9:16', box: { x: 4.2, width: 7.6 } },
]

export function RecapShare({ slide, look, year, shopName }: { slide: ShareSlide; look: RecapLook; year: number; shopName: string }) {
  const rows = useMemo(() => shareRows(slide, look, year), [slide, look, year])
  const [picked, setPicked] = useState<ReadonlySet<ShareRowKey>>(() => new Set(DEFAULT_ROWS))
  const [title, setTitle] = useState(slide.titles[0].label)
  const [size, setSize] = useState<ShareSize>('4:5')
  const [message, setMessage] = useState('')
  const holder = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const shown = useMemo(() => rows.filter((r) => picked.has(r.key)), [rows, picked])

  useEffect(() => {
    let stale = false
    setMessage('')
    drawShareCard({ look, year, shopName, title, rows: shown, size }).then((c) => {
      if (stale) return
      c.setAttribute('role', 'img')
      c.setAttribute('aria-label', `Ảnh tổng kết ${year} của ${shopName}: ${title}. ${shown.map((r) => `${r.label} ${r.value}`).join(', ')}`)
      canvas.current = c
      holder.current?.replaceChildren(c)
    }).catch(() => { if (!stale) setMessage('Chưa vẽ được ảnh. Bạn tải lại trang nhé.') })
    return () => { stale = true }
  }, [look, year, shopName, title, shown, size])

  const toggle = (key: ShareRowKey) => setPicked((prev) => {
    const next = new Set(prev)
    if (!next.delete(key)) next.add(key)
    return next
  })

  const save = async () => {
    if (!canvas.current) return
    try {
      await saveShareCard(canvas.current, shopName, year)
      setMessage('Đã tải ảnh')
    } catch {
      setMessage('Chưa tải được ảnh. Bạn thử lại nhé.')
    }
  }

  return (
    <>
      <div>
        <h2>Chia sẻ thành quả</h2>
        <p>Chọn danh hiệu và những dòng muốn hiện trên ảnh.</p>
        <div className={s.options}>
          <fieldset>
            <legend>Số liệu</legend>
            {rows.map((r) => {
              const on = picked.has(r.key)
              return (
                <label key={r.key}>
                  <input type="checkbox" checked={on} disabled={on && shown.length === 1} onChange={() => toggle(r.key)} />
                  <svg viewBox="0 0 48 48" aria-hidden="true" dangerouslySetInnerHTML={{ __html: lineIcon(r.icon) }} />
                  <span>{r.label}</span>
                </label>
              )
            })}
          </fieldset>
          <fieldset className={s.titles}>
            <legend>Danh hiệu</legend>
            {slide.titles.map((t) => (
              <label key={t.label}>
                <input type="radio" name="recap-title" checked={title === t.label} onChange={() => setTitle(t.label)} />
                <span>{t.label}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </div>
      <div>
        <div className={s.out} data-size={size}>
          <div ref={holder} />
          <div className={s.bar}>
            <div role="group" aria-label="Kích thước ảnh">
              {SIZES.map(({ size: v, box }) => (
                <button key={v} aria-pressed={size === v} onClick={() => setSize(v)}>
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect {...box} y="1.5" height="13" rx="2" /></svg>
                  {v}
                </button>
              ))}
            </div>
            <button className={s.save} onClick={save}><Download size={16} aria-hidden="true" />Tải ảnh</button>
          </div>
          <p className={s.say} role="status">{message}</p>
        </div>
      </div>
    </>
  )
}
