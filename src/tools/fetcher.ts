// Page fetching with a fallback path. Some hosts (Devpost's bot protection,
// YouTube watch pages) refuse requests that come from Cloudflare Workers. For
// those hosts only, a blocked direct fetch is retried through an allowlisted
// relay (see relay/relay.py), and the host is remembered as blocked for a while.

import type { Env } from "../core/env";
import { fetchText, type FetchOpts, type FetchResult } from "../core/http";

export type PageResult = FetchResult & { via: "direct" | "relay" };
export type PageFetch = (url: string, opts?: FetchOpts & { preferRelay?: boolean }) => Promise<PageResult>;

const RELAY_HOSTS = /^(devpost\.com|[a-z0-9-]+\.devpost\.com|www\.youtube\.com|api\.github\.com)$/;
const BLOCK_MEMORY_MS = 10 * 60_000;
const blockedUntil = new Map<string, number>();

export function looksBlocked(r: FetchResult): boolean {
  if (r.status === 429) return true;
  // GitHub's anonymous quota is per IP, and Workers share egress IPs.
  if (r.status === 403 && /rate limit/i.test(r.text)) return true;
  if (r.status === 403 || r.status === 503) return /just a moment|cf-chl|challenge-platform|captcha/i.test(r.text) || r.headers?.get("cf-mitigated") === "challenge";
  return false;
}

export function relayEligible(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && RELAY_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

async function viaRelay(env: Env, url: string, opts: FetchOpts): Promise<PageResult | null> {
  if (!env.RELAY_URL || !env.RELAY_TOKEN) return null;
  const accept = opts.headers?.accept ?? "";
  const r = await fetchText(`${env.RELAY_URL.replace(/\/$/, "")}/fetch?url=${encodeURIComponent(url)}&accept=${encodeURIComponent(accept)}`, {
    timeoutMs: opts.timeoutMs ?? 15_000,
    retries: 1,
    headers: { "x-relay-token": env.RELAY_TOKEN, accept: "application/json" },
    maxBytes: 2_000_000,
  });
  if (!r.ok) return null;
  try {
    const j = JSON.parse(r.text) as { status: number; url: string; text: string; link?: string | null };
    const headers = new Headers(j.link ? { link: j.link } : {});
    return { ok: j.status >= 200 && j.status < 300, status: j.status, url: j.url, ms: r.ms, headers, text: j.text, hops: [], via: "relay" };
  } catch {
    return null;
  }
}

export function makePageFetch(env: Env): PageFetch {
  return async (url, opts = {}) => {
    const host = new URL(url).hostname;
    const eligible = relayEligible(url) && Boolean(env.RELAY_URL);
    if (eligible && (opts.preferRelay || (blockedUntil.get(host) ?? 0) > Date.now())) {
      const relayed = await viaRelay(env, url, opts);
      if (relayed) return relayed;
    }
    const direct = await fetchText(url, opts);
    if (!looksBlocked(direct) || !eligible) {
      return looksBlocked(direct) ? { ...direct, ok: false, error: `${host} refused the request (bot protection)`, via: "direct" } : { ...direct, via: "direct" };
    }
    blockedUntil.set(host, Date.now() + BLOCK_MEMORY_MS);
    const relayed = await viaRelay(env, url, opts);
    return relayed ?? { ...direct, ok: false, error: `${host} refused the request (bot protection) and the relay is unavailable`, via: "direct" };
  };
}
