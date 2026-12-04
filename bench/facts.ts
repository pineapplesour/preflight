// Fact-accuracy benchmark: Preflight's collectors vs. independent tools, on real Devpost projects.
// No model calls. For each project, Preflight's own code (Devpost parser, link classifier,
// GitHub collector, site and video probes) produces facts; the reference answers come from
// different tools: `gh api` for the repository, `yt-dlp` for the video, `curl` for the site.
//
// usage: GITHUB_TOKEN=$(gh auth token) npx tsx bench/facts.ts bench/projects.txt > bench/RESULTS.md
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fetchText } from "../src/core/http";
import type { PageFetch } from "../src/tools/fetcher";
import { classifyLinks, parseDevpostProject } from "../src/tools/devpost";
import { collectRepo } from "../src/tools/github";
import { probeSite, probeVideo } from "../src/tools/media";

const sh = (cmd: string, args: string[], timeout = 60_000) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e: any) {
    return { error: String(e.stdout ?? e.message).slice(0, 200) } as const;
  }
};

// Devpost and YouTube watch pages refuse plain server fetches, so the benchmark uses curl for
// them, as the production relay does. Everything else goes through Preflight's own fetchText.
const fetchPage: PageFetch = async (url, opts) => {
  if (/^https:\/\/([a-z0-9-]+\.)?devpost\.com\/|^https:\/\/www\.youtube\.com\/watch/.test(url)) {
    const t0 = Date.now();
    const out = sh("curl", ["-sL", "--max-time", "15", "-H", "accept-language: en-US,en;q=0.8", "-w", "\n%{http_code}", url]);
    const s = typeof out === "string" ? out : "";
    const i = s.lastIndexOf("\n");
    const status = Number(s.slice(i + 1)) || 0;
    return { ok: status >= 200 && status < 300, status, url, ms: Date.now() - t0, headers: null, text: s.slice(0, i), hops: [], via: "relay" };
  }
  return { ...(await fetchText(url, opts)), via: "direct" };
};

type Row = { project: string; field: string; preflight: string; reference: string; agree: boolean };
const rows: Row[] = [];
const add = (project: string, field: string, preflight: unknown, reference: unknown, agree?: boolean) =>
  rows.push({ project, field, preflight: String(preflight), reference: String(reference), agree: agree ?? String(preflight) === String(reference) });

const urls = readFileSync(process.argv[2], "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
for (const url of urls) {
  const name = url.split("/").pop()!;
  try {
    await benchOne(url, name);
  } catch (e) {
    add(name, "audit completed", "crashed: " + String(e).slice(0, 80), "-", false);
  }
}

async function benchOne(url: string, name: string) {
  const page = await fetchPage(url);
  if (!page.ok) {
    console.error(`skip ${name}: devpost ${page.status}`);
    return;
  }
  const proj = parseDevpostProject(page.text);
  const links = classifyLinks(proj.links);
  const video = proj.videoUrl ?? links.video;
  console.error(`${name}: repo=${links.repo} site=${links.site} video=${video}`);

  if (links.repo) {
    const r = await collectRepo(links.repo, fetchPage, process.env.GITHUB_TOKEN);
    const m = links.repo.match(/github\.com\/([^/]+)\/([^/#?]+)/);
    const ref = m ? sh("gh", ["api", `repos/${m[1]}/${m[2].replace(/\.git$/, "")}`, "--jq", "[.private, (.license.spdx_id // \"none\")] | @tsv"]) : { error: "not a github url" };
    const [refPrivate, refLicense] = typeof ref === "string" ? ref.split("\t") : ["missing", "-"];
    add(name, "repo reachable", r.reachable, refPrivate === "false");
    if (r.reachable && refPrivate === "false") {
      const pl = r.licenseSpdx ?? (r.files?.some((f) => /^(license|licence|copying)(\.\w+)?$/i.test(f)) ? "file" : "none");
      const rl = refLicense === "none" ? "none" : refLicense;
      // A LICENSE file GitHub cannot classify shows as NOASSERTION there and as "file" here.
      add(name, "license present", pl !== "none", rl !== "none");
    }
  }
  if (links.site) {
    const s = await probeSite(links.site);
    const code = sh("curl", ["-sL", "-o", "/dev/null", "--max-time", "15", "-w", "%{http_code}", links.site]);
    add(name, "site answers 2xx", s.ok, typeof code === "string" && /^2/.test(code));
  }
  if (video) {
    const v = await probeVideo(video, fetchPage);
    // A channel or playlist link is not a video, whatever it contains.
    const single = /youtube\.com\/watch\?|youtu\.be\/|youtube\.com\/(shorts|embed|live)\/[\w-]{11}|vimeo\.com\/\d+/.test(video);
    const dur = single ? sh("yt-dlp", ["--skip-download", "--no-warnings", "--playlist-items", "1", "--print", "duration", video], 90_000) : { error: "not a single video" };
    // yt-dlp is sometimes refused by YouTube from this machine; then the player's own status decides.
    let refOk = typeof dur === "string" && /^\d+/.test(dur);
    if (!refOk && single) {
      const html = sh("curl", ["-sL", "--max-time", "15", "-H", "accept-language: en-US", video]);
      refOk = typeof html === "string" && /"playabilityStatus":\{"status":"OK"/.test(html);
    }
    add(name, "video viewable", v.reachable, refOk);
    if (v.reachable && typeof dur === "string" && /^\d+/.test(dur)) {
      const d = Math.round(Number(dur));
      add(name, "video length (s)", v.durationSec ?? "unknown", d, v.durationSec != null && Math.abs(v.durationSec - d) <= 1);
    }
  }
}

const fields = [...new Set(rows.map((r) => r.field))];
const out: string[] = [
  "# Fact-accuracy benchmark",
  "",
  `Run ${new Date().toISOString().slice(0, 10)} on ${urls.length} public Devpost projects (\`bench/projects.txt\`). Preflight's collectors vs. independent tools: \`gh api\` (repository), \`curl\` (site), \`yt-dlp\` (video; when yt-dlp is refused, the YouTube player's own playability status). No model calls.`,
  "",
  "| Fact | Agree | Checked | Reference true / false |",
  "| --- | --- | --- | --- |",
  ...fields.map((f) => {
    const rs = rows.filter((r) => r.field === f);
    const tf = f.includes("length") ? "-" : `${rs.filter((r) => r.reference === "true").length} / ${rs.filter((r) => r.reference === "false").length}`;
    return `| ${f} | ${rs.filter((r) => r.agree).length} | ${rs.length} | ${tf} |`;
  }),
  "",
  "## Disagreements",
  "",
  ...(rows.some((r) => !r.agree) ? ["| Project | Fact | Preflight | Reference |", "| --- | --- | --- | --- |", ...rows.filter((r) => !r.agree).map((r) => `| ${r.project} | ${r.field} | ${r.preflight} | ${r.reference} |`)] : ["None."]),
  "",
  "## All rows",
  "",
  "| Project | Fact | Preflight | Reference |",
  "| --- | --- | --- | --- |",
  ...rows.map((r) => `| ${r.project} | ${r.field} | ${r.preflight} | ${r.reference} |`),
];
console.log(out.join("\n"));
