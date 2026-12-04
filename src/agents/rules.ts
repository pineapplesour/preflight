// Rules agent: reads the hackathon's own pages and turns them into a typed,
// quote-grounded checklist plus the judging rubric. Anything the model says
// that is not literally on the page is dropped and reported, never used.

import { callJson, LlmUnavailable } from "../core/llm";
import type { Env } from "../core/env";
import { TOPICS, type LlmCallRecord, type Requirement, type RubricCriterion, type RulesDigest, type Topic } from "../core/types";
import { arr, obj, oneOf, optNum, str } from "../core/validate";
import type { PageFetch } from "../tools/fetcher";
import { hackathonPages, parseHackathonMeta } from "../tools/devpost";
import { groundQuote, htmlToText, numbersIn } from "../tools/text";

const MAX_SOURCE_CHARS = 22_000;

export interface RulesSource {
  url: string;
  text: string;
}

export class RulesUnreachable extends Error {}

export async function fetchRulesSources(hackathonUrl: string, fetchPage: PageFetch): Promise<{ sources: RulesSource[]; meta: ReturnType<typeof parseHackathonMeta>; via: string[] }> {
  const pages = hackathonPages(hackathonUrl);
  const results = await Promise.all(pages.map((u) => fetchPage(u, { timeoutMs: 10_000, retries: 1 })));
  const okPages = results.filter((r) => r.ok);
  if (!okPages.length) {
    const r = results[0];
    throw new RulesUnreachable(`could not load the rules page (${r.error ?? `HTTP ${r.status}`}). Paste the rules text instead.`);
  }
  const meta = parseHackathonMeta(okPages[0].text);
  // Devpost repeats the overview on several tabs; keep each line once.
  const seen = new Set<string>();
  const sources: RulesSource[] = okPages.map((r) => {
    const lines = htmlToText(r.text)
      .split("\n")
      .filter((l) => {
        const k = l.toLowerCase();
        if (l.length > 30 && seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    return { url: r.url, text: lines.join("\n") };
  });
  return { sources, meta, via: okPages.map((r) => r.via) };
}

const SYSTEM = `You turn hackathon rule pages into a submission checklist and a judging rubric.
Use ONLY the provided page text. Never invent requirements.
For every item copy a "quote": a verbatim span (8-45 words) from the page text that states it. Copy characters exactly.
Include only requirements about the submitted project: what must be submitted, links, code, repository, license, video, deployment, documentation, language, timing of the work, team size, disclosure of third-party code.
Skip prizes, judges, conduct, eligibility of people (age, student status, country), and IP rights granted to the organizer.
level = "must" when the page uses must / required / will be disqualified / mandatory; otherwise "should".
Also count deliverables the page describes participants producing or publishing (e.g. "deploy a working build, record a walkthrough, publish on Devpost", "a live deployment ... carries more weight") as requirements; list each deliverable as its own item with its own quote.
topic routing. Each topic is an automated check that verifies ONLY what is described; use it only when the requirement asks for exactly that, otherwise use "other":
- repo_public: a source code repository link must be provided / be public
- license: the repository must carry an open-source license or LICENSE file
- readme_setup: the repository README must explain setup / how to run (NOT the Devpost text description)
- architecture_doc: an architecture explanation or diagram must be provided
- third_party_credit: third-party code, libraries, APIs or assets must be credited / disclosed (NOT permission, trademark or licence-compliance rules)
- demo_video: a demo video link must be provided and be viewable (NOT rules about what the video shows or who narrates it)
- video_length: the video has a maximum length (set max_seconds, e.g. "3 minutes" -> 180)
- live_demo: a live deployment / hosted URL / working demo link must be provided
- build_window: the work must be created or significantly updated during the event period
- team_size: maximum team size (set max_members)
- english: submission materials must be in English
- screenshots: images or screenshots are required
- other: anything else about the submission (video content, description text, permissions, platform-specific files, conditional rules)
Also extract the judging rubric: each criterion with its weight in percent if stated (else null), a one-line description, and a verbatim quote.
Return at most 18 requirements and 8 rubric criteria. JSON only.`;

const SCHEMA = {
  type: "object",
  properties: {
    requirements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          quote: { type: "string" },
          level: { type: "string", enum: ["must", "should"] },
          topic: { type: "string", enum: [...TOPICS] },
          max_seconds: { type: ["number", "null"] },
          max_members: { type: ["number", "null"] },
        },
        required: ["text", "quote", "level", "topic"],
      },
    },
    rubric: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, weight: { type: ["number", "null"] }, description: { type: "string" }, quote: { type: "string" } },
        required: ["name", "description", "quote"],
      },
    },
  },
  required: ["requirements", "rubric"],
};

interface RawExtraction {
  requirements: { text: string; quote: string; level: "must" | "should"; topic: Topic; max_seconds: number | null; max_members: number | null }[];
  rubric: { name: string; weight: number | null; description: string; quote: string }[];
}

export function parseExtraction(raw: unknown): RawExtraction {
  const o = obj(raw, "root");
  const reqs = arr(o.requirements, "requirements").map((r, i) => {
    const x = obj(r, `requirements[${i}]`);
    return {
      text: str(x.text, `requirements[${i}].text`, { max: 200 }),
      quote: str(x.quote, `requirements[${i}].quote`, { max: 600 }),
      level: oneOf(x.level, ["must", "should"] as const, `requirements[${i}].level`),
      topic: TOPICS.includes(x.topic as Topic) ? (x.topic as Topic) : "other",
      max_seconds: optNum(x.max_seconds),
      max_members: optNum(x.max_members),
    };
  });
  const rubric = (o.rubric == null ? [] : arr(o.rubric, "rubric")).map((r, i) => {
    const x = obj(r, `rubric[${i}]`);
    return {
      name: str(x.name, `rubric[${i}].name`, { max: 120 }),
      weight: optNum(x.weight),
      description: str(x.description ?? "", `rubric[${i}].description`, { max: 300, allowEmpty: true }),
      quote: str(x.quote ?? "", `rubric[${i}].quote`, { max: 600, allowEmpty: true }),
    };
  });
  return { requirements: reqs, rubric };
}

/** Keep only what is grounded in the page; also verify numeric params against the quote. */
export function groundExtraction(raw: RawExtraction, sources: RulesSource[]): Pick<RulesDigest, "requirements" | "rubric" | "dropped"> {
  const requirements: Requirement[] = [];
  const dropped: RulesDigest["dropped"] = [];
  const seen = new Set<string>();
  for (const r of raw.requirements) {
    let grounding: "exact" | "fuzzy" | null = null;
    let source = "";
    for (const s of sources) {
      grounding = groundQuote(r.quote, s.text);
      if (grounding) {
        source = s.url;
        break;
      }
    }
    if (!grounding) {
      dropped.push({ text: r.text, quote: r.quote, reason: "quote not found on the rules pages" });
      continue;
    }
    const key = `${r.topic}|${r.quote.slice(0, 60).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const nums = numbersIn(r.quote);
    const params: Requirement["params"] = {};
    let topic = r.topic;
    if (topic === "video_length") {
      // Accept "3 minutes" -> 180 only if 3 is in the quote.
      const sec = r.max_seconds;
      if (sec && (nums.includes(sec) || nums.includes(sec / 60))) params.max_seconds = sec;
      else {
        const m = r.quote.match(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:-|\s)?(minutes?|mins?)\b/i);
        const n = m ? numbersIn(m[1])[0] : undefined;
        if (n) params.max_seconds = n * 60;
        else topic = "demo_video";
      }
    }
    if (topic === "team_size" && r.max_members && nums.includes(r.max_members)) params.max_members = r.max_members;
    requirements.push({
      id: `R${requirements.length + 1}`,
      text: r.text,
      quote: r.quote,
      source,
      level: r.level,
      topic,
      params: Object.keys(params).length ? params : undefined,
      grounding,
    });
  }
  const rubric: RubricCriterion[] = [];
  for (const c of raw.rubric) {
    const ok = !c.quote || sources.some((s) => groundQuote(c.quote, s.text) || groundQuote(c.name, s.text));
    if (!ok) {
      dropped.push({ text: `rubric: ${c.name}`, quote: c.quote, reason: "rubric quote not found" });
      continue;
    }
    const weight = c.weight != null && c.quote && numbersIn(c.quote).includes(c.weight) ? c.weight : c.weight != null && sources.some((s) => s.text.includes(`${c.weight}%`)) ? c.weight : null;
    rubric.push({ name: c.name, weight, description: c.description, quote: c.quote });
  }
  return { requirements, rubric, dropped };
}

// ---------- keyword fallback (no model available) ----------

const KEYWORD_ROUTES: [RegExp, Topic][] = [
  [/\b(\d+|one|two|three|four|five|ten)\s*(?:-|\s)?(minutes?|mins?)\b.*video|video.*\b(\d+|one|two|three|four|five|ten)\s*(?:-|\s)?(minutes?|mins?)\b/i, "video_length"],
  [/\bvideo|walkthrough\b/i, "demo_video"],
  [/open[- ]source licen[cs]e|license file|\bLICENSE\b/, "license"],
  [/\brepo(sitory)?\b|source code|github/i, "repo_public"],
  [/live (deployment|demo|url|link)|deployed|hosted (url|app)|working demo link/i, "live_demo"],
  [/(developed|built|created|written) during|sprint window|submission period|pre-existing/i, "build_window"],
  [/teams? of up to|maximum (team|of \d+ (members|people))/i, "team_size"],
  [/credit|disclos|third[- ]party|attribut/i, "third_party_credit"],
  [/architecture/i, "architecture_doc"],
  [/\bin english\b/i, "english"],
  [/screenshot/i, "screenshots"],
  [/readme|setup instructions|installation|how to run/i, "readme_setup"],
];

export function keywordRequirements(sources: RulesSource[]): Requirement[] {
  const out: Requirement[] = [];
  const seen = new Set<Topic>();
  for (const s of sources) {
    const sentences = s.text.split("\n").flatMap((l) => l.split(/(?<=[.!?])\s+/));
    for (const sent of sentences) {
      if (sent.length < 25 || sent.length > 500) continue;
      if (!/\b(must|required|requirement|should|need to|needs to|include|submit|provide|expected)\b/i.test(sent)) continue;
      for (const [re, topic] of KEYWORD_ROUTES) {
        if (!re.test(sent) || seen.has(topic)) continue;
        seen.add(topic);
        const params: Requirement["params"] = {};
        if (topic === "video_length") {
          const m = sent.match(/(\d+|one|two|three|four|five|ten)\s*(?:-|\s)?(minutes?|mins?)/i);
          const n = m ? numbersIn(m[1])[0] : undefined;
          if (n) params.max_seconds = n * 60;
        }
        if (topic === "team_size") {
          const n = numbersIn(sent.match(/up to (\w+)|maximum of (\w+)/i)?.[0] ?? "")[0];
          if (n) params.max_members = n;
        }
        out.push({
          id: `R${out.length + 1}`,
          text: `(keyword match) ${topic.replace(/_/g, " ")}`,
          quote: sent.replace(/^- /, ""),
          source: s.url,
          level: /\bmust|required|disqualif/i.test(sent) ? "must" : "should",
          topic,
          params: Object.keys(params).length ? params : undefined,
          grounding: "exact",
        });
        break;
      }
    }
  }
  return out;
}

export function keywordRubric(sources: RulesSource[]): RubricCriterion[] {
  const out: RubricCriterion[] = [];
  for (const s of sources)
    for (const l of s.text.split("\n")) {
      const m = l.match(/^[-#\s]*([A-Z][^()%]{3,80}?)\s*\((\d{1,3})%\)/);
      if (m && !out.some((c) => c.name === m[1].trim())) out.push({ name: m[1].trim(), weight: Number(m[2]), description: "", quote: l.slice(0, 300) });
    }
  return out;
}

export async function runRulesAgent(
  env: Env,
  target: { hackathonUrl: string | null; rulesText?: string },
  fetchPage: PageFetch,
  log: LlmCallRecord[],
): Promise<RulesDigest> {
  const hackathonUrl = target.hackathonUrl ?? "pasted rules";
  const { sources, meta } = target.rulesText
    ? { sources: [{ url: target.hackathonUrl ?? "pasted rules", text: target.rulesText }], meta: { name: null, start: null, end: null, deadlineText: null } }
    : await fetchRulesSources(hackathonUrl, fetchPage);
  let budget = MAX_SOURCE_CHARS;
  const pageText = sources
    .map((s) => {
      const t = s.text.slice(0, Math.max(0, budget));
      budget -= t.length;
      return `=== PAGE ${s.url} ===\n${t}`;
    })
    .join("\n\n");

  const base: Omit<RulesDigest, "requirements" | "rubric" | "dropped" | "model"> = {
    hackathon: { name: meta.name ?? hackathonUrl, url: hackathonUrl, start: meta.start, end: meta.end, deadlineText: meta.deadlineText },
    sources: sources.map((s) => ({ url: s.url, chars: s.text.length })),
  };

  try {
    const { value, model } = await callJson(
      env,
      { label: "rules.extract", system: SYSTEM, user: pageText, schema: SCHEMA, parse: parseExtraction, maxTokens: 5000, timeoutMs: 60_000 },
      log,
    );
    const grounded = groundExtraction(value, sources);
    // Some events (in-person hackathons) publish no submission rules at all; that is a valid, empty answer.
    if (!grounded.requirements.length && value.requirements.length) throw new LlmUnavailable("exhausted", "every extracted requirement failed grounding");
    return { ...base, ...grounded, model };
  } catch (e) {
    if (!(e instanceof LlmUnavailable)) throw e;
    return {
      ...base,
      requirements: keywordRequirements(sources),
      rubric: keywordRubric(sources),
      dropped: [{ text: "AI extraction unavailable", quote: "", reason: `${e.kind}: fell back to keyword extraction` }],
      model: null,
    };
  }
}
