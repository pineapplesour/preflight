import { describe, expect, it } from "vitest";
import { isPublicHttpUrl } from "../src/core/http";
import { looksBlocked, relayEligible } from "../src/tools/fetcher";
import { lastPageFromLink, parseRepoUrl } from "../src/tools/github";
import { isoDurationToSec, parseVideoUrl } from "../src/tools/media";
import { InputError, summarize, validateInput } from "../src/orchestrator";

describe("SSRF guard", () => {
  it("blocks private and loopback targets", () => {
    for (const u of ["http://localhost:8080", "http://127.0.0.1", "http://10.0.0.5", "http://192.168.0.1", "http://169.254.169.254/latest", "http://172.20.1.1", "file:///etc/passwd", "http://[::1]/"])
      expect(isPublicHttpUrl(u), u).toBe(false);
    expect(isPublicHttpUrl("https://github.com/a/b")).toBe(true);
    // Alternative spellings of private addresses.
    for (const u of ["http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:a9fe:a9fe]/", "http://100.64.0.1/", "http://[::]/", "http://[fe90::1]/"])
      expect(isPublicHttpUrl(u), u).toBe(false);
  });
});

describe("fetcher", () => {
  it("recognises a bot challenge", () => {
    expect(looksBlocked({ ok: false, status: 403, url: "", ms: 0, headers: null, text: "<title>Just a moment...</title>", hops: [] })).toBe(true);
    expect(looksBlocked({ ok: false, status: 403, url: "", ms: 0, headers: null, text: "Forbidden", hops: [] })).toBe(false);
    expect(looksBlocked({ ok: false, status: 429, url: "", ms: 0, headers: null, text: "", hops: [] })).toBe(true);
  });
  it("only relays allowlisted hosts", () => {
    expect(relayEligible("https://devpost.com/software/x")).toBe(true);
    expect(relayEligible("https://my-event.devpost.com/rules")).toBe(true);
    expect(relayEligible("https://evil.com/?devpost.com")).toBe(false);
    expect(relayEligible("http://devpost.com/")).toBe(false);
  });
});

describe("parsers", () => {
  it("parses GitHub and video URLs", () => {
    expect(parseRepoUrl("https://github.com/pineapplesour/preflight.git")).toEqual({ owner: "pineapplesour", name: "preflight" });
    expect(parseRepoUrl("https://github.com/a/b/tree/main/src")).toEqual({ owner: "a", name: "b" });
    expect(parseRepoUrl("https://gitlab.com/a/b")).toBeNull();
    expect(lastPageFromLink('<https://api.github.com/x?per_page=1&page=2>; rel="next", <https://api.github.com/x?per_page=1&page=37>; rel="last"')).toBe(37);
    expect(parseVideoUrl("https://youtu.be/wNeDblg3z_A")).toEqual({ provider: "youtube", id: "wNeDblg3z_A" });
    expect(parseVideoUrl("https://www.youtube.com/shorts/wNeDblg3z_A")).toEqual({ provider: "youtube", id: "wNeDblg3z_A" });
    expect(parseVideoUrl("https://vimeo.com/123456")).toEqual({ provider: "vimeo", id: "123456" });
    expect(isoDurationToSec("PT2M5S")).toBe(125);
    expect(parseVideoUrl("https://www.youtube.com/embed/@somechannel?enablejsapi=1").id).toBeNull();
  });
});

describe("input validation and summary", () => {
  it("rejects incomplete or unsafe input", () => {
    expect(() => validateInput({})).toThrow(InputError);
    expect(() => validateInput({ hackathonUrl: "https://x.devpost.com/" })).toThrow(/at least one/);
    expect(() => validateInput({ hackathonUrl: "https://x.devpost.com/", siteUrl: "http://127.0.0.1" })).toThrow(/public/);
    expect(() => validateInput({ projectUrl: "https://example.com/p" })).toThrow(/devpost/);
    expect(validateInput({ projectUrl: "https://devpost.com/software/x", mode: "screen" }).mode).toBe("screen");
  });
  it("counts must-level failures separately", () => {
    const s = summarize(
      [{ requirementId: "R1", verdict: "fail", reason: "", evidence: [], by: "rule" }, { requirementId: "R2", verdict: "fail", reason: "", evidence: [], by: "rule" }, { requirementId: "R3", verdict: "pass", reason: "", evidence: [], by: "rule" }],
      new Set(["R1"]),
    );
    expect(s).toMatchObject({ fail: 2, pass: 1, mustFail: 1, ready: false });
  });
});

describe("video probe", () => {
  it("rejects a YouTube channel link without any network call", async () => {
    const { probeVideo } = await import("../src/tools/media");
    const v = await probeVideo("https://www.youtube.com/embed/@somechannel?enablejsapi=1", async () => {
      throw new Error("should not fetch");
    });
    expect(v.reachable).toBe(false);
    expect(v.note).toMatch(/channel, not a video/);
  });
});

import { MAX_BODY } from "../functions/api/audit";
describe("audit request size", () => {
  it("accepts the longest rules text the form allows, even with heavy JSON escaping", () => {
    const rulesText = ('Rule "1"\n').repeat(3000).slice(0, 30_000);
    const body = JSON.stringify({ hackathonUrl: "https://x.devpost.com/", repoUrl: "https://github.com/a/b", siteUrl: "https://a.pages.dev", videoUrl: "https://youtu.be/abcdefghijk", rulesText });
    expect(body.length).toBeLessThan(MAX_BODY);
  });
});
