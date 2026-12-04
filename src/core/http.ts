// Outbound HTTP with a hard timeout, bounded retries on transient failures,
// and a typed result instead of exceptions so collectors can degrade gracefully.

export const UA = "PreflightAudit/1.0 (+https://github.com/pineapplesour/preflight)";

export interface FetchResult {
  ok: boolean;
  status: number;
  url: string;
  ms: number;
  headers: Headers | null;
  text: string;
  error?: string;
  /** Redirect hops followed, in order. */
  hops: string[];
}

export interface FetchOpts {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  method?: "GET" | "HEAD";
  /** Stop reading the body after this many bytes. */
  maxBytes?: number;
  followRedirects?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  reader.cancel().catch(() => {});
  const buf = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.byteLength - off);
    buf.set(c.subarray(0, take), off);
    off += take;
    if (off >= buf.byteLength) break;
  }
  return new TextDecoder().decode(buf);
}

export async function fetchText(url: string, opts: FetchOpts = {}): Promise<FetchResult> {
  const { timeoutMs = 8000, retries = 1, maxBytes = 1_500_000, followRedirects = 5 } = opts;
  const started = Date.now();
  let lastErr = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    const hops: string[] = [];
    let current = url;
    try {
      for (let hop = 0; hop <= followRedirects; hop++) {
        if (!isPublicHttpUrl(current)) {
          return { ok: false, status: 0, url: current, ms: Date.now() - started, headers: null, text: "", error: "blocked: not a public http(s) address", hops };
        }
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        let res: Response;
        try {
          res = await fetch(current, {
            method: opts.method ?? "GET",
            redirect: "manual",
            signal: ctl.signal,
            headers: { "user-agent": UA, accept: "text/html,application/json;q=0.9,*/*;q=0.8", ...opts.headers },
          });
        } finally {
          clearTimeout(timer);
        }
        if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
          const next = new URL(res.headers.get("location")!, current).toString();
          hops.push(next);
          current = next;
          continue;
        }
        const text = opts.method === "HEAD" ? "" : await readCapped(res, maxBytes);
        // Retry only on 5xx / 429; 4xx is an answer, not a glitch.
        if ((res.status >= 500 || res.status === 429) && attempt < retries) {
          lastErr = `HTTP ${res.status}`;
          await sleep(400 * 2 ** attempt);
          break;
        }
        return { ok: res.ok, status: res.status, url: current, ms: Date.now() - started, headers: res.headers, text, hops };
      }
      if (hops.length > followRedirects) {
        return { ok: false, status: 0, url: current, ms: Date.now() - started, headers: null, text: "", error: "too many redirects", hops };
      }
    } catch (e) {
      lastErr = (e as Error).name === "AbortError" ? `timeout after ${timeoutMs} ms` : (e as Error).message;
      if (attempt < retries) await sleep(400 * 2 ** attempt);
    }
  }
  return { ok: false, status: 0, url, ms: Date.now() - started, headers: null, text: "", error: lastErr || "request failed", hops: [] };
}

/** Rejects private/loopback targets so the auditor cannot be used to probe internal networks. */
export function isPublicHttpUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
  // The URL parser has already normalised decimal, hex and octal IPv4 forms to dotted quads.
  if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^198\.1[89]\.|^(22[4-9]|2[3-5]\d)\./.test(h)) return false;
  // IPv6: loopback, unspecified, unique-local, link-local, and IPv4-mapped / NAT64 forms of any address.
  if (h === "[::1]" || h === "[::]" || /^\[(fc|fd|fe[89ab])/.test(h) || /^\[::ffff:/.test(h) || /^\[64:ff9b:/.test(h)) return false;
  return true;
}
