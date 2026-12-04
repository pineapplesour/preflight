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
  it("downgrades uncited verdicts to manual and ignores unknown ids", () => {
    const out = parseJudge(
      { results: [
        { id: "R1", verdict: "pass", reason: "ok", evidence: ["E-readme"] },
        { id: "R2", verdict: "fail", reason: "absent", evidence: ["E-made-up"] },
        { id: "R9", verdict: "pass", reason: "x", evidence: ["E-readme"] },
      ] },
      new Set(["R1", "R2"]),
      new Set(["E-readme"]),
    );
    expect(out.map((r) => [r.requirementId, r.verdict])).toEqual([["R1", "pass"], ["R2", "manual"]]);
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
