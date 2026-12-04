import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { classifyLinks, hackathonPages, isDevpostHackathon, parseDevpostProject, parseGallery, parseHackathonMeta } from "../src/tools/devpost";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

describe("hackathon pages", () => {
  it("reads the event window from JSON-LD", () => {
    const m = parseHackathonMeta(fx("devpost-hackathon-home.html"));
    expect(m.name).toBe("Zyrelyx Global AI Hackathon");
    expect(m.start).toBe("2026-12-01T00:00:00.000-05:00");
    expect(m.end).toBe("2026-12-07T00:00:00.000-05:00");
    expect(m.deadlineText).toMatch(/Dec\s+7, 2026/);
  });
  it("knows which pages hold the rules", () => {
    expect(isDevpostHackathon("https://zyrelyx-global-ai-hackathon.devpost.com/")).toBe(true);
    expect(isDevpostHackathon("https://devpost.com/software/x")).toBe(false);
    expect(hackathonPages("https://x.devpost.com/updates")).toEqual(["https://x.devpost.com/", "https://x.devpost.com/rules"]);
    expect(hackathonPages("https://lu.ma/some-event")).toEqual(["https://lu.ma/some-event"]);
  });
});

describe("project page", () => {
  const p = parseDevpostProject(fx("devpost-project.html"));
  it("extracts links, video, team and story sections", () => {
    expect(p.title).toBe("Yakguk: Korean pharmacy, explained");
    expect(p.links[0]).toBe("https://yakguk-kr.pages.dev/");
    expect(p.videoUrl).toBe("https://www.youtube.com/watch?v=wNeDblg3z_A");
    expect(p.teamSize).toBe(1);
    expect(p.imageCount).toBeGreaterThan(3);
    expect(p.submittedTo).toEqual(["https://cognizant-agenticweb.devpost.com/"]);
    expect(p.sections).toEqual(expect.arrayContaining(["Inspiration", "What it does", "How we built it"]));
    expect(p.builtWith).toContain("cloudflare-pages");
  });
});

describe("classifyLinks / gallery", () => {
  it("separates repo, video and site", () => {
    expect(classifyLinks(["https://youtu.be/abcdefghijk", "https://github.com/a/b", "https://docs.google.com/x", "https://app.example.com"])).toEqual({
      repo: "https://github.com/a/b",
      site: "https://app.example.com",
      video: "https://youtu.be/abcdefghijk",
    });
  });
  it("lists unique project URLs", () => {
    const html = '<a href="https://devpost.com/software/a-b">x</a><a href="https://devpost.com/software/a-b">y</a><a href="https://devpost.com/software/new">n</a>';
    expect(parseGallery(html)).toEqual(["https://devpost.com/software/a-b"]);
  });
});
