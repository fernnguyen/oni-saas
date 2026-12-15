import assert from 'node:assert/strict'
import test from 'node:test'

import { extractRequestCodes, generateRequestCode, generateShareToken, isValidShareToken } from '../../apps/web/lib/server/paymentRequests/codes'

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
