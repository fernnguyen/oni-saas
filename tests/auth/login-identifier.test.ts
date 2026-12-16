import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveSignInAttempts, normalizeTenantSlug, type PhoneLookup } from '../../apps/web/lib/server/loginIdentifier'

// Login identifier → Supabase sign-in attempts (shared by web /api/auth/signin and mobile /api/auth/mobile/signin)

const none: PhoneLookup = async () => null
const byPhone = (rows: Record<string, { email?: string | null; phone?: string | null }>): PhoneLookup =>
  async (p) => rows[p] ?? null

test('email: one attempt, lower-cased', async () => {
  const r = await resolveSignInAttempts('  Lan@Shop.VN ', { domain: 'oni.vn', lookupPhone: none })
  assert.deepEqual(r, { ok: true, kind: 'email', attempts: [{ email: 'lan@shop.vn' }], rateKey: 'email:lan@shop.vn' })
})

test('phone member added via "Thêm thành viên": its real email comes from the phone lookup (84… stored by GoTrue)', async () => {
  const lookup = byPhone({ '84912345678': { email: '0912345678@quancafe.oni.vn', phone: '84912345678' } })
  for (const typed of ['0912345678', '+84912345678', '84 912 345 678', '0912.345.678']) {
    const r = await resolveSignInAttempts(typed, { tenantSlug: 'other', domain: 'oni.vn', lookupPhone: lookup })
    assert.deepEqual(r, { ok: true, kind: 'phone', attempts: [{ email: '0912345678@quancafe.oni.vn' }], rateKey: 'phone:0912345678' }, typed)
  }
})

test('phone stored with + (older rows) is found too', async () => {
  const r = await resolveSignInAttempts('0912345678', { domain: 'oni.vn', lookupPhone: byPhone({ '+84912345678': { email: 'a@b.vn' } }) })
  assert.ok(r.ok && r.attempts[0] && 'email' in r.attempts[0] && r.attempts[0].email === 'a@b.vn')
})

test('phone-only account (no email) signs in by phone', async () => {
  const r = await resolveSignInAttempts('0912345678', { domain: 'oni.vn', lookupPhone: byPhone({ '84912345678': { email: null, phone: '84912345678' } }) })
  assert.ok(r.ok)
  assert.deepEqual(r.ok && r.attempts, [{ phone: '+84912345678' }])
})

test('unknown phone: workspace email first, then legacy zalo / user.oni.vn emails', async () => {
  const r = await resolveSignInAttempts('0912345678', { tenantSlug: ' QuanCafe ', domain: 'oni.vn', lookupPhone: none })
  assert.ok(r.ok)
  assert.deepEqual(r.ok && r.attempts, [
    { email: '0912345678@quancafe.oni.vn' },
    { email: 'zalo_84912345678@oni.vn' },
    { email: '0912345678@user.oni.vn' },
  ])
})

test('a failing phone lookup falls back instead of throwing', async () => {
  const r = await resolveSignInAttempts('0912345678', { domain: 'oni.vn', lookupPhone: async () => { throw new Error('rpc down') } })
  assert.ok(r.ok)
  assert.deepEqual(r.ok && r.attempts, [{ email: 'zalo_84912345678@oni.vn' }, { email: '0912345678@user.oni.vn' }])
})

test('username needs a valid workspace', async () => {
  assert.deepEqual(await resolveSignInAttempts('thungan1', { domain: 'oni.vn', lookupPhone: none }), { ok: false, reason: 'tenant_required' })
  assert.deepEqual(await resolveSignInAttempts('thungan1', { tenantSlug: 'bad.slug', domain: 'oni.vn', lookupPhone: none }), { ok: false, reason: 'tenant_required' })
  const r = await resolveSignInAttempts('ThuNgan1', { tenantSlug: 'quan-cafe', domain: 'localhost', lookupPhone: none })
  assert.deepEqual(r.ok && r.attempts, [{ email: 'thungan1@quan-cafe.localhost' }])
})

test('blank identifier is invalid; slug normaliser rejects dots and spaces', async () => {
  assert.deepEqual(await resolveSignInAttempts('   ', { domain: 'oni.vn', lookupPhone: none }), { ok: false, reason: 'invalid' })
  assert.equal(normalizeTenantSlug('a.b'), null)
  assert.equal(normalizeTenantSlug('a b'), null)
  assert.equal(normalizeTenantSlug(' Shop-1 '), 'shop-1')
  assert.equal(normalizeTenantSlug(undefined), null)
})
