import { NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { env } from '../../../../../lib/env';
import { getSupabaseAdminClient } from '../../../../../lib/server/supabaseAdmin';
import { resolveSignInAttempts, normalizeTenantSlug } from '../../../../../lib/server/loginIdentifier';
import { clientIp, countRecent, recordEvent } from '../../../../../lib/server/bankNotify/guard';

export const runtime = 'nodejs';

/**
 * POST /api/auth/mobile/signin
 *
 * Password sign-in for the mobile app. The app cannot resolve a phone number to its account
 * (that needs the service role), so the server resolves the identifier, checks the password
 * with Supabase and hands back a session for `supabase.auth.setSession`.
 *
 * Security:
 *  - The password is checked by Supabase Auth (`signInWithPassword`), never here.
 *  - One generic error for unknown account / wrong password: nothing reveals whether a phone
 *    or email exists, and the resolved email is never returned unless sign-in succeeded.
 *  - Rate limits (shared `rate_limit_events` table, plus nginx `auth_limit` in front):
 *      · per IP: 20 attempts / 10 min
 *      · per identifier: 5 failed attempts / 15 min (stops password guessing on one account
 *        from many IPs; successful logins do not count)
 *  - Tokens go only in the response body with `Cache-Control: no-store`; no cookies are set.
 */

const IP_MAX_ATTEMPTS = 20;
const IP_WINDOW_SECONDS = 10 * 60;
const ID_MAX_FAILURES = 5;
const ID_WINDOW_SECONDS = 15 * 60;

const ONI_DOMAIN = (process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'oni.vn').replace(/:\d+$/, '');

const schema = z.object({
  identifier: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
  tenant_code: z.string().max(63).optional().nullable(),
});

const NO_STORE = { 'Cache-Control': 'no-store' };
const INVALID_CREDENTIALS = 'Sai thông tin tài khoản hoặc mật khẩu.';
const TOO_MANY = 'Bạn đã thử đăng nhập quá nhiều lần. Vui lòng thử lại sau ít phút.';

function fail(message: string, status: number, code: string) {
  return NextResponse.json({ error: message, code }, { status, headers: NO_STORE });
}

export async function POST(request: Request) {
  const ip = clientIp(request.headers);

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail('Dữ liệu không hợp lệ.', 400, 'INVALID_INPUT');
  const { identifier, password, tenant_code } = parsed.data;

  // ── 1. Per-IP limit (every attempt counts) ─────────────────────
  const ipKey = ip ? `mobile_signin:ip:${ip}` : null;
  if (ipKey) {
    if ((await countRecent(ipKey, IP_WINDOW_SECONDS)) >= IP_MAX_ATTEMPTS) {
      return fail(TOO_MANY, 429, 'RATE_LIMITED');
    }
    await recordEvent(ipKey);
  }

  // ── 2. Resolve identifier → sign-in attempts ───────────────────
  const admin = getSupabaseAdminClient();
  const resolved = await resolveSignInAttempts(identifier, {
    tenantSlug: normalizeTenantSlug(tenant_code),
    domain: ONI_DOMAIN,
    lookupPhone: async (phone) => {
      const { data, error } = await admin.rpc('get_user_by_phone', { p_phone: phone });
      return error || !data ? null : (data as { email?: string | null; phone?: string | null });
    },
  });
  if (!resolved.ok) {
    return resolved.reason === 'tenant_required'
      ? fail('Vui lòng nhập mã cửa hàng hoặc dùng email/số điện thoại.', 400, 'TENANT_REQUIRED')
      : fail('Dữ liệu không hợp lệ.', 400, 'INVALID_INPUT');
  }

  // ── 3. Per-identifier failure limit ────────────────────────────
  const idHash = createHash('sha256').update(resolved.rateKey).digest('hex');
  const failKey = `mobile_signin:fail:${idHash}`;
  if ((await countRecent(failKey, ID_WINDOW_SECONDS)) >= ID_MAX_FAILURES) {
    return fail(TOO_MANY, 429, 'RATE_LIMITED');
  }

  // ── 4. Let Supabase check the password ─────────────────────────
  // Stateless client: nothing is persisted on the server between requests.
  const authClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  let lastStatus: number | undefined;
  for (const attempt of resolved.attempts) {
    const { data, error } = await authClient.auth.signInWithPassword(
      { ...attempt, password } as { email: string; password: string } | { phone: string; password: string },
    );
    if (!error && data.session && data.user) {
      const { data: aal } = await authClient.auth.mfa.getAuthenticatorAssuranceLevel();
      const meta = data.user.user_metadata ?? {};
      return NextResponse.json(
        {
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
          expires_at: data.session.expires_at,
          mfa_required: !!aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2',
          user: {
            id: data.user.id,
            email: data.user.email ?? null,
            name: meta.display_name ?? meta.full_name ?? meta.name ?? null,
          },
        },
        { headers: NO_STORE },
      );
    }
    lastStatus = error?.status;
    // Supabase itself throttled us: stop instead of burning more attempts.
    if (lastStatus === 429) break;
  }

  await recordEvent(failKey);
  console.warn('[mobile-signin] failed', { kind: resolved.kind, attempts: resolved.attempts.length, status: lastStatus });

  if (lastStatus === 429) return fail(TOO_MANY, 429, 'RATE_LIMITED');
  // 400, not 401: the mobile app's global fetch interceptor treats 401 as "session expired".
  return fail(INVALID_CREDENTIALS, 400, 'INVALID_CREDENTIALS');
}
