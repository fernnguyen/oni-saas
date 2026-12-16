/**
 * Turns what a user typed in the login box (email, VN phone number or workspace username)
 * into the ordered list of Supabase `signInWithPassword` attempts.
 *
 * Shared by the web sign-in (`/api/auth/signin`) and the mobile sign-in
 * (`/api/auth/mobile/signin`) so both resolve accounts the same way.
 *
 * Phone numbers: `auth.users.phone` is looked up (service role) to find the account's real
 * email. Members added with "Thêm thành viên" get a workspace-scoped technical email
 * `0xxxxxxxxx@<workspace>.<domain>`, which clients cannot guess without this lookup.
 */
import {
  formatPhoneAsEmail,
  isValidVNPhone,
  normalizeVNPhone,
  toVNPhone84,
  toVNPhonePlus84,
} from '../utils/phone';

export type SignInAttempt = { email: string } | { phone: string };

export type PhoneAccount = { email?: string | null; phone?: string | null } | null;

/** Looks up an auth user by phone (`get_user_by_phone`); null when none or on error. */
export type PhoneLookup = (phone: string) => Promise<PhoneAccount>;

export type ResolveResult =
  | { ok: true; attempts: SignInAttempt[]; kind: 'email' | 'phone' | 'username'; rateKey: string }
  | { ok: false; reason: 'tenant_required' | 'invalid' };

// Same character set as registration (`/api/register/check-slug`).
const TENANT_SLUG_REGEX = /^[a-z0-9-]{1,63}$/;

export function normalizeTenantSlug(value: string | null | undefined): string | null {
  const slug = (value ?? '').trim().toLowerCase();
  return TENANT_SLUG_REGEX.test(slug) ? slug : null;
}

export async function resolveSignInAttempts(
  rawIdentifier: string,
  opts: { tenantSlug?: string | null; domain: string; lookupPhone: PhoneLookup },
): Promise<ResolveResult> {
  const identifier = rawIdentifier.trim();
  if (!identifier) return { ok: false, reason: 'invalid' };
  const tenantSlug = normalizeTenantSlug(opts.tenantSlug);

  if (identifier.includes('@')) {
    const email = identifier.toLowerCase();
    return { ok: true, kind: 'email', attempts: [{ email }], rateKey: `email:${email}` };
  }

  if (isValidVNPhone(identifier)) {
    const normalized = normalizeVNPhone(identifier)!;
    const phonePlus84 = toVNPhonePlus84(normalized)!;
    const phone84 = toVNPhone84(normalized)!;
    const rateKey = `phone:${normalized}`;

    // GoTrue stores phones without '+', but older rows may have it: try both.
    let account: PhoneAccount = null;
    for (const candidate of [phone84, phonePlus84]) {
      account = await opts.lookupPhone(candidate).catch(() => null);
      if (account) break;
    }

    if (account?.email) {
      return { ok: true, kind: 'phone', attempts: [{ email: account.email }], rateKey };
    }
    if (account) {
      // Phone-only account (no email): only the phone provider can sign it in.
      return { ok: true, kind: 'phone', attempts: [{ phone: phonePlus84 }], rateKey };
    }

    // No auth user carries this phone: legacy accounts kept the phone only inside the email.
    const emails = [
      tenantSlug ? `${normalized}@${tenantSlug}.${opts.domain}` : null,
      `zalo_${phone84}@oni.vn`,
      formatPhoneAsEmail(normalized),
    ].filter((e): e is string => !!e);
    const attempts = [...new Set(emails)].map((email) => ({ email }));
    return { ok: true, kind: 'phone', attempts, rateKey };
  }

  // Plain workspace username — needs the workspace to build its technical email.
  if (!tenantSlug) return { ok: false, reason: 'tenant_required' };
  const email = `${identifier.toLowerCase()}@${tenantSlug}.${opts.domain}`;
  return { ok: true, kind: 'username', attempts: [{ email }], rateKey: `email:${email}` };
}
