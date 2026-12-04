// Per-visitor limit on fresh audits (replays are free). Backed by KV with a
// TTL, so it is approximate across edge locations, which is fine for keeping
// one visitor from spending the whole day's free model quota.

import type { Env } from "./env";
import { cacheGet, cachePut, sha256 } from "./cache";

export const FRESH_AUDITS_PER_HOUR = 15;

export async function admitVisitor(env: Env, ip: string | null, now = Date.now()): Promise<string | null> {
  if (!env.PREFLIGHT_KV || !ip) return null;
  const hour = Math.floor(now / 3_600_000);
  // Hash the address so raw IPs are never stored.
  const key = `rl:${(await sha256(ip)).slice(0, 16)}:${hour}`;
  const n = (await cacheGet<number>(env, key)) ?? 0;
  if (n >= FRESH_AUDITS_PER_HOUR) {
    const mins = 60 - Math.floor((now % 3_600_000) / 60_000);
    return `This visitor has run ${n} fresh audits this hour (limit ${FRESH_AUDITS_PER_HOUR}, the model quota is shared). Try again in ${mins} min; permalinks and repeated audits still work.`;
  }
  await cachePut(env, key, n + 1, 3700);
  return null;
}
