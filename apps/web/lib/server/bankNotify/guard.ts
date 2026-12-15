/**
 * Abuse guards for the public iPhone endpoints (ingest, pairing). Counters live in the existing
 * Supabase `rate_limit_events` table (service role only), keyed by IP or device; nothing else is stored.
 * Every check fails open: a counter outage must not stop a shop from receiving payments.
 */
import { getSupabaseAdminClient } from '../supabaseAdmin'

/** Wrong device keys / pairing codes allowed per IP in the window before the IP gets 429 */
export const BAD_ATTEMPTS_PER_IP = 20
export const BAD_ATTEMPT_WINDOW_SECONDS = 10 * 60
/** Window for per-device anomaly counters (other account, reused event id) */
export const DEVICE_ANOMALY_WINDOW_SECONDS = 60 * 60

/**
 * The caller's IP as our nginx saw it. nginx overwrites X-Real-IP with $remote_addr, so a client cannot
 * forge it; the last X-Forwarded-For hop is the fallback (the first one is whatever the client sent).
 * Null when unknown: then no per-IP limit applies, rather than one shared counter that would block everyone.
 */
export function clientIp(headers: Headers): string | null {
  const real = headers.get('x-real-ip')?.trim()
  const hops = (headers.get('x-forwarded-for') || '').split(',').map((h) => h.trim()).filter(Boolean)
  const ip = real || hops[hops.length - 1] || ''
  return ip ? ip.slice(0, 64) : null
}

export async function countRecent(key: string, windowSeconds: number): Promise<number> {
  try {
    const since = new Date(Date.now() - windowSeconds * 1000).toISOString()
    const { count, error } = await getSupabaseAdminClient()
      .from('rate_limit_events')
      .select('*', { count: 'exact', head: true })
      .eq('key', key)
      .gte('created_at', since)
    if (error) throw error
    return count ?? 0
  } catch (e) {
    console.warn('[bank-notify guard] count failed, allowing:', (e as Error)?.message)
    return 0
  }
}

export async function recordEvent(key: string): Promise<void> {
  try {
    const { error } = await getSupabaseAdminClient().from('rate_limit_events').insert({ key })
    if (error) throw error
  } catch (e) {
    console.warn('[bank-notify guard] record failed:', (e as Error)?.message)
  }
}

/** Records one event and returns how many there are now in the window (this one included). */
export async function recordAndCount(key: string, windowSeconds: number): Promise<number> {
  await recordEvent(key)
  return countRecent(key, windowSeconds)
}

export const badKeyCounter = (ip: string | null) => (ip ? `bank_notify:bad_key:${ip}` : null)
export const badPairCounter = (ip: string | null) => (ip ? `bank_notify:bad_pair:${ip}` : null)
export const mismatchCounter = (deviceId: string) => `bank_notify:mismatch:${deviceId}`
export const conflictCounter = (deviceId: string) => `bank_notify:conflict:${deviceId}`

export async function ipBlocked(counterKey: string | null): Promise<boolean> {
  if (!counterKey) return false
  return (await countRecent(counterKey, BAD_ATTEMPT_WINDOW_SECONDS)) >= BAD_ATTEMPTS_PER_IP
}

export async function recordBadAttempt(counterKey: string | null): Promise<void> {
  if (counterKey) await recordEvent(counterKey)
}
