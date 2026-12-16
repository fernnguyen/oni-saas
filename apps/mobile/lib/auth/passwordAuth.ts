/**
 * Password sign-in (email / phone / workspace username).
 *
 * The server resolves the identifier: only it can map a phone number to its account
 * (service-role lookup), e.g. members added from "Thêm thành viên" whose login email is
 * `0xxxxxxxxx@<workspace>.oni.vn`. It checks the password with Supabase, rate-limits,
 * and returns a session that we install with `setSession`.
 *
 * Uses `expo/fetch` on purpose: the patched global fetch (lib/api/config.ts) treats any
 * 401 as an expired session and would refresh / sign out.
 */
import { fetch } from 'expo/fetch';
import type { User } from '@supabase/supabase-js';
import { supabase } from '../supabase';
import { getApiBaseUrl } from '../api/config';
import { isValidVNPhone, normalizeVNPhone, toVNPhone84, toVNPhonePlus84, formatPhoneAsEmail } from '../utils/phone';

export class PasswordSignInError extends Error {
  constructor(message: string, readonly code: 'INVALID_CREDENTIALS' | 'RATE_LIMITED' | 'NETWORK' | 'SERVER' | string) {
    super(message);
    this.name = 'PasswordSignInError';
  }
}

const REQUEST_TIMEOUT_MS = 20_000;

export async function signInWithPasswordIdentifier(params: {
  identifier: string;
  password: string;
  tenantCode: string;
}): Promise<{ user: User; displayName: string | null }> {
  const baseUrl = getApiBaseUrl().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(`${baseUrl}/api/auth/mobile/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: params.identifier,
        password: params.password,
        tenant_code: params.tenantCode,
      }),
      signal: controller.signal,
    });
  } catch (err: any) {
    throw new PasswordSignInError(
      err?.name === 'AbortError' ? 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.' : 'Không thể kết nối đến máy chủ.',
      'NETWORK',
    );
  } finally {
    clearTimeout(timer);
  }

  // Older/self-hosted server without the endpoint: keep logging people in the old way.
  if (response.status === 404) {
    return legacyDirectSignIn(params);
  }

  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new PasswordSignInError(
      data?.error || `Máy chủ trả về lỗi HTTP ${response.status}.`,
      data?.code || (response.status >= 500 ? 'SERVER' : 'INVALID_CREDENTIALS'),
    );
  }
  if (!data?.access_token || !data?.refresh_token) {
    throw new PasswordSignInError('Không nhận được phiên đăng nhập từ máy chủ.', 'SERVER');
  }

  const { data: sessionData, error } = await supabase.auth.setSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  });
  if (error || !sessionData.user) {
    throw new PasswordSignInError(error?.message || 'Không thể thiết lập phiên đăng nhập.', 'SERVER');
  }

  return { user: sessionData.user, displayName: data.user?.name ?? null };
}

/** Pre-endpoint behaviour: guess the account's email on the device (cannot see phone→email). */
async function legacyDirectSignIn(params: { identifier: string; password: string; tenantCode: string }) {
  const identifier = params.identifier.trim();
  const tenant = params.tenantCode.trim().toLowerCase();
  const attempts: Array<{ email: string } | { phone: string }> = [];

  if (identifier.includes('@')) {
    attempts.push({ email: identifier });
  } else if (isValidVNPhone(identifier)) {
    const normalized = normalizeVNPhone(identifier)!;
    const phone84 = toVNPhone84(identifier)!;
    attempts.push({ email: `${normalized}@${tenant}.oni.vn` });
    attempts.push({ phone: toVNPhonePlus84(identifier)! });
    attempts.push({ email: `zalo_${phone84}@oni.vn` });
    attempts.push({ email: formatPhoneAsEmail(identifier) });
  } else {
    attempts.push({ email: `${identifier}@${tenant}.oni.vn` });
  }

  for (const attempt of attempts) {
    const { data, error } = await supabase.auth.signInWithPassword({ ...attempt, password: params.password } as any);
    if (!error && data.user) return { user: data.user, displayName: null };
  }
  throw new PasswordSignInError('Sai thông tin tài khoản hoặc mật khẩu.', 'INVALID_CREDENTIALS');
}
