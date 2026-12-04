// Judge agent: decides the requirements no deterministic rule could. It sees
// only the evidence items and repository text, must cite evidence ids, and any
// pass/fail without a valid citation is downgraded to "manual".

import { callJson, LlmUnavailable } from "../core/llm";
import type { Env } from "../core/env";
import type { CheckResult, Evidence, LlmCallRecord, Requirement } from "../core/types";
import { arr, obj, oneOf, str, strList } from "../core/validate";
import { clip } from "../tools/text";

const SYSTEM = `You check hackathon submission requirements against collected evidence.
You get: requirements (id, text, verbatim rule quote), evidence items (id, label, detail), and excerpts of the README and Devpost write-up.
For each requirement decide:
- pass: the evidence clearly shows it is met
- fail: the evidence clearly shows it is not met
- warn: partly met or likely to be questioned by a judge
- manual: the evidence cannot decide it (e.g. it is about people, intent, or something not collected)
Rules: cite evidence ids that support the verdict (only ids from the list). Every verdict except manual MUST list at least one evidence id. When the verdict is based on something being absent, list the evidence items you searched (for example E-devpost and E-readme). Uncited verdicts are discarded. Do not assume facts not in the evidence. Requirements about the act of submitting (publishing on Devpost, filling in the submission form, deadlines) are "manual" unless a Devpost project page is in the evidence. Keep reason under 200 characters and give one concrete fix when the verdict is not pass. JSON only.`;

const SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          verdict: { type: "string", enum: ["pass", "fail", "warn", "manual"] },
          reason: { type: "string" },
          evidence: { type: "array", items: { type: "string" } },
          fix: { type: ["string", "null"] },
        },
        required: ["id", "verdict", "reason", "evidence"],
      },
    },
  },
  required: ["results"],
};

export function parseJudge(raw: unknown, reqIds: Set<string>, evIds: Set<string>): CheckResult[] {
  const o = obj(raw, "root");
  const out: CheckResult[] = [];
  for (const [i, x] of arr(o.results, "results").entries()) {
    const it = obj(x, `results[${i}]`);
    const id = str(it.id, `results[${i}].id`, { max: 20 });
    if (!reqIds.has(id)) continue;
    let verdict = oneOf(it.verdict, ["pass", "fail", "warn", "manual"] as const, `results[${i}].verdict`);
    const evidence = strList(it.evidence, `results[${i}].evidence`).filter((e) => evIds.has(e));
    let reason = str(it.reason, `results[${i}].reason`, { max: 300 });
    if (verdict !== "manual" && evidence.length === 0) {
      reason = `Model verdict "${verdict}" discarded: it cited no collected evidence. ${reason}`;
      verdict = "manual";
    }
    const fix = typeof it.fix === "string" && it.fix.trim() ? it.fix.trim().slice(0, 300) : undefined;
    out.push({ requirementId: id, verdict, reason, evidence, by: "ai", fix: verdict === "pass" ? undefined : fix });
  }
  return out;
}

export interface JudgeContext {
  evidence: Evidence[];
  readme: string | null;
  about: string | null;
}

export async function runJudge(env: Env, reqs: Requirement[], ctx: JudgeContext, log: LlmCallRecord[]): Promise<CheckResult[]> {
  if (!reqs.length) return [];
  const reqIds = new Set(reqs.map((r) => r.id));
  const evIds = new Set(ctx.evidence.map((e) => e.id));
  const user = [
    "REQUIREMENTS:",
    ...reqs.map((r) => `${r.id} [${r.level}] ${r.text}\n   rule: "${clip(r.quote, 400)}"`),
    "",
    "EVIDENCE:",
    ...ctx.evidence.map((e) => `${e.id} (${e.label}): ${e.detail}`),
    "",
    `README EXCERPT (cite as E-readme):\n${ctx.readme ? clip(ctx.readme, 7000) : "(none)"}`,
    "",
    `DEVPOST WRITE-UP EXCERPT (cite as E-devpost):\n${ctx.about ? clip(ctx.about, 3000) : "(none)"}`,
  ].join("\n");

  let results: CheckResult[] = [];
  try {
    const { value } = await callJson(env, { label: "judge", system: SYSTEM, user, schema: SCHEMA, parse: (raw) => parseJudge(raw, reqIds, evIds), maxTokens: 3000 }, log);
    results = value;
  } catch (e) {
    if (!(e instanceof LlmUnavailable)) throw e;
    return reqs.map((q) => ({ requirementId: q.id, verdict: "manual", reason: `No rule covers this and the AI judge is unavailable (${e.kind}). Check it by hand.`, evidence: [], by: "none" }));
  }
  // Any requirement the model skipped is reported, not silently passed.
  const got = new Set(results.map((r) => r.requirementId));
  for (const q of reqs) if (!got.has(q.id)) results.push({ requirementId: q.id, verdict: "manual", reason: "The judge returned no verdict for this item.", evidence: [], by: "none" });
  return results;
}
