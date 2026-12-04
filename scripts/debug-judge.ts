// Dev harness: replay the judge on a stored report with Workers AI over REST, printing raw replies.
// usage: CLOUDFLARE_ACCOUNT_ID=.. CLOUDFLARE_EMAIL=.. CLOUDFLARE_API_KEY=.. npx tsx scripts/debug-judge.ts REPORT_ID
import { runJudge } from "../src/agents/judge";
import { makeJudgeTools } from "../src/tools/readers";

const id = process.argv[2];
const acct = process.env.CLOUDFLARE_ACCOUNT_ID!;
const AI = {
  async run(model: string, body: unknown) {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/${model}`, {
      method: "POST",
      headers: { "X-Auth-Email": process.env.CLOUDFLARE_EMAIL!, "X-Auth-Key": process.env.CLOUDFLARE_API_KEY!, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j: any = await r.json();
    if (!j.success) throw new Error(JSON.stringify(j.errors));
    console.log("---- RAW", model, "\n", j.result.choices?.[0]?.message?.content?.slice(0, 4000));
    return j.result;
  },
};
const rep: any = await (await fetch(`https://preflight-audit.pages.dev/api/report/${id}`)).json();
const ev = rep.events;
const rules = ev.find((e: any) => e.type === "rules").digest;
const evidence = [...ev].reverse().find((e: any) => e.type === "evidence").items;
const judged = new Set(ev.filter((e: any) => e.type === "check").flatMap((e: any) => e.results.filter((r: any) => r.by !== "rule").map((r: any) => r.requirementId)));
const reqs = rules.requirements.filter((r: any) => judged.has(r.id));
const site = evidence.find((e: any) => e.id === "E-site");
const out = await runJudge({ AI } as any, reqs, evidence, makeJudgeTools(null, site ? ({ ok: true, finalUrl: site.url } as any) : null), []);
for (const r of out.results) console.log(r.requirementId, r.verdict, r.reason.slice(0, 160), r.evidence, r.support ?? "");
console.log("tool evidence", out.toolEvidence.map((e) => [e.id, e.label, e.detail]));
