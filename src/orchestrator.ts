// The audit pipeline. Scout resolves links, then the rules agent and three
// collectors run in parallel, deterministic checkers decide what they can, the
// judge agent takes the rest, and the coach maps gaps onto the rubric.
// Every stage streams events and every stage can fail without killing the run.

import type { Env } from "./core/env";
import type { AgentName, AuditEvent, AuditInput, CheckResult, LlmCallRecord, ReportSummary, ResolvedLinks, RulesDigest } from "./core/types";
import { cacheGet, cachePut, reportId, sha256 } from "./core/cache";
import { isPublicHttpUrl } from "./core/http";
import { classifyLinks, isDevpostHackathon, isDevpostProject, parseDevpostProject, type DevpostProject } from "./tools/devpost";
import { collectRepo, parseRepoUrl, type RepoFacts } from "./tools/github";
import { probeSite, probeVideo, type SiteFacts, type VideoFacts } from "./tools/media";
import { runRulesAgent } from "./agents/rules";
import { makePageFetch } from "./tools/fetcher";
import { runJudge, type JudgeEvidence } from "./agents/judge";
import { makeJudgeTools } from "./tools/readers";
import { runCoach } from "./agents/coach";
import { buildEvidence, type Facts } from "./checks/evidence";
import { baselineChecks, runDeterministic } from "./checks/registry";

export type Emit = (ev: AuditEvent) => void | Promise<void>;

const RULES_TTL = 6 * 3600;
const REPO_TTL = 60 * 60;
const REPORT_TTL = 30 * 86400;
const DEDUPE_TTL = 15 * 60;
/** Bump when pipeline behaviour changes so stale replays are not served. */
export const PIPELINE_VERSION = "2026-12-05.13";

export class InputError extends Error {}

const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function validateInput(body: Record<string, unknown>): AuditInput {
  const input: AuditInput = {
    hackathonUrl: clean(body.hackathonUrl),
    projectUrl: clean(body.projectUrl),
    repoUrl: clean(body.repoUrl),
    siteUrl: clean(body.siteUrl),
    videoUrl: clean(body.videoUrl),
    rulesText: clean(body.rulesText),
    mode: body.mode === "screen" ? "screen" : "full",
  };
  if (input.rulesText && input.rulesText.length > 30_000) throw new InputError("rulesText is longer than 30,000 characters");
  for (const k of ["hackathonUrl", "projectUrl", "repoUrl", "siteUrl", "videoUrl"] as const) {
    const v = input[k];
    if (!v) continue;
    if (v.length > 400) throw new InputError(`${k} is too long`);
    if (!isPublicHttpUrl(v)) throw new InputError(`${k} must be a public http(s) URL`);
  }
  if (input.projectUrl && !isDevpostProject(input.projectUrl)) throw new InputError("projectUrl must look like https://devpost.com/software/<name>");
  if (input.repoUrl && !parseRepoUrl(input.repoUrl)) throw new InputError("repoUrl must be a github.com/<owner>/<repo> URL");
  if (!input.projectUrl && !input.hackathonUrl && !input.rulesText) throw new InputError("Give a Devpost project URL, or a hackathon URL (or pasted rules) plus your links.");
  if (!input.projectUrl && !input.repoUrl && !input.siteUrl && !input.videoUrl) throw new InputError("Add at least one of: repository, live URL, video.");
  return input;
}

export function summarize(checks: CheckResult[], mustIds: Set<string>): ReportSummary {
  const s: ReportSummary = { pass: 0, warn: 0, fail: 0, unknown: 0, manual: 0, mustFail: 0, mustUnverified: 0, ready: false };
  for (const c of checks) {
    s[c.verdict]++;
    if (!mustIds.has(c.requirementId)) continue;
    if (c.verdict === "fail") s.mustFail++;
    if (c.verdict === "unknown" || c.verdict === "manual") s.mustUnverified++;
  }
  // "Ready" means every mandatory item was actually verified, not merely "nothing failed".
  s.ready = checks.length > 0 && s.fail === 0 && s.mustUnverified === 0;
  return s;
}

export interface AuditOptions {
  store?: boolean;
  /** Called once a run is known to need fresh model work (not a replay). Return a message to refuse. */
  admit?: () => Promise<string | null>;
}

export async function runAudit(env: Env, input: AuditInput, emitOut: Emit, opts: AuditOptions = {}): Promise<void> {
  const log: LlmCallRecord[] = [];
  const fetchPage = makePageFetch(env);
  const events: AuditEvent[] = [];
  const emit = async (ev: AuditEvent) => {
    events.push(ev);
    await emitOut(ev);
  };

  // Identical requests within 15 minutes replay the stored report instead of spending model quota again.
  const dedupeKey = `audit:${PIPELINE_VERSION}:${await sha256(JSON.stringify(input))}`;
  let hadError = false;
  const prior = await cacheGet<{ id: string }>(env, dedupeKey);
  if (prior) {
    const stored = await cacheGet<{ events: AuditEvent[] }>(env, `report:${prior.id}`);
    if (stored) {
      await emitOut({ type: "step", agent: "report", status: "done", note: "Same inputs were audited in the last 15 minutes; replaying that report." });
      for (const ev of stored.events) await emitOut(ev);
      return;
    }
  }
  const refusal = await opts.admit?.();
  if (refusal) {
    await emitOut({ type: "fatal", message: refusal });
    return;
  }

  async function step<T>(agent: AgentName, fn: () => Promise<T>, note?: (v: T) => string | undefined): Promise<T | null> {
    const t0 = Date.now();
    await emit({ type: "step", agent, status: "start" });
    try {
      const v = await fn();
      await emit({ type: "step", agent, status: "done", ms: Date.now() - t0, note: note?.(v) });
      return v;
    } catch (e) {
      hadError = true;
      await emit({ type: "step", agent, status: "error", ms: Date.now() - t0, note: (e as Error).message.slice(0, 240) });
      return null;
    }
  }

  // ---- 1. scout: resolve every link we can from what the user gave ----
  const links: ResolvedLinks = {
    hackathonUrl: input.hackathonUrl ?? null,
    projectUrl: input.projectUrl ?? null,
    repoUrl: input.repoUrl ?? null,
    siteUrl: input.siteUrl ?? null,
    videoUrl: input.videoUrl ?? null,
    notes: [],
  };
  let project: DevpostProject | null = null;
  if (input.projectUrl) {
    project = await step(
      "scout",
      async () => {
        const page = await fetchPage(input.projectUrl!, { timeoutMs: 10_000, retries: 1 });
        if (!page.ok) throw new Error(`Devpost project page: ${page.error ?? `HTTP ${page.status}`}`);
        return parseDevpostProject(page.text);
      },
      (p) => `${p.links.length} link(s), ${p.videoUrl ? "1 video" : "no video"}, submitted to ${p.submittedTo.length} hackathon(s)`,
    );
    if (project) {
      const found = classifyLinks([...project.links, ...[...project.aboutText.matchAll(/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/g)].map((m) => m[0])]);
      if (!links.repoUrl && found.repo) (links.repoUrl = found.repo), links.notes.push("repository taken from the Devpost page");
      if (!links.siteUrl && found.site) (links.siteUrl = found.site), links.notes.push("live URL taken from the Devpost 'Try it out' links");
      if (!links.videoUrl && (project.videoUrl || found.video)) (links.videoUrl = project.videoUrl ?? found.video), links.notes.push("video taken from the Devpost page");
      if (!links.hackathonUrl && project.submittedTo.length) {
        links.hackathonUrl = project.submittedTo[0];
        links.notes.push(project.submittedTo.length > 1 ? `submitted to ${project.submittedTo.length} hackathons; auditing against the first` : "hackathon taken from 'Submitted to'");
      }
    }
  } else {
    await emit({ type: "step", agent: "scout", status: "skip", note: "no Devpost project URL; using the links as given" });
  }
  for (const k of ["repoUrl", "siteUrl", "videoUrl"] as const) {
    const v = links[k];
    if (v && !isPublicHttpUrl(v)) {
      links.notes.push(`${k} ${v} is not a public address and was ignored`);
      links[k] = null;
    }
  }
  if (links.repoUrl && !parseRepoUrl(links.repoUrl)) {
    links.notes.push(`repository link ${links.repoUrl} is not on github.com; repository checks are limited`);
  }
  await emit({ type: "links", links });

  // ---- 2. rules agent + collectors in parallel ----
  const rulesTask: Promise<RulesDigest | null> = links.hackathonUrl || input.rulesText
    ? step(
        "rules",
        async () => {
          const key = `rules:${PIPELINE_VERSION}:${await sha256(`${links.hackathonUrl ?? ""}|${input.rulesText ?? ""}`)}`;
          const hit = await cacheGet<RulesDigest>(env, key);
          if (hit) return hit;
          const d = await runRulesAgent(env, { hackathonUrl: links.hackathonUrl, rulesText: input.rulesText }, fetchPage, log);
          if (d.model) await cachePut(env, key, d, RULES_TTL);
          return d;
        },
        (d) => `${d.requirements.length} grounded requirement(s), ${d.rubric.length} rubric criteria${d.dropped.length ? `, ${d.dropped.length} dropped` : ""}${d.model ? "" : " (keyword fallback)"}`,
      )
    : emit({ type: "step", agent: "rules", status: "skip", note: "no hackathon URL" }).then(() => null);

  const repoParsed = links.repoUrl ? parseRepoUrl(links.repoUrl) : null;
  let repoError: string | null = null;
  const repoTask: Promise<RepoFacts | null> = repoParsed
    ? step(
        "repo",
        async () => {
          const r = await collectRepo(links.repoUrl!, fetchPage, env.GITHUB_TOKEN, {
            get: (k) => cacheGet<RepoFacts>(env, `repo:v2:${k}`),
            put: async (k, f) => void (await cachePut(env, `repo:v2:${k}`, f, REPO_TTL)),
          });
          return r;
        },
        (r) => (r.reachable ? `${r.files?.length ?? "?"} files, ${r.commitCount ?? "?"} commits${r.degraded ? " (degraded)" : ""}` : `not visible (HTTP ${r.status})`),
      ).then((r) => {
        if (!r) repoError = "Repository could not be inspected.";
        return r;
      })
    : emit({ type: "step", agent: "repo", status: "skip", note: links.repoUrl ? "not a GitHub URL" : "no repository link" }).then(() => null);

  const siteTask: Promise<SiteFacts | null> = links.siteUrl
    ? step("site", () => probeSite(links.siteUrl!), (s) => (s.ok ? `${s.status} in ${s.ms} ms` : `failed: ${s.error ?? s.status}`))
    : emit({ type: "step", agent: "site", status: "skip", note: "no live URL" }).then(() => null);

  const videoTask: Promise<VideoFacts | null> = links.videoUrl
    ? step("video", () => probeVideo(links.videoUrl!, fetchPage), (v) => (v.reachable ? `${v.provider}, ${v.durationSec ?? "?"} s` : `not viewable: ${v.note}`))
    : emit({ type: "step", agent: "video", status: "skip", note: "no video link" }).then(() => null);

  const [rules, repo, site, video] = await Promise.all([rulesTask, repoTask, siteTask, videoTask]);
  if (rules) await emit({ type: "rules", digest: rules });

  const facts: Facts = { repo, repoError, site, video, project, projectUrl: links.projectUrl, rules };
  const evidence = buildEvidence(facts);
  await emit({ type: "evidence", items: evidence });

  // ---- 3. checks: rules first, model only for the remainder ----
  const reqs = rules?.requirements ?? [];
  const t0 = Date.now();
  await emit({ type: "step", agent: "checks", status: "start" });
  const { decided, undecided } = runDeterministic(reqs, facts);
  await emit({ type: "check", results: decided });
  const baseline = baselineChecks(facts);
  await emit({ type: "baseline", items: baseline });
  await emit({ type: "step", agent: "checks", status: "done", ms: Date.now() - t0, note: `${decided.length} decided by rules, ${undecided.length} sent to the judge` });

  let judged: CheckResult[] = [];
  if (undecided.length) {
    // The judge reads full documents, wrapped as untrusted text, plus whatever its tools fetch.
    const judgeEvidence: JudgeEvidence[] = evidence.map((e) =>
      e.id === "E-readme" && repo?.readme ? { ...e, text: repo.readme } : e.id === "E-devpost" && project ? { ...e, text: project.aboutText } : e.id === "E-site" && site?.excerpt ? { ...e, text: site.excerpt } : e,
    );
    const outcome = await step(
      "judge",
      () => runJudge(env, undecided, judgeEvidence, makeJudgeTools(repo, site), log),
      (o) => `${o.results.length} verdict(s)${o.rounds > 1 ? `, read ${o.toolEvidence.length} more item(s) with tools` : ""}`,
    );
    if (outcome?.toolEvidence.length) {
      evidence.push(...outcome.toolEvidence.map(({ text, ...e }) => ({ ...e, detail: text ? `${e.detail} Begins: "${text.slice(0, 280).replace(/\s+/g, " ")}"` : e.detail })));
      await emit({ type: "evidence", items: evidence });
    }
    judged = outcome?.results ?? undecided.map((q) => ({ requirementId: q.id, verdict: "manual" as const, reason: "The judge stage failed; check by hand.", evidence: [], by: "none" as const }));
    await emit({ type: "check", results: judged });
  } else await emit({ type: "step", agent: "judge", status: "skip", note: "every requirement was decided by a rule" });

  const allChecks = [...decided, ...judged];

  // ---- 4. coach (full mode only) ----
  if (input.mode === "full" && rules?.rubric.length) {
    const coach = await step(
      "coach",
      () => runCoach(env, rules.rubric, { evidence, checks: allChecks, reqs, readme: repo?.readme ?? null, about: project?.aboutText ?? null }, log),
      (c) => (c ? `${c.reduce((n, x) => n + x.fixes.length, 0)} cited fix(es)` : "model unavailable"),
    );
    await emit({ type: "coach", items: coach ?? null, note: coach ? undefined : "The coach model was unavailable; the checklist above is complete without it." });
  } else await emit({ type: "step", agent: "coach", status: "skip", note: input.mode === "screen" ? "screening mode" : "no rubric found on the rules pages" });

  // ---- 5. report ----
  const summary = summarize(allChecks, new Set(reqs.filter((r) => r.level === "must").map((r) => r.id)));
  await emit({ type: "usage", calls: log });
  let id: string | null = null;
  if (opts.store !== false && env.PREFLIGHT_KV) {
    id = reportId();
    const finalEvent: AuditEvent = { type: "report", id, summary };
    const ok = await cachePut(env, `report:${id}`, { input, createdAt: new Date().toISOString(), events: [...events, finalEvent] }, REPORT_TTL);
    // Only clean runs are replayed; a run with a failed stage should be retried for real.
    if (ok && !hadError) await cachePut(env, dedupeKey, { id }, DEDUPE_TTL);
    if (!ok) id = null;
  }
  await emit({ type: "report", id, summary });
}

export { isDevpostHackathon };
