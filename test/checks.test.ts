import { describe, expect, it } from "vitest";
import { baselineChecks, CHECKERS, runDeterministic } from "../src/checks/registry";
import type { Facts } from "../src/checks/evidence";
import type { Requirement } from "../src/core/types";
import type { RepoFacts } from "../src/tools/github";

const repo = (over: Partial<RepoFacts> = {}): RepoFacts => ({
  owner: "a", name: "b", url: "https://github.com/a/b", reachable: true, status: 200, private: false, fork: false,
  defaultBranch: "main", createdAt: "2026-12-02T10:00:00Z", pushedAt: null, licenseSpdx: "MIT", description: null, languages: [],
  files: ["README.md", "LICENSE", "src/index.ts", "test/a.test.ts", ".github/workflows/ci.yml"], filesTruncated: false,
  readme: "# B\n## Run it locally\n```bash\nnpm install\nnpm run dev\n```\n## Architecture\n```mermaid\ngraph TD\n```\n## Credits\n- vitest",
  readmePath: "README.md", commitCount: 12, firstCommitAt: "2026-12-02T10:00:00Z", lastCommitAt: "2026-12-05T10:00:00Z", degraded: null, ...over,
});
const facts = (over: Partial<Facts> = {}): Facts => ({
  repo: repo(), repoError: null, site: null, video: null, project: null, projectUrl: null,
  rules: { hackathon: { name: "X", url: "https://x.devpost.com/", start: "2026-12-01T00:00:00-05:00", end: "2026-12-07T00:00:00-05:00", deadlineText: null }, requirements: [], rubric: [], dropped: [], sources: [], model: "m" },
  ...over,
});
const req = (topic: Requirement["topic"], params?: Requirement["params"]): Requirement => ({ id: "R1", text: topic, quote: "q", source: "s", level: "must", topic, params, grounding: "exact" });

describe("deterministic checkers", () => {
  it("passes a public licensed repo with setup docs and architecture", () => {
    for (const t of ["repo_public", "license", "readme_setup", "architecture_doc", "third_party_credit", "build_window"] as const)
      expect(CHECKERS[t]!(req(t), facts())?.verdict, t).toBe("pass");
  });
  it("fails a private repo but says 'unknown' when no repo was given", () => {
    expect(CHECKERS.license!(req("license"), facts({ repo: repo({ reachable: false, status: 404 }) }))?.verdict).toBe("fail");
    expect(CHECKERS.license!(req("license"), facts({ repo: null }))?.verdict).toBe("unknown");
    expect(CHECKERS.repo_public!(req("repo_public"), facts({ repo: null }))?.verdict).toBe("fail");
  });
  it("warns when history starts well before the event", () => {
    const r = CHECKERS.build_window!(req("build_window"), facts({ repo: repo({ createdAt: "2026-10-01T00:00:00Z", firstCommitAt: "2026-10-01T00:00:00Z" }) }));
    expect(r?.verdict).toBe("warn");
    expect(r?.reason).toMatch(/days before/);
  });
  it("enforces the video limit taken from the rules", () => {
    const video = { url: "u", provider: "youtube" as const, id: "x", reachable: true, status: 200, title: "t", author: null, durationSec: 200, note: null };
    expect(CHECKERS.video_length!(req("video_length", { max_seconds: 180 }), facts({ video }))?.verdict).toBe("fail");
    expect(CHECKERS.video_length!(req("video_length", { max_seconds: 240 }), facts({ video }))?.verdict).toBe("pass");
    expect(CHECKERS.video_length!(req("video_length", { max_seconds: 240 }), facts({ video: { ...video, durationSec: null } }))?.verdict).toBe("unknown");
  });
  it("flags placeholder deployments", () => {
    const site = { url: "u", finalUrl: "https://x.app", ok: true, status: 200, ms: 100, https: true, title: "Vite + React", bytes: 10, textChars: 10, hops: [], error: null, placeholder: 'default template title "Vite + React"', excerpt: "" };
    expect(CHECKERS.live_demo!(req("live_demo"), facts({ site }))?.verdict).toBe("fail");
  });
  it("sends 'other' topics to the judge", () => {
    const { decided, undecided } = runDeterministic([req("other"), { ...req("license"), id: "R2" }], facts());
    expect(undecided.map((q) => q.id)).toEqual(["R1"]);
    expect(decided.map((c) => c.requirementId)).toEqual(["R2"]);
  });
});

describe("baseline", () => {
  it("catches committed secrets but ignores .env.example", () => {
    const b = baselineChecks(facts({ repo: repo({ files: [".env", ".env.example", "README.md"] }) }));
    const s = b.find((x) => x.id === "B-secrets")!;
    expect(s.verdict).toBe("fail");
    expect(s.reason).toContain(".env");
    expect(s.reason).not.toContain(".env.example");
  });
  it("credits tests and CI", () => {
    const b = baselineChecks(facts());
    expect(b.find((x) => x.id === "B-tests")?.verdict).toBe("pass");
    expect(b.find((x) => x.id === "B-ci")?.verdict).toBe("pass");
  });
});
