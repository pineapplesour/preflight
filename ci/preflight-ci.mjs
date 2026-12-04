#!/usr/bin/env node
// Run a Preflight audit from CI and fail the job when a mandatory requirement fails.
// No dependencies (Node 20+). Inputs come from environment variables:
//   PREFLIGHT_PROJECT_URL  Devpost project URL, or
//   PREFLIGHT_HACKATHON_URL + PREFLIGHT_REPO_URL [+ PREFLIGHT_SITE_URL, PREFLIGHT_VIDEO_URL]
//   PREFLIGHT_FAIL_ON      "must" (default): fail on a mandatory fail; "any": on any fail; "never"
//   PREFLIGHT_API          default https://preflight-audit.pages.dev
// Writes a Markdown summary to $GITHUB_STEP_SUMMARY when it is set.
import { appendFileSync } from "node:fs";

const env = process.env;
const api = (env.PREFLIGHT_API || "https://preflight-audit.pages.dev").replace(/\/$/, "");
const body = {
  projectUrl: env.PREFLIGHT_PROJECT_URL || undefined,
  hackathonUrl: env.PREFLIGHT_HACKATHON_URL || undefined,
  repoUrl: env.PREFLIGHT_REPO_URL || undefined,
  siteUrl: env.PREFLIGHT_SITE_URL || undefined,
  videoUrl: env.PREFLIGHT_VIDEO_URL || undefined,
  mode: "screen",
};
const failOn = env.PREFLIGHT_FAIL_ON || "must";

const res = await fetch(`${api}/api/audit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
if (!res.ok || !res.body) {
  console.error(`Preflight refused the request: HTTP ${res.status} ${await res.text()}`);
  process.exit(2);
}

const state = { reqs: new Map(), checks: new Map(), report: null, fatal: null };
const dec = new TextDecoder();
let buf = "";
for await (const chunk of res.body) {
  buf += dec.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const block = buf.slice(0, i);
    buf = buf.slice(i + 2);
    const line = block.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    const ev = JSON.parse(line.slice(6));
    if (ev.type === "step" && ev.status !== "start") console.log(`  ${ev.agent.padEnd(7)} ${ev.status}${ev.note ? ` - ${ev.note}` : ""}`);
    if (ev.type === "rules") for (const q of ev.digest.requirements) state.reqs.set(q.id, q);
    if (ev.type === "check") for (const c of ev.results) state.checks.set(c.requirementId, c);
    if (ev.type === "report") state.report = ev;
    if (ev.type === "fatal") state.fatal = ev.message;
  }
}

if (state.fatal || !state.report) {
  console.error(`Preflight did not finish: ${state.fatal ?? "stream ended early"}`);
  process.exit(2);
}
const s = state.report.summary;
const link = state.report.id ? `${api}/?r=${state.report.id}` : "(not stored)";
const rows = [...state.checks.values()].filter((c) => c.verdict !== "pass");
const md = [
  `### Preflight: ${s.mustFail ? `${s.mustFail} mandatory item(s) fail` : s.ready ? "ready" : "not verified yet"}`,
  `${s.fail} fail · ${s.warn} warn · ${s.manual + s.unknown} by hand · ${s.pass} pass - [full report](${link})`,
  "",
  ...rows.map((c) => {
    const q = state.reqs.get(c.requirementId);
    return `- **${c.verdict}**${q?.level === "must" ? " (must)" : ""} ${q?.text ?? c.requirementId}: ${c.reason}${c.fix ? ` Fix: ${c.fix}` : ""}`;
  }),
].join("\n");
console.log(`\n${md}`);
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${md}\n`);

const failed = failOn === "any" ? s.fail > 0 : failOn === "must" ? s.mustFail > 0 : false;
process.exit(failed ? 1 : 0);
