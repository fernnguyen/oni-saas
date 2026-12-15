/**
 * Parse a Vietnamese bank balance-change notification ("biến động số dư") as delivered to an
 * iPhone by the bank's app. Formats differ per bank and change over time, so this is a
 * tolerant, keyword-based parser rather than one regex per bank. Anything it cannot read with
 * confidence is returned as `ok: false` and kept in the inbox so real samples can be added to
 * the tests (tests/bank-notify/parser.test.ts).
 */

export interface ParsedNotice {
  ok: true
  bank: string | null
  direction: 'in' | 'out'
  amount: number
  accountTail: string | null
  balanceAfter: number | null
  content: string
  bankRef: string | null
  occurredAt: string | null
}

export type ParseResult =
  | ParsedNotice
  | { ok: false; reason: 'otp' | 'no_amount' | 'empty'; bank: string | null }

const BANKS: Array<[RegExp, string]> = [
  [/\btp\s?bank\b/i, 'TPB'],
  [/\bvietcombank\b|\bvcb\b/i, 'VCB'],
  [/\bmb\s?bank\b|\bmbbank\b|^mb\b|\(mb\)/i, 'MB'],
  [/\bacb\b/i, 'ACB'],
  [/\btechcombank\b|\btcb\b/i, 'TCB'],
  [/\bbidv\b/i, 'BIDV'],
  [/\bvietinbank\b|\bctg\b/i, 'CTG'],
  [/\bvp\s?bank\b/i, 'VPB'],
  [/\bagribank\b/i, 'AGR'],
  [/\bsacombank\b|\bstb\b/i, 'STB'],
  [/\bvib\b/i, 'VIB'],
  [/\bocb\b/i, 'OCB'],
  [/\bshb\b/i, 'SHB'],
  [/\bhd\s?bank\b/i, 'HDB'],
  [/\bcake\b/i, 'CAKE'],
  [/\btimo\b/i, 'TIMO'],
]

/** Lowercase, no Vietnamese diacritics, đ → d: used for keyword checks only */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
}

/** Same-length fold: index i in the result is character i of `text` (text must be NFC). */
function foldAligned(text: string): string {
  return text.split('').map((c) => fold(c) || ' ').join('')
}

export function detectBank(...texts: Array<string | null | undefined>): string | null {
  for (const t of texts) {
    if (!t) continue
    for (const [re, code] of BANKS) if (re.test(t)) return code
  }
  return null
}

/**
 * "150,000" / "150.000" / "1,250,000.00" / "1.250.000,50" / "150000" → number.
 * A separator followed by exactly 3 digits is a thousands separator; a final separator
 * followed by 1–2 digits is the decimal mark.
 */
export function parseVnd(raw: string): number | null {
  const s = raw.replace(/\s/g, '')
  if (!/^\d[\d.,]*$/.test(s)) return null
  const m = /^(.*?)([.,])(\d{1,2})$/.exec(s)
  let intPart = s
  let dec = ''
  if (m && !/[.,]\d{3}$/.test(s)) {
    intPart = m[1]
    dec = m[3]
  }
  if (intPart.includes('.') || intPart.includes(',')) {
    if (!/^\d{1,3}([.,]\d{3})+$/.test(intPart)) return null
  }
  const n = Number(intPart.replace(/[.,]/g, '') + (dec ? `.${dec}` : ''))
  return Number.isFinite(n) ? n : null
}

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`
const CURRENCY = String.raw`(?:\s?(?:vnd|vnđ|đ|d)\b)`
const SIGNED_AMOUNT = new RegExp(String.raw`([+-])\s?(${NUM})${CURRENCY}?`, 'gi')
const OTP_RE = /\botp\b|ma xac (thuc|nhan)|khong (chia se|cung cap)|mat khau|password/

/** First number right after any occurrence of `keyword` (e.g. "So du ... So du moi la: 15,250,000") */
function amountAfter(folded: string, original: string, keyword: RegExp): number | null {
  const re = new RegExp(keyword.source, keyword.flags.includes('g') ? keyword.flags : keyword.flags + 'g')
  for (const m of folded.matchAll(re)) {
    const start = (m.index ?? 0) + m[0].length
    const n = new RegExp(String.raw`^[\s:=]*[+]?\s?(${NUM})`, 'i').exec(original.slice(start, start + 40))
    const v = n ? parseVnd(n[1]) : null
    if (v !== null) return v
  }
  return null
}

export function parseBankNotice(message: string, hints: { app?: string | null; title?: string | null } = {}): ParseResult {
  const text = String(message || '').normalize('NFC').replace(/\s+/g, ' ').trim()
  const bank = detectBank(hints.app, hints.title, text)
  if (!text) return { ok: false, reason: 'empty', bank }
  const folded = foldAligned(text)
  if (OTP_RE.test(folded)) return { ok: false, reason: 'otp', bank }

  // 1. Amount + direction. Prefer an explicit sign that is NOT the balance ("SD: 2,350,000").
  let amount: number | null = null
  let direction: 'in' | 'out' | null = null
  for (const m of text.matchAll(SIGNED_AMOUNT)) {
    const before = fold(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0))
    if (/(so du|sd)\W*$/.test(before)) continue
    const v = parseVnd(m[2])
    if (v && v > 0) {
      amount = v
      direction = m[1] === '-' ? 'out' : 'in'
      break
    }
  }
  if (amount === null) {
    const inKw = /(ghi co|nhan duoc|nhan tien|tien vao|bien dong tang|\btang\b)/
    const outKw = /(ghi no|tien ra|bien dong giam|\bgiam\b|\btru\b)/
    const amtKw = /(so tien|so tien gd|gia tri|ps|\bgd)\s*[:=]?/
    const v = amountAfter(folded, text, amtKw)
    if (v) {
      amount = v
      direction = outKw.test(folded) && !inKw.test(folded) ? 'out' : inKw.test(folded) ? 'in' : null
    }
  }
  if (amount === null || direction === null) return { ok: false, reason: 'no_amount', bank }

  // 2. Balance after the transaction
  const balanceAfter = amountAfter(folded, text, /(so du( moi| cuoi| kha dung)?( la)?|\bsd)\s*[:=]?/)

  // 3. Account: "TK 0123456789", "TK: xxxx1234", "tai khoan ...1234", "STK *****6789"
  let accountTail: string | null = null
  const acc = /(?:\bs?tk\b|tai khoan)\s*(?:so\s*)?(?:[a-z]{2,12}\s+)?[:.]?\s*([x*.\d]{3,25})/i.exec(folded)
  if (acc) {
    const digits = acc[1].replace(/[^\d]/g, '')
    if (digits.length >= 3) accountTail = digits.slice(-6)
  }

  // 4. Content: after ND / Noi dung (giao dich)
  let content = ''
  const nd = /(?:\bnd\b|noi dung( giao dich| gd| ck)?)\s*[:.]?\s*/.exec(folded)
  if (nd) content = text.slice(nd.index + nd[0].length).trim()
  if (!content) content = text

  // 5. Bank reference and time (best effort)
  const ref = /(?:ma gd|ma giao dich|\bref\b|\bgd)\s*[:#]?\s*([a-z0-9]{8,})/i.exec(folded)
  const bankRef = ref ? text.slice(ref.index, ref.index + ref[0].length).replace(/^.*[\s:#]/, '').toUpperCase() : null
  const time = /(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})[ ;,T-]*(\d{1,2}:\d{2}(?::\d{2})?)?/.exec(text)
  const occurredAt = time ? `${time[1]}${time[2] ? ` ${time[2]}` : ''}` : null

  return { ok: true, bank, direction, amount, accountTail, balanceAfter, content: content.slice(0, 500), bankRef, occurredAt }
}

/** Does a 3–6 digit tail reported by the bank belong to this full account number? */
export function accountMatches(accountNumber: string | null | undefined, tail: string | null): boolean {
  if (!tail) return true // banks that omit the account: nothing to contradict
  const full = String(accountNumber || '').replace(/\D/g, '')
  if (!full) return false
  return full.endsWith(tail) || (tail.length > full.length && tail.endsWith(full))
}
