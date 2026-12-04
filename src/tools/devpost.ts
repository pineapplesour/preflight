// Devpost-specific parsing: hackathon pages (dates from JSON-LD) and project
// pages (links, video, team, sections). Pure functions over HTML so they are unit-tested.

import { decodeEntities } from "./text";

export interface HackathonMeta {
  name: string | null;
  start: string | null;
  end: string | null;
  deadlineText: string | null;
}

export function isDevpostHackathon(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h.endsWith(".devpost.com") && h !== "www.devpost.com" && h !== "devpost.com" && h !== "info.devpost.com";
  } catch {
    return false;
  }
}

export function isDevpostProject(url: string): boolean {
  return /^https?:\/\/(www\.)?devpost\.com\/software\/[a-z0-9-]+/i.test(url);
}

/** Rules live on /rules for Devpost; we also read the overview (rubric, requirements). */
export function hackathonPages(url: string): string[] {
  const u = new URL(url);
  if (isDevpostHackathon(url)) return [`${u.origin}/`, `${u.origin}/rules`];
  return [url];
}

export function parseHackathonMeta(html: string): HackathonMeta {
  const meta: HackathonMeta = { name: null, start: null, end: null, deadlineText: null };
  const ld = html.match(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/i);
  if (ld) {
    try {
      const j = JSON.parse(ld[1]);
      const ev = Array.isArray(j) ? j.find((x) => x?.startDate) : j;
      meta.name = ev?.name ?? null;
      meta.start = ev?.startDate ?? null;
      meta.end = ev?.endDate ?? null;
    } catch {
      /* malformed JSON-LD: fall through to text */
    }
  }
  const dl = html.match(/Deadline:\s*([^<]{4,60})/);
  if (dl) meta.deadlineText = decodeEntities(dl[1]).replace(/\s+/g, " ").trim();
  if (!meta.name) {
    const t = html.match(/<title>([^<]+)<\/title>/i);
    if (t) meta.name = decodeEntities(t[1]).split("|")[0].trim();
  }
  return meta;
}

export interface DevpostProject {
  title: string | null;
  tagline: string | null;
  links: string[];
  videoUrl: string | null;
  builtWith: string[];
  submittedTo: string[];
  teamSize: number;
  imageCount: number;
  sections: string[];
  aboutText: string;
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`, "i"));
  return m ? decodeEntities(m[1]) : null;
}

export function parseDevpostProject(html: string): DevpostProject {
  const title = html.match(/<h1[^>]*id="app-title"[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? html.match(/<meta property="og:title" content="([^"]*)"/i)?.[1] ?? null;
  const tagline = html.match(/<meta property="og:description" content="([^"]*)"/i)?.[1] ?? null;

  const linksBlock = html.match(/data-role="software-urls"[\s\S]*?<\/ul>/i)?.[0] ?? "";
  const links = [...linksBlock.matchAll(/<a\b[^>]*href="([^"]+)"/gi)].map((m) => decodeEntities(m[1]));

  let videoUrl: string | null = null;
  const iframe = html.match(/<iframe\b[^>]*class="video-embed"[^>]*>/i)?.[0] ?? html.match(/<iframe\b[^>]*src="[^"]*(youtube|vimeo)[^"]*"[^>]*>/i)?.[0];
  if (iframe) {
    const src = attr(iframe, "src") ?? "";
    const yt = src.match(/youtube(?:-nocookie)?\.com\/embed\/([\w-]{6,})/);
    const vm = src.match(/player\.vimeo\.com\/video\/(\d+)/);
    videoUrl = yt ? `https://www.youtube.com/watch?v=${yt[1]}` : vm ? `https://vimeo.com/${vm[1]}` : src.startsWith("//") ? `https:${src}` : src || null;
  }

  const builtBlock = html.match(/id="built-with"[\s\S]*?<\/ul>/i)?.[0] ?? "";
  const builtWith = [...builtBlock.matchAll(/class="cp-tag[^"]*">(?:<a[^>]*>)?([^<]+)/gi)].map((m) => decodeEntities(m[1]).trim());

  const subBlock = html.match(/id="submissions"[\s\S]*?<\/ul>/i)?.[0] ?? "";
  const submittedTo = [...new Set([...subBlock.matchAll(/href="(https:\/\/[a-z0-9-]+\.devpost\.com\/?)"/gi)].map((m) => m[1].replace(/\/?$/, "/")))];

  const teamSize = (html.match(/class="software-team-member"/g) ?? []).length;
  const imageCount = (html.match(/class="software_photo_image/g) ?? []).length;

  const detailsStart = html.search(/id="app-details-left"/i);
  const details = detailsStart >= 0 ? html.slice(detailsStart, html.indexOf('id="built-with"', detailsStart) > 0 ? html.indexOf('id="built-with"', detailsStart) : detailsStart + 60000) : "";
  const sections = [...details.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, "")).trim()).filter(Boolean);
  const aboutText = decodeEntities(
    details
      .replace(/<(script|style|iframe)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<h2[^>]*>/gi, "\n## ")
      .replace(/<\/?(p|li|div|br)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 8000);

  return {
    title: title ? decodeEntities(title.replace(/<[^>]+>/g, "")).trim() : null,
    tagline: tagline ? decodeEntities(tagline) : null,
    links,
    videoUrl,
    builtWith,
    submittedTo,
    teamSize,
    imageCount,
    sections,
    aboutText,
  };
}

/** Pick repo / live site from a list of free-form links. */
export function classifyLinks(links: string[]): { repo: string | null; site: string | null; video: string | null } {
  let repo: string | null = null;
  let site: string | null = null;
  let video: string | null = null;
  for (const l of links) {
    if (!repo && /^https?:\/\/(www\.)?github\.com\/[\w.-]+\/[\w.-]+/i.test(l)) repo = l;
    else if (!video && /youtu\.?be|vimeo\.com|loom\.com/i.test(l)) video = l;
    else if (!site && /^https?:\/\//.test(l) && !/devpost\.com|github\.com|gitlab\.com|figma\.com|docs\.google\.com|drive\.google\.com/i.test(l)) site = l;
  }
  return { repo, site, video };
}

/** Project URLs from a hackathon gallery page. */
export function parseGallery(html: string): string[] {
  const urls = [...html.matchAll(/href="(https:\/\/devpost\.com\/software\/[a-z0-9-]+)"/gi)].map((m) => m[1]);
  return [...new Set(urls)].filter((u) => !u.endsWith("/software/new"));
}
