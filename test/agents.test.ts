import { describe, expect, it } from "vitest";
import { groundExtraction, keywordRequirements, keywordRubric, parseExtraction } from "../src/agents/rules";
import { parseJudge } from "../src/agents/judge";
import { parseCoach } from "../src/agents/coach";
import { classifyAiError, extractJson } from "../src/core/llm";

const sources = [{ url: "https://x.devpost.com/rules", text: "## Rules\n- Your demo video must be no longer than three minutes and uploaded to YouTube.\n- Teams of up to 4 members.\n## Judging\nTechnical Depth (35%) - architecture and code quality." }];

describe("rules agent post-processing", () => {
  it("keeps grounded items and drops invented ones", () => {
    const raw = parseExtraction({
      requirements: [
        { text: "Video at most 3 minutes", quote: "Your demo video must be no longer than three minutes", level: "must", topic: "video_length", max_seconds: 180 },
        { text: "Must use Rust", quote: "All projects must be written in Rust and deployed on Fly.io", level: "must", topic: "other" },
      ],
      rubric: [{ name: "Technical Depth", weight: 35, description: "", quote: "Technical Depth (35%)" }],
    });
    const g = groundExtraction(raw, sources);
    expect(g.requirements).toHaveLength(1);
    expect(g.requirements[0].params).toEqual({ max_seconds: 180 });
    expect(g.dropped[0].text).toBe("Must use Rust");
    expect(g.rubric[0].weight).toBe(35);
  });
  it("refuses a number that is not in the quote", () => {
    const raw = parseExtraction({ requirements: [{ text: "team", quote: "Teams of up to 4 members.", level: "must", topic: "team_size", max_members: 5 }], rubric: [] });
    expect(groundExtraction(raw, sources).requirements[0].params).toBeUndefined();
  });
  it("coerces unknown topics to other and accepts a page with no rules", () => {
    expect(parseExtraction({ requirements: [{ text: "t", quote: "q", level: "must", topic: "nonsense" }], rubric: [] }).requirements[0].topic).toBe("other");
    expect(parseExtraction({ requirements: [], rubric: [] }).requirements).toEqual([]);
  });
  it("keyword fallback still produces grounded, parameterised items", () => {
    const k = keywordRequirements(sources);
    expect(k.find((q) => q.topic === "video_length")?.params).toEqual({ max_seconds: 180 });
    expect(keywordRubric(sources)[0]).toMatchObject({ name: "Technical Depth", weight: 35 });
  });
});

describe("judge / coach validators", () => {
  const ev = [
    { id: "E-readme", kind: "repo" as const, label: "README", detail: "4,000 chars", text: "## Run it locally\nnpm install and npm run dev starts the server on port 8788." },
    { id: "E-site", kind: "site" as const, label: "site", detail: "GET answered 200" },
  ];
  it("keeps a verdict whose support is in the cited evidence", () => {
    const r = parseJudge({ results: [{ id: "R1", verdict: "pass", reason: "ok", evidence: ["E-readme"], support: "npm install and npm run dev starts the server" }] }, new Set(["R1"]), ev);
    expect(r.results[0]).toMatchObject({ verdict: "pass", evidence: ["E-readme"] });
  });
  it("discards invented support, and re-cites support found in another item", () => {
    const r = parseJudge(
      { results: [
        { id: "R1", verdict: "pass", reason: "ok", evidence: ["E-readme"], support: "the project ships a Dockerfile for production" },
        { id: "R2", verdict: "pass", reason: "ok", evidence: ["E-site"], support: "npm install and npm run dev starts the server" },
        { id: "R3", verdict: "pass", reason: "ok", evidence: ["E-made-up"], support: "anything at all here" },
      ] },
      new Set(["R1", "R2", "R3"]),
      ev,
    );
    expect(r.results.map((x) => x.verdict)).toEqual(["manual", "pass", "manual"]);
    expect(r.results[0].reason).toMatch(/discarded/);
    expect(r.results[1].evidence).toEqual(["E-readme", "E-site"]);
  });
  it("accepts a fail by absence only when it says what it searched", () => {
    const r = parseJudge(
      { results: [
        { id: "R1", verdict: "fail", reason: "no json", evidence: [], searched: ["E-readme", "E-site"] },
        { id: "R2", verdict: "fail", reason: "no json", evidence: [] },
      ] },
      new Set(["R1", "R2"]),
      ev,
    );
    expect(r.results.map((x) => x.verdict)).toEqual(["fail", "manual"]);
    expect(r.results[0].evidence).toEqual(["E-readme", "E-site"]);
  });
  it("collects tool requests in round one and refuses need_more in the last round", () => {
    const raw = { results: [{ id: "R1", verdict: "need_more", reason: "", evidence: [] }], requests: [{ tool: "repo_file", arg: "agent.json", for: "R1" }, { tool: "shell", arg: "rm -rf /", for: "R1" }] };
    const r1 = parseJudge(raw, new Set(["R1"]), ev, true);
    expect(r1.pending).toEqual(["R1"]);
    expect(r1.requests).toEqual([{ tool: "repo_file", arg: "agent.json", for: "R1" }]);
    const r2 = parseJudge(raw, new Set(["R1"]), ev, false);
    expect(r2.results[0].verdict).toBe("manual");
    expect(r2.requests).toEqual([]);
  });
  it("drops uncited coach fixes and sorts by weight", () => {
    const rubric = [{ name: "Demo", weight: 15, description: "", quote: "" }, { name: "Architecture", weight: 35, description: "", quote: "" }];
    const out = parseCoach({ criteria: [
      { criterion: "Demo", verifiable: "v", gaps: [], fixes: [{ action: "a", why: "w", evidence: [] }] },
      { criterion: "Architecture", verifiable: "v", gaps: ["g"], fixes: [{ action: "b", why: "w", evidence: ["E-tree"] }] },
    ] }, rubric, new Set(["E-tree"]));
    expect(out[0].criterion).toBe("Architecture");
    expect(out[1].fixes).toHaveLength(0);
  });
});

describe("llm helpers", () => {
  it("extracts JSON from fenced or chatty replies", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":2} hope that helps')).toEqual({ a: 2 });
    expect(() => extractJson("no json")).toThrow();
  });
  it("classifies Workers AI errors", () => {
    expect(classifyAiError("AiError: 4006: you have used up your daily free allocation of 10,000 neurons")).toBe("quota");
    expect(classifyAiError("3040: Capacity temporarily exceeded")).toBe("capacity");
    expect(classifyAiError("boom")).toBe("other");
  });
});
