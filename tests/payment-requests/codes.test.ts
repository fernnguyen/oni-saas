import assert from 'node:assert/strict'
import test from 'node:test'

import { extractOrderRefs, extractRequestCodes, generateRequestCode, generateShareToken, isValidShareToken, orderNoVariants, transferContentOf } from '../../apps/web/lib/server/paymentRequests/codes'

test('codes are ONI + 7 unambiguous chars and unique enough', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 2000; i++) {
    const c = generateRequestCode()
    assert.match(c, /^ONI[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{7}$/)
    seen.add(c)
  }
  assert.equal(seen.size, 2000)
})

test('extracts codes from messy bank content', () => {
  assert.deepEqual(extractRequestCodes('MBVCB.123.ONIK7Q2X9M.CT tu 0123'), ['ONIK7Q2X9M'])
  assert.deepEqual(extractRequestCodes('oni k7q2 x9m chuyen tien'), ['ONIK7Q2X9M'])
  assert.deepEqual(extractRequestCodes('ONIK7Q2X9MCHUYEN KHOAN'), ['ONIK7Q2X9M'])
  assert.deepEqual(extractRequestCodes('chuyen tien an trua'), [])
  assert.deepEqual(extractRequestCodes('ONIO0I1ABCD'), [], 'ambiguous chars are not part of the alphabet')
})

test('share tokens', () => {
  const t = generateShareToken()
  assert.equal(isValidShareToken(t), true)
  assert.equal(isValidShareToken('../etc'), false)
})

test('order numbers in transfer contents: dash dropped, case changed, words glued', () => {
  assert.deepEqual(extractOrderRefs('MBVCB.123.ORD-1780477646599.CT tu 0123'), ['ORD1780477646599'])
  assert.deepEqual(extractOrderRefs('thanh toan don ord 1780477646599'), ['ORD1780477646599'])
  assert.ok(extractOrderRefs('ORD1780477646599THANHTOAN').includes('ORD1780477646599'))
  assert.deepEqual(extractOrderRefs('VIETQR QR-707349223 chuyen'), ['QR707349223'])
  assert.deepEqual(extractOrderRefs('SEVQR chuyen tien an trua 0912345678'), [], 'SEVQR, VIETQR, phone numbers are not orders')
  assert.deepEqual(extractOrderRefs('ORDER 123456'), [])
  assert.ok(extractOrderRefs('ND: ORD-E007393D-10223 chuyen').includes('ORDE007393D10223'))
  assert.ok(extractOrderRefs('ORDE007393D10223CHUYENKHOAN').includes('ORDE007393D10223'))
  assert.deepEqual(orderNoVariants('ORD1780477646599'), ['ORD-1780477646599', 'ORD1780477646599', 'ORD_1780477646599'])
  assert.equal(transferContentOf({ kind: 'order', code: 'ONIK7Q2X9M', order_no: 'ORD-1' }), 'ORD-1')
  assert.equal(transferContentOf({ kind: 'debt', code: 'ONIK7Q2X9M', order_no: null }), 'ONIK7Q2X9M')
})
