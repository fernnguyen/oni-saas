import { randomBytes, randomInt } from 'crypto'

/** No O/0/I/1 so a code read aloud or retyped by a customer stays unambiguous (32 symbols). */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const CODE_PREFIX = 'ONI'
export const CODE_BODY_LENGTH = 7

export function generateRequestCode(): string {
  let body = ''
  for (let i = 0; i < CODE_BODY_LENGTH; i++) body += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return CODE_PREFIX + body
}

export function generateShareToken(): string {
  return randomBytes(24).toString('base64url')
}

const CODE_RE = new RegExp(`${CODE_PREFIX}[${CODE_ALPHABET}]{${CODE_BODY_LENGTH}}`, 'g')

/**
 * Every candidate request code in a bank transfer content. Banks upper-case, strip spaces or
 * glue words together, so the match is positional (exact length) rather than word-bounded.
 */
export function extractRequestCodes(content: string): string[] {
  const text = String(content || '').toUpperCase().replace(/\s+/g, ' ')
  const found = new Set<string>()
  for (const m of text.matchAll(CODE_RE)) found.add(m[0])
  // Also try with spaces removed: "ONI K7Q2 X9M"
  for (const m of text.replace(/[\s.\-_]/g, '').matchAll(CODE_RE)) found.add(m[0])
  return [...found]
}

export function isValidShareToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(token)
}

// ───────────────────────────── Order numbers in transfer contents ─────────────────────────────
// An order QR carries the order number itself (ORD-1780477646599, QR-707349223) so the shop can read
// it on the invoice, the bank statement and the cash book alike. Banks drop the dash or change case,
// so refs are compared in a normalised form: upper case, letters and digits only.

/**
 * ORD-…: letter/digit groups joined by - or _ (ORD-E007393D-10223, ORD-1780477646599).
 * QR-…: digits only, so "SEVQR" or "VIETQR" never match.
 */
const ORDER_REF_RE = /(ORD)[-_ ]?([A-Z0-9]+(?:[-_][A-Z0-9]+)*)|(?<![A-Z0-9])(QR)[-_ ]?([0-9]{6,20})(?![0-9])/g

export function normalizeOrderRef(orderNo: string): string {
  return String(orderNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * Candidate order numbers in a transfer content, normalised (letters and digits only): the bank may
 * keep, drop or move the dashes and glue the next word on, so every growing prefix of the dash-separated
 * groups is a candidate ("ORD-E007393D-10223-CHUYEN" → ORDE007393D, ORDE007393D10223, …). The database
 * decides which one is a real order.
 */
// Bill printed before the order reached the server: LORD-<last 8 hex of the POS id>, kept on the
// server order as reference_no
const LOCAL_REF_RE = /(?<![A-Z0-9])LORD[-_ ]?([0-9A-F]{8})(?![0-9A-F])/g

export function extractOrderRefs(content: string): string[] {
  const found = new Set<string>()
  let text = String(content || '').toUpperCase()
  for (const m of text.matchAll(LOCAL_REF_RE)) found.add('LORD' + m[1])
  text = text.replace(LOCAL_REF_RE, ' ') // so "ORD-…" is not read inside "LORD-…"
  for (const m of text.matchAll(ORDER_REF_RE)) {
    if (m[3]) { found.add(m[3] + m[4]); continue }
    let body = ''
    for (const group of m[2].split(/[-_]/)) {
      body += group
      if (body.length >= 4 && body.length <= 32) found.add(m[1] + body)
      // Glued words: "ORD1780477646599THANHTOAN" → also without the trailing word
      const unglued = body.replace(/(\d)[A-Z]{3,}$/, '$1')
      if (unglued !== body && unglued.length >= 4) found.add(m[1] + unglued)
    }
  }
  return [...found]
}

/** Stored spellings a normalised ref can come from, for an index lookup: ORD1780… ← ORD-1780…, ORD_1780… */
export function orderNoVariants(ref: string): string[] {
  const m = normalizeOrderRef(ref).match(/^(ORD|QR)(.+)$/)
  if (!m) return [ref]
  return [`${m[1]}-${m[2]}`, `${m[1]}${m[2]}`, `${m[1]}_${m[2]}`]
}

/** What the customer types / the QR carries: the order number for an order QR, the ONI code otherwise. */
export function transferContentOf(r: { kind: string; code: string; order_no?: string | null }): string {
  return r.kind === 'order' && r.order_no ? r.order_no : r.code
}
