import { createHash, createHmac, randomBytes } from 'crypto'
import type { IDataConnector, TransactionClient } from '@oni/adapters'
import { extractOrderRefs, extractRequestCodes } from '../paymentRequests/codes'
import {
  findOrderRequestByRefsTx, gmt7, PaymentRequestError, reversePaymentReceiptTx, settlePaymentRequestTx, supportsPaymentRequests, type SettleResult,
} from '../paymentRequests/service'
import { accountMatches, parseBankNotice, redactBalance } from './parser'

/**
 * iPhone Shortcut bank notifications — P2 of docs/IPHONE-SHORTCUT-PAYMENT-PLAN.md.
 *
 *  - The owner pairs a device with a one-time code (QR, 10 minutes). Only sha256(device key)
 *    is stored; the key is returned once, to the Shortcut.
 *  - The device key carries its shop id (`oni_dev.<shopId>.<secret>`) so the public ingest
 *    endpoint can find the shop's database without a global lookup table.
 *  - Every notification lands in `bank_signals` (the inbox). It is self-reported evidence:
 *    P2 only matches it to a payment request as a *suggestion*; nothing is posted.
 */

export const PAIRING_TTL_MINUTES = 10
export const MAX_DEVICES_PER_BRANCH = 5
export const RATE_LIMIT_PER_MINUTE = 60
/**
 * Fixed text the ONI Shortcut sends when it is run by hand (no notification as input): a connection
 * test. It proves the key, the URL and the branch's mode, stores nothing but last_seen_at, and the
 * Shortcut shows ONI's answer. Keep in sync with scripts/shortcuts/build_shortcuts.py.
 */
export const CONNECTION_TEST_MESSAGE = 'ONI-KIEM-TRA-KET-NOI'
export const MESSAGE_RETENTION_DAYS = 90
/** A paired phone is suspended when, within an hour, it sends this many unreadable notices */
export const SUSPEND_AFTER_UNREADABLE = 10
/** ...or this many notices of another account / reused event ids (counted by the ingest route) */
export const SUSPEND_AFTER_MISMATCH = 3
export const SUSPEND_AFTER_CONFLICT = 3
const KEY_PREFIX = 'oni_dev'

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

export function generateDeviceKey(shopId: string) {
  return `${KEY_PREFIX}.${shopId}.${randomBytes(32).toString('base64url')}`
}

/** Shop id embedded in a device key, or null when the key is malformed */
export function shopIdFromDeviceKey(key: string): string | null {
  const m = /^oni_dev\.([A-Za-z0-9-]{1,64})\.([A-Za-z0-9_-]{43})$/.exec(String(key || '').trim())
  return m ? m[1] : null
}

type TxConnector = IDataConnector & { withTransaction: NonNullable<IDataConnector['withTransaction']> }
function requireTx(connector: IDataConnector): TxConnector {
  if (!supportsPaymentRequests(connector)) {
    throw new PaymentRequestError(501, 'Kết nối dữ liệu hiện tại chưa hỗ trợ nhận thông báo chuyển khoản từ iPhone', 'unsupported_connector')
  }
  return connector
}

const minutesFromNow = (m: number) => gmt7(new Date(Date.now() + m * 60_000))

async function activeDeviceCount(tx: TransactionClient, shopId: string) {
  const [r] = await tx.query(
    `SELECT count(*)::int AS n FROM bank_notify_devices WHERE tenant_id = $1 AND branch_id = $2 AND revoked_at IS NULL`,
    [tx.tenantId ?? '', shopId],
  )
  return Number(r?.n || 0)
}

// ───────────────────────────── Pairing ─────────────────────────────

export async function createPairing(
  connector: IDataConnector,
  input: { shopId: string; fundId: string; name: string; createdBy: string },
) {
  const c = requireTx(connector)
  const name = input.name.trim().slice(0, 64)
  if (!name) throw new PaymentRequestError(400, 'Đặt tên cho thiết bị')
  return c.withTransaction(async (tx) => {
    const tenantId = tx.tenantId ?? ''
    const [fund] = await tx.query(
      `SELECT id, name, type, account_number FROM payment_funds WHERE id = $1 AND tenant_id = $2 AND branch_id = $3`,
      [input.fundId, tenantId, input.shopId],
    )
    if (!fund || fund.type !== 'bank' || !String(fund.account_number || '').trim()) {
      throw new PaymentRequestError(400, 'Chọn quỹ ngân hàng đã có số tài khoản')
    }
    if ((await activeDeviceCount(tx, input.shopId)) >= MAX_DEVICES_PER_BRANCH) {
      throw new PaymentRequestError(409, `Mỗi chi nhánh tối đa ${MAX_DEVICES_PER_BRANCH} thiết bị. Thu hồi bớt thiết bị cũ trước.`)
    }
    const code = randomBytes(24).toString('base64url')
    const expiresAt = minutesFromNow(PAIRING_TTL_MINUTES)
    await tx.query(
      `INSERT INTO bank_notify_pairings (code_hash, tenant_id, branch_id, fund_id, name, created_by, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamp, $8::timestamp, $8::timestamp)`,
      [sha256(code), tenantId, input.shopId, fund.id, name, input.createdBy, expiresAt, gmt7()],
    )
    return { code, expiresAt, fund: { id: fund.id, name: fund.name, account_tail: String(fund.account_number).slice(-4) } }
  })
}

export async function completePairing(connector: IDataConnector, input: { shopId: string; code: string }) {
  const c = requireTx(connector)
  if (!/^[A-Za-z0-9_-]{32}$/.test(input.code || '')) return null
  return c.withTransaction(async (tx) => {
    const tenantId = tx.tenantId ?? ''
    const now = gmt7()
    const [p] = await tx.query(
      `SELECT *, (expires_at > $4::timestamp) AS live FROM bank_notify_pairings
        WHERE code_hash = $1 AND tenant_id = $2 AND branch_id = $3 FOR UPDATE`,
      [sha256(input.code), tenantId, input.shopId, now],
    )
    if (!p || p.used_at || !p.live) return null
    if ((await activeDeviceCount(tx, input.shopId)) >= MAX_DEVICES_PER_BRANCH) return null
    const [fund] = await tx.query(`SELECT account_number FROM payment_funds WHERE id = $1 AND tenant_id = $2`, [p.fund_id, tenantId])

    const deviceKey = generateDeviceKey(input.shopId)
    const deviceId = `BND-${randomBytes(9).toString('base64url')}`
    await tx.query(
      `INSERT INTO bank_notify_devices (id, tenant_id, branch_id, fund_id, name, key_hash, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamp, $8::timestamp)`,
      [deviceId, tenantId, input.shopId, p.fund_id, p.name, sha256(deviceKey), p.created_by, now],
    )
    await tx.query(
      `UPDATE bank_notify_pairings SET used_at = $1::timestamp, device_id = $2, updated_at = $1::timestamp WHERE code_hash = $3 AND tenant_id = $4`,
      [now, deviceId, p.code_hash, tenantId],
    )
    return { deviceKey, deviceId, name: p.name as string, accountTail: String(fund?.account_number || '').slice(-4) }
  })
}

export async function listDevices(connector: IDataConnector, shopId: string) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const rows = await tx.query(
      `SELECT d.id, d.name, d.fund_id, f.name AS fund_name, f.bank_name, right(COALESCE(f.account_number, ''), 4) AS account_tail,
              d.created_at, d.last_seen_at, d.revoked_at, d.suspended_at, d.suspended_reason,
              (SELECT count(*)::int FROM bank_signals s WHERE s.tenant_id = d.tenant_id AND s.device_id = d.id) AS signal_count
         FROM bank_notify_devices d
         LEFT JOIN payment_funds f ON f.id = d.fund_id AND f.tenant_id = d.tenant_id
        WHERE d.tenant_id = $1 AND d.branch_id = $2
        ORDER BY d.revoked_at NULLS FIRST, d.created_at DESC`,
      [tx.tenantId ?? '', shopId],
    )
    return rows
  })
}

export async function revokeDevice(connector: IDataConnector, shopId: string, deviceId: string, by: string) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const rows = await tx.query(
      `UPDATE bank_notify_devices SET revoked_at = $4::timestamp, revoked_by = $5, updated_at = $4::timestamp
        WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 AND revoked_at IS NULL RETURNING id`,
      [tx.tenantId ?? '', shopId, deviceId, gmt7(), by],
    )
    if (!rows[0]) throw new PaymentRequestError(404, 'Thiết bị không tồn tại hoặc đã thu hồi')
    return rows[0]
  })
}

// ───────────────────────────── Ingest ─────────────────────────────

export interface IngestBody {
  event_id: string
  app?: string
  title?: string
  message: string
  received_at?: string
}

export type IngestOutcome =
  | {
      http: 202; status: 'received'; signal_id: string; match_status: string; amount: number | null; match_reason: string | null; device_name: string
      /** Set when the notice was posted straight to the ledger (auto mode) */
      posted?: Extract<SettleResult, { kind: 'posted' }>
      /** Internal: the reporting device, and why it was suspended by this notice (if it was) */
      device_id?: string
      suspended?: string
    }
  | { http: 202; status: 'duplicate' | 'ignored'; reason?: string }
  | { http: 200; status: 'test'; device_name: string }
  | {
      http: 400 | 401 | 403 | 409 | 422 | 429; status: 'error'; error: string
      /** Internal (never sent back): the device behind a 409/422/429, and why it was suspended now */
      device?: { id: string; name: string }
      suspended?: string
    }

export function validateIngestBody(body: any): { ok: true; value: IngestBody } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Body phải là JSON object' }
  const eventId = String(body.event_id ?? '')
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(eventId)) return { ok: false, error: 'event_id phải dài 8–100 ký tự [A-Za-z0-9._:-]' }
  // The Shortcut run by hand has no notification: an empty message is its connection test
  if (body.message === undefined || body.message === null || (typeof body.message === 'string' && !body.message.trim())) {
    body = { ...body, message: CONNECTION_TEST_MESSAGE }
  }
  if (typeof body.message !== 'string') return { ok: false, error: 'Thiếu message' }
  if (body.message.length > 2000) return { ok: false, error: 'message tối đa 2000 ký tự' }
  return {
    ok: true,
    value: {
      event_id: eventId,
      app: typeof body.app === 'string' ? body.app.slice(0, 40) : undefined,
      title: typeof body.title === 'string' ? body.title.slice(0, 100) : undefined,
      message: body.message,
      received_at: typeof body.received_at === 'string' ? body.received_at.slice(0, 40) : undefined,
    },
  }
}

const UNAUTHORIZED: IngestOutcome = { http: 401, status: 'error', error: 'Unauthorized' }

export async function ingestNotification(
  connector: IDataConnector,
  input: { shopId: string; deviceKey: string; body: IngestBody; settings?: BankNotifySettings },
): Promise<IngestOutcome> {
  const c = requireTx(connector)
  const keyHash = sha256(input.deviceKey)
  const { body } = input

  return c.withTransaction(async (tx) => {
    const tenantId = tx.tenantId ?? ''
    const now = gmt7()
    const [device] = await tx.query(
      `SELECT d.id, d.name, d.fund_id, d.revoked_at, d.suspended_at, f.account_number
         FROM bank_notify_devices d
         LEFT JOIN payment_funds f ON f.id = d.fund_id AND f.tenant_id = d.tenant_id
        WHERE d.key_hash = $1 AND d.tenant_id = $2 AND d.branch_id = $3`,
      [keyHash, tenantId, input.shopId],
    )
    // Same answer for unknown, revoked and suspended keys: nothing to learn by probing.
    if (!device || device.revoked_at || device.suspended_at) return UNAUTHORIZED
    // The branch switched to SePay: a genuine phone is told so (nothing is stored), the key stays valid
    if (input.settings && input.settings.enabled === false) {
      return { http: 403, status: 'error', error: 'Chi nhánh đang dùng SePay, không nhận thông báo từ iPhone' }
    }

    if (body.message.trim() === CONNECTION_TEST_MESSAGE) {
      await tx.query(`UPDATE bank_notify_devices SET last_seen_at = $1::timestamp WHERE id = $2 AND tenant_id = $3`, [now, device.id, tenantId])
      return { http: 200, status: 'test', device_name: device.name }
    }

    const [rate] = await tx.query(
      `SELECT count(*)::int AS n FROM bank_signals WHERE tenant_id = $1 AND device_id = $2 AND received_at > ($3::timestamp - interval '1 minute')`,
      [tenantId, device.id, now],
    )
    if (Number(rate?.n || 0) >= RATE_LIMIT_PER_MINUTE) {
      // A Shortcut never sends this many on its own: stop the device until the owner looks at it
      const why = `Gửi quá ${RATE_LIMIT_PER_MINUTE} tin trong 1 phút`
      const done = await suspendDeviceTx(tx, input.shopId, device.id, why, now)
      return {
        http: 429, status: 'error', error: 'Quá nhiều tin trong 1 phút',
        device: { id: device.id, name: device.name }, suspended: done ? why : undefined,
      }
    }

    await tx.query(`UPDATE bank_notify_devices SET last_seen_at = $1::timestamp WHERE id = $2 AND tenant_id = $3`, [now, device.id, tenantId])

    const parsed = parseBankNotice(body.message, { app: body.app, title: body.title })
    // OTPs, promotions / reminders / failed transfers and money going out are dropped without storing their text.
    if (!parsed.ok && (parsed.reason === 'otp' || parsed.reason === 'not_transaction')) {
      return { http: 202, status: 'ignored', reason: parsed.reason }
    }
    if (parsed.ok && parsed.direction === 'out') return { http: 202, status: 'ignored', reason: 'outgoing' }
    // No amount anywhere in the text (a bank app reminder, news, a login alert): noise, not "unreadable".
    // Only a notice that looks like money but could not be read is kept, and counts towards suspension.
    if (!parsed.ok && !looksLikeMoney(body.message)) return { http: 202, status: 'ignored', reason: 'no_amount' }
    if (parsed.ok && !accountMatches(device.account_number, parsed.accountTail)) {
      return {
        http: 422, status: 'error', error: 'Tài khoản trong tin không khớp tài khoản đã gắn với thiết bị',
        device: { id: device.id, name: device.name },
      }
    }

    // The account balance is private to the owner and never needed: mask it before anything is stored.
    const balance = parsed.ok ? parsed.balanceAfter : null
    const amountRead = parsed.ok ? parsed.amount : null
    const storedMessage = redactBalance(body.message, balance, amountRead)
    const storedContent = parsed.ok && parsed.content ? redactBalance(parsed.content, balance, amountRead) : null

    const signalId = `BSG-${randomBytes(9).toString('base64url')}`
    // The Shortcut's event_id is a hash of the original notice (balance included). Keyed with the raw device
    // key, which the database never holds, so the stored value cannot be brute-forced back to the balance.
    const eventHash = createHmac('sha256', input.deviceKey).update(body.event_id).digest('hex')
    // Hash of the masked text: a hash of the original would let the balance be brute-forced back
    const payloadHash = sha256(storedMessage)

    // Match: ONI code, then order number, then (no code) the amount of exactly one open QR
    let matchStatus = 'unmatched'
    let requestId: string | null = null
    let requestOpen = false
    let reason: string | null = parsed.ok ? null : `Không đọc được tin (${parsed.reason})`
    if (parsed.ok) {
      const fromContent = extractRequestCodes(parsed.content)
      const codes = fromContent.length ? fromContent : extractRequestCodes(body.message)
      if (codes.length) {
        const [req] = await tx.query(
          `SELECT id, code, amount, paid_amount, status, (expires_at > $4::timestamp) AS live FROM payment_requests
            WHERE tenant_id = $1 AND branch_id = $2 AND code = ANY($3::varchar[]) AND status <> 'cancelled'
            ORDER BY created_at DESC LIMIT 1`,
          [tenantId, input.shopId, codes, now],
        )
        if (req) {
          matchStatus = 'suggested'
          requestOpen = !!req.live && (req.status === 'pending' || req.status === 'partially_paid') && codes.length === 1
          requestId = req.id
          const left = Math.max(0, Number(req.amount) - Number(req.paid_amount))
          reason = `Khớp mã ${req.code}: báo ${parsed.amount.toLocaleString('vi-VN')}đ, yêu cầu còn ${left.toLocaleString('vi-VN')}đ`
        } else {
          reason = `Có mã ${codes[0]} nhưng không có yêu cầu thanh toán còn hiệu lực`
        }
      } else {
        // Order QR: the content carries the order number (ORD-…, QR-…). Same rules as an ONI code.
        const fromRefs = extractOrderRefs(parsed.content)
        const refs = fromRefs.length ? fromRefs : extractOrderRefs(body.message)
        if (refs.length) {
          const m = await findOrderRequestByRefsTx(tx, input.shopId, refs, { fundId: device.fund_id })
          if (m.kind === 'request') {
            matchStatus = 'suggested'
            requestOpen = true
            requestId = m.request.id
            const left = Math.max(0, Number(m.request.amount) - Number(m.request.paid_amount))
            reason = `Khớp đơn ${m.orderNo}: báo ${parsed.amount.toLocaleString('vi-VN')}đ, đơn còn ${left.toLocaleString('vi-VN')}đ`
          } else if (m.kind === 'order_paid') {
            reason = `Đơn ${m.orderNo} đã thanh toán đủ`
          } else if (m.kind === 'ambiguous') {
            reason = `Nội dung khớp nhiều đơn (${m.orderNos.slice(0, 3).join(', ')}), cần gán tay`
          } else {
            reason = `Có mã đơn ${refs[0]} nhưng không tìm thấy đơn trong chi nhánh`
          }
        } else {
          // No code at all. Only kept when the amount is exactly what one open QR still waits for (a
          // customer at the counter who cleared the content); a person confirms, it never auto-posts.
          // Anything else is unrelated money (often the owner's own): dropped, its text never stored.
          const same = await tx.query(
            `SELECT id, code, kind, order_no, customer_name FROM payment_requests
              WHERE tenant_id = $1 AND branch_id = $2 AND status IN ('pending', 'partially_paid') AND expires_at > $3::timestamp
                AND amount - paid_amount = $4::numeric
              LIMIT 2`,
            [tenantId, input.shopId, now, String(parsed.amount)],
          )
          if (same.length !== 1) return { http: 202, status: 'ignored', reason: 'unrelated' }
          const r = same[0]
          matchStatus = 'suggested'
          requestId = r.id
          reason = `Không có mã trong nội dung; số tiền khớp ${r.kind === 'order' && r.order_no ? `đơn ${r.order_no}` : `QR ${r.code}${r.customer_name ? ` (${r.customer_name})` : ''}`}, cần xác nhận`
        }
      }
      // Same money reported by another device a moment ago → do not count it twice
      const [twin] = await tx.query(
        `SELECT id FROM bank_signals
          WHERE tenant_id = $1 AND branch_id = $2 AND device_id <> $3 AND amount = $4::numeric
            AND COALESCE(content, '') = $5 AND received_at > ($6::timestamp - interval '5 minutes')
          LIMIT 1`,
        [tenantId, input.shopId, device.id, String(parsed.amount), parsed.content, now],
      )
      if (twin) {
        matchStatus = 'possible_duplicate'
        reason = `Có thể trùng với tin ${twin.id} từ thiết bị khác`
      }
    }

    const inserted = await tx.query(
      `INSERT INTO bank_signals
         (tenant_id, id, branch_id, source, device_id, event_hash, payload_hash, app, bank, account_tail, direction, amount,
          content, bank_ref, occurred_at, parse_status, match_status, payment_request_id, match_reason, message, received_at)
       VALUES ($1, $2, $3, 'iphone', $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12, $13, $14, $15, $16, $17, $18, $19, $20::timestamp)
       ON CONFLICT (tenant_id, device_id, event_hash) DO NOTHING
       RETURNING id`,
      [tenantId, signalId, input.shopId, device.id, eventHash, payloadHash, body.app || null,
        parsed.bank, parsed.ok ? parsed.accountTail : null, parsed.ok ? parsed.direction : null,
        parsed.ok ? String(parsed.amount) : null,
        storedContent, parsed.ok ? parsed.bankRef : null, parsed.ok ? parsed.occurredAt : null,
        parsed.ok ? 'ok' : 'failed', matchStatus, requestId, reason, storedMessage, now],
    )
    if (!inserted[0]) {
      const [prev] = await tx.query(
        `SELECT payload_hash FROM bank_signals WHERE tenant_id = $1 AND device_id = $2 AND event_hash = $3`,
        [tenantId, device.id, eventHash],
      )
      return prev?.payload_hash === payloadHash
        ? { http: 202, status: 'duplicate' }
        : { http: 409, status: 'error', error: 'event_id đã dùng cho một tin khác', device: { id: device.id, name: device.name } }
    }
    // A stream of notices nobody can read (garbage, a broken or tampered Shortcut) suspends the device
    let suspended: string | undefined
    if (!parsed.ok) {
      const [bad] = await tx.query(
        `SELECT count(*)::int AS n FROM bank_signals
          WHERE tenant_id = $1 AND device_id = $2 AND parse_status = 'failed' AND received_at > ($3::timestamp - interval '1 hour')`,
        [tenantId, device.id, now],
      )
      if (Number(bad?.n || 0) >= SUSPEND_AFTER_UNREADABLE) {
        const why = `${SUSPEND_AFTER_UNREADABLE} tin không đọc được trong 1 giờ`
        if (await suspendDeviceTx(tx, input.shopId, device.id, why, now)) suspended = why
      }
    }
    // Auto mode: a notice from the owner's paired phone that names exactly one open QR, on the bound
    // account, under the per-transfer limit, is posted at once (same path as a person confirming).
    if (parsed.ok && matchStatus === 'suggested' && requestOpen && parsed.accountTail && requestId) {
      // No settings passed → manual (the ingest route always passes the shop's settings)
      const settings = input.settings ?? { auto_post: false, auto_max_amount: 0 }
      if (settings.auto_post && parsed.amount <= settings.auto_max_amount) {
        const out = await confirmSignalTx(tx, {
          shopId: input.shopId, signalId, by: AUTO_ACTOR, canCollectDebt: true,
        })
        return {
          http: 202, status: 'received', signal_id: signalId, match_status: 'confirmed',
          amount: parsed.amount, match_reason: out.status === 'posted' ? `Tự ghi sổ vào ${out.code}` : out.reason,
          device_name: device.name, posted: out.status === 'posted' ? out.result : undefined, device_id: device.id,
        }
      }
      if (settings.auto_post) reason = `${reason}. Vượt ngưỡng tự ghi sổ ${settings.auto_max_amount.toLocaleString('vi-VN')}đ, cần xác nhận`
    }
    if (reason !== null) {
      await tx.query(`UPDATE bank_signals SET match_reason = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, signalId, reason])
    }
    return {
      http: 202, status: 'received', signal_id: signalId, match_status: matchStatus,
      amount: parsed.ok ? parsed.amount : null, match_reason: reason, device_name: device.name,
      device_id: device.id, suspended,
    }
  })
}

// ───────────────────────────── Suspension ─────────────────────────────
// A suspended device gets the same 401 as an unknown key. Only the owner lifts it (or revokes the device).

async function suspendDeviceTx(tx: TransactionClient, shopId: string, deviceId: string, reason: string, now: string) {
  const rows = await tx.query(
    `UPDATE bank_notify_devices SET suspended_at = $4::timestamp, suspended_reason = $5, updated_at = $4::timestamp
      WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 AND revoked_at IS NULL AND suspended_at IS NULL RETURNING id`,
    [tx.tenantId ?? '', shopId, deviceId, now, reason.slice(0, 255)],
  )
  return rows.length > 0
}

/** Suspend a device (used by the ingest route for counters kept outside this database). True if it was active. */
export async function suspendDevice(connector: IDataConnector, shopId: string, deviceId: string, reason: string) {
  return requireTx(connector).withTransaction((tx) => suspendDeviceTx(tx, shopId, deviceId, reason, gmt7()))
}

export async function resumeDevice(connector: IDataConnector, shopId: string, deviceId: string) {
  return requireTx(connector).withTransaction(async (tx) => {
    const rows = await tx.query(
      `UPDATE bank_notify_devices SET suspended_at = NULL, suspended_reason = NULL, updated_at = $4::timestamp
        WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 AND revoked_at IS NULL AND suspended_at IS NOT NULL RETURNING id, name`,
      [tx.tenantId ?? '', shopId, deviceId, gmt7()],
    )
    if (!rows[0]) throw new PaymentRequestError(409, 'Thiết bị không bị tạm khoá hoặc đã thu hồi')
    return { id: rows[0].id as string, name: rows[0].name as string }
  })
}

// ───────────────────────────── Reconciliation ─────────────────────────────

export interface ReconciliationBucket { count: number; amount: number }
export interface Reconciliation {
  date: string
  from: string
  to: string
  received: ReconciliationBucket
  auto_posted: ReconciliationBucket
  confirmed: ReconciliationBucket
  pending: ReconciliationBucket
  unreadable: ReconciliationBucket
  rejected: ReconciliationBucket
  reversed: ReconciliationBucket
  /** Money posted to QR payment requests that day, by source (SePay, iPhone); a twin counts once */
  by_source: Record<string, ReconciliationBucket>
  pending_items: Array<{ id: string; received_at: string; amount: number | null; content: string | null; match_status: string; device_name: string | null }>
  suspended_devices: Array<{ id: string; name: string; reason: string | null; since: string }>
}

const bucket = (r: any): ReconciliationBucket => ({ count: Number(r?.n || 0), amount: Number(r?.amt || 0) })

/** Day summary for the owner: what the phones reported and what became of it. `date` is YYYY-MM-DD (GMT+7). */
/** Reconciliation of iPhone notices for the GMT+7 days `from`..`to` (inclusive; `to` defaults to `from`). */
export async function getReconciliation(connector: IDataConnector, shopId: string, from: string, to: string = from): Promise<Reconciliation> {
  return requireTx(connector).withTransaction(async (tx) => {
    const t = tx.tenantId ?? ''
    const day = [t, shopId, from, to < from ? from : to]
    const [agg] = await tx.query(
      `SELECT count(*)::int AS n_all, COALESCE(sum(amount), 0) AS a_all,
              count(*) FILTER (WHERE match_status = 'confirmed' AND resolved_by = 'auto')::int AS n_auto,
              COALESCE(sum(amount) FILTER (WHERE match_status = 'confirmed' AND resolved_by = 'auto'), 0) AS a_auto,
              count(*) FILTER (WHERE match_status = 'confirmed' AND resolved_by IS DISTINCT FROM 'auto')::int AS n_conf,
              COALESCE(sum(amount) FILTER (WHERE match_status = 'confirmed' AND resolved_by IS DISTINCT FROM 'auto'), 0) AS a_conf,
              count(*) FILTER (WHERE parse_status = 'ok' AND match_status IN ('unmatched', 'suggested', 'possible_duplicate'))::int AS n_pend,
              COALESCE(sum(amount) FILTER (WHERE parse_status = 'ok' AND match_status IN ('unmatched', 'suggested', 'possible_duplicate')), 0) AS a_pend,
              count(*) FILTER (WHERE parse_status = 'failed' AND match_status <> 'rejected')::int AS n_bad,
              count(*) FILTER (WHERE match_status = 'rejected')::int AS n_rej,
              COALESCE(sum(amount) FILTER (WHERE match_status = 'rejected'), 0) AS a_rej
         FROM bank_signals
        WHERE tenant_id = $1 AND branch_id = $2 AND source = 'iphone'
          AND received_at >= $3::date AND received_at < ($4::date + 1)`,
      day,
    )
    const [rev] = await tx.query(
      `SELECT count(*)::int AS n, COALESCE(sum(amount), 0) AS amt FROM payment_request_receipts
        WHERE tenant_id = $1 AND branch_id = $2 AND reversed_at >= $3::date AND reversed_at < ($4::date + 1)`,
      day,
    )
    const src = await tx.query(
      `SELECT source, count(*)::int AS n, COALESCE(sum(amount), 0) AS amt FROM payment_request_receipts
        WHERE tenant_id = $1 AND branch_id = $2 AND twin_of IS NULL AND reversed_at IS NULL
          AND created_at >= $3::date AND created_at < ($4::date + 1)
        GROUP BY source`,
      day,
    )
    const items = await tx.query(
      `SELECT s.id, s.received_at, s.amount, s.content, s.match_status, d.name AS device_name
         FROM bank_signals s LEFT JOIN bank_notify_devices d ON d.id = s.device_id AND d.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1 AND s.branch_id = $2 AND s.parse_status = 'ok'
          AND s.match_status IN ('unmatched', 'suggested', 'possible_duplicate')
          AND s.received_at >= $3::date AND s.received_at < ($4::date + 1)
        ORDER BY s.received_at DESC LIMIT 20`,
      day,
    )
    const susp = await tx.query(
      `SELECT id, name, suspended_reason, suspended_at FROM bank_notify_devices
        WHERE tenant_id = $1 AND branch_id = $2 AND revoked_at IS NULL AND suspended_at IS NOT NULL ORDER BY suspended_at DESC`,
      [t, shopId],
    )
    return {
      date: from,
      from,
      to: to < from ? from : to,
      received: { count: Number(agg?.n_all || 0), amount: Number(agg?.a_all || 0) },
      auto_posted: { count: Number(agg?.n_auto || 0), amount: Number(agg?.a_auto || 0) },
      confirmed: { count: Number(agg?.n_conf || 0), amount: Number(agg?.a_conf || 0) },
      pending: { count: Number(agg?.n_pend || 0), amount: Number(agg?.a_pend || 0) },
      unreadable: { count: Number(agg?.n_bad || 0), amount: 0 },
      rejected: { count: Number(agg?.n_rej || 0), amount: Number(agg?.a_rej || 0) },
      reversed: bucket(rev),
      by_source: Object.fromEntries(src.map((r: any) => [r.source, bucket(r)])),
      pending_items: items.map((r: any) => ({
        id: r.id, received_at: String(r.received_at), amount: r.amount == null ? null : Number(r.amount),
        content: r.content, match_status: r.match_status, device_name: r.device_name,
      })),
      suspended_devices: susp.map((r: any) => ({ id: r.id, name: r.name, reason: r.suspended_reason, since: String(r.suspended_at) })),
    }
  })
}

export async function listSignals(
  connector: IDataConnector,
  shopId: string,
  filter: { status?: string; requestId?: string; limit?: number } = {},
) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const tenantId = tx.tenantId ?? ''
    // Retention: keep the numbers, drop the raw text after 90 days
    await tx.query(
      `UPDATE bank_signals SET message = NULL
        WHERE tenant_id = $1 AND branch_id = $2 AND message IS NOT NULL AND received_at < ($3::timestamp - interval '${MESSAGE_RETENTION_DAYS} days')`,
      [tenantId, shopId, gmt7()],
    )
    const params: unknown[] = [tenantId, shopId]
    let where = 's.tenant_id = $1 AND s.branch_id = $2'
    if (filter.status) { params.push(filter.status); where += ` AND s.match_status = $${params.length}` }
    if (filter.requestId) { params.push(filter.requestId); where += ` AND s.payment_request_id = $${params.length}` }
    params.push(Math.min(200, Math.max(1, filter.limit ?? 50)))
    return tx.query(
      `SELECT s.id, s.source, s.device_id, d.name AS device_name, s.app, s.bank, s.account_tail, s.direction, s.amount,
              s.content, s.bank_ref, s.occurred_at, s.parse_status, s.match_status, s.payment_request_id,
              r.code AS request_code, r.order_no AS request_order_no, r.customer_name AS request_customer_name,
              s.match_reason, s.message, s.received_at, s.receipt_id, s.resolved_by, s.resolved_at, r.kind AS request_kind
         FROM bank_signals s
         LEFT JOIN bank_notify_devices d ON d.id = s.device_id AND d.tenant_id = s.tenant_id
         LEFT JOIN payment_requests r ON r.id = s.payment_request_id AND r.tenant_id = s.tenant_id
        WHERE ${where}
        ORDER BY s.received_at DESC
        LIMIT $${params.length}`,
      params,
    )
  })
}

// ───────────────────────────── Confirm / reject (P3) ─────────────────────────────

export const AUTO_ACTOR = 'auto'

export type ConfirmOutcome =
  | { status: 'posted'; code: string; result: Extract<SettleResult, { kind: 'posted' }> }
  | { status: 'already_posted'; code: string; reason: string; result?: SettleResult }

/**
 * A person confirms an iPhone report: only now does money hit the ledger, through the same
 * settlement as SePay (one transaction; receipt id IPH-<signal> so a double click posts once).
 * `requestId` assigns an unmatched report to an open payment request by hand.
 */
export async function confirmSignal(
  connector: IDataConnector,
  input: { shopId: string; signalId: string; by: string; requestId?: string; note?: string; canCollectDebt: boolean },
): Promise<ConfirmOutcome> {
  return requireTx(connector).withTransaction((tx) => confirmSignalTx(tx, input))
}

export async function confirmSignalTx(
  tx: TransactionClient,
  input: { shopId: string; signalId: string; by: string; requestId?: string; note?: string; canCollectDebt: boolean },
): Promise<ConfirmOutcome> {
  {
    const memo = (input.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    const withNote = (reason: string) => (memo ? `${reason} · Ghi chú: ${memo}` : reason).slice(0, 255)
    const tenantId = tx.tenantId ?? ''
    const now = gmt7()
    const [sig] = await tx.query(
      `SELECT *, to_char(received_at, 'YYYY-MM-DD HH24:MI:SS') AS received_text
         FROM bank_signals WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 FOR UPDATE`,
      [tenantId, input.shopId, input.signalId],
    )
    if (!sig) throw new PaymentRequestError(404, 'Không tìm thấy thông báo chuyển khoản')
    // A dismissed notice can still be assigned later (the cashier changed their mind); a posted one cannot
    if (sig.match_status === 'confirmed') {
      throw new PaymentRequestError(409, 'Tin này đã được xử lý', 'already_resolved')
    }
    const amount = Number(sig.amount)
    if (sig.parse_status !== 'ok' || sig.direction !== 'in' || !(amount > 0)) {
      throw new PaymentRequestError(422, 'Tin không có số tiền vào, không thể ghi sổ')
    }
    const targetId = input.requestId || sig.payment_request_id
    if (!targetId) throw new PaymentRequestError(400, 'Chọn yêu cầu thanh toán (mã ONI…) để gán khoản tiền này')
    const [req] = await tx.query(
      `SELECT id, code, kind FROM payment_requests WHERE tenant_id = $1 AND branch_id = $2 AND id = $3`,
      [tenantId, input.shopId, targetId],
    )
    if (!req) throw new PaymentRequestError(404, 'Không tìm thấy yêu cầu thanh toán')
    if (req.kind === 'debt' && !input.canCollectDebt) throw new PaymentRequestError(403, 'Bạn không có quyền thu nợ')

    const resolve = (reason: string, receiptId: string | null) =>
      tx.query(
        `UPDATE bank_signals SET match_status = 'confirmed', payment_request_id = $4, receipt_id = $5, match_reason = $6,
                resolved_by = $7, resolved_at = $8::timestamp
          WHERE tenant_id = $1 AND branch_id = $2 AND id = $3`,
        [tenantId, input.shopId, sig.id, req.id, receiptId, withNote(reason), input.by, now],
      )

    // The same notice from a second paired phone, already confirmed: nothing more to post.
    const [phoneTwin] = await tx.query(
      `SELECT id, receipt_id FROM bank_signals
        WHERE tenant_id = $1 AND branch_id = $2 AND id <> $3 AND match_status = 'confirmed' AND device_id <> $4
          AND amount = $5::numeric AND COALESCE(content, '') = COALESCE($6, '')
          AND received_at BETWEEN ($7::timestamp - interval '5 minutes') AND ($7::timestamp + interval '5 minutes')
        LIMIT 1`,
      [tenantId, input.shopId, sig.id, sig.device_id, String(amount), sig.content, sig.received_text],
    )
    if (phoneTwin) {
      const reason = `Trùng tin ${phoneTwin.id} từ thiết bị khác, đã ghi sổ một lần`
      await resolve(reason, phoneTwin.receipt_id)
      return { status: 'already_posted', code: req.code, reason }
    }

    // One receipt per confirmation; after an undo the same notice gets a fresh one (IPH-<id>-2, …)
    const base = `IPH-${sig.id}`
    const [prior] = await tx.query(
      `SELECT count(*)::int AS n FROM payment_request_receipts WHERE tenant_id = $1 AND (id = $2 OR id LIKE $2 || '-%')`,
      [tenantId, base],
    )
    const receiptId = prior?.n ? `${base}-${prior.n + 1}` : base
    const result = await settlePaymentRequestTx(tx, {
      shopId: input.shopId,
      code: req.code,
      transfer: {
        receiptId, amount, reference: sig.bank_ref || '', source: 'iphone',
        gateway: sig.bank ? `${sig.bank} · iPhone` : 'iPhone',
        memo: memo || undefined,
      },
      paidAt: sig.received_text,
    })
    if (result.kind === 'no_request') throw new PaymentRequestError(404, 'Không tìm thấy yêu cầu thanh toán')
    if (result.kind === 'closed') throw new PaymentRequestError(409, 'Yêu cầu thanh toán đã huỷ, không ghi sổ', 'request_closed')
    if (result.kind === 'duplicate') {
      const reason = result.twinOf ? `Đã ghi sổ qua SePay (${result.twinOf}), không ghi lại` : 'Khoản này đã được ghi sổ trước đó'
      await resolve(reason, receiptId)
      return { status: 'already_posted', code: req.code, reason, result }
    }
    await resolve(input.by === AUTO_ACTOR ? `Tự ghi sổ vào ${req.code}` : `Đã ghi sổ vào ${req.code}`, receiptId)
    return { status: 'posted', code: req.code, result }
  }
}

/**
 * Undo a confirmation made by mistake (wrong QR, money that never arrived). The ledger is put back
 * from the receipt's journal and the notice returns to the inbox, unmatched, to be assigned again.
 */
export async function reverseSignal(
  connector: IDataConnector,
  input: { shopId: string; signalId: string; by: string; note?: string },
) {
  return requireTx(connector).withTransaction(async (tx) => {
    const tenantId = tx.tenantId ?? ''
    const [sig] = await tx.query(
      `SELECT id, match_status, receipt_id FROM bank_signals WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 FOR UPDATE`,
      [tenantId, input.shopId, input.signalId],
    )
    if (!sig) throw new PaymentRequestError(404, 'Không tìm thấy thông báo chuyển khoản')
    if (sig.match_status !== 'confirmed') throw new PaymentRequestError(409, 'Thông báo này chưa được ghi sổ')
    let reversed: Awaited<ReturnType<typeof reversePaymentReceiptTx>> | null = null
    // Only the receipt this notice created is undone; a notice resolved as a duplicate of another
    // notice / of SePay simply goes back to the inbox.
    if (sig.receipt_id && String(sig.receipt_id).startsWith(`IPH-${sig.id}`)) {
      reversed = await reversePaymentReceiptTx(tx, { shopId: input.shopId, receiptId: sig.receipt_id, by: input.by, note: input.note })
    }
    const amount = reversed?.kind === 'reversed' ? reversed.amount : 0
    await tx.query(
      `UPDATE bank_signals SET match_status = 'unmatched', payment_request_id = NULL, receipt_id = NULL,
              resolved_by = NULL, resolved_at = NULL, match_reason = $4
        WHERE tenant_id = $1 AND branch_id = $2 AND id = $3`,
      [tenantId, input.shopId, sig.id,
        amount > 0 ? `Đã hoàn tác ghi sổ ${amount.toLocaleString('vi-VN')}đ, chờ gán lại` : 'Đã bỏ xác nhận, chờ gán lại'],
    )
    return { amount, request: reversed?.kind === 'reversed' ? reversed.request : null }
  })
}

export async function rejectSignal(connector: IDataConnector, input: { shopId: string; signalId: string; by: string; reason?: string }) {
  const c = requireTx(connector)
  return c.withTransaction(async (tx) => {
    const rows = await tx.query(
      `UPDATE bank_signals SET match_status = 'rejected', resolved_by = $4, resolved_at = $5::timestamp,
              match_reason = COALESCE($6, match_reason)
        WHERE tenant_id = $1 AND branch_id = $2 AND id = $3 AND match_status NOT IN ('confirmed', 'rejected')
        RETURNING id`,
      [tx.tenantId ?? '', input.shopId, input.signalId, input.by, gmt7(), input.reason ? input.reason.slice(0, 255) : null],
    )
    if (!rows[0]) throw new PaymentRequestError(409, 'Tin không tồn tại hoặc đã được xử lý')
    return rows[0]
  })
}

// ───────────────────────────── Settings ─────────────────────────────
// Stored in shop_settings (bank_notify_auto_post, bank_notify_auto_max_amount): see ./settings.ts

export interface BankNotifySettings {
  /** The branch confirms transfers with iPhones (true) or SePay (false); only one source at a time */
  enabled: boolean
  auto_post: boolean
  auto_max_amount: number
}
export const DEFAULT_SETTINGS: BankNotifySettings = { enabled: false, auto_post: true, auto_max_amount: 10_000_000 }

/** A money figure in the text: 1,000 / 50.000 / 1000000 VND / 50000đ / +20,000 */
export function looksLikeMoney(text: string): boolean {
  const t = String(text || '')
  return /\d{1,3}(?:[.,]\d{3})+/.test(t) || /\d{4,}\s*(?:vnd|vnđ|đ|d\b)/i.test(t) || /[+-]\s?\d{4,}/.test(t)
}

/**
 * A bill printed before its order reached the server pays with LORD-<last 8 of the POS id>. A transfer
 * that arrives before the order syncs is stored "unmatched" (no such order yet). Once the order is synced
 * (orders.reference_no = the POS id), point those notices at the order's QR as suggestions to confirm.
 * Never posts money by itself.
 */
export async function relinkLocalOrderSignals(connector: IDataConnector, shopId: string, localOrderId: string): Promise<number> {
  const suffix = String(localOrderId || '').replace(/[^0-9a-fA-F]/g, '').slice(-8).toUpperCase()
  if (suffix.length !== 8 || typeof (connector as any).withTransaction !== 'function') return 0
  return (connector as any).withTransaction(async (tx: any) => {
    const tenantId = tx.tenantId ?? ''
    const signals = await tx.query(
      `SELECT id, content, message FROM bank_signals
        WHERE tenant_id = $1 AND branch_id = $2 AND match_status = 'unmatched' AND direction = 'in'
          AND received_at > now() - interval '30 days'
          AND regexp_replace(upper(COALESCE(content, '') || ' ' || COALESCE(message, '')), '[^A-Z0-9]', '', 'g') LIKE $3
        FOR UPDATE`,
      [tenantId, shopId, `%LORD${suffix}%`],
    )
    if (!signals.length) return 0
    const m = await findOrderRequestByRefsTx(tx, shopId, [`LORD${suffix}`], {})
    if (m.kind !== 'request') return 0
    for (const s of signals) {
      await tx.query(
        `UPDATE bank_signals SET match_status = 'suggested', payment_request_id = $3, match_reason = $4
          WHERE tenant_id = $1 AND id = $2 AND match_status = 'unmatched'`,
        [tenantId, s.id, m.request.id, `Đơn ${m.orderNo} (in lúc chưa đồng bộ: LORD-${suffix}) đã lên hệ thống, cần xác nhận`],
      )
    }
    return signals.length
  })
}
