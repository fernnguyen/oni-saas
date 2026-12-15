import assert from 'node:assert/strict'
import test from 'node:test'

import { accountMatches, parseBankNotice, parseVnd } from '../../apps/web/lib/server/bankNotify/parser'

// NOTE: samples below are ILLUSTRATIVE (hand-written in the usual shapes of Vietnamese bank
// notifications, fake accounts and amounts). Replace/extend with anonymised real notifications
// from shops before enabling auto-apply (P4).

test('parseVnd handles thousands and decimal marks', () => {
  assert.equal(parseVnd('150,000'), 150000)
  assert.equal(parseVnd('150.000'), 150000)
  assert.equal(parseVnd('1,250,000.00'), 1250000)
  assert.equal(parseVnd('1.250.000,50'), 1250000.5)
  assert.equal(parseVnd('150000'), 150000)
  assert.equal(parseVnd('12,34,5'), null)
})

test('TPBank-style: PS +, SD balance, ND content', () => {
  const r = parseBankNotice('(TPBank): 15/12/26;19:31 TK: xxxx1234 PS:+150,000VND SD: 2,350,000VND ND: ONIK7Q2X9M chuyen tien', { app: 'TPBank' })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(
    [r.bank, r.direction, r.amount, r.accountTail, r.balanceAfter, r.content],
    ['TPB', 'in', 150000, '1234', 2350000, 'ONIK7Q2X9M chuyen tien'],
  )
  assert.equal(r.occurredAt, '15/12/26 19:31')
})

test('ACB-style long sentence with "Ghi có +"', () => {
  const r = parseBankNotice('ACB trân trọng thông báo tài khoản 10203040 của Quý khách đã thay đổi số dư: Số dư mới là: 15,250,000.00 VND. Giao dịch mới nhất:Ghi có +250,000.00 VND. Nội dung giao dịch: ONIABCDEFG GD 6259TESTREF00001 261126-14:20:10.')
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual([r.bank, r.direction, r.amount, r.accountTail, r.balanceAfter], ['ACB', 'in', 250000, '203040', 15250000])
  assert.match(r.content, /^ONIABCDEFG/)
})

test('VCB-style with Vietnamese diacritics and dot thousands', () => {
  const r = parseBankNotice('Số dư TK VCB 0123456789 +500.000 VND lúc 15-12-2026 10:00:01. Số dư 3.000.000 VND. Ref MBVCB.123456.ONIK7Q2X9M.chuyen tien', { app: 'Vietcombank' })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual([r.bank, r.direction, r.amount, r.accountTail], ['VCB', 'in', 500000, '456789'])
})

test('debit / money out is detected as out', () => {
  const r = parseBankNotice('TK 0123456789 -200,000VND luc 15/12/26 09:00 SD 1,000,000VND ND: thanh toan hoa don')
  assert.equal(r.ok && r.direction, 'out')
})

test('balance sign is not taken as the amount', () => {
  const r = parseBankNotice('SD: +9,999,000VND; GD: +50,000VND ND: ONIK7Q2X9M')
  assert.equal(r.ok && r.amount, 50000)
})

test('OTP and unreadable texts are rejected', () => {
  assert.deepEqual(parseBankNotice('Ma OTP cua quy khach la 123456. Khong chia se ma nay').ok, false)
  const r = parseBankNotice('Chuc mung sinh nhat quy khach')
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.reason, 'no_amount')
})

test('account tail matching', () => {
  assert.equal(accountMatches('0123451234', '1234'), true)
  assert.equal(accountMatches('0123459999', '1234'), false)
  assert.equal(accountMatches('0123459999', null), true)
  assert.equal(accountMatches('', '1234'), false)
})
