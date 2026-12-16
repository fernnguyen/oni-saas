/**
 * Two-factor (TOTP) gate for the mobile app.
 *
 * Supabase signs users with 2FA in at AAL1 (password, Google, Apple, Zalo magic link…).
 * Until they enter a code from their Authenticator app the session must not reach the
 * app's screens: every sign-in path goes through `routeAfterSignIn`, and screens reached
 * with a stored session (app start, select-branch, tabs) call `useMfaGate` as a backstop.
 */
import { useEffect, useState } from 'react';
import type { Router } from 'expo-router';
import { useRouter } from 'expo-router';
import { supabase } from '../supabase';

export const TWO_FACTOR_ROUTE = '/(auth)/two-factor' as const;
const AFTER_SIGN_IN_ROUTE = '/(auth)/select-branch' as const;

/** True when the user has a verified factor but this session has not passed it (AAL1 → AAL2). */
export async function sessionNeedsMfa(): Promise<boolean> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error || !data) {
    // Could not read the level: ask for the code only if the stored user has a verified factor,
    // so accounts without 2FA are never locked out (e.g. app started offline).
    const { data: s } = await supabase.auth.getSession();
    return !!s.session?.user?.factors?.some((f) => f.status === 'verified');
  }
  return data.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
}

/** Where to go after any successful sign-in: the 2FA screen first when the account needs it. */
export async function routeAfterSignIn(router: Router, how: 'push' | 'replace' = 'replace'): Promise<'mfa' | 'ok'> {
  const needsMfa = await sessionNeedsMfa();
  const target = needsMfa ? TWO_FACTOR_ROUTE : AFTER_SIGN_IN_ROUTE;
  if (how === 'push') router.push(target);
  else router.replace(target);
  return needsMfa ? 'mfa' : 'ok';
}

/**
 * Backstop for screens opened with an existing session. Returns `true` once the session is
 * known to be fine; until then (or when it redirects to the 2FA screen) returns `false`.
 */
export function useMfaGate(): boolean {
  const router = useRouter();
  const [passed, setPassed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        if (!cancelled) setPassed(true); // not signed in: other guards handle it
        return;
      }
      const needsMfa = await sessionNeedsMfa();
      if (cancelled) return;
      if (needsMfa) router.replace(TWO_FACTOR_ROUTE);
      else setPassed(true);
    })().catch(() => {
      if (!cancelled) router.replace(TWO_FACTOR_ROUTE);
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return passed;
}

export type MfaVerifyResult = { ok: true } | { ok: false; message: string; fatal?: boolean };

/** Verifies a 6-digit TOTP code against the user's verified factor and upgrades the session to AAL2. */
export async function verifyTotpCode(code: string): Promise<MfaVerifyResult> {
  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) return { ok: false, message: 'Không tải được thiết bị xác thực. Vui lòng thử lại.' };

  const factor = factors?.totp?.find((f) => f.status === 'verified');
  if (!factor) {
    return {
      ok: false,
      fatal: true,
      message: 'Tài khoản dùng kiểu xác thực 2 lớp chưa hỗ trợ trên ứng dụng. Vui lòng đăng nhập trên web.',
    };
  }

  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error) {
    const msg = (error.message || '').toLowerCase();
    if (error.status === 429 || msg.includes('rate limit') || msg.includes('too many')) {
      return { ok: false, message: 'Bạn đã nhập sai quá nhiều lần. Vui lòng đợi ít phút rồi thử lại.' };
    }
    if (msg.includes('invalid') || msg.includes('totp') || msg.includes('expired') || error.status === 422) {
      return { ok: false, message: 'Mã xác thực không đúng hoặc đã hết hạn.' };
    }
    return { ok: false, message: error.message || 'Không xác thực được. Vui lòng thử lại.' };
  }

  // Make sure the stored session really is AAL2 before letting the user in.
  return (await sessionNeedsMfa())
    ? { ok: false, message: 'Chưa xác thực được phiên đăng nhập. Vui lòng thử lại.' }
    : { ok: true };
}
