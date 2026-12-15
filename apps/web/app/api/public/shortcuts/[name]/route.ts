export const dynamic = 'force-dynamic'
import { readFile } from 'fs/promises'
import path from 'path'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Download of the signed ONI Shortcut templates (scripts/shortcuts/build_shortcuts.py → public/shortcuts).
 * iOS names an imported Shortcut after the downloaded file, so this sends the Vietnamese name in
 * Content-Disposition (the static file URL would give "oni-ket-noi-iphone").
 */
const TEMPLATES: Record<string, string> = {
  'oni-ket-noi-iphone': 'ONI – Kết nối iPhone',
  'oni-gui-thong-bao-chuyen-khoan': 'ONI – Gửi thông báo chuyển khoản',
}

// `next start` (standalone) runs in the app folder; `next dev apps/web` runs from the repo root
const CANDIDATE_DIRS = [
  path.join(process.cwd(), 'public', 'shortcuts'),
  path.join(process.cwd(), 'apps', 'web', 'public', 'shortcuts'),
]

export async function GET(_req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const key = name.replace(/\.shortcut$/, '')
  const title = TEMPLATES[key]
  if (!title) return NextResponse.json({ error: 'Không có Phím tắt này' }, { status: 404 })
  for (const dir of CANDIDATE_DIRS) {
    const bytes = await readFile(path.join(dir, `${key}.shortcut`)).catch(() => null)
    if (!bytes) continue
    const ascii = title.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]/g, '-')
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${ascii}.shortcut"; filename*=UTF-8''${encodeURIComponent(`${title}.shortcut`)}`,
        'Cache-Control': 'public, max-age=300',
      },
    })
  }
  return NextResponse.json({ error: 'Chưa có tệp Phím tắt' }, { status: 404 })
}
