// Turns collector output into numbered evidence items. Every verdict in the
// report must point at one of these ids; that is what makes it auditable.

import type { Evidence, RulesDigest } from "../core/types";
import type { DevpostProject } from "../tools/devpost";
import type { RepoFacts } from "../tools/github";
import type { SiteFacts, VideoFacts } from "../tools/media";
import { clip } from "../tools/text";

export interface Facts {
  repo: RepoFacts | null;
  repoError: string | null;
  site: SiteFacts | null;
  video: VideoFacts | null;
  project: DevpostProject | null;
  projectUrl: string | null;
  rules: RulesDigest | null;
}

export const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function readmeHeadings(md: string): string[] {
  return [...md.matchAll(/^#{1,4}\s+(.+)$/gm)].map((m) => m[1].replace(/[#*`_]/g, "").trim()).slice(0, 40);
}

export function buildEvidence(f: Facts): Evidence[] {
  const ev: Evidence[] = [];
  const r = f.repo;
  if (r) {
    if (!r.reachable) ev.push({ id: "E-repo", kind: "repo", label: "Repository", url: r.url, detail: `Not visible to the public (HTTP ${r.status}). Judges cannot open it.` });
    else {
      ev.push({
        id: "E-repo",
        kind: "repo",
        label: "Repository",
        url: r.url,
        detail: [
          `${r.owner}/${r.name}`,
          r.private === false ? "public" : r.private ? "private" : "visibility unknown",
          r.fork ? "fork" : null,
          r.licenseSpdx ? `license ${r.licenseSpdx}` : "no license detected",
          r.createdAt ? `created ${r.createdAt}` : null,
          r.degraded,
        ]
          .filter(Boolean)
          .join(" · "),
      });
      if (r.files) {
        const top = new Set(r.files.map((p) => p.split("/")[0]));
        const notable = r.files.filter((p) => /(^|\/)(license|licence|notice|credits|architecture)[^/]*$/i.test(p) || /^\.github\/workflows\//.test(p)).slice(0, 8);
        ev.push({
          id: "E-tree",
          kind: "repo",
          label: "File tree",
          url: `${r.url}/tree/${r.defaultBranch ?? "HEAD"}`,
          detail: `${r.files.length}${r.filesTruncated ? "+" : ""} files. Top level: ${clip([...top].slice(0, 18).join(", "), 300)}.${notable.length ? ` Notable: ${notable.join(", ")}.` : ""}`,
        });
      }
      if (r.readme != null) {
        const heads = readmeHeadings(r.readme);
        ev.push({
          id: "E-readme",
          kind: "repo",
          label: r.readmePath ?? "README",
          url: `${r.url}#readme`,
          detail: `${r.readme.length.toLocaleString("en-US")} chars. Headings: ${clip(heads.join(" | ") || "(none)", 400)}`,
        });
      } else ev.push({ id: "E-readme", kind: "repo", label: "README", url: r.url, detail: "No README found." });
      if (r.commitCount != null || r.firstCommitAt) {
        ev.push({
          id: "E-commits",
          kind: "repo",
          label: "Commit history",
          url: `${r.url}/commits`,
          detail: `${r.commitCount ?? "?"} commits on ${r.defaultBranch ?? "default branch"}; first ${r.firstCommitAt ?? "?"}, last ${r.lastCommitAt ?? "?"}.`,
        });
      }
    }
  } else if (f.repoError) ev.push({ id: "E-repo", kind: "repo", label: "Repository", detail: f.repoError });

  const s = f.site;
  if (s) {
    ev.push({
      id: "E-site",
      kind: "site",
      label: "Live deployment",
      url: s.finalUrl,
      detail: s.ok
        ? `GET answered ${s.status} in ${s.ms} ms${s.hops.length ? ` after ${s.hops.length} redirect(s)` : ""}; ${s.https ? "HTTPS" : "plain HTTP"}; title "${clip(s.title ?? "", 80)}"; ${s.textChars.toLocaleString("en-US")} chars of visible text.${s.placeholder ? ` Looks like a placeholder: ${s.placeholder}.` : ""}${s.excerpt ? ` Visible text begins: "${clip(s.excerpt, 600)}"` : " The page renders its text with JavaScript, so no text was captured."}`
        : `Request failed: ${s.error ?? `HTTP ${s.status}`} after ${s.ms} ms.`,
    });
  }

  const v = f.video;
  if (v) {
    ev.push({
      id: "E-video",
      kind: "video",
      label: "Demo video",
      url: v.url,
      detail: v.reachable
        ? `${v.provider} "${clip(v.title ?? "", 90)}"${v.author ? ` by ${v.author}` : ""}; length ${v.durationSec != null ? fmtDuration(v.durationSec) : "unknown"}; publicly viewable.${v.note ? ` ${v.note}.` : ""}`
        : `Not viewable: ${v.note ?? `HTTP ${v.status}`}.`,
    });
  }

  const p = f.project;
  if (p && f.projectUrl) {
    ev.push({
      id: "E-devpost",
      kind: "devpost",
      label: "Devpost project page",
      url: f.projectUrl,
      detail: `"${p.title ?? "untitled"}": ${p.teamSize} team member(s), ${p.imageCount} gallery image(s), ${p.videoUrl ? "video embedded" : "no video embedded"}, ${p.links.length} "Try it out" link(s), built with ${p.builtWith.length} tag(s). Sections: ${clip(p.sections.join(" | ") || "(none)", 300)}.`,
    });
  }

  const h = f.rules?.hackathon;
  if (h?.start || h?.end) {
    ev.push({ id: "E-window", kind: "rules", label: "Event window", url: h.url, detail: `Event runs ${h.start ?? "?"} → ${h.end ?? "?"} (from the hackathon page's structured data).${h.deadlineText ? ` Page says "Deadline: ${h.deadlineText}".` : ""}` });
  }
  return ev;
}
