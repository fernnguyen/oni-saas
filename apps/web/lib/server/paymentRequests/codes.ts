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
