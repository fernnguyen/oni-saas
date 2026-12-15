import assert from 'node:assert/strict'
import test from 'node:test'

import { accountMatches, BALANCE_MASK, parseBankNotice, parseVnd, redactBalance } from '../../apps/web/lib/server/bankNotify/parser'
import { extractRequestCodes } from '../../apps/web/lib/server/paymentRequests/codes'
import golden from './fixtures/pay-personal-golden.json'
import notices from './fixtures/pay-personal-bank-notices.json'

// The bank-specific parsing is vendored from pay-personal (MIT). Its own suite (582 tests) was run
// against the vendored code, and every parseBankNotification() call it makes was captured into
// fixtures/pay-personal-golden.json (176 distinct notices, 16 banks/wallets). These tests check that
// ONI's adapter keeps that behaviour, plus ONI-specific rules.

type Golden = { sender: string; subject: string; text: string; expected: Record<string, any> }
const cases = (golden as { cases: Golden[] }).cases

// Deliberate differences from upstream: ONI refuses anything mentioning an OTP (never stored),
// and money "pending OTP" has not arrived anyway.
const ONI_STRICTER = new Set(['Tài khoản ví của bạn có số tiền 300.000đ đang chờ xác thực OTP'])

const describe = (r: ReturnType<typeof parseBankNotice>) => (r.ok ? `${r.amount}/${r.direction}` : 'none')

test(`pay-personal golden set: amount and direction for ${cases.length} notices`, () => {
  const wrong: string[] = []
  for (const c of cases) {
    if (ONI_STRICTER.has(c.text)) continue
    const e = c.expected
    const want = e.is_transaction ? `${e.amount}/${e.transaction_type === 'debit' ? 'out' : 'in'}` : 'none'
    const got = describe(parseBankNotice(c.text, { app: c.sender, title: c.subject }))
    if (got !== want) wrong.push(`[${c.sender}] want ${want} got ${got}: ${c.text.slice(0, 100)}`)
  }
  assert.deepEqual(wrong, [])
})

test('pay-personal golden set: account tail, balance and reference survive the adapter', () => {
  const wrong: string[] = []
  for (const c of cases) {
    const e = c.expected
    if (!e.is_transaction || ONI_STRICTER.has(c.text)) continue
    const r = parseBankNotice(c.text, { app: c.sender, title: c.subject })
    if (!r.ok) continue
    const digits = /(\d{3,})$/.exec(String(e.account_number || '').replace(/\s/g, ''))
    const tail = digits ? digits[1].slice(-6) : null
    if (r.accountTail !== tail) wrong.push(`tail ${r.accountTail} != ${tail}: ${c.text.slice(0, 80)}`)
    if (r.balanceAfter !== e.balance_after) wrong.push(`balance ${r.balanceAfter} != ${e.balance_after}: ${c.text.slice(0, 80)}`)
    if (r.bankRef !== e.reference_code) wrong.push(`ref ${r.bankRef} != ${e.reference_code}: ${c.text.slice(0, 80)}`)
  }
  assert.deepEqual(wrong, [])
})

test('pay-personal bank-notices fixture (promotions, OTP, declined, card spend)', () => {
  for (const n of notices as Array<{ sender: string; subject?: string; text: string; expected: Record<string, any> }>) {
    const r = parseBankNotice(n.text, { app: n.sender, title: n.subject })
    assert.equal(r.ok, n.expected.is_transaction, n.text)
    if (r.ok && n.expected.amount !== undefined) assert.equal(r.amount, n.expected.amount, n.text)
  }
})

test('the shop\'s current Shortcut shape: title "Iphone" is not a bank hint', () => {
  const r = parseBankNotice(
    'Agribank: 20:59 26/11/2026 Tài khoản 1900123456789: +21,000VND. Nội dung giao dịch: ONIK7Q2X9M chuyển tiền. Số dư cuối: 76,056VND',
    { title: 'Iphone' },
  )
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual([r.bank, r.direction, r.amount, r.accountTail, r.balanceAfter], ['VBA', 'in', 21000, '456789', 76056])
  assert.deepEqual(extractRequestCodes(r.content), ['ONIK7Q2X9M'])
})

test('ONI code is found inside interbank wrappers', () => {
  const samples = [
    '(TPBank): 15/12/26;19:31 TK: xxxx1234 PS:+150,000VND SD: 2,350,000VND ND: ONIK7Q2X9M chuyen tien',
    'Thông báo VCB Số dư TK VCB 0011001234567 +500,000 VND lúc 15-12-2026 10:00:01. Số dư 3,000,000 VND. Ref MBVCB.12345678901.6307BFTVGLFQJZ74.ONIK7Q2X9M.CT tu 1012345678 NGUYEN VAN A toi 0011001234567',
    'MBBank: TK 0912345678|GD: +200,000VND 10/12/26 08:40|SD: 5,100,000VND|ND: FT26344123456789 ONIK7Q2X9M',
  ]
  for (const text of samples) {
    const r = parseBankNotice(text)
    assert.equal(r.ok && r.direction, 'in', text)
    assert.ok(r.ok && (extractRequestCodes(r.content).includes('ONIK7Q2X9M') || extractRequestCodes(text).includes('ONIK7Q2X9M')), text)
  }
})

test('iOS artefacts (zero-width, no-break spaces, curly quotes) do not break parsing', () => {
  const r = parseBankNotice('​TPBank: 15/12/26;19:31 TK: xxxx1234 PS:+150,000VND SD: 2,350,000VND ND: “ONIK7Q2X9M”')
  assert.equal(r.ok && r.amount, 150000)
})

test('outgoing money, OTP and promotions', () => {
  assert.equal(describe(parseBankNotice('TPBank: TK xxxx1234 PS:-200,000VND SD 1,000,000VND ND: thanh toan hoa don')), '200000/out')
  const otp = parseBankNotice('Ma OTP cua quy khach la 123456. Khong chia se ma nay')
  assert.equal(!otp.ok && otp.reason, 'otp')
  const promo = parseBankNotice('⚡ Flash sale thứ Sáu, săn vé máy bay giá mê ly Giảm đến 1.000.000 đồng/đơn', { app: 'SHB SAHA' })
  assert.equal(!promo.ok && promo.reason, 'not_transaction')
  const junk = parseBankNotice('Chuc mung sinh nhat quy khach')
  assert.equal(!junk.ok && junk.reason, 'no_amount')
})

test('parseVnd and account tail matching', () => {
  assert.equal(parseVnd('150,000'), 150000)
  assert.equal(parseVnd('150.000'), 150000)
  assert.equal(parseVnd('1,250,000.00'), 1250000)
  assert.equal(parseVnd('abc'), null)
  assert.equal(accountMatches('0123451234', '1234'), true)
  assert.equal(accountMatches('0123459999', '1234'), false)
  assert.equal(accountMatches('0123459999', null), true)
  assert.equal(accountMatches('', '1234'), false)
})

// ───────────────────────────── balance masking ─────────────────────────────

test('redactBalance: every golden notice with a balance comes out masked, and still parses the same', () => {
  const leaked: string[] = []
  const changed: string[] = []
  const key = (x: ReturnType<typeof parseBankNotice>) =>
    x.ok ? JSON.stringify([x.amount, x.direction, x.accountTail, x.bankRef]) : `fail:${x.reason}`
  let masked = 0
  for (const c of cases) {
    const p = parseBankNotice(c.text, { app: c.sender, title: c.subject })
    const r = redactBalance(c.text, p.ok ? p.balanceAfter : null, p.ok ? p.amount : null)
    if (key(parseBankNotice(r, { app: c.sender, title: c.subject })) !== key(p)) changed.push(c.text.slice(0, 100))
    if (!p.ok || !p.balanceAfter) continue
    masked++
    const stillThere = (r.match(/\d{1,3}(?:[.,\s]\d{3})+|\d{4,}/g) || [])
      .some((t) => parseVnd(t) === p.balanceAfter && parseVnd(t) !== p.amount)
    if (stillThere || !r.includes(BALANCE_MASK)) leaked.push(r.slice(0, 120))
  }
  assert.ok(masked > 50, `only ${masked} golden notices carry a balance`)
  assert.deepEqual(leaked, [])
  assert.deepEqual(changed, [])
})

test('redactBalance: keeps the transaction amount, masks balance-only labels, ignores USD', () => {
  const vcb = 'Số dư TK VCB 0491000400877 +40,000 VND lúc 15-12-2026 14:12:30. Số dư 5,240,000 VND. Ref MBVCB.1.ONIABC'
  const p = parseBankNotice(vcb)
  assert.ok(p.ok)
  const r = redactBalance(vcb, p.balanceAfter, p.amount)
  assert.match(r, /\+40,000 VND/)
  assert.doesNotMatch(r, /5,240,000/)
  assert.equal(redactBalance('TK 0123|GD: +200,000VND|SD: 9,350,000VND|ND: DH502'), 'TK 0123|GD: +200,000VND|SD: ***VND|ND: DH502')
  assert.equal(redactBalance('Số dư khả dụng: 1.234.567đ'), 'Số dư khả dụng: ***đ')
  assert.equal(redactBalance('Nhan 100 USD tu ABC'), 'Nhan 100 USD tu ABC')
  // account emptied before: balance == amount, the amount stays
  assert.equal(redactBalance('Tài khoản 1000 vừa tăng 50.000 đ. Số dư hiện tại là 50.000 đ', 50000, 50000), 'Tài khoản 1000 vừa tăng 50.000 đ. Số dư hiện tại là *** đ')
})
