# Preflight

**Check a hackathon submission against the event's actual rules, before you hit Submit.**

Live: **https://preflight-audit.pages.dev** · Organizer screening: https://preflight-audit.pages.dev/screen.html · How it works: https://preflight-audit.pages.dev/architecture.html

Preflight is a multi-agent auditor. Give it a Devpost project URL (or a hackathon URL plus your repo, live demo and video). It reads the hackathon's own rules page, turns it into a checklist where every item quotes the rule, inspects your repository, deployment and video, and tells you what a judge will flag. Every verdict links the rule it comes from and the evidence it was decided on.

![Preflight report](docs/report.png)

## Why

Hackathon rules are long, every event words them differently, and the requirements that disqualify people are boring ones: the repo is private, the video is 3:40 when the limit is 3:00, the demo URL points at `localhost`, there is no license, the code predates the event. Teams find out after the deadline. Organizers check the same things by hand for hundreds of entries.

Preflight automates that check without trusting a model blindly:

- **The checklist comes from the event.** Requirements are extracted from the rules page each time, not from a fixed template.
- **Every requirement must quote the page.** If the quote is not found in the page text, the item is dropped and shown as dropped.
- **Code decides first.** 13 deterministic checkers handle what can be measured (visibility, license, README setup, video length, live URL health, build window, team size, language, screenshots). The judge model only sees what code could not decide.
- **Cite or it doesn't count.** Model verdicts must cite collected evidence ids. An uncited pass or fail is downgraded to "check by hand".

## Try it

| What | How |
| --- | --- |
| A real Devpost submission | Open the site, click **A real Devpost submission** |
| This project against this hackathon | Click **This project, against this hackathon** |
| Your own project | Paste `https://devpost.com/software/<your-project>` |
| Not on Devpost yet | Use the second tab: rules URL + repo + live URL + video, or paste the rules text |
| Organizer screening | `/screen.html`, a hackathon URL and a list of project URLs |

Each report gets a 30-day permalink, a Markdown checklist of fixes, and a JSON export.

## Architecture

```mermaid
flowchart TD
  B[Browser] -- "POST /api/audit (SSE)" --> O[Orchestrator<br/>Pages Function]
  O --> S[Scout<br/>Devpost project page → links]
  S --> R[Rules agent · LLM<br/>extract + quote grounding<br/>keyword fallback]
  S --> G[Repo collector<br/>GitHub API, raw fallback]
  S --> P[Site probe]
  S --> V[Video probe<br/>oEmbed + length]
  R & G & P & V --> E[Numbered evidence<br/>E-repo, E-tree, E-readme, E-commits,<br/>E-site, E-video, E-devpost, E-window]
  E --> C[13 rule checkers<br/>deterministic]
  C -- undecided only --> J[Judge agent · LLM<br/>must cite evidence]
  C & J --> K[Rubric coach · LLM<br/>weighted, cited fixes]
  K --> KV[(Workers KV<br/>report permalink, caches)]
  R -. blocked host .-> X[Allowlisted fetch relay]
  V -. blocked host .-> X
```

| Stage | File | On failure |
| --- | --- | --- |
| Orchestrator, input validation, streaming | `src/orchestrator.ts`, `functions/api/audit.ts` | each stage reports `error` and the run continues |
| Model calls | `src/core/llm.ts` | timeout, one JSON repair turn, then the next model in `gpt-oss-120b → gpt-oss-20b → llama-4-scout` |
| Rules agent | `src/agents/rules.ts` | keyword extractor (still quote-grounded), or pasted rules text |
| Repo collector | `src/tools/github.ts` | `raw.githubusercontent.com` fallback on rate limit |
| Site / video probes | `src/tools/media.ts` | verdict `unknown` with the reason |
| Blocked hosts | `src/tools/fetcher.ts`, `relay/relay.py` | Devpost's bot protection and YouTube watch pages refuse Workers egress; those hosts only are retried through a token-protected, rate-limited relay |
| Checkers | `src/checks/registry.ts` | item goes to the judge |
| Judge | `src/agents/judge.ts` | items become "check by hand" |
| Coach | `src/agents/coach.ts` | section omitted with a note |

More detail, including the stage contracts and security notes: [architecture page](https://preflight-audit.pages.dev/architecture.html).

### Things that keep it honest

- **Quote grounding** (`groundQuote` in `src/tools/text.ts`): exact match after normalization, otherwise a sliding token window that must cover 85% of the quote's tokens. Rubric weights and numeric limits (video seconds, team size) are kept only if the number appears in the quote.
- **Evidence ids**: collectors produce numbered evidence; validators drop any id the model invents.
- **Model JSON is untrusted input**: every field is validated in `src/core/validate.ts` before use.
- **No silent passes**: a requirement the judge skipped is reported as "check by hand", not passed.

### Cost and limits

Runs on Cloudflare Pages Functions + Workers AI free tier. A full audit is three model calls (about 9k tokens, roughly 300 of the 10,000 free daily "neurons"), so the free tier covers about 30 fresh audits a day. To stay inside the daily quota:

- rules are cached per event for 6 hours, repository facts for 10 minutes (Workers KV);
- identical audits within 15 minutes replay the stored report;
- organizer screening skips the coach and runs two projects at a time;
- when the quota is exhausted the app still works: keyword rule extraction, deterministic checks, and "check by hand" for the rest.

## Run it locally

```bash
npm install
npm test            # 35 unit tests: parsers, grounding, checkers, validators, SSRF guard
npm run typecheck
npx wrangler login  # Workers AI needs a Cloudflare account, even locally
npm run dev         # http://localhost:8788
```

Optional secrets (`wrangler pages secret put NAME`):

| Name | Purpose |
| --- | --- |
| `GITHUB_TOKEN` | read-only token, raises GitHub API limits |
| `RELAY_URL`, `RELAY_TOKEN` | the fetch relay for hosts that block Workers |
| `MODEL_CHAIN` | override the model order, comma-separated |

Run the relay on any always-on machine: `RELAY_TOKEN=... python3 relay/relay.py` (port 8897, put a tunnel in front of it).

Deploy: `npm run deploy` (Cloudflare Pages project `preflight-audit`, bindings in `wrangler.toml`).

## Project layout

```
functions/api/      audit (SSE), report/:id, gallery, health
src/orchestrator.ts pipeline
src/agents/         rules, judge, coach
src/checks/         evidence builder, deterministic checkers, baseline hygiene
src/tools/          devpost, github, media probes, fetcher (relay), text/grounding
src/core/           llm client, validation, http with timeouts + SSRF guard, KV cache, types
public/             UI (vanilla JS, no build step)
relay/              allowlisted fetch relay (Python stdlib + curl)
test/               vitest, with saved Devpost pages as fixtures
```

## Known limitations

- The judge sees the README, the Devpost write-up and the first visible text of the live site. It cannot watch the video, so rules about video content are marked "check by hand".
- Pages that render their rules with JavaScript only (some non-Devpost event sites) return little text; paste the rules instead.
- GitHub is the only code host with full checks.
- Without `GITHUB_TOKEN`, heavy use can hit GitHub's anonymous rate limit; the app then falls back to raw files and says so.

## Credits

Built during the Zyrelyx Global AI Hackathon (Dec 1-7, 2026). All code in this repository was written for this event.

- Models: OpenAI `gpt-oss-120b` and `gpt-oss-20b`, Meta `llama-4-scout-17b-16e-instruct`, served by Cloudflare Workers AI
- Platform: Cloudflare Pages Functions, Workers KV, Cloudflare Tunnel (relay)
- Dev tools: TypeScript, Vitest, Wrangler
- Font: Pretendard (SIL Open Font License), loaded from jsDelivr
- Colour tokens follow the public Toss Design System palette
- Test fixtures are public Devpost pages saved for parser tests

Author: Hyungbin Park, Biomedical Engineering, Yonsei University. MIT License.
