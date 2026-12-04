// Thin JSON cache over Workers KV. Every call is best-effort: a KV outage or
// missing binding must never fail an audit, it only costs extra fetches.

import type { Env } from "./env";

export async function cacheGet<T>(env: Env, key: string): Promise<T | null> {
  if (!env.PREFLIGHT_KV) return null;
  try {
    return (await env.PREFLIGHT_KV.get(key, "json")) as T | null;
  } catch {
    return null;
  }
}

export async function cachePut(env: Env, key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
  if (!env.PREFLIGHT_KV) return false;
  try {
    await env.PREFLIGHT_KV.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSeconds) });
    return true;
  } catch {
    return false;
  }
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 10-char URL-safe id for report permalinks. */
export function reportId(): string {
  const a = crypto.getRandomValues(new Uint8Array(8));
  return btoa(String.fromCharCode(...a)).replace(/[+/=]/g, "").slice(0, 10);
}
