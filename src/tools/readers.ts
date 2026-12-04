// Tools the judge agent may call between its two rounds. Both are read-only,
// bounded, and restricted to the submission itself: a file that exists in the
// repository tree, or a path on the same origin as the live demo.

import type { JudgeEvidence, JudgeTools, ToolRequest } from "../agents/judge";
import { fetchText } from "../core/http";
import type { RepoFacts } from "./github";
import type { SiteFacts } from "./media";
import { clip } from "./text";

const MAX_CHARS = 12_000;
const CATALOG_FILES = 120;

/** Files worth offering first: docs, manifests, configs, then source. */
export function rankFiles(files: string[]): string[] {
  const score = (p: string) => {
    if (/node_modules|\.min\.|dist\/|build\/|vendor\/|\.lock$|lock\.json$|\.(png|jpe?g|gif|svg|ico|woff2?|ttf|mp4|webm|pdf|zip)$/i.test(p)) return 9;
    if (/\.md$/i.test(p)) return 0;
    if (/(^|\/)(package\.json|pyproject\.toml|requirements\.txt|cargo\.toml|go\.mod|wrangler\.toml|dockerfile|docker-compose\.ya?ml|vercel\.json|netlify\.toml)$/i.test(p)) return 1;
    if (/\.(json|ya?ml|toml)$/i.test(p)) return 2;
    if (p.split("/").length <= 2) return 3;
    return 4;
  };
  return files.filter((p) => score(p) < 9).sort((a, b) => score(a) - score(b) || a.length - b.length);
}

export function makeJudgeTools(repo: RepoFacts | null, site: SiteFacts | null): JudgeTools | null {
  const files = repo?.reachable && repo.files ? rankFiles(repo.files) : [];
  const origin = site?.ok ? new URL(site.finalUrl).origin : null;
  if (!files.length && !origin) return null;
  const catalog = [
    files.length ? `- repo_file: arg = a path from this list (${files.length > CATALOG_FILES ? `first ${CATALOG_FILES} of ${files.length}` : files.length} files):\n  ${files.slice(0, CATALOG_FILES).join(", ")}` : "",
    origin
      ? `- site_path: arg = a path on ${origin}${site?.paths?.length ? `. The home page links to: ${site.paths.slice(0, 40).join(", ")}` : `, e.g. "/about"`}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const allowed = new Set(repo?.files ?? []);
  const run = async (reqs: ToolRequest[]): Promise<JudgeEvidence[]> => {
    const seen = new Set<string>();
    const jobs = reqs
      .filter((r) => {
        const k = `${r.tool}:${r.arg}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map(async (r, i): Promise<JudgeEvidence | null> => {
        if (r.tool === "repo_file" && repo && allowed.has(r.arg)) {
          const branch = repo.defaultBranch ?? "HEAD";
          const raw = `https://raw.githubusercontent.com/${repo.owner}/${repo.name}/${encodeURIComponent(branch)}/${r.arg.split("/").map(encodeURIComponent).join("/")}`;
          const res = await fetchText(raw, { timeoutMs: 6000, maxBytes: 60_000 });
          return {
            id: `E-file-${i + 1}`,
            kind: "repo",
            label: r.arg,
            url: `${repo.url}/blob/${branch}/${r.arg}`,
            detail: res.ok ? `Read by the judge for ${r.for || "a requirement"}: ${res.text.length.toLocaleString("en-US")} chars.` : `Could not read (${res.error ?? `HTTP ${res.status}`}).`,
            text: res.ok ? clip(res.text, MAX_CHARS) : undefined,
          };
        }
        if (r.tool === "site_path" && origin) {
          // Accept "/x", "x" or a full URL, but only on the demo's own origin.
          let url: URL;
          try {
            url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(r.arg) || r.arg.startsWith("//") ? r.arg : `/${r.arg.replace(/^\/+/, "")}`, origin);
          } catch {
            return null;
          }
          if (url.origin !== origin) return null;
          const res = await fetchText(url.toString(), { timeoutMs: 8000, maxBytes: 200_000 });
          const isHtml = /<html|<body|<!doctype/i.test(res.text.slice(0, 500));
          const text = isHtml
            ? res.text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
            : res.text;
          return {
            id: `E-page-${i + 1}`,
            kind: "site",
            label: url.pathname,
            url: url.toString(),
            detail: `Read by the judge for ${r.for || "a requirement"}: GET answered ${res.status || res.error}${res.ok ? `, ${text.length.toLocaleString("en-US")} chars of ${isHtml ? "visible text" : "content"}` : ""}.`,
            text: res.ok ? clip(text, MAX_CHARS) : undefined,
          };
        }
        return null; // not on the allowlist: silently refused, the judge then decides without it
      });
    return (await Promise.all(jobs)).filter((x): x is JudgeEvidence => x !== null);
  };
  return { catalog, run };
}
