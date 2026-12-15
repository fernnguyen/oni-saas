import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'

import {
  computeSettlement, extractOrderRef, parseSepayPayload, sepayPaymentId, verifySepayAuth,
} from '../../apps/web/lib/server/sepay/webhook'

const headers = (h: Record<string, string>) => ({
  get: (name: string) => {
    const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase())
    return k ? h[k] : null
  },
})

test('token_query passes (shop already resolved by token)', () => {
  assert.deepEqual(verifySepayAuth({ sepay_auth_method: 'token_query' }, headers({}), '{}'), { ok: true })
})

test('api_key: SePay "Apikey" and "Bearer" accepted, wrong key and EMPTY config refused', () => {
  const s = { sepay_auth_method: 'api_key', sepay_api_key: 'k-123' }
  assert.equal(verifySepayAuth(s, headers({ Authorization: 'Apikey k-123' }), '').ok, true)
  assert.equal(verifySepayAuth(s, headers({ Authorization: 'Bearer k-123' }), '').ok, true)
  assert.equal(verifySepayAuth(s, headers({ Authorization: 'Apikey nope' }), '').ok, false)
  assert.equal(verifySepayAuth(s, headers({}), '').ok, false)
  assert.equal(verifySepayAuth({ sepay_auth_method: 'api_key', sepay_api_key: '' }, headers({ Authorization: 'Apikey ' }), '').ok, false)
})

test('hmac over the exact raw body; empty key refused', () => {
  const raw = '{"id":1,"amountIn":1000}'
  const sig = createHmac('sha256', 'secret').update(raw).digest('hex')
  const s = { sepay_auth_method: 'hmac', sepay_hmac_key: 'secret' }
  assert.equal(verifySepayAuth(s, headers({ 'X-SePay-Signature': sig }), raw).ok, true)
  assert.equal(verifySepayAuth(s, headers({ 'X-SePay-Signature': sig.toUpperCase() }), raw).ok, true)
  assert.equal(verifySepayAuth(s, headers({ 'X-SePay-Signature': sig }), raw + ' ').ok, false)
  assert.equal(verifySepayAuth({ sepay_auth_method: 'hmac', sepay_hmac_key: '' }, headers({ 'X-SePay-Signature': sig }), raw).ok, false)
})

test('unknown auth method refused', () => {
  assert.equal(verifySepayAuth({ sepay_auth_method: 'weird' }, headers({}), '').ok, false)
})

test('idempotency key prefers SePay id, then bank ref, then code, then body hash', () => {
  assert.equal(parseSepayPayload({ id: 42, referenceCode: 'R', code: 'C' }, 'x').txKey, 'id:42')
  assert.equal(parseSepayPayload({ gateway: 'MB', referenceCode: 'R1' }, 'x').txKey, 'ref:MB:R1')
  assert.equal(parseSepayPayload({ gateway: 'MB', code: 'C1' }, 'x').txKey, 'code:MB:C1')
  const a = parseSepayPayload({}, '{"a":1}').txKey
  assert.equal(a, parseSepayPayload({}, '{"a":1}').txKey)
  assert.notEqual(a, parseSepayPayload({}, '{"a":2}').txKey)
  assert.equal(sepayPaymentId('id:42'), sepayPaymentId('id:42'))
  assert.match(sepayPaymentId('id:42'), /^PAY-SEPAY-[0-9A-F]{24}$/)
})

test('direction and amount parsing', () => {
  assert.deepEqual(
    (({ amount, direction }) => ({ amount, direction }))(parseSepayPayload({ amountIn: '150000', amountOut: 0 }, '')),
    { amount: 150000, direction: 'in' },
  )
  assert.equal(parseSepayPayload({ amountIn: 0, amountOut: 5000 }, '').direction, 'out')
  assert.equal(parseSepayPayload({ transferAmount: 9000, transferType: 'out' }, '').direction, 'out')
  assert.equal(parseSepayPayload({ transferAmount: 'abc' }, '').amount, 0)
})

test('order reference extraction', () => {
  assert.equal(extractOrderRef('SEVQR ord-a3f9d2 thanh toan'), 'ORD-A3F9D2')
  assert.equal(extractOrderRef('chuyen tien an trua'), '')
})

test('settlement: partial, exact, overpaid, already paid', () => {
  assert.deepEqual(computeSettlement(100, 0, 40), { newPaid: 40, newDebt: 60, fullyPaid: false, overpaid: 0 })
  assert.deepEqual(computeSettlement(100, 40, 60), { newPaid: 100, newDebt: 0, fullyPaid: true, overpaid: 0 })
  assert.deepEqual(computeSettlement(100, 40, 80), { newPaid: 100, newDebt: 0, fullyPaid: true, overpaid: 20 })
  assert.deepEqual(computeSettlement(100, 100, 50), { newPaid: 100, newDebt: 0, fullyPaid: true, overpaid: 50 })
})
