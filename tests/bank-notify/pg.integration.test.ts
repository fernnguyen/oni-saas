import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import { createPaymentRequest } from '../../apps/web/lib/server/paymentRequests/service'
import {
  completePairing, createPairing, ingestNotification, listDevices, listSignals, MAX_DEVICES_PER_BRANCH, revokeDevice,
  sha256, shopIdFromDeviceKey, validateIngestBody,
} from '../../apps/web/lib/server/bankNotify/service'

// iPhone bank notifications against a DISPOSABLE Postgres with the current schema (drizzle push):
//   PAYMENT_TEST_PG_URI=<uri of a db whose name contains "test"> pnpm test:bank-notify
const uri = process.env.PAYMENT_TEST_PG_URI || process.env.SEPAY_TEST_PG_URI || process.env.TABLE_SYNC_TEST_PG_URI || ''
const skip = !uri ? 'PAYMENT_TEST_PG_URI not set' : false

const TENANT = 'tenant-bnd-test'
const BRANCH = 'branch-bnd-test'
const requireFromAdapters = createRequire(path.resolve(process.cwd(), 'packages/adapters/package.json'))
let pool: PgPool
let connector: PostgresConnector
let seq = 0

const q = (text: string, params: unknown[] = []) => pool.query(text, params).then((r) => r.rows)
const codeFrom = (url: string) => new URL(url, 'http://x').searchParams.get('c') || ''

/** Each test starts with no active device so the 5-per-branch limit does not leak between tests */
const freshSlate = () => q(`UPDATE bank_notify_devices SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL`, [TENANT])

async function pairDevice(name = `iPhone ${++seq}`) {
  const p = await createPairing(connector, { shopId: BRANCH, fundId: 'PF-BND-BANK', name, createdBy: 'owner-1' })
  const done = await completePairing(connector, { shopId: BRANCH, code: p.code })
  assert.ok(done, 'pairing completes')
  return done!
}
const send = (deviceKey: string, message: string, eventId = `evt-${++seq}-xxxxxxxx`) =>
  ingestNotification(connector, { shopId: BRANCH, deviceKey, body: { event_id: eventId, app: 'TPBank', message } })

before(async () => {
  if (skip) return
  const { Pool } = requireFromAdapters('pg') as typeof import('pg')
  pool = new Pool({ connectionString: uri, max: 5 })
  const { rows } = await pool.query('SELECT current_database() AS db')
  if (!String(rows[0].db).includes('test')) throw new Error(`Refusing to run on non-test database ${rows[0].db}`)
  for (const t of ['bank_signals', 'bank_notify_devices', 'bank_notify_pairings', 'payment_request_receipts', 'payment_requests', 'payment_funds', 'orders']) {
    await q(`DELETE FROM ${t} WHERE tenant_id = $1`, [TENANT])
  }
  await q(`INSERT INTO payment_funds (id, tenant_id, branch_id, name, type, current_balance, is_default, bank_name, account_number, account_name)
           VALUES ('PF-BND-CASH', $1, $2, 'Tiền mặt', 'cash', '0', 'TRUE', '', '', ''),
                  ('PF-BND-BANK', $1, $2, 'TPB', 'bank', '0', 'FALSE', 'TPB', '0000111234', 'SHOP A')`, [TENANT, BRANCH])
  await q(`INSERT INTO orders (id, order_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, payment_method, created_at)
           VALUES ('ORD-BND-1', 'ORD-BND-1', $1, $2, 'pending', '150000', '0', '0', 'C-DEFAULT-RETAIL', 'Khách lẻ', 'bank_transfer', '2026-12-15 10:00:00')`, [TENANT, BRANCH])
  connector = new PostgresConnector(uri, TENANT, BRANCH)
})

after(async () => {
  if (skip) return
  await pool.end()
  await (connector as any)?.pool?.end?.().catch?.(() => {})
})

test('device key embeds the shop id; malformed keys are rejected', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  assert.equal(shopIdFromDeviceKey(d.deviceKey), BRANCH)
  assert.equal(shopIdFromDeviceKey('pp_live_123'), null)
  assert.equal(shopIdFromDeviceKey(`oni_dev.${BRANCH}.short`), null)
  // only the hash is stored
  const [row] = await q(`SELECT key_hash FROM bank_notify_devices WHERE id = $1`, [d.deviceId])
  assert.equal(row.key_hash, sha256(d.deviceKey))
  assert.equal(d.accountTail, '1234')
})

test('pairing code works once and expires', { skip }, async () => {
  await freshSlate()
  const p = await createPairing(connector, { shopId: BRANCH, fundId: 'PF-BND-BANK', name: 'Once', createdBy: 'owner-1' })
  assert.ok(await completePairing(connector, { shopId: BRANCH, code: p.code }))
  assert.equal(await completePairing(connector, { shopId: BRANCH, code: p.code }), null, 'second use refused')

  const p2 = await createPairing(connector, { shopId: BRANCH, fundId: 'PF-BND-BANK', name: 'Late', createdBy: 'owner-1' })
  await q(`UPDATE bank_notify_pairings SET expires_at = expires_at - interval '1 hour' WHERE code_hash = $1`, [sha256(p2.code)])
  assert.equal(await completePairing(connector, { shopId: BRANCH, code: p2.code }), null, 'expired refused')
  assert.equal(await completePairing(connector, { shopId: 'other-branch', code: 'x'.repeat(32) }), null)
  await assert.rejects(createPairing(connector, { shopId: BRANCH, fundId: 'PF-BND-CASH', name: 'Cash', createdBy: 'o' }), /quỹ ngân hàng/)
  void codeFrom
})

test('a notification with a live ONI code is suggested, never posted', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const req = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-BND-1', fundId: 'PF-BND-BANK', createdBy: 'u1' })
  const out = await send(d.deviceKey, `(TPBank): 15/12/26;19:31 TK: xxxx1234 PS:+150,000VND SD: 2,350,000VND ND: ${req.request.code} chuyen tien`)
  assert.equal(out.status, 'received')
  assert.equal(out.status === 'received' && out.match_status, 'suggested')

  const [sig] = await listSignals(connector, BRANCH, { status: 'suggested' })
  assert.equal(sig.payment_request_id, req.request.id)
  assert.equal(Number(sig.amount), 150000)
  // nothing posted: request unpaid, order unpaid, no receipt
  const [r] = await q(`SELECT paid_amount, status FROM payment_requests WHERE id = $1 AND tenant_id = $2`, [req.request.id, TENANT])
  assert.deepEqual([Number(r.paid_amount), r.status], [0, 'pending'])
  assert.equal((await q(`SELECT 1 FROM payment_request_receipts WHERE tenant_id = $1`, [TENANT])).length, 0)
  const [o] = await q(`SELECT paid_amount FROM orders WHERE id = 'ORD-BND-1' AND tenant_id = $1`, [TENANT])
  assert.equal(Number(o.paid_amount), 0)
})

test('replays are idempotent; a reused event_id with other text is a conflict', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const msg = 'TK: xxxx1234 PS:+20,000VND SD: 1,000,000VND ND: tra tien'
  assert.equal((await send(d.deviceKey, msg, 'evt-replay-0001')).status, 'received')
  assert.equal((await send(d.deviceKey, msg, 'evt-replay-0001')).status, 'duplicate')
  const conflict = await send(d.deviceKey, msg.replace('20,000', '90,000'), 'evt-replay-0001')
  assert.equal(conflict.http, 409)
})

test('the same transfer from a second phone is flagged as a possible duplicate', { skip }, async () => {
  await freshSlate()
  const a = await pairDevice('A')
  const b = await pairDevice('B')
  const msg = 'TK: xxxx1234 PS:+33,000VND SD: 5,000,000VND ND: ca phe'
  await send(a.deviceKey, msg)
  const out = await send(b.deviceKey, msg)
  assert.equal(out.status === 'received' && out.match_status, 'possible_duplicate')
})

test('wrong account, outgoing money and OTPs are not stored', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const before = (await q(`SELECT count(*)::int AS n FROM bank_signals WHERE device_id = $1`, [d.deviceId]))[0].n
  assert.equal((await send(d.deviceKey, 'TK: xxxx9999 PS:+10,000VND ND: abc')).http, 422)
  assert.equal((await send(d.deviceKey, 'TK: xxxx1234 PS:-10,000VND ND: rut tien')).status, 'ignored')
  assert.equal((await send(d.deviceKey, 'Ma OTP cua quy khach la 123456, khong chia se')).status, 'ignored')
  const afterN = (await q(`SELECT count(*)::int AS n FROM bank_signals WHERE device_id = $1`, [d.deviceId]))[0].n
  assert.equal(afterN, before)
  // unreadable text is kept for review
  const out = await send(d.deviceKey, 'Chuc mung sinh nhat')
  assert.equal(out.status === 'received' && out.match_status, 'unmatched')
})

test('unknown, revoked and suspended keys get the same 401', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  assert.equal((await send(`oni_dev.${BRANCH}.${'A'.repeat(43)}`, 'PS:+1,000VND')).http, 401)
  await revokeDevice(connector, BRANCH, d.deviceId, 'owner-1')
  assert.equal((await send(d.deviceKey, 'TK: xxxx1234 PS:+1,000VND')).http, 401)
  await assert.rejects(revokeDevice(connector, BRANCH, d.deviceId, 'owner-1'), /đã thu hồi/)
  const d2 = await pairDevice()
  await q(`UPDATE bank_notify_devices SET suspended_at = now() WHERE id = $1`, [d2.deviceId])
  assert.equal((await send(d2.deviceKey, 'TK: xxxx1234 PS:+1,000VND')).http, 401)
})

test('device limit per branch counts only active devices', { skip }, async () => {
  await freshSlate()
  for (let i = 0; i < MAX_DEVICES_PER_BRANCH; i++) await pairDevice(`Max ${i}`)
  await assert.rejects(createPairing(connector, { shopId: BRANCH, fundId: 'PF-BND-BANK', name: 'One too many', createdBy: 'o' }), /tối đa/)
  const list = await listDevices(connector, BRANCH)
  assert.equal(list.filter((x: any) => !x.revoked_at).length, MAX_DEVICES_PER_BRANCH)
})

test('ingest body validation', () => {
  assert.equal(validateIngestBody({ event_id: 'short', message: 'x' }).ok, false)
  assert.equal(validateIngestBody({ event_id: 'abcdefgh-1', message: '' }).ok, false)
  assert.equal(validateIngestBody({ event_id: 'abcdefgh-1', message: 'x'.repeat(2001) }).ok, false)
  assert.equal(validateIngestBody({ event_id: 'abcdefgh-1', message: 'ok' }).ok, true)
})
