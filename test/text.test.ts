import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { groundQuote, htmlToText, normalize, numbersIn } from "../src/tools/text";

const rules = readFileSync(new URL("./fixtures/devpost-hackathon-rules.html", import.meta.url), "utf8");
const home = readFileSync(new URL("./fixtures/devpost-hackathon-home.html", import.meta.url), "utf8");

describe("htmlToText", () => {
  it("keeps rule text and drops page chrome", () => {
    const t = htmlToText(rules);
    expect(t).toContain("Original Sprint Work & Disclosure:");
    expect(t).toContain("teams of up to 4 members");
    expect(t).not.toContain("Host an internal hackathon");
    expect(t).not.toContain("Careers");
  });
  it("keeps the rubric with weights", () => {
    const t = htmlToText(home);
    expect(t).toMatch(/Technical Architecture & Engineering Depth \(35%\)/);
  });
});

describe("groundQuote", () => {
  const src = htmlToText(rules);
  it("accepts an exact quote despite whitespace and case", () => {
    expect(groundQuote("participants may compete individually or in teams of up to  4 members", src)).toBe("exact");
  });
  it("accepts a lightly edited quote as fuzzy", () => {
    expect(groundQuote("All core application code, prompts and agent logic must be developed during the Dec 1 - Dec 7, 2026 sprint window", src)).toBe("fuzzy");
  });
  it("rejects an invented requirement", () => {
    expect(groundQuote("Submissions must include a 5 minute video hosted on Vimeo with captions", src)).toBeNull();
  });
  it("rejects very short quotes", () => {
    expect(groundQuote("must", src)).toBeNull();
  });
});

describe("numbersIn / normalize", () => {
  it("reads digits and number words", () => {
    expect(numbersIn("a video of up to three minutes, teams of 4")).toEqual(expect.arrayContaining([3, 4]));
  });
  it("normalizes typographic punctuation", () => {
    expect(normalize("It’s “fine” — really")).toBe(`it's "fine" - really`);
  });
});

describe("groundQuote order", () => {
  it("rejects the right words in the wrong order", () => {
    const src = "Teams must submit a public repository and a demo video before the deadline closes on Friday.";
    expect(groundQuote("Teams must submit a public repository and a demo video before the deadline", src)).toBe("exact");
    expect(groundQuote("before the deadline closes a demo video and a public repository teams must submit", src)).toBeNull();
  });
});
