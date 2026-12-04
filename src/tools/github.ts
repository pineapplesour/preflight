// Repository collector. Uses the GitHub REST API when it can, and falls back
// to raw.githubusercontent.com (no API quota) when the API rate-limits us.

import { fetchText } from "../core/http";
import type { PageFetch } from "./fetcher";

export interface RepoFacts {
  owner: string;
  name: string;
  url: string;
  reachable: boolean;
  status: number;
  private: boolean | null;
  fork: boolean | null;
  defaultBranch: string | null;
  createdAt: string | null;
  pushedAt: string | null;
  licenseSpdx: string | null;
  description: string | null;
  languages: string[];
  files: string[] | null;
  filesTruncated: boolean;
  readme: string | null;
  readmePath: string | null;
  commitCount: number | null;
  firstCommitAt: string | null;
  lastCommitAt: string | null;
  /** Set when the API refused us and we degraded. */
  degraded: string | null;
  /** When these facts were read from GitHub (ISO). */
  collectedAt: string;
}

export interface RepoCache {
  get: (key: string) => Promise<RepoFacts | null>;
  put: (key: string, facts: RepoFacts) => Promise<void>;
}

export function parseRepoUrl(url: string): { owner: string; name: string } | null {
  const m = url.match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i);
  return m ? { owner: m[1], name: m[2] } : null;
}

/** Parse the `page=N` of rel="last" from a Link header (used to count commits with one request). */
export function lastPageFromLink(link: string | null): number | null {
  if (!link) return null;
  const m = link.match(/[?&]page=(\d+)[^>]*>;\s*rel="last"/);
  return m ? Number(m[1]) : null;
}

function apiHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

const isRateLimited = (status: number, text: string) => (status === 403 || status === 429) && /rate limit/i.test(text);

export async function collectRepo(url: string, fetchPage: PageFetch, token?: string, cache?: RepoCache): Promise<RepoFacts> {
  // With a token we have our own quota; without one, blocked calls go through the relay.
  const api_ = (u: string, o: Parameters<PageFetch>[1]) => (token ? fetchText(u, o) : fetchPage(u, o));
  const id = parseRepoUrl(url);
  if (!id) throw new Error(`not a GitHub repository URL: ${url}`);
  const facts: RepoFacts = {
    ...id,
    url: `https://github.com/${id.owner}/${id.name}`,
    reachable: false,
    status: 0,
    private: null,
    fork: null,
    defaultBranch: null,
    createdAt: null,
    pushedAt: null,
    licenseSpdx: null,
    description: null,
    languages: [],
    files: null,
    filesTruncated: false,
    readme: null,
    readmePath: null,
    commitCount: null,
    firstCommitAt: null,
    lastCommitAt: null,
    degraded: null,
    collectedAt: new Date().toISOString(),
  };
  const api = `https://api.github.com/repos/${id.owner}/${id.name}`;
  const h = apiHeaders(token);

  const meta = await api_(api, { headers: h, timeoutMs: 8000 });
  facts.status = meta.status;
  if (isRateLimited(meta.status, meta.text)) {
    facts.degraded = "GitHub API rate limit reached; used raw file fallback";
    return rawFallback(facts);
  }
  if (meta.status === 404) {
    // 404 from the API means private or missing; the public page tells us which is visible to judges.
    const page = await fetchText(facts.url, { method: "HEAD", timeoutMs: 6000 });
    facts.reachable = page.ok;
    return facts;
  }
  if (!meta.ok) {
    facts.degraded = `GitHub API answered ${meta.status || meta.error}`;
    return rawFallback(facts);
  }
  const m = JSON.parse(meta.text);
  facts.reachable = true;
  facts.private = Boolean(m.private);
  facts.fork = Boolean(m.fork);
  facts.defaultBranch = m.default_branch ?? null;
  facts.createdAt = m.created_at ?? null;
  facts.pushedAt = m.pushed_at ?? null;
  facts.licenseSpdx = m.license?.spdx_id && m.license.spdx_id !== "NOASSERTION" ? m.license.spdx_id : m.license ? "OTHER" : null;
  facts.description = m.description ?? null;
  if (m.language) facts.languages = [m.language];

  // The metadata call is cheap and always fresh; the rest is reused only while pushed_at is unchanged.
  const cacheKey = `${id.owner}/${id.name}@${facts.pushedAt}`.toLowerCase();
  const hit = facts.pushedAt ? await cache?.get(cacheKey) : null;
  if (hit) return { ...hit, collectedAt: hit.collectedAt };

  const branch = facts.defaultBranch ?? "HEAD";
  const [tree, readme, commits] = await Promise.all([
    api_(`${api}/git/trees/${encodeURIComponent(branch)}?recursive=1`, { headers: h, timeoutMs: 8000 }),
    api_(`${api}/readme`, { headers: { ...h, accept: "application/vnd.github.raw" }, timeoutMs: 8000, maxBytes: 200_000 }),
    api_(`${api}/commits?per_page=1&sha=${encodeURIComponent(branch)}`, { headers: h, timeoutMs: 8000 }),
  ]);

  if (tree.ok) {
    let t = tryJson(tree.text);
    if (!t) {
      // A huge repository's recursive tree is larger than the body cap: list the root only.
      const root = await api_(`${api}/git/trees/${encodeURIComponent(branch)}`, { headers: h, timeoutMs: 8000 });
      t = root.ok ? tryJson(root.text) : null;
      if (t) t.truncated = true;
    }
    if (t) {
      facts.files = (t.tree ?? []).filter((n: any) => n.type === "blob").map((n: any) => n.path as string).slice(0, 4000);
      facts.filesTruncated = Boolean(t.truncated);
    }
  }
  if (readme.ok) {
    facts.readme = readme.text;
    facts.readmePath = facts.files?.find((f) => /^readme(\.\w+)?$/i.test(f)) ?? "README";
  }
  if (commits.ok) {
    const list = tryJson(commits.text);
    facts.lastCommitAt = list?.[0]?.commit?.committer?.date ?? null;
    const last = lastPageFromLink(commits.headers?.get("link") ?? null);
    facts.commitCount = last ?? (Array.isArray(list) ? list.length : null);
    if (last && last > 1) {
      const first = await api_(`${api}/commits?per_page=1&page=${last}&sha=${encodeURIComponent(branch)}`, { headers: h, timeoutMs: 8000 });
      if (first.ok) facts.firstCommitAt = tryJson(first.text)?.[0]?.commit?.committer?.date ?? null;
    } else {
      facts.firstCommitAt = facts.lastCommitAt;
    }
  }
  if ([tree, readme, commits].some((r) => isRateLimited(r.status, r.text))) {
    facts.degraded = "GitHub API rate limit reached part-way; some repository facts are missing";
    if (!facts.readme) return rawFallback(facts);
  }
  if (!facts.degraded && facts.pushedAt) await cache?.put(cacheKey, facts);
  return facts;
}

async function rawFallback(facts: RepoFacts): Promise<RepoFacts> {
  const base = `https://raw.githubusercontent.com/${facts.owner}/${facts.name}/HEAD`;
  for (const name of ["README.md", "readme.md", "README.MD", "README"]) {
    const r = await fetchText(`${base}/${name}`, { timeoutMs: 6000, maxBytes: 200_000 });
    if (r.ok) {
      facts.readme = r.text;
      facts.readmePath = name;
      facts.reachable = true;
      facts.private = false;
      break;
    }
  }
  if (!facts.reachable) {
    const page = await fetchText(facts.url, { method: "HEAD", timeoutMs: 6000 });
    facts.reachable = page.ok;
    if (page.ok) facts.private = false;
  }
  const lic = await fetchText(`${base}/LICENSE`, { method: "HEAD", timeoutMs: 5000 });
  if (lic.ok) facts.licenseSpdx = "OTHER";
  return facts;
}

/** JSON.parse that returns null for a truncated or malformed body instead of throwing. */
function tryJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
