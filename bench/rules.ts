// Rules-extraction benchmark: recall of hand-labelled requirements, rubric weights, and
// what was extracted beyond the labels (listed for review, not auto-scored).
// Uses Workers AI over the REST API, so it spends the same free quota as the site (~150-250 neurons per event).
//
// usage: CLOUDFLARE_ACCOUNT_ID=.. CLOUDFLARE_EMAIL=.. CLOUDFLARE_API_KEY=.. npx tsx bench/rules.ts > bench/RULES.md
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runRulesAgent } from "../src/agents/rules";
import type { LlmCallRecord } from "../src/core/types";
import { fetchText } from "../src/core/http";
import type { PageFetch } from "../src/tools/fetcher";
import { normalize } from "../src/tools/text";

const acct = process.env.CLOUDFLARE_ACCOUNT_ID!;
const AI = {
  async run(model: string, body: unknown) {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/${model}`, {
      method: "POST",
      headers: { "X-Auth-Email": process.env.CLOUDFLARE_EMAIL!, "X-Auth-Key": process.env.CLOUDFLARE_API_KEY!, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j: any = await r.json();
    if (!j.success) throw Object.assign(new Error(JSON.stringify(j.errors)), { status: r.status });
    return j.result;
  },
};
// Devpost refuses plain server fetches; curl stands in for the production relay.
const fetchPage: PageFetch = async (url, opts) => {
  if (/devpost\.com/.test(url)) {
    const s = execFileSync("curl", ["-sL", "--max-time", "20", "-w", "\n%{http_code}", url], { encoding: "utf8", maxBuffer: 32 << 20 });
    const i = s.lastIndexOf("\n");
    const status = Number(s.slice(i + 1));
    return { ok: status < 300, status, url, ms: 0, headers: null, text: s.slice(0, i), hops: [], via: "relay" };
  }
  return { ...(await fetchText(url, opts)), via: "direct" };
};

const words = (s: string) => normalize(s).split(" ").filter((w) => w.length > 2);
const matches = (label: string, quote: string) => {
  const q = new Set(words(quote));
  const l = words(label);
  return l.filter((w) => q.has(w)).length / l.length >= 0.7;
};

const { events } = JSON.parse(readFileSync(new URL("./rules-labels.json", import.meta.url), "utf8"));
const out: string[] = ["# Rules-extraction benchmark", "", `Run ${new Date().toISOString().slice(0, 16)}Z. Labels: \`bench/rules-labels.json\` (phrases copied from each event's pages). Matching: at least 70% of a label's words appear in an extracted requirement's grounded quote.`, ""];
const summary: string[] = ["| Event | Labels found | Extracted | Beyond the labels | Dropped (quote not on page) | Rubric weights | Model |", "| --- | --- | --- | --- | --- | --- | --- |"];
const detail: string[] = [];
for (const e of events) {
  const log: LlmCallRecord[] = [];
  const d = await runRulesAgent({ AI } as any, { hackathonUrl: e.url }, fetchPage, log);
  const found = e.labels.map((l: string) => ({ l, by: d.requirements.find((r) => matches(l, r.quote)) }));
  const extra = d.requirements.filter((r) => !e.labels.some((l: string) => matches(l, r.quote)));
  let rub = "-";
  if (e.rubric) {
    const ok = Object.entries(e.rubric).filter(([n, w]) => d.rubric.some((c) => normalize(c.name) === normalize(n) && c.weight === w)).length;
    rub = `${ok} / ${Object.keys(e.rubric).length}`;
  }
  const name = d.hackathon.name || e.url;
  summary.push(`| ${name} | ${found.filter((f: any) => f.by).length} / ${e.labels.length} | ${d.requirements.length} | ${extra.length} | ${d.dropped.length} | ${rub} | ${d.model ?? "keyword fallback"} |`);
  detail.push(`## ${name}`, "", "| Label | Extracted as |", "| --- | --- |", ...found.map((f: any) => `| ${f.l} | ${f.by ? `${f.by.id} [${f.by.level}, ${f.by.topic}] ${f.by.text}` : "**missed**"} |`), "");
  if (extra.length) detail.push("Extracted beyond the labels (for review):", "", ...extra.map((r) => `- ${r.id} [${r.level}, ${r.topic}] ${r.text} - "${r.quote.slice(0, 160)}"`), "");
  if (d.dropped.length) detail.push("Dropped because the quote is not on the page:", "", ...d.dropped.map((x) => `- ${x.text} - "${x.quote.slice(0, 160)}"`), "");
  console.error(name, log.map((c) => `${c.label} ${c.model} ${c.ok} ${c.ms}ms`).join("; "));
}
console.log([...out, ...summary, "", ...detail].join("\n"));
