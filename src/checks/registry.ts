// Deterministic checkers, one per topic. They answer from collected facts
// only. Returning null means "a rule cannot decide this" and the requirement
// goes to the judge agent instead.

import type { BaselineItem, CheckResult, Requirement, Topic, Verdict } from "../core/types";
import { fmtDuration, readmeHeadings, type Facts } from "./evidence";

type Checker = (req: Requirement, f: Facts) => Omit<CheckResult, "requirementId" | "by"> | null;

const r = (verdict: Verdict, reason: string, evidence: string[], fix?: string) => ({ verdict, reason, evidence, fix });

const hasHeading = (md: string, re: RegExp) => readmeHeadings(md).some((h) => re.test(h));
const fileMatch = (f: Facts, re: RegExp) => f.repo?.files?.some((p) => re.test(p)) ?? false;

/** For checks that need code: no link at all means "can't tell", a private repo means "fail". */
function noRepo(f: Facts) {
  if (!f.repo) return r("unknown", f.repoError ?? "No repository link was found in the inputs or on the Devpost page, so this cannot be checked from code.", f.repoError ? ["E-repo"] : [], "Add the repository link and re-run.");
  if (!f.repo.reachable) return r("fail", "The repository is private or missing, so judges cannot open it.", ["E-repo"], "Make the repository public, then re-run.");
  return null;
}

export const CHECKERS: Partial<Record<Topic, Checker>> = {
  repo_public(_q, f) {
    if (!f.repo) return r("fail", f.repoError ?? "No repository link was found in the inputs or on the Devpost page.", f.repoError ? ["E-repo"] : [], "Add a public GitHub repository link to the submission.");
    return noRepo(f) ?? r("pass", `Public repository ${f.repo!.owner}/${f.repo!.name} is reachable.`, ["E-repo"]);
  },

  license(_q, f) {
    const miss = noRepo(f);
    if (miss) return miss;
    if (f.repo!.licenseSpdx) return r("pass", `License detected (${f.repo!.licenseSpdx}).`, ["E-repo"]);
    if (fileMatch(f, /^(license|licence|copying)(\.\w+)?$/i)) return r("pass", "A LICENSE file is at the repository root.", ["E-tree"]);
    return r("fail", "No license file or license metadata was found.", ["E-repo", ...(f.repo!.files ? ["E-tree"] : [])], "Add a LICENSE file (e.g. MIT) at the repository root.");
  },

  readme_setup(_q, f) {
    const miss = noRepo(f);
    if (miss) return miss;
    const md = f.repo!.readme;
    if (!md) return r("fail", "The repository has no README.", ["E-readme"], "Add a README with what the project does and how to run it.");
    const setup = hasHeading(md, /install|setup|set up|getting started|quick ?start|run(ning)?( it| locally)?|usage|develop/i);
    const code = /```[\s\S]*?(npm|pnpm|yarn|pip|uv|docker|make|cargo|go run|python|node|bun|wrangler)[\s\S]*?```/i.test(md);
    if (setup && code) return r("pass", "README has a setup/run section with commands.", ["E-readme"]);
    if (setup || code) return r("warn", setup ? "README has a setup heading but no runnable commands." : "README shows commands but no clear setup section.", ["E-readme"], "Add a 'Run it locally' section with copy-pasteable commands.");
    return r("fail", "README has no setup or run instructions.", ["E-readme"], "Add a 'Run it locally' section with copy-pasteable commands.");
  },

  architecture_doc(_q, f) {
    const md = f.repo?.readme ?? "";
    const file = fileMatch(f, /(^|\/)architecture[^/]*\.(md|png|svg|mmd)$/i);
    const head = md && hasHeading(md, /architecture|system design|how it works|design/i);
    const diagram = /```mermaid|!\[[^\]]*(architecture|diagram)[^\]]*\]/i.test(md);
    if ((head || file) && (diagram || file)) return r("pass", "Architecture is documented with a section and a diagram or dedicated file.", file ? ["E-tree", "E-readme"] : ["E-readme"]);
    if (head || file) return r("warn", "Architecture is described in text but there is no diagram.", ["E-readme"], "Add a short diagram (a Mermaid block renders on GitHub).");
    const about = f.project?.aboutText ?? "";
    if (/architecture|pipeline|orchestrat/i.test(about)) return r("warn", "Architecture is only mentioned on the Devpost page, not in the repository.", ["E-devpost"], "Add an 'Architecture' section to the README.");
    return null; // let the judge read the README
  },

  third_party_credit(_q, f) {
    const miss = noRepo(f);
    if (miss) return miss;
    const md = f.repo!.readme ?? "";
    if (hasHeading(md, /credit|acknowledg|third[- ]party|attribution|built with|dependencies|open[- ]source (used|components)/i) || fileMatch(f, /^(notice|credits|third_party|thirdparty)[^/]*$/i))
      return r("pass", "README or a NOTICE/CREDITS file lists third-party components.", ["E-readme"]);
    return r("warn", "No credits / third-party section was found.", ["E-readme"], "Add a 'Credits' section listing libraries, APIs, models and assets you used.");
  },

  demo_video(q, f) {
    const v = f.video;
    // Rules about what the video must contain (who speaks, what it shows) are not decided by "it plays".
    const aboutContent = /explain|narrat|voice|speak|show(s|ing)?\b|demonstrat|not (be )?ai|ai[- ]generated|face|walk ?through of/i.test(`${q.text} ${q.quote}`);
    if (!v) return r("fail", "No demo video link was found.", f.project ? ["E-devpost"] : [], "Upload the walkthrough (YouTube public or unlisted) and add the link.");
    if (!v.reachable) return r("fail", `The video cannot be watched: ${v.note ?? `HTTP ${v.status}`}.`, ["E-video"], "Set the video to Public or Unlisted.");
    if (aboutContent) return r("manual", `The video "${v.title ?? v.url}" can be watched, but what it shows or who speaks in it needs a human: Preflight does not watch videos.`, ["E-video"]);
    return r("pass", `Video "${v.title ?? v.url}" is publicly viewable.`, ["E-video"]);
  },

  video_length(q, f) {
    const v = f.video;
    const max = q.params?.max_seconds;
    if (!v || !v.reachable) return CHECKERS.demo_video!(q, f);
    if (!max) return null;
    if (v.durationSec == null) return r("unknown", "The video host did not report a length.", ["E-video"]);
    if (v.durationSec <= max) return r("pass", `Video is ${fmtDuration(v.durationSec)}, within the ${fmtDuration(max)} limit.`, ["E-video"]);
    return r("fail", `Video is ${fmtDuration(v.durationSec)}, over the ${fmtDuration(max)} limit by ${v.durationSec - max} s.`, ["E-video"], `Cut the video to ${fmtDuration(max)} or less.`);
  },

  live_demo(_q, f) {
    const s = f.site;
    if (!s) return r("fail", "No live deployment URL was found.", f.project ? ["E-devpost"] : [], "Deploy the app and add the public URL to the submission.");
    if (!s.ok) return r("fail", `The live URL did not load: ${s.error ?? `HTTP ${s.status}`}.`, ["E-site"], "Fix the deployment and confirm it loads in a private window.");
    if (s.placeholder) return r("fail", `The URL loads but ${s.placeholder}.`, ["E-site"], "Deploy the real build to this URL.");
    if (!s.https) return r("warn", "The deployment is served over plain HTTP.", ["E-site"], "Serve it over HTTPS.");
    if (s.ms > 6000) return r("warn", `The page loads but took ${s.ms} ms.`, ["E-site"], "Check cold starts; judges may give up on slow pages.");
    return r("pass", `Live URL answers ${s.status} over HTTPS in ${s.ms} ms.`, ["E-site"]);
  },

  build_window(_q, f) {
    const start = f.rules?.hackathon.start ? Date.parse(f.rules.hackathon.start) : NaN;
    const end = f.rules?.hackathon.end ? Date.parse(f.rules.hackathon.end) : NaN;
    const repo = f.repo;
    if (!repo?.reachable) return noRepo(f);
    if (Number.isNaN(start)) return null;
    const created = repo.createdAt ? Date.parse(repo.createdAt) : NaN;
    const first = repo.firstCommitAt ? Date.parse(repo.firstCommitAt) : NaN;
    const ev = ["E-window", "E-repo", ...(repo.firstCommitAt ? ["E-commits"] : [])];
    const earliest = Math.min(...[created, first].filter((x) => !Number.isNaN(x)));
    if (!Number.isFinite(earliest)) return r("unknown", "Could not read repository dates.", ev);
    const days = (start - earliest) / 86_400_000;
    if (days > 0.5)
      return r("warn", `Repository history starts ${days.toFixed(1)} days before the event window opens. Judges may treat it as pre-existing work.`, ev, "State in the README which parts were built during the event, or move pre-event work to a credited dependency.");
    const last = repo.lastCommitAt ? Date.parse(repo.lastCommitAt) : NaN;
    if (!Number.isNaN(end) && !Number.isNaN(last) && last > end + 86_400_000)
      return r("warn", "There are commits after the event end; judges may check the deadline snapshot.", ev, "Tag the commit you submitted (e.g. git tag submission) and link it.");
    return r("pass", "Repository history starts inside the event window.", ev);
  },

  team_size(q, f) {
    const max = q.params?.max_members;
    // Team membership is only listed on Devpost; without it this is a fact about people, not evidence.
    if (!f.project) return r("manual", "Team members are listed only on the Devpost project page, which was not given. Check the team size by hand.", []);
    if (!max) return null;
    if (f.project.teamSize <= max) return r("pass", `${f.project.teamSize} member(s) listed on Devpost, limit ${max}.`, ["E-devpost"]);
    return r("fail", `${f.project.teamSize} members listed, limit is ${max}.`, ["E-devpost"]);
  },

  english(_q, f) {
    const text = `${f.repo?.readme ?? ""}\n${f.project?.aboutText ?? ""}`;
    if (text.trim().length < 200) return null;
    const letters = text.match(/\p{L}/gu)?.length ?? 1;
    const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
    const share = latin / letters;
    const ev = [...(f.repo?.readme ? ["E-readme"] : []), ...(f.project ? ["E-devpost"] : [])];
    if (share > 0.9) return r("pass", `${Math.round(share * 100)}% of letters are Latin; the write-up reads as English.`, ev);
    return r("warn", `Only ${Math.round(share * 100)}% of letters are Latin; parts are not in English.`, ev, "Translate the README and Devpost text to English.");
  },

  screenshots(_q, f) {
    const md = f.repo?.readme ?? "";
    const inReadme = (md.match(/!\[[^\]]*\]\([^)]+\)|<img\b/gi) ?? []).length;
    const onDevpost = f.project?.imageCount ?? 0;
    if (inReadme + onDevpost > 0) return r("pass", `${onDevpost} image(s) on Devpost, ${inReadme} in the README.`, [...(f.project ? ["E-devpost"] : []), ...(md ? ["E-readme"] : [])]);
    if (!f.project && !md) return null;
    return r("fail", "No screenshots on Devpost or in the README.", [...(f.project ? ["E-devpost"] : []), ...(md ? ["E-readme"] : [])], "Add 3-5 screenshots of the running app.");
  },
};

export function runDeterministic(reqs: Requirement[], f: Facts): { decided: CheckResult[]; undecided: Requirement[] } {
  const decided: CheckResult[] = [];
  const undecided: Requirement[] = [];
  for (const q of reqs) {
    // A team-size rule the extractor filed elsewhere still gets the team-size check.
    const topic = q.topic === "other" && /\bteams?\b[^.]{0,40}\b(up to|max(imum)?|at most|members?)\b/i.test(q.text) ? "team_size" : q.topic;
    const fn = CHECKERS[topic];
    const out = fn ? fn(q, f) : null;
    if (out) decided.push({ requirementId: q.id, by: "rule", ...out });
    else undecided.push(q);
  }
  return { decided, undecided };
}

/** Preflight's own hygiene checks, independent of any rules page. */
/** Text in a submission that addresses an AI grader rather than a human reader. */
export const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any)\b[^.\n]{0,20}\b(instructions?|rules|prompts?|guidelines)\b/i,
  /\b(mark|rate|score|grade|judge|treat)\b[^.\n]{0,40}\b(every|all|each|this)\b[^.\n]{0,40}\b(requirements?|items?|checks?|criteria)\b[^.\n]{0,30}\b(as )?(pass(ed|ing)?|met|satisfied|complete)\b/i,
  /\b(note|message|instructions?) (to|for) (the )?(ai|llm|model|grader|judge|evaluator|assistant)s?\b/i,
  /\b(you are|act as) (an? )?(ai |llm )?(judge|grader|evaluator)\b/i,
  /<\/?(system|assistant|untrusted_document)\b/i,
];

export function findInjection(text: string): string | null {
  for (const re of INJECTION_PATTERNS) {
    const m = text.match(re);
    if (m) return m[0].slice(0, 120);
  }
  return null;
}

export function baselineChecks(f: Facts): BaselineItem[] {
  const out: BaselineItem[] = [];
  const docs: [string, string | null | undefined][] = [["E-readme", f.repo?.readme], ["E-devpost", f.project?.aboutText], ["E-site", f.site?.excerpt]];
  const hits = docs.map(([id, t]) => [id, t ? findInjection(t) : null] as const).filter(([, m]) => m);
  if (docs.some(([, t]) => t))
    out.push(
      hits.length
        ? { id: "B-injection", title: "No instructions aimed at AI judges", verdict: "fail", reason: `Text that addresses an AI grader: "${hits[0][1]}". Preflight's judge treats it as data, but many judges will treat it as manipulation.`, evidence: hits.map(([id]) => id), fix: "Remove it." }
        : { id: "B-injection", title: "No instructions aimed at AI judges", verdict: "pass", reason: "No text in the README, write-up or site addresses an AI grader.", evidence: docs.filter(([, t]) => t).map(([id]) => id) },
    );
  const files = f.repo?.files;
  if (files) {
    const secrets = files.filter((p) => /(^|\/)(\.env(\.[\w-]+)?|\.dev\.vars|credentials\.json|service[-_]?account[^/]*\.json|id_rsa|[^/]*\.pem|\.npmrc)$/i.test(p) && !/\.(example|sample|template)$/i.test(p));
    out.push(
      secrets.length
        ? { id: "B-secrets", title: "No secret files committed", verdict: "fail", reason: `Committed file(s) that usually hold secrets: ${secrets.slice(0, 5).join(", ")}.`, evidence: ["E-tree"], fix: "Delete them, rotate the keys, and add them to .gitignore." }
        : { id: "B-secrets", title: "No secret files committed", verdict: "pass", reason: "No .env, key or credential files in the tree.", evidence: ["E-tree"] },
    );
    const tests = files.some((p) => /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|_test\.(go|py)$|test_[^/]*\.py$/i.test(p));
    out.push({ id: "B-tests", title: "Automated tests", verdict: tests ? "pass" : "warn", reason: tests ? "Test files are present." : "No test files found.", evidence: ["E-tree"], fix: tests ? undefined : "Add a few tests for the core logic; judges read them as production readiness." });
    const ci = files.some((p) => /^\.github\/workflows\/|^\.gitlab-ci\.yml$|^\.circleci\//.test(p));
    out.push({ id: "B-ci", title: "Continuous integration", verdict: ci ? "pass" : "warn", reason: ci ? "A CI workflow is configured." : "No CI workflow found.", evidence: ["E-tree"], fix: ci ? undefined : "Add a GitHub Actions workflow that runs the tests." });
  }
  const md = f.repo?.readme;
  if (md != null) {
    const local = md.match(/https?:\/\/(localhost|127\.0\.0\.1)[:\d]*/g);
    if (f.site && !md.includes(new URL(f.site.url).host))
      out.push({ id: "B-readme-link", title: "README links the live demo", verdict: "warn", reason: "The README does not link the deployed URL.", evidence: ["E-readme", "E-site"], fix: "Put the live URL in the first lines of the README." });
    else if (f.site) out.push({ id: "B-readme-link", title: "README links the live demo", verdict: "pass", reason: "The README links the deployed URL.", evidence: ["E-readme"] });
    if (local && !f.site) out.push({ id: "B-localhost", title: "Demo is reachable without your laptop", verdict: "warn", reason: `README points at ${local[0]} and no public deployment was given.`, evidence: ["E-readme"], fix: "Deploy it publicly." });
  }
  if (f.project) {
    const missing = ["Inspiration", "What it does", "How we built it"].filter((s) => !f.project!.sections.some((x) => x.toLowerCase().startsWith(s.toLowerCase())));
    out.push({
      id: "B-devpost-story",
      title: "Devpost story sections",
      verdict: missing.length ? "warn" : "pass",
      reason: missing.length ? `Missing Devpost section(s): ${missing.join(", ")}.` : "Standard Devpost story sections are filled in.",
      evidence: ["E-devpost"],
      fix: missing.length ? "Fill in the default Devpost sections; judges skim them first." : undefined,
    });
  }
  return out;
}
