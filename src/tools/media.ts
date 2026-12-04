// Live-site and demo-video probes.

import { fetchText } from "../core/http";
import { decodeEntities } from "./text";
import type { PageFetch } from "./fetcher";

export interface SiteFacts {
  url: string;
  finalUrl: string;
  ok: boolean;
  status: number;
  ms: number;
  https: boolean;
  title: string | null;
  bytes: number;
  textChars: number;
  hops: string[];
  error: string | null;
  placeholder: string | null;
  /** First visible text of the page, so the judge can see what the demo actually shows. */
  excerpt: string;
  /** Same-origin paths the home page links to (so the judge can ask for the right one). */
  paths?: string[];
}

const PLACEHOLDER_TITLES = /^(vite \+ (react|vue|ts)|react app|create next app|welcome to nginx!?|index of \/|document|my app|untitled)$/i;

export async function probeSite(url: string): Promise<SiteFacts> {
  const r = await fetchText(url, { timeoutMs: 10_000, retries: 1, maxBytes: 600_000 });
  const title = r.text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1];
  const bodyText = r.text
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleanTitle = title ? decodeEntities(title).trim() : null;
  let placeholder: string | null = null;
  if (cleanTitle && PLACEHOLDER_TITLES.test(cleanTitle)) placeholder = `default template title "${cleanTitle}"`;
  else if (/parked|this domain is for sale|site not found|deployment not found|there isn't a github pages site here/i.test(bodyText.slice(0, 3000)))
    placeholder = "page looks like a parked or missing deployment";
  return {
    url,
    finalUrl: r.url,
    ok: r.ok,
    status: r.status,
    ms: r.ms,
    https: r.url.startsWith("https://"),
    title: cleanTitle,
    bytes: r.text.length,
    textChars: bodyText.length,
    hops: r.hops,
    error: r.error ?? null,
    placeholder,
    excerpt: bodyText.slice(0, 1500),
    paths: sameOriginPaths(r.text, r.url || url),
  };
}

export interface VideoFacts {
  url: string;
  provider: "youtube" | "vimeo" | "loom" | "other";
  id: string | null;
  reachable: boolean;
  status: number;
  title: string | null;
  author: string | null;
  durationSec: number | null;
  note: string | null;
}

export function parseVideoUrl(url: string): { provider: VideoFacts["provider"]; id: string | null } {
  const yt = url.match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/i);
  if (yt) return { provider: "youtube", id: yt[1] };
  const vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vm) return { provider: "vimeo", id: vm[1] };
  const lm = url.match(/loom\.com\/(?:share|embed)\/([\w]+)/i);
  if (lm) return { provider: "loom", id: lm[1] };
  return { provider: "other", id: null };
}

/** "PT2M5S" -> 125 */
export function isoDurationToSec(iso: string): number | null {
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Math.round(Number(m[3] ?? 0));
}

export async function probeVideo(url: string, fetchPage: PageFetch): Promise<VideoFacts> {
  const { provider, id } = parseVideoUrl(url);
  const facts: VideoFacts = { url, provider, id, reachable: false, status: 0, title: null, author: null, durationSec: null, note: null };
  // A YouTube link without a video id (a channel, @handle or playlist page) embeds as a broken player.
  if (provider === "other" && /youtu\.?be/i.test(url)) {
    facts.provider = "youtube";
    facts.note = /\/@|\/channel\/|\/c\//.test(url) ? "the link points to a YouTube channel, not a video" : "the link is not a YouTube video URL";
    return facts;
  }
  if (provider === "youtube" && id) {
    const watch = `https://www.youtube.com/watch?v=${id}`;
    const o = await fetchText(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, { timeoutMs: 6000 });
    facts.status = o.status;
    if (o.ok) {
      const j = JSON.parse(o.text);
      facts.reachable = true;
      facts.title = j.title ?? null;
      facts.author = j.author_name ?? null;
    } else {
      facts.note = o.status === 401 || o.status === 403 ? "video is private or embedding is disabled" : o.status === 404 || o.status === 400 ? "video not found" : `oEmbed failed (${o.status || o.error})`;
    }
    if (facts.reachable) {
      // Duration is not in oEmbed; the watch page carries it in its player config / microdata.
      // From Workers the watch page often comes back as a consent/limited page without it, so retry via the relay.
      const readLen = (html: string) => {
        const secs = html.match(/"lengthSeconds":"(\d+)"/)?.[1];
        const iso = html.match(/itemprop="duration" content="(PT[^"]+)"/)?.[1];
        return secs ? Number(secs) : iso ? isoDurationToSec(iso) : null;
      };
      const page = await fetchPage(watch, { timeoutMs: 8000, maxBytes: 1_500_000, headers: { "accept-language": "en-US,en;q=0.8" } });
      facts.durationSec = readLen(page.text);
      if (facts.durationSec == null && page.via === "direct") {
        const again = await fetchPage(watch, { timeoutMs: 12_000, maxBytes: 1_500_000, preferRelay: true });
        if (again.via === "relay") facts.durationSec = readLen(again.text);
      }
      if (facts.durationSec == null) facts.note = "could not read the video length from YouTube";
    }
    return facts;
  }
  if (provider === "vimeo" && id) {
    const o = await fetchText(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(`https://vimeo.com/${id}`)}`, { timeoutMs: 6000 });
    facts.status = o.status;
    if (o.ok) {
      const j = JSON.parse(o.text);
      facts.reachable = true;
      facts.title = j.title ?? null;
      facts.author = j.author_name ?? null;
      facts.durationSec = typeof j.duration === "number" ? j.duration : null;
    } else facts.note = `Vimeo oEmbed answered ${o.status || o.error}`;
    return facts;
  }
  const r = await fetchText(url, { timeoutMs: 8000, maxBytes: 200_000 });
  facts.status = r.status;
  facts.reachable = r.ok;
  facts.title = r.text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? null;
  facts.note = "length unknown for this video host";
  return facts;
}

/** Paths on the same origin that the page links to via href/src, without query, at most 40. */
export function sameOriginPaths(html: string, base: string): string[] {
  let origin: string;
  try {
    origin = new URL(base).origin;
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const m of html.matchAll(/\b(?:href|src)\s*=\s*["']([^"'#]+)["']/gi)) {
    try {
      const u = new URL(m[1], base);
      if (u.origin !== origin || u.pathname === "/") continue;
      out.add(u.pathname);
    } catch {
      /* ignore malformed links */
    }
    if (out.size >= 40) break;
  }
  return [...out];
}
