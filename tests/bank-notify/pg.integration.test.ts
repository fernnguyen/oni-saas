import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { Pool as PgPool } from 'pg'

import { PostgresConnector } from '../../packages/adapters/src/postgresAdapter'
import { createPaymentRequest, settlePaymentRequestTx } from '../../apps/web/lib/server/paymentRequests/service'
import {
  completePairing, confirmSignal, createPairing, getReconciliation, ingestNotification, rejectSignal, resumeDevice, reverseSignal,
  suspendDevice, RATE_LIMIT_PER_MINUTE, SUSPEND_AFTER_UNREADABLE, listDevices, listSignals, MAX_DEVICES_PER_BRANCH, revokeDevice,
  sha256, shopIdFromDeviceKey, validateIngestBody, relinkLocalOrderSignals,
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
  for (const t of ['bank_signals', 'bank_notify_devices', 'bank_notify_pairings', 'payment_request_receipts', 'payment_requests', 'payments', 'cashbook', 'payment_funds', 'orders', 'customer_branch_stats', 'customers']) {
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
  const msg = 'TK: xxxx1234 PS:+20,000VND SD: 1,000,000VND ND: ORD-SAI-0013 tra tien'
  assert.equal((await send(d.deviceKey, msg, 'evt-replay-0001')).status, 'received')
  assert.equal((await send(d.deviceKey, msg, 'evt-replay-0001')).status, 'duplicate')
  const conflict = await send(d.deviceKey, msg.replace('20,000', '90,000'), 'evt-replay-0001')
  assert.equal(conflict.http, 409)
})

test('the same transfer from a second phone is flagged as a possible duplicate', { skip }, async () => {
  await freshSlate()
  const a = await pairDevice('A')
  const b = await pairDevice('B')
  const msg = 'TK: xxxx1234 PS:+33,000VND SD: 5,000,000VND ND: ORD-SAI-0014 ca phe'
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
  // No amount at all (greetings, reminders) and money unrelated to any QR are noise: dropped, not stored
  assert.equal((await send(d.deviceKey, 'Chuc mung sinh nhat')).status, 'ignored')
  assert.equal((await send(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+77,000VND SD: 1,000VND ND: tien nha')).status, 'ignored')
  assert.equal((await q(`SELECT count(*)::int AS n FROM bank_signals WHERE device_id = $1`, [d.deviceId]))[0].n, before)
  // Money-like text the parser cannot read is kept for review
  const out = await send(d.deviceKey, 'TPBank: TK xxxx1234 PS: +?? VND, phi 1,100 ND: rac')
  assert.equal(out.status === 'received' && out.match_status, 'unmatched')
})

test('no code: kept only when the amount is what exactly one open QR waits for, and never auto-posted', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-AM-1', 64000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-AM-1', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const one = await sendAuto(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+64,000VND SD: 1,000VND ND: chuyen tien')
  assert.equal((one as any).match_status, 'suggested', 'auto mode does not post an amount-only match')
  assert.match((one as any).match_reason, /Không có mã.*ORD-AM-1.*cần xác nhận/)
  assert.equal(await orderPaid('ORD-AM-1'), 0)
  const [sig] = await q(`SELECT payment_request_id FROM bank_signals WHERE id = $1`, [(one as any).signal_id])
  assert.equal(sig.payment_request_id, request.id)

  // Two open QRs waiting for the same amount: no guess, nothing stored
  await seedOrder('ORD-AM-2', 52000)
  await seedOrder('ORD-AM-3', 52000)
  await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-AM-2', fundId: 'PF-BND-BANK', createdBy: 'u' })
  await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-AM-3', fundId: 'PF-BND-BANK', createdBy: 'u' })
  assert.equal((await send(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+52,000VND SD: 1,000VND ND: chuyen tien')).status, 'ignored')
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
  assert.equal(validateIngestBody({ event_id: 'abcdefgh-1', message: 42 }).ok, false)
  assert.equal(validateIngestBody({ event_id: 'abcdefgh-1', message: 'x'.repeat(2001) }).ok, false)
  assert.equal(validateIngestBody({ event_id: 'abcdefgh-1', message: 'ok' }).ok, true)
})


// ───────────────────────────── P3: confirm / reject / cross-source dedupe ─────────────────────────────

async function seedOrder(id: string, total: number, customer = 'C-DEFAULT-RETAIL') {
  await q(`INSERT INTO orders (id, order_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, payment_method, created_at)
           VALUES ($1, $1, $2, $3, 'pending', $4, '0', '0', $5, 'Khách', 'bank_transfer', '2026-12-15 10:00:00')`,
    [id, TENANT, BRANCH, String(total), customer])
}
const fundBalance = async () => Number((await q(`SELECT current_balance FROM payment_funds WHERE id = 'PF-BND-BANK'`))[0].current_balance)
const orderPaid = async (id: string) => Number((await q(`SELECT paid_amount FROM orders WHERE id = $1 AND tenant_id = $2`, [id, TENANT]))[0].paid_amount)
const notice = (amount: string, code: string, ref = '') =>
  `TPBank: 15/12/26;19:31 TK: xxxx1234 PS:+${amount}VND SD: 9,350,000VND ND: ${code} chuyen tien${ref ? ` Ma GD: ${ref}` : ''}`
async function signalFor(deviceKey: string, text: string) {
  const out = await send(deviceKey, text)
  assert.equal(out.status, 'received')
  return (out as any).signal_id as string
}
const confirmAs = (signalId: string, extra: { requestId?: string; canCollectDebt?: boolean; note?: string } = {}) =>
  confirmSignal(connector, { shopId: BRANCH, signalId, by: 'cashier-1', canCollectDebt: extra.canCollectDebt ?? true, requestId: extra.requestId, note: extra.note })
const sepay = (code: string, amount: number, receiptId: string, reference = '') =>
  connector.withTransaction((tx) => settlePaymentRequestTx(tx, {
    shopId: BRANCH, code, transfer: { receiptId, amount, reference, gateway: 'TPBank', source: 'sepay' },
  }))

test('confirming a suggestion posts it once; the second confirm is refused', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-P3-1', 120000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-1', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const sid = await signalFor(d.deviceKey, notice('120,000', request.code))
  const before = await fundBalance()

  const out = await confirmAs(sid)
  assert.equal(out.status, 'posted')
  assert.equal(await orderPaid('ORD-P3-1'), 120000)
  assert.equal(await fundBalance(), before + 120000)
  const [sig] = await q(`SELECT match_status, receipt_id, resolved_by FROM bank_signals WHERE id = $1`, [sid])
  assert.deepEqual([sig.match_status, sig.receipt_id, sig.resolved_by], ['confirmed', `IPH-${sid}`, 'cashier-1'])
  await assert.rejects(confirmAs(sid), /đã được xử lý/)
  assert.equal(await fundBalance(), before + 120000)
})

test('iPhone confirmed first, then SePay reports the same transfer: posted once', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-P3-2', 80000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-2', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const before = await fundBalance()
  assert.equal((await confirmAs(await signalFor(d.deviceKey, notice('80,000', request.code)))).status, 'posted')
  const r = await sepay(request.code, 80000, 'SEPAY-P3-2')
  assert.equal(r.kind, 'duplicate')
  assert.ok(r.kind === 'duplicate' && r.twinOf)
  assert.equal((await sepay(request.code, 80000, 'SEPAY-P3-2')).kind, 'duplicate', 'SePay retry stays a no-op')
  assert.equal(await fundBalance(), before + 80000)
  assert.equal(await orderPaid('ORD-P3-2'), 80000)
})

test('SePay first, then the iPhone report is confirmed: posted once', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-P3-3', 50000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-3', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const before = await fundBalance()
  assert.equal((await sepay(request.code, 50000, 'SEPAY-P3-3')).kind, 'posted')
  const out = await confirmAs(await signalFor(d.deviceKey, notice('50,000', request.code)))
  assert.equal(out.status, 'already_posted')
  assert.match((out as any).reason, /SePay/)
  assert.equal(await fundBalance(), before + 50000)
})

test('two phones reporting the same transfer: the second confirm posts nothing', { skip }, async () => {
  await freshSlate()
  const a = await pairDevice('A')
  const b = await pairDevice('B')
  await seedOrder('ORD-P3-4', 70000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-4', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const text = notice('70,000', request.code)
  const s1 = await signalFor(a.deviceKey, text)
  const s2 = await signalFor(b.deviceKey, text)
  const before = await fundBalance()
  assert.equal((await confirmAs(s1)).status, 'posted')
  assert.equal((await confirmAs(s2)).status, 'already_posted')
  assert.equal(await fundBalance(), before + 70000)
})

test('different bank references are two transfers, even with the same amount', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-P3-5', 60000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-5', fundId: 'PF-BND-BANK', createdBy: 'u' })
  assert.equal((await sepay(request.code, 30000, 'SEPAY-P3-5', 'FT26349000000001')).kind, 'posted')
  const sid = await signalFor(d.deviceKey, `TPBank: TK: xxxx1234 PS:+30,000VND SD: 1,000,000VND ND: ${request.code} FT26349000000002`)
  const [sig] = await q(`SELECT bank_ref FROM bank_signals WHERE id = $1`, [sid])
  assert.equal(sig.bank_ref, 'FT26349000000002')
  assert.equal((await confirmAs(sid)).status, 'posted')
  assert.equal(await orderPaid('ORD-P3-5'), 60000)
})

test('an unmatched report is assigned by hand; reject closes a report without posting', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-P3-6', 45000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-6', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const sid = await signalFor(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+45,000VND SD: 2,000,000VND ND: ORD-SAI-0245 tien hang')
  await assert.rejects(confirmAs(sid), /Chọn yêu cầu thanh toán/)
  assert.equal((await confirmAs(sid, { requestId: request.id })).status, 'posted')
  assert.equal(await orderPaid('ORD-P3-6'), 45000)

  const other = await signalFor(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+11,000VND SD: 2,011,000VND ND: ORD-SAI-0246 ca phe')
  const before = await fundBalance()
  await rejectSignal(connector, { shopId: BRANCH, signalId: other, by: 'owner-1', reason: 'Không phải tiền hàng' })
  await assert.rejects(rejectSignal(connector, { shopId: BRANCH, signalId: other, by: 'owner-1' }), /đã được xử lý/)
  assert.equal(await fundBalance(), before)

  // Dismissed by mistake: it can still be assigned to a QR and posted, once
  await seedOrder('ORD-P3-6B', 11000)
  const again = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-6B', fundId: 'PF-BND-BANK', createdBy: 'u' })
  await assert.rejects(confirmAs(other), /Chọn yêu cầu thanh toán/)
  assert.equal((await confirmAs(other, { requestId: again.request.id, note: '  Khách   gửi nhầm nội dung  ' })).status, 'posted')
  assert.equal(await orderPaid('ORD-P3-6B'), 11000)
  const [noted] = await q(`SELECT match_reason FROM bank_signals WHERE id = $1`, [other])
  assert.match(noted.match_reason, /Ghi chú: Khách gửi nhầm nội dung$/)
  const [pay] = await q(`SELECT note FROM payments WHERE tenant_id = $1 AND order_id = 'ORD-P3-6B'`, [TENANT])
  assert.match(pay.note, /Khách gửi nhầm nội dung/)
  assert.equal(await fundBalance(), before + 11000)
  await assert.rejects(confirmAs(other, { requestId: again.request.id }), /đã được xử lý/)
})

test('a debt QR needs debt rights to confirm; a cancelled QR posts nothing', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await q(`DELETE FROM customers WHERE tenant_id = $1 AND id = 'C-P3'`, [TENANT])
  await q(`DELETE FROM customer_branch_stats WHERE tenant_id = $1 AND customer_id = 'C-P3'`, [TENANT])
  await q(`INSERT INTO customers (id, tenant_id, branch_id, name, debt_amount, prepaid_balance) VALUES ('C-P3', $1, $2, 'Khách P3', '90000', '0')`, [TENANT, BRANCH])
  await q(`INSERT INTO customer_branch_stats (id, tenant_id, customer_id, branch_id, debt_amount, prepaid_balance) VALUES ('CBS-C-P3', $1, 'C-P3', $2, '90000', '0')`, [TENANT, BRANCH])
  await q(`INSERT INTO orders (id, order_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, payment_method, created_at)
           VALUES ('ORD-P3-D', 'ORD-P3-D', $1, $2, 'completed', '90000', '0', '90000', 'C-P3', 'Khách P3', 'debt', '2026-12-01 10:00:00')`, [TENANT, BRANCH])
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'debt', customerId: 'C-P3', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const sid = await signalFor(d.deviceKey, notice('90,000', request.code))
  await assert.rejects(confirmAs(sid, { canCollectDebt: false }), /quyền thu nợ/)
  assert.equal((await confirmAs(sid)).status, 'posted')
  assert.equal(Number((await q(`SELECT debt_amount FROM customers WHERE id = 'C-P3' AND tenant_id = $1`, [TENANT]))[0].debt_amount), 0)

  await seedOrder('ORD-P3-7', 20000)
  const r2 = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-P3-7', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const s2 = await signalFor(d.deviceKey, notice('20,000', r2.request.code))
  await q(`UPDATE payment_requests SET status = 'cancelled' WHERE id = $1`, [r2.request.id])
  await assert.rejects(confirmAs(s2), /đã huỷ/)
  assert.equal(await orderPaid('ORD-P3-7'), 0)
})

test('the balance is never stored: masked text, no balance column, hashes not derivable from the original', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const text = 'TPBank: 15/12/26;19:31 TK: xxxx1234 PS:+25,000VND SD: 7,654,321VND ND: ORD-SAI-0260 tien hang'
  const plain = createHash('sha256').update(text).digest('hex') // what the Shortcut sends as event_id
  const out = await send(d.deviceKey, text, plain)
  assert.equal(out.status, 'received')
  const [row] = await q(`SELECT * FROM bank_signals WHERE id = $1`, [(out as any).signal_id])
  const dump = JSON.stringify(row)
  assert.doesNotMatch(dump, /7,?654,?321/)
  assert.match(row.message, /SD: \*\*\*VND/)
  assert.ok(!('balance_after' in row))
  assert.notEqual(row.payload_hash, plain)
  assert.notEqual(row.event_hash, createHash('sha256').update(plain).digest('hex'))
})


// ───────────────────────────── auto-post and undo ─────────────────────────────

const AUTO = { enabled: true, auto_post: true, auto_max_amount: 100000 }
const sendAuto = (deviceKey: string, message: string) =>
  ingestNotification(connector, { shopId: BRANCH, deviceKey, body: { event_id: `evt-${++seq}-auto`, app: 'TPBank', message }, settings: AUTO })
const orderRow = async (id: string) => (await q(`SELECT status, paid_amount, debt_amount, payment_method FROM orders WHERE id = $1 AND tenant_id = $2`, [id, TENANT]))[0]

test('auto mode posts a matched notice at once; over the limit or without a code it waits', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-AU-1', 60000)
  const r1 = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-AU-1', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const before = await fundBalance()
  const out = await sendAuto(d.deviceKey, notice('60,000', r1.request.code))
  assert.equal(out.status, 'received')
  assert.equal((out as any).match_status, 'confirmed')
  assert.ok((out as any).posted)
  assert.equal(await orderPaid('ORD-AU-1'), 60000)
  assert.equal(await fundBalance(), before + 60000)
  const [sig] = await q(`SELECT match_status, resolved_by FROM bank_signals WHERE id = $1`, [(out as any).signal_id])
  assert.deepEqual([sig.match_status, sig.resolved_by], ['confirmed', 'auto'])

  await seedOrder('ORD-AU-2', 150000)
  const r2 = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-AU-2', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const big = await sendAuto(d.deviceKey, notice('150,000', r2.request.code))
  assert.equal((big as any).match_status, 'suggested')
  assert.match((big as any).match_reason, /ngưỡng/)
  assert.equal(await orderPaid('ORD-AU-2'), 0)

  const plain = await sendAuto(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+5,000VND SD: 1,000VND ND: khong co ma')
  assert.equal(plain.status, 'ignored', 'no code and no open QR for this amount: unrelated money')
})

test('an order-number transfer (invoice QR) is matched like an ONI code: auto-posted, paid orders and unknown numbers wait', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-1780477646599', 90000)
  const before = await fundBalance()
  // The bank dropped the dash; no QR was ever opened for this order (printed invoice)
  const out = await sendAuto(d.deviceKey, notice('90,000', 'ORD1780477646599'))
  assert.equal((out as any).match_status, 'confirmed')
  assert.equal(await orderPaid('ORD-1780477646599'), 90000)
  assert.equal(await fundBalance(), before + 90000)
  const [req] = await q(`SELECT fund_id, status FROM payment_requests WHERE tenant_id = $1 AND order_id = 'ORD-1780477646599'`, [TENANT])
  assert.deepEqual([req.fund_id, req.status], ['PF-BND-BANK', 'paid'], 'opened on the fund the phone is bound to')

  // Paid again by mistake: not posted, a person decides
  const twice = await sendAuto(d.deviceKey, notice('90,000', 'ORD-1780477646599', 'FT999'))
  assert.equal((twice as any).match_status, 'unmatched')
  assert.match((twice as any).match_reason, /đã thanh toán đủ/)

  const unknown = await sendAuto(d.deviceKey, notice('5,000', 'ORD-1780000009999'))
  assert.equal((unknown as any).match_status, 'unmatched')
  assert.match((unknown as any).match_reason, /không tìm thấy đơn/)
})

test('undo an order posting: order, fund, payments, request back; balancing cash-book entry; re-assign works', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-RV-1', 40000)
  await seedOrder('ORD-RV-2', 40000)
  const wrong = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-RV-1', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const right = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-RV-2', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const fund0 = await fundBalance()
  const sid = await signalFor(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+40,000VND SD: 1,000,000VND ND: ORD-SAI-0290 chuyen khoan')
  assert.equal((await confirmAs(sid, { requestId: wrong.request.id })).status, 'posted')
  assert.equal((await orderRow('ORD-RV-1')).status, 'completed')
  const cbBefore = await q(`SELECT id, type, amount FROM cashbook WHERE tenant_id = $1 AND reference_id = 'ORD-RV-1'`, [TENANT])

  const back = await reverseSignal(connector, { shopId: BRANCH, signalId: sid, by: 'owner-1', note: 'nhầm đơn' })
  assert.equal(back.amount, 40000)
  const o = await orderRow('ORD-RV-1')
  assert.deepEqual([o.status, Number(o.paid_amount)], ['pending', 0])
  assert.equal(await fundBalance(), fund0)
  assert.equal((await q(`SELECT count(*)::int n FROM payments WHERE tenant_id = $1 AND order_id = 'ORD-RV-1'`, [TENANT]))[0].n, 0)
  const cbAfter = await q(`SELECT id, type, amount FROM cashbook WHERE tenant_id = $1 AND reference_id = 'ORD-RV-1' ORDER BY type`, [TENANT])
  assert.equal(cbAfter.length, cbBefore.length + 1, 'original receipt kept, one balancing entry added')
  assert.ok(cbAfter.some((r: any) => r.type === 'payment' && Number(r.amount) === 40000))
  const [req] = await q(`SELECT status, paid_amount FROM payment_requests WHERE id = $1`, [wrong.request.id])
  assert.deepEqual([req.status, Number(req.paid_amount)], ['pending', 0])
  const [sig] = await q(`SELECT match_status, payment_request_id FROM bank_signals WHERE id = $1`, [sid])
  assert.deepEqual([sig.match_status, sig.payment_request_id], ['unmatched', null])
  await assert.rejects(reverseSignal(connector, { shopId: BRANCH, signalId: sid, by: 'owner-1' }), /chưa được ghi sổ/)

  // Same notice, now to the right QR: a fresh receipt
  assert.equal((await confirmAs(sid, { requestId: right.request.id })).status, 'posted')
  assert.equal(await orderPaid('ORD-RV-2'), 40000)
  assert.equal(await fundBalance(), fund0 + 40000)
  const [sig2] = await q(`SELECT receipt_id FROM bank_signals WHERE id = $1`, [sid])
  assert.equal(sig2.receipt_id, `IPH-${sid}-2`)
})

test('undo a debt collection: customer debt, order debts and payment method come back', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await q(`DELETE FROM customers WHERE tenant_id = $1 AND id = 'C-RV'`, [TENANT])
  await q(`DELETE FROM customer_branch_stats WHERE tenant_id = $1 AND customer_id = 'C-RV'`, [TENANT])
  await q(`INSERT INTO customers (id, tenant_id, branch_id, name, debt_amount, prepaid_balance) VALUES ('C-RV', $1, $2, 'Khách RV', '70000', '0')`, [TENANT, BRANCH])
  await q(`INSERT INTO customer_branch_stats (id, tenant_id, customer_id, branch_id, debt_amount, prepaid_balance) VALUES ('CBS-C-RV', $1, 'C-RV', $2, '70000', '0')`, [TENANT, BRANCH])
  await q(`INSERT INTO orders (id, order_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, payment_method, created_at)
           VALUES ('ORD-RV-D', 'ORD-RV-D', $1, $2, 'pending', '70000', '0', '70000', 'C-RV', 'Khách RV', 'debt', '2026-12-01 10:00:00')`, [TENANT, BRANCH])
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'debt', customerId: 'C-RV', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const sid = await signalFor(d.deviceKey, notice('80,000', request.code)) // 10,000 extra → prepaid
  assert.equal((await confirmAs(sid)).status, 'posted')
  const cust = async () => (await q(`SELECT debt_amount, prepaid_balance FROM customers WHERE id = 'C-RV' AND tenant_id = $1`, [TENANT]))[0]
  assert.deepEqual([Number((await cust()).debt_amount), Number((await cust()).prepaid_balance)], [0, 10000])

  await reverseSignal(connector, { shopId: BRANCH, signalId: sid, by: 'owner-1' })
  assert.deepEqual([Number((await cust()).debt_amount), Number((await cust()).prepaid_balance)], [70000, 0])
  const o = await orderRow('ORD-RV-D')
  assert.deepEqual([o.status, Number(o.debt_amount), Number(o.paid_amount), o.payment_method], ['pending', 70000, 0, 'debt'])
})

test('undo is refused when SePay also reported the money, or the prepaid top-up was spent', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  await seedOrder('ORD-RV-3', 30000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-RV-3', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const sid = await signalFor(d.deviceKey, notice('30,000', request.code))
  assert.equal((await confirmAs(sid)).status, 'posted')
  assert.equal((await sepay(request.code, 30000, 'SEPAY-RV-3')).kind, 'duplicate')
  await assert.rejects(reverseSignal(connector, { shopId: BRANCH, signalId: sid, by: 'owner-1' }), /SePay/)

  await q(`DELETE FROM customers WHERE tenant_id = $1 AND id = 'C-RV2'`, [TENANT])
  await q(`DELETE FROM customer_branch_stats WHERE tenant_id = $1 AND customer_id = 'C-RV2'`, [TENANT])
  await q(`INSERT INTO customers (id, tenant_id, branch_id, name, debt_amount, prepaid_balance) VALUES ('C-RV2', $1, $2, 'Khách RV2', '0', '0')`, [TENANT, BRANCH])
  await seedOrder('ORD-RV-4', 20000, 'C-RV2')
  const r4 = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-RV-4', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const s4 = await signalFor(d.deviceKey, notice('50,000', r4.request.code)) // 30,000 to prepaid
  assert.equal((await confirmAs(s4)).status, 'posted')
  await q(`UPDATE customers SET prepaid_balance = '5000' WHERE id = 'C-RV2' AND tenant_id = $1`, [TENANT])
  await q(`UPDATE customer_branch_stats SET prepaid_balance = '5000' WHERE customer_id = 'C-RV2' AND tenant_id = $1`, [TENANT])
  await assert.rejects(reverseSignal(connector, { shopId: BRANCH, signalId: s4, by: 'owner-1' }), /trả trước/)
  assert.equal(await orderPaid('ORD-RV-4'), 20000, 'nothing changed on refusal')
})


// ───────────────────────────── P4: suspension and reconciliation ─────────────────────────────

const deviceRow = async (id: string) => (await q(`SELECT suspended_at, suspended_reason FROM bank_notify_devices WHERE id = $1`, [id]))[0]

test('flooding past the per-minute limit suspends the device; it then gets the plain 401 until the owner resumes it', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) {
    await send(d.deviceKey, `TPBank: TK: xxxx1234 PS:+${1000 + i},000VND SD: 1,000VND ND: ORD-SAI-${1000 + i} flood`)
  }
  const over = await send(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+9,000VND SD: 1,000VND ND: ORD-SAI-0321 one more')
  assert.equal(over.http, 429)
  assert.match(String((over as any).suspended), /quá/)
  assert.ok((await deviceRow(d.deviceId)).suspended_at)
  const blocked = await send(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+9,000VND SD: 1,000VND ND: after')
  assert.deepEqual([blocked.http, (blocked as any).error], [401, 'Unauthorized'])

  await resumeDevice(connector, BRANCH, d.deviceId)
  assert.equal((await deviceRow(d.deviceId)).suspended_at, null)
  await assert.rejects(resumeDevice(connector, BRANCH, d.deviceId), /không bị tạm khoá/)
  await q(`DELETE FROM bank_signals WHERE device_id = $1`, [d.deviceId]) // let the next minute in
  assert.equal((await send(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+9,000VND SD: 1,000VND ND: ORD-SAI-0322 back')).http, 202)
})

test('a stream of unreadable notices suspends the device; route-level counters use suspendDevice once', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  let last: any
  for (let i = 0; i < SUSPEND_AFTER_UNREADABLE; i++) last = await send(d.deviceKey, `TPBank: TK xxxx1234 PS: +?? VND, phi 1,100 ND: rac ${i}`)
  assert.equal(last.status, 'received')
  assert.match(String(last.suspended), /không đọc được/)
  assert.ok((await deviceRow(d.deviceId)).suspended_at)
  assert.equal(await suspendDevice(connector, BRANCH, d.deviceId, 'again'), false, 'already suspended')

  const d2 = await pairDevice()
  assert.equal(await suspendDevice(connector, BRANCH, d2.deviceId, '3 tin của tài khoản khác trong 1 giờ'), true)
  assert.equal((await deviceRow(d2.deviceId)).suspended_reason, '3 tin của tài khoản khác trong 1 giờ')
})

test('day reconciliation counts what the phones reported and what became of it', { skip }, async () => {
  await freshSlate()
  const tenantDay = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) // received_at is stored in GMT+7
  await q(`DELETE FROM bank_signals WHERE tenant_id = $1`, [TENANT])
  await q(`DELETE FROM payment_request_receipts WHERE tenant_id = $1`, [TENANT])
  const d = await pairDevice()
  await seedOrder('ORD-RC-1', 25000)
  const { request } = await createPaymentRequest(connector, { shopId: BRANCH, kind: 'order', orderId: 'ORD-RC-1', fundId: 'PF-BND-BANK', createdBy: 'u' })
  const auto = await ingestNotification(connector, { shopId: BRANCH, deviceKey: d.deviceKey, body: { event_id: `evt-${++seq}-rc`, app: 'TPBank', message: notice('25,000', request.code) }, settings: { enabled: true, auto_post: true, auto_max_amount: 100000 } })
  assert.equal((auto as any).match_status, 'confirmed')
  const pend = await signalFor(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+7,000VND SD: 1,000VND ND: ORD-SAI-0341 chua ro')
  const rej = await signalFor(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+3,000VND SD: 1,000VND ND: ORD-SAI-0342 bo qua')
  await rejectSignal(connector, { shopId: BRANCH, signalId: rej, by: 'owner-1' })
  await send(d.deviceKey, 'TPBank: TK xxxx1234 PS: +?? VND, phi 1,100 ND: rac')

  const r = await getReconciliation(connector, BRANCH, tenantDay)
  assert.deepEqual([r.received.count, r.received.amount], [4, 35000])
  assert.deepEqual([r.auto_posted.count, r.auto_posted.amount], [1, 25000])
  assert.deepEqual([r.pending.count, r.pending.amount], [1, 7000])
  assert.deepEqual([r.rejected.count, r.unreadable.count, r.confirmed.count], [1, 1, 0])
  assert.equal(r.pending_items[0].id, pend)
  assert.equal(r.by_source.iphone?.amount, 25000)
  assert.equal(r.pending_items.some((x) => /SD|1,000/.test(x.content || '')), false, 'no balance in the report')

  // A range: the same day counted once; a range that ends before today's notices is empty
  const span = await getReconciliation(connector, BRANCH, '2000-01-01', tenantDay)
  assert.deepEqual([span.received.count, span.from, span.to], [4, '2000-01-01', tenantDay])
  assert.equal((await getReconciliation(connector, BRANCH, '2000-01-01', '2000-01-07')).received.count, 0)
})

test('a branch on SePay refuses iPhone notices without storing them (the key stays valid)', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const before = (await q(`SELECT count(*)::int n FROM bank_signals WHERE device_id = $1`, [d.deviceId]))[0].n
  const off = await ingestNotification(connector, {
    shopId: BRANCH, deviceKey: d.deviceKey, settings: { enabled: false, auto_post: true, auto_max_amount: 100000 },
    body: { event_id: `evt-${++seq}-off`, app: 'TPBank', message: 'TPBank: TK: xxxx1234 PS:+5,000VND SD: 1,000VND ND: sepay mode' },
  })
  assert.equal(off.http, 403)
  assert.equal((await q(`SELECT count(*)::int n FROM bank_signals WHERE device_id = $1`, [d.deviceId]))[0].n, before)
  const wrongKey = await ingestNotification(connector, {
    shopId: BRANCH, deviceKey: d.deviceKey + 'x', settings: { enabled: false, auto_post: true, auto_max_amount: 100000 },
    body: { event_id: `evt-${++seq}-off2`, app: 'TPBank', message: 'TPBank: TK: xxxx1234 PS:+5,000VND' },
  })
  assert.equal(wrongKey.http, 401, 'a wrong key learns nothing about the mode')
})

test('a connection test from the Shortcut answers without storing a notice; wrong key and SePay mode still refuse', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const count = async () => (await q(`SELECT count(*)::int n FROM bank_signals WHERE device_id = $1`, [d.deviceId]))[0].n
  // Run by hand, the Shortcut sends an empty message: that is the test too
  const empty = validateIngestBody({ event_id: 'e3b0c44298fc1c149afbf4c8996fb924', message: '  ' })
  assert.ok(empty.ok && empty.value.message === 'ONI-KIEM-TRA-KET-NOI')
  const body = { event_id: 'oni-test-connection', message: 'ONI-KIEM-TRA-KET-NOI' }
  const ok = await ingestNotification(connector, { shopId: BRANCH, deviceKey: d.deviceKey, body })
  assert.equal(ok.http, 200)
  assert.equal(ok.status, 'test')
  assert.equal(await count(), 0, 'a test is not a notice')
  assert.ok((await q(`SELECT last_seen_at FROM bank_notify_devices WHERE id = $1`, [d.deviceId]))[0].last_seen_at, 'seen')
  // run again: still a test (no duplicate / rate bookkeeping)
  assert.equal((await ingestNotification(connector, { shopId: BRANCH, deviceKey: d.deviceKey, body })).status, 'test')
  assert.equal((await ingestNotification(connector, { shopId: BRANCH, deviceKey: d.deviceKey + 'x', body })).http, 401)
  const off = await ingestNotification(connector, {
    shopId: BRANCH, deviceKey: d.deviceKey, body, settings: { enabled: false, auto_post: true, auto_max_amount: 100000 },
  })
  assert.equal(off.http, 403, 'the test tells the owner the branch is on SePay')
})

test('a transfer paid with LORD-… before the order synced is linked once the order reaches the server', { skip }, async () => {
  await freshSlate()
  const d = await pairDevice()
  const localId = '9a8b7c6d-1111-4222-8333-44445f1e2d3c'
  const early = await send(d.deviceKey, 'TPBank: TK: xxxx1234 PS:+35,000VND SD: 1,000VND ND: LORD-5F1E2D3C chuyen khoan')
  assert.equal(early.status === 'received' && early.match_status, 'unmatched', 'no such order yet')
  assert.equal(await relinkLocalOrderSignals(connector, BRANCH, localId), 0, 'still not synced')

  await q(`INSERT INTO orders (id, order_no, reference_no, tenant_id, branch_id, status, total_amount, paid_amount, debt_amount, customer_id, customer_name, payment_method, created_at)
           VALUES ('ORD-LOCAL-1', NULL, $3, $1, $2, 'completed', '35000', '0', '35000', 'C-1', 'Khách A', 'debt', now())`, [TENANT, BRANCH, localId])
  assert.equal(await relinkLocalOrderSignals(connector, BRANCH, localId), 1)
  const [sig] = await q(`SELECT match_status, payment_request_id, match_reason FROM bank_signals WHERE id = $1`, [(early as any).signal_id])
  assert.equal(sig.match_status, 'suggested', 'a person confirms; nothing posted by itself')
  assert.ok(sig.payment_request_id)
  assert.match(sig.match_reason, /ORD-LOCAL-1.*LORD-5F1E2D3C/)
  assert.equal((await q(`SELECT paid_amount FROM orders WHERE id = 'ORD-LOCAL-1'`))[0].paid_amount, '0')
  assert.equal(await relinkLocalOrderSignals(connector, BRANCH, localId), 0, 'linked once')
})
