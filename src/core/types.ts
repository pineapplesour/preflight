// Shared domain types. Everything an agent produces is one of these shapes,
// so the orchestrator, the UI and the tests all speak the same language.

export type Verdict = "pass" | "warn" | "fail" | "unknown" | "manual";

/** What kind of check a requirement routes to. The rules agent must pick one. */
export const TOPICS = [
  "repo_public",
  "license",
  "readme_setup",
  "architecture_doc",
  "third_party_credit",
  "demo_video",
  "video_length",
  "live_demo",
  "build_window",
  "team_size",
  "english",
  "screenshots",
  "other",
] as const;
export type Topic = (typeof TOPICS)[number];

export interface Requirement {
  id: string;
  /** Short imperative restatement, e.g. "Link a public source repository". */
  text: string;
  /** Verbatim span from the rules page. Must be found in the source to survive. */
  quote: string;
  /** Which page the quote came from. */
  source: string;
  level: "must" | "should";
  topic: Topic;
  /** Numbers the checker needs (max seconds, max team size). Only kept if the number appears in the quote. */
  params?: { max_seconds?: number; max_members?: number };
  grounding: "exact" | "fuzzy";
}

export interface RubricCriterion {
  name: string;
  weight: number | null;
  description: string;
  quote: string;
}

export interface RulesDigest {
  hackathon: { name: string; url: string; start: string | null; end: string | null; deadlineText: string | null };
  requirements: Requirement[];
  rubric: RubricCriterion[];
  /** Extracted items whose quote could not be found in the source. Shown, never used. */
  dropped: { text: string; quote: string; reason: string }[];
  sources: { url: string; chars: number }[];
  model: string | null;
}

export interface Evidence {
  id: string;
  kind: "repo" | "site" | "video" | "devpost" | "rules";
  label: string;
  url?: string;
  detail: string;
}

export interface CheckResult {
  requirementId: string;
  verdict: Verdict;
  reason: string;
  evidence: string[];
  by: "rule" | "ai" | "none";
  fix?: string;
  /** For model verdicts: the verbatim span from cited evidence that the system verified. */
  support?: string;
}

export interface BaselineItem {
  id: string;
  title: string;
  verdict: Verdict;
  reason: string;
  evidence: string[];
  fix?: string;
}

export interface CoachItem {
  criterion: string;
  weight: number | null;
  verifiable: string;
  gaps: string[];
  fixes: { action: string; why: string; evidence: string[] }[];
}

export interface AuditInput {
  hackathonUrl?: string;
  projectUrl?: string;
  repoUrl?: string;
  siteUrl?: string;
  videoUrl?: string;
  /** Rules pasted by the user when the rules page cannot be fetched or is not public. */
  rulesText?: string;
  /** "full" runs the coach; "screen" is the cheap organizer pass. */
  mode: "full" | "screen";
}

export type AgentName = "scout" | "rules" | "repo" | "site" | "video" | "checks" | "judge" | "coach" | "report";

export type AuditEvent =
  | { type: "step"; agent: AgentName; status: "start" | "done" | "skip" | "error"; ms?: number; note?: string }
  | { type: "links"; links: ResolvedLinks }
  | { type: "rules"; digest: RulesDigest }
  | { type: "evidence"; items: Evidence[] }
  | { type: "check"; results: CheckResult[] }
  | { type: "baseline"; items: BaselineItem[] }
  | { type: "coach"; items: CoachItem[] | null; note?: string }
  | { type: "usage"; calls: LlmCallRecord[] }
  | { type: "report"; id: string | null; summary: ReportSummary }
  | { type: "fatal"; message: string };

export interface ResolvedLinks {
  hackathonUrl: string | null;
  projectUrl: string | null;
  repoUrl: string | null;
  siteUrl: string | null;
  videoUrl: string | null;
  notes: string[];
}

export interface ReportSummary {
  pass: number;
  warn: number;
  fail: number;
  unknown: number;
  manual: number;
  mustFail: number;
  /** Mandatory items left as unknown or check-by-hand. */
  mustUnverified: number;
  ready: boolean;
}

export interface LlmCallRecord {
  label: string;
  model: string;
  ok: boolean;
  ms: number;
  attempts: number;
  error?: string;
  promptTokens?: number;
  completionTokens?: number;
}
