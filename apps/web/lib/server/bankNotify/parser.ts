/**
 * Parse a Vietnamese bank balance-change notification ("biến động số dư") forwarded by an
 * iPhone Shortcut.
 *
 * The bank-specific work is done by the parser vendored from pay-personal (MIT,
 * ./vendor/payPersonal): ACB/Agribank/HSBC direction rules, Napas/MBVCB/FT wrapper
 * stripping, promotion / bill-reminder / failed-transaction filtering, glued iOS push text.
 * It is exercised by its own fixture set (tests/bank-notify/fixtures/bank-notices.json).
 * This file only adapts it to ONI: OTP texts are refused up front (never stored), iOS
 * artefacts are removed, and the result is mapped to the shape the inbox stores.
 */
import {
  isExplicitNonTransactionNotice,
  parseBankNotification,
  parseNumericVnd,
  splitNotificationBatch,
} from './vendor/payPersonal/parser'

export interface ParsedNotice {
  ok: true
  bank: string | null
  direction: 'in' | 'out'
  amount: number
  /** Last 3–6 digits of the receiving account, or null when the notice has none (or an alias) */
  accountTail: string | null
  balanceAfter: number | null
  content: string
  bankRef: string | null
  occurredAt: string | null
  /** The text held several transaction notices glued together; only the first was used */
  batched: boolean
}

export type ParseResult =
  | ParsedNotice
  | { ok: false; reason: 'otp' | 'not_transaction' | 'no_amount' | 'empty'; bank: string | null }

/** Lowercase, no Vietnamese diacritics, đ → d: used for keyword checks only */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
}

/** Same clean-up pay-personal applies to Shortcut input (universal-parser.ts) */
export function stripIosNotificationArtifacts(raw: string): string {
  return String(raw || '')
    .replace(/[​-‏‪-‮⁠-⁩﻿]/g, '')
    .replace(/[  ]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/(?<=\d|\s)[–—](?=\s*\d)/g, '-')
}

// Shortcut titles that name the phone, not the bank ("Iphone", "Phím tắt"…): not a sender hint
const GENERIC_IOS_TITLE_RE = /^(?:i\s*phone|ios(?:\s+shortcut)?|ph[ií]m\s+t[aắ]t|shortcuts?)$/i

// OTPs must never reach storage, even when they mention an amount.
const OTP_RE = /\botp\b|ma xac (thuc|nhan)|khong (chia se|cung cap) (ma|cho)|mat khau|password/

/** "150,000" / "150.000" / "1,250,000.00" → whole VND (bank amounts carry no đồng fractions) */
export function parseVnd(raw: string): number | null {
  const { amount } = parseNumericVnd(raw)
  return amount > 0 ? amount : null
}

function accountTailOf(account: string | null): string | null {
  if (!account) return null
  // "xxxx1234", "0123456789", "1900***789": keep trailing digits; an alias ("TK chính") has none
  const m = /(\d{3,})$/.exec(account.replace(/\s/g, ''))
  return m ? m[1].slice(-6) : null
}

export function parseBankNotice(message: string, hints: { app?: string | null; title?: string | null } = {}): ParseResult {
  const text = stripIosNotificationArtifacts(message).normalize('NFC').trim()
  const app = (hints.app || '').trim()
  const title = (hints.title || '').trim()
  const subject = GENERIC_IOS_TITLE_RE.test(title) ? '' : title

  if (!text) return { ok: false, reason: 'empty', bank: null }
  if (OTP_RE.test(fold(text))) return { ok: false, reason: 'otp', bank: null }

  // One Shortcut run normally carries one notice, but texts can arrive glued together, and the
  // splitter may also cut a heading ("Thông báo biến động số dư ACB: TK …") into its own piece.
  // Use the first piece that is a transaction; fall back to the whole text.
  const segments = splitNotificationBatch(text)
  const isTx = (p: ReturnType<typeof parseBankNotification>) => p.is_transaction && p.amount > 0
  let r: ReturnType<typeof parseBankNotification> | null = null
  let used = text
  let txPieces = 0
  if (segments.length > 1) {
    for (const piece of segments) {
      if (isExplicitNonTransactionNotice(subject, piece)) continue
      const p = parseBankNotification({ sender: app, subject, text: piece })
      if (!isTx(p)) continue
      txPieces++
      if (!r) { r = p; used = piece }
    }
  }
  if (!r) {
    if (isExplicitNonTransactionNotice(subject, text)) return { ok: false, reason: 'not_transaction', bank: null }
    const p = parseBankNotification({ sender: app, subject, text })
    if (!isTx(p)) return { ok: false, reason: 'no_amount', bank: p.bank_code && p.bank_code !== 'OTHER' ? p.bank_code : null }
    r = p
  }
  const bank = r.bank_code && r.bank_code !== 'OTHER' ? r.bank_code : null

  return {
    ok: true,
    bank,
    direction: r.transaction_type === 'debit' ? 'out' : 'in',
    amount: r.amount,
    accountTail: accountTailOf(r.account_number),
    balanceAfter: r.balance_after,
    content: (r.description || used).slice(0, 500),
    bankRef: r.reference_code,
    occurredAt: r.transaction_date,
    batched: txPieces > 1,
  }
}

/** Does a 3–6 digit tail reported by the bank belong to this full account number? */
export function accountMatches(accountNumber: string | null | undefined, tail: string | null): boolean {
  if (!tail) return true // banks that omit the account: nothing to contradict
  const full = String(accountNumber || '').replace(/\D/g, '')
  if (!full) return false
  return full.endsWith(tail) || (tail.length > full.length && tail.endsWith(full))
}

// ───────────────────────────── Balance redaction ─────────────────────────────
// Bank notices carry the account balance ("SD: 9,350,000VND", "Số dư cuối: …"). Shop owners treat it
// as private, and ONI never needs it: it is masked before a notice is stored or shown.

const MONEY_TOKEN = /[+-]?\d{1,3}(?:[.,\s]\d{3})+(?:[.,]\d{1,2})?(?!\d)|[+-]?\d{4,}(?:[.,]\d{1,2})?(?!\d)/g
// \"SD\" may be glued to the previous currency (TPBank: \"+20.000VNDSD: 83.049VND\"), but is not \"USD\"
const BALANCE_WORD = /(so\s*du|(?:^|[^a-z]|vnd)sdc?(?![a-z])|\bbal(ance)?\b)/i
// Keyword, optional qualifiers, optional ":" then a number. "Số dư TK …" / "Số dư tài khoản …" do not
// match: there the next number is the account or the transaction amount.
const BALANCE_LABEL =
  /((?:s[ốo]\s*d[ưu]|(?:(?<![A-Za-z])|(?<=VND|vnd))SDC?(?![A-Za-z])|\bbalance\b)(?:\s*(?:cu[ốo]i|m[ớo]i|hi[ệe]n\s*t[ạa]i|kh[ảa]\s*d[ụu]ng|l[àa]))*\s*[:=]?\s*)(\d[\d.,]*\d|\d)/gi

export const BALANCE_MASK = '***'

/** Mask the balance in a bank notice. `balance` is what parseBankNotice read, when it read one. */
export function redactBalance(text: string, balance?: number | null, amount?: number | null): string {
  let out = text
  if (balance != null && balance > 0) {
    // When balance == amount (account was empty) the first such number is the amount: keep it.
    let keepFirst = amount === balance
    out = out.replace(MONEY_TOKEN, (tok, offset: number) => {
      if (/^[+-]/.test(tok)) return tok // signed numbers are the transaction amount
      if (parseVnd(tok) !== balance) return tok
      if (keepFirst) { keepFirst = false; return tok }
      // "Số dư hiện tại của tài khoản Quỹ vận hành là 2.000.000 đ": the label can sit ~50 chars back
      const before = fold(out.slice(Math.max(0, offset - 80), offset))
      return BALANCE_WORD.test(before) ? BALANCE_MASK : tok
    })
  }
  return out.replace(BALANCE_LABEL, (_m, label: string) => `${label}${BALANCE_MASK}`)
}
