import { afterEach, describe, expect, it, vi } from "vitest";
import { callJson, GEMINI_CHAIN, modelChain } from "../src/core/llm";
import type { LlmCallRecord } from "../src/core/types";

const call = {
  label: "t",
  system: "sys",
  user: "u",
  schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
  parse: (raw: unknown) => {
    if (typeof (raw as any)?.ok !== "boolean") throw new Error("ok missing");
    return raw as { ok: boolean };
  },
};

const quotaAi = { run: vi.fn(async () => { throw new Error("4006: you have used up your daily free allocation of 10,000 neurons"); }) };

afterEach(() => vi.unstubAllGlobals());

describe("model chain fallback", () => {
  it("adds Gemini only when the key is configured", () => {
    expect(modelChain({ AI: quotaAi } as any).some((m) => m.startsWith("gemini/"))).toBe(false);
    expect(modelChain({ AI: quotaAi, GEMINI_API_KEY: "k" } as any).slice(-GEMINI_CHAIN.length)).toEqual(GEMINI_CHAIN);
  });

  it("skips the rest of Workers AI after a quota error and records the Gemini model that answered", async () => {
    quotaAi.run.mockClear();
    const fetchMock = vi.fn(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      expect(body.systemInstruction.parts[0].text).toBe("sys");
      expect(body.generationConfig.responseJsonSchema).toEqual(call.schema);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }], modelVersion: "gemini-x", usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const log: LlmCallRecord[] = [];
    const out = await callJson({ AI: quotaAi, GEMINI_API_KEY: "k" } as any, call, log);
    expect(out.value).toEqual({ ok: true });
    expect(out.model).toBe("gemini/gemini-x");
    expect(quotaAi.run).toHaveBeenCalledTimes(1);
    expect(log.filter((r) => r.error?.startsWith("skipped")).length).toBe(2);
    expect(log.at(-1)).toMatchObject({ ok: true, model: "gemini/gemini-x", promptTokens: 5 });
  });

  it("moves down the Gemini chain on a 429", async () => {
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (n++ === 0 ? new Response(JSON.stringify({ error: { message: "Resource exhausted" } }), { status: 429 }) : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":false}' }] } }] })))));
    const log: LlmCallRecord[] = [];
    const out = await callJson({ AI: quotaAi, GEMINI_API_KEY: "k" } as any, call, log);
    expect(out.value).toEqual({ ok: false });
    expect(out.model).toBe(GEMINI_CHAIN[1]);
  });
});
