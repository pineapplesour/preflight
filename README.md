# Preflight

**Check a hackathon submission against the event's actual rules, before you hit Submit.**

Live: **https://preflight-audit.pages.dev** · Organizer screening: https://preflight-audit.pages.dev/screen.html · How it works: https://preflight-audit.pages.dev/architecture.html · Walkthrough video (2:30): https://youtu.be/9ewFT7UpZRk

Preflight is a multi-agent auditor. Give it a Devpost project URL (or a hackathon URL plus your repo, live demo and video). It reads the hackathon's own rules page, turns it into a checklist where every item quotes the rule, inspects your repository, deployment and video, and tells you what a judge will flag. Every verdict links the rule it comes from and the evidence it was decided on.

![Preflight report](docs/report.png)

## Why

Hackathon rules are long, every event words them differently, and the requirements that disqualify people are boring ones: the repo is private, the video is 3:40 when the limit is 3:00, the demo URL points at `localhost`, there is no license, the code predates the event. Teams find out after the deadline. Organizers check the same things by hand for hundreds of entries.

Preflight automates that check without trusting a model blindly:

- **The checklist comes from the event.** Requirements are extracted from the rules page each time, not from a fixed template.
- **Every requirement must quote the page.** If the quote is not found in the page text, the item is dropped and shown as dropped.
- **Code decides first.** 12 deterministic checkers handle what can be measured (visibility, license, README setup, video length, live URL health, build window, team size, language, screenshots). The judge model only sees what code could not decide.
- **Quote or it doesn't count.** The judge model must copy a verbatim span from the evidence it cites; code checks the span is really there. A verdict whose quote is not found becomes "check by hand".
- **The judge can look things up.** If an item names a file or a page, the judge asks for it; code fetches it only from the submission's own repository tree or the demo's own origin, and the judge decides in a second round.
- **Submissions are untrusted.** README, Devpost text and site text are passed as data inside delimiters, and text that tries to instruct an AI grader is flagged in the report.

## Try it

| What | How |
| --- | --- |
| A real Devpost submission | Open the site, click **A real Devpost submission** |
| This project against this hackathon | Click **This project, against this hackathon** |
| Your own project | Paste `https://devpost.com/software/<your-project>` |
| Not on Devpost yet | Use the second tab: rules URL + repo + live URL + video, or paste the rules text |
| Organizer screening | `/screen.html`, a hackathon URL and a list of project URLs |
| In CI | the GitHub Action below |

### GitHub Action

```yaml
# .github/workflows/preflight.yml
on: workflow_dispatch
jobs:
  preflight:
    runs-on: ubuntu-latest
    steps:
      - uses: pineapplesour/preflight@main
        with:
          hackathon-url: https://your-event.devpost.com/   # or project-url: https://devpost.com/software/...
          site-url: https://your-demo.example
          fail-on: must    # fail the job when a mandatory requirement fails
```

The action (`action.yml`, `ci/preflight-ci.mjs`, no dependencies) streams the audit into the job log, writes the non-passing items to the job summary with a link to the full report, and exits non-zero on a mandatory fail. This repository runs it on itself from `.github/workflows/preflight.yml`.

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
  E --> C[12 rule checkers + 7 hygiene checks<br/>deterministic]
  C -- undecided only --> J[Judge agent · LLM, 2 rounds<br/>verbatim support quote]
  J -- need_more --> T[Read tools<br/>repo_file · site_path]
  T --> J
  C & J --> K[Rubric coach · LLM<br/>weighted, cited fixes]
  K --> KV[(Workers KV<br/>report permalink, caches)]
  R -. blocked host .-> X[Allowlisted fetch relay]
  V -. blocked host .-> X
```

| Stage | File | On failure |
| --- | --- | --- |
| Orchestrator, input validation, streaming | `src/orchestrator.ts`, `functions/api/audit.ts` | each stage reports `error` and the run continues |
| Model calls | `src/core/llm.ts` | timeout, one JSON repair turn, then the next model in `gpt-oss-120b → gpt-oss-20b → llama-4-scout`; Workers AI first, Gemini free tier as fallback when the daily quota is used up (`gemini-3.5-flash → gemini-3.1-flash-lite → gemini-2.5-flash`). Each report lists the model that actually answered every call |
| Rules agent | `src/agents/rules.ts` | keyword extractor (still quote-grounded), or pasted rules text |
| Repo collector | `src/tools/github.ts` | `raw.githubusercontent.com` fallback on rate limit |
| Site / video probes | `src/tools/media.ts` | verdict `unknown` with the reason |
| Blocked hosts | `src/tools/fetcher.ts`, `relay/relay.py` | Devpost's bot protection and YouTube watch pages refuse Workers egress; those hosts only are retried through a token-protected, rate-limited relay |
| Checkers | `src/checks/registry.ts` | item goes to the judge |
| Judge | `src/agents/judge.ts`, `src/tools/readers.ts` | items become "check by hand"; unread or refused tool requests are skipped |
| Coach | `src/agents/coach.ts` | section omitted with a note |

More detail, including the stage contracts and security notes: [architecture page](https://preflight-audit.pages.dev/architecture.html).

### Things that keep it honest

- **Quote grounding** (`groundQuote` in `src/tools/text.ts`): exact match after normalization, otherwise a sliding token window that must cover 85% of the quote's tokens. Rubric weights and numeric limits (video seconds, team size) are kept only if the number appears in the quote.
- **Evidence ids**: collectors produce numbered evidence; validators drop any id the model invents.
- **Support quotes**: a pass or warn must carry a span found in the text of a cited (or any collected) evidence item; a fail by absence must say which items it searched.
- **Ready means verified**: the report only says "ready" when no item failed and no mandatory item is left to check by hand.
- **Claims are not observations**: a pass that rests only on the team's own README or Devpost text describing a file is shown as a warn, and a limit ("up to 4 members", "must not include") is never failed just because evidence is missing.
- **Prompt-injection check**: README, Devpost text and site text are scanned for instructions aimed at an AI grader (`INJECTION_PATTERNS` in `src/checks/registry.ts`).
- **Model JSON is untrusted input**: every field is validated in `src/core/validate.ts` before use.
- **No silent passes**: a requirement the judge skipped is reported as "check by hand", not passed.

### Cost and limits

Runs on Cloudflare Pages Functions + Workers AI free tier. A full audit is three or four model calls (rules, judge round 1, optional round 2, coach; about 9-12k tokens). Measured on the live site, one audit with `gpt-oss-120b` costs about 1,000 of the 10,000 free daily "neurons", so Workers AI alone covers about 10 fresh audits a day. When that allocation is spent, the chain falls through to the Gemini API free tier (a separate quota, key held as a server-side secret); the report's usage table shows which model answered. To stay inside the daily quotas:

- rules are cached per event for 6 hours; repository facts for 1 hour, keyed by the repository's last push time, so a new push is seen at once (Workers KV);
- each visitor can start 15 fresh audits per hour (hashed IP, KV counter); replays and permalinks are free;
- identical audits within 15 minutes replay the stored report;
- organizer screening skips the coach and runs two projects at a time;
- when the quota is exhausted the app still works: keyword rule extraction, deterministic checks, and "check by hand" for the rest.

## Does it measure facts correctly?

`bench/facts.ts` runs Preflight's own collectors (Devpost parser, link classifier, GitHub collector, site and video probes) on 26 real Devpost projects (the first 25 of the TreeHacks 2025 gallery plus one known problem entry) and compares each fact with an independent tool: `gh api` for the repository, `curl` for the site, `yt-dlp` for the video. No model calls. Latest run, from [`bench/RESULTS.md`](bench/RESULTS.md):

| Fact | Agree | Checked | Reference true / false |
| --- | --- | --- | --- |
| repo reachable | 26 | 26 | 23 / 3 |
| license present | 23 | 23 | 1 / 22 |
| video viewable | 24 | 24 | 23 / 1 |
| video length (s, within 1 s) | 21 | 21 | - |
| site answers 2xx | 7 | 7 | 4 / 3 |

Its first run crashed on a repository whose file tree is larger than the response cap; the collector now falls back to the root listing (covered by a unit test). Limits: this measures the evidence the checkers rely on, not the model-judged items, and the sample is small and from one event.

## Run it locally

```bash
npm install
npm test            # 59 unit tests: parsers, grounding, checkers, judge validators, tools, SSRF guard
npm run typecheck
npx wrangler login  # Workers AI needs a Cloudflare account, even locally
npm run dev         # http://localhost:8788
```

Optional secrets (`wrangler pages secret put NAME`):

| Name | Purpose |
| --- | --- |
| `GITHUB_TOKEN` | read-only token, raises GitHub API limits |
| `GEMINI_API_KEY` | Gemini API key for the fallback after Workers AI (free tier is enough) |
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
src/tools/          devpost, github, media probes, fetcher (relay), judge read tools, text/grounding
src/core/           llm client, validation, http with timeouts + SSRF guard, KV cache, types
public/             UI (vanilla JS, no build step)
relay/              allowlisted fetch relay (Python stdlib + curl)
ci/, action.yml     GitHub Action: run Preflight from CI
bench/              fact-accuracy benchmark against gh / curl / yt-dlp
test/               vitest, with saved Devpost pages as fixtures
```

## Known limitations

- The judge sees the README, the Devpost write-up, the first visible text of the live site, and up to 4 files or pages it asks for. It cannot watch the video, so rules about video content are marked "check by hand".
- Model output varies between runs; the support-quote check makes it fail towards "check by hand", not towards a wrong pass.
- The relay that reaches Devpost and YouTube is a single small host. If it is down, those items are reported as unreachable, not passed.
- Pages that render their rules with JavaScript only (some non-Devpost event sites) return little text; paste the rules instead.
- GitHub is the only code host with full checks.
- Without `GITHUB_TOKEN`, heavy use can hit GitHub's anonymous rate limit; the app then falls back to raw files and says so.

## Credits

Built during the Zyrelyx Global AI Hackathon (Dec 1-7, 2026). All code in this repository was written for this event.

- Models: OpenAI `gpt-oss-120b` and `gpt-oss-20b`, Meta `llama-4-scout-17b-16e-instruct`, served by Cloudflare Workers AI; Google Gemini (`gemini-3.5-flash`, `gemini-3.1-flash-lite`, `gemini-2.5-flash`) as the fallback provider
- Platform: Cloudflare Pages Functions, Workers KV, Cloudflare Tunnel (relay)
- Dev tools: TypeScript, Vitest, Wrangler
- Font: Pretendard (SIL Open Font License), loaded from jsDelivr
- Colour tokens follow the public Toss Design System palette
- Test fixtures are public Devpost pages saved for parser tests

Author: Hyungbin Park, Biomedical Engineering, Yonsei University. MIT License.
