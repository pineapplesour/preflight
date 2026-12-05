// One entry point for every model call: structured JSON out, validated, with
// timeouts, a repair pass for malformed output, and a fallback model chain.
// Agents never touch env.AI directly.

import type { Env } from "./env";
import type { LlmCallRecord } from "./types";

// Ordered by quality, then by cost: the fallbacks are 3-20x cheaper per token on the free quota.
export const DEFAULT_CHAIN = ["@cf/openai/gpt-oss-120b", "@cf/openai/gpt-oss-20b", "@cf/meta/llama-4-scout-17b-16e-instruct"];

/**
 * Second provider, used only when every Workers AI model above failed (in practice: the free
 * daily neuron allocation is spent). Gemini's free tier is a separate quota, so an audit still
 * finishes. Needs the GEMINI_API_KEY secret; without it the chain is Workers AI only.
 */
export const GEMINI_CHAIN = ["gemini/gemini-3.5-flash", "gemini/gemini-3.1-flash-lite", "gemini/gemini-2.5-flash"];
const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

export type LlmFailureKind = "quota" | "exhausted";

/** Thrown when no model in the chain produced valid output. Callers must degrade, not crash. */
export class LlmUnavailable extends Error {
  constructor(public kind: LlmFailureKind, message: string) {
    super(message);
  }
}

export interface JsonCall<T> {
  label: string;
  system: string;
  user: string;
  /** JSON Schema handed to the model as response_format. */
  schema: Record<string, unknown>;
  /** Our own validator. Throw with a human-readable message on bad shape. */
  parse: (raw: unknown) => T;
  maxTokens?: number;
  timeoutMs?: number;
}

type Msg = { role: "system" | "user" | "assistant"; content: string };

export function classifyAiError(message: string): "quota" | "capacity" | "other" {
  if (/4006|neuron|daily free allocation|upgrade to access/i.test(message)) return "quota";
  if (/3040|capacity|429|rate limit|too many requests|overloaded/i.test(message)) return "capacity";
  return "other";
}

/** Pull the first JSON object out of a model reply (tolerates code fences and chatter). */
export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error("reply contained no JSON object");
  }
}

function replyText(out: unknown): ModelReply {
  const o = out as any;
  if (o?.choices?.[0]?.message) {
    const content = o.choices[0].message.content;
    return { text: typeof content === "string" ? content : JSON.stringify(content ?? ""), promptTokens: o.usage?.prompt_tokens, completionTokens: o.usage?.completion_tokens };
  }
  if (o && "response" in o) {
    const r = o.response;
    return { text: typeof r === "string" ? r : JSON.stringify(r), promptTokens: o.usage?.prompt_tokens, completionTokens: o.usage?.completion_tokens };
  }
  return { text: typeof o === "string" ? o : JSON.stringify(o) };
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export function modelChain(env: Env): string[] {
  const custom = env.MODEL_CHAIN?.split(",").map((s) => s.trim()).filter(Boolean);
  const primary = custom?.length ? custom : DEFAULT_CHAIN;
  const extra = env.GEMINI_API_KEY ? GEMINI_CHAIN.filter((m) => !primary.includes(m)) : [];
  return [...primary, ...extra];
}

const isGemini = (model: string) => model.startsWith("gemini/");

interface ModelReply {
  text: string;
  promptTokens?: number;
  completionTokens?: number;
  /** The model that actually answered, when the provider reports it (Gemini aliases resolve server-side). */
  servedBy?: string;
}

/** Same request shape for both providers; JSON mode + schema on each. */
async function runModel(env: Env, model: string, messages: Msg[], call: JsonCall<unknown>, signal: AbortSignal): Promise<ModelReply> {
  if (!isGemini(model)) {
    const out = await env.AI.run(model as any, {
      messages,
      response_format: { type: "json_schema", json_schema: call.schema },
      max_tokens: call.maxTokens ?? 2500,
      temperature: 0.1,
      reasoning_effort: "low",
    } as any);
    return replyText(out);
  }
  const name = model.slice("gemini/".length);
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const body = {
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    contents: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
    generationConfig: {
      temperature: 0.1,
      // Thinking tokens count against maxOutputTokens on Gemini, so give the budget on top.
      maxOutputTokens: (call.maxTokens ?? 2500) + 1024,
      thinkingConfig: { thinkingBudget: 1024 },
      responseMimeType: "application/json",
      responseJsonSchema: call.schema,
    },
  };
  const res = await fetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(name)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY ?? "" },
    body: JSON.stringify(body),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    const msg = String(data?.error?.message ?? res.statusText).slice(0, 160);
    // 429 = this model's free-tier bucket is empty; treat like capacity and move down the chain.
    throw new Error(`gemini ${res.status}${res.status === 429 ? " rate limit" : ""}: ${msg}`);
  }
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.filter((p: any) => !p.thought && typeof p.text === "string").map((p: any) => p.text).join("");
  if (!text) throw new Error(`gemini returned no text (finish: ${data?.candidates?.[0]?.finishReason ?? "none"})`);
  return {
    text,
    promptTokens: data?.usageMetadata?.promptTokenCount,
    completionTokens: data?.usageMetadata?.candidatesTokenCount,
    servedBy: data?.modelVersion ? `gemini/${data.modelVersion}` : undefined,
  };
}

export async function callJson<T>(env: Env, call: JsonCall<T>, log: LlmCallRecord[]): Promise<{ value: T; model: string }> {
  const chain = modelChain(env);
  const errors: string[] = [];
  let quotaHit = false;

  for (const model of chain) {
    // Every Workers AI model draws on the same daily allocation: once one reports it spent,
    // the rest of the Workers AI chain would fail the same way, so go straight to the next provider.
    if (quotaHit && !isGemini(model)) {
      log.push({ label: call.label, model, ok: false, ms: 0, attempts: 0, error: "skipped: Workers AI daily quota already spent" });
      continue;
    }
    const started = Date.now();
    const messages: Msg[] = [
      { role: "system", content: call.system },
      { role: "user", content: call.user },
    ];
    let attempts = 0;
    let lastError = "";
    let usage: { p?: number; c?: number } = {};
    let servedBy: string | undefined;
    // Two tries per model: the original, then one repair turn if the JSON was bad.
    while (attempts < 2) {
      attempts++;
      let text = "";
      try {
        const ctl = new AbortController();
        const r = await withTimeout(runModel(env, model, messages, call as JsonCall<unknown>, ctl.signal), call.timeoutMs ?? 45_000, `${model}`).catch((e) => {
          ctl.abort();
          throw e;
        });
        text = r.text;
        usage = { p: r.promptTokens, c: r.completionTokens };
        servedBy = r.servedBy;
      } catch (e) {
        lastError = (e as Error).message;
        const kind = classifyAiError(lastError);
        if (kind === "quota") quotaHit = true;
        // Transport/capacity/quota problems: move on to the next model, don't repair.
        break;
      }
      try {
        const value = call.parse(extractJson(text));
        // Record the model that really answered (Gemini resolves aliases server-side), so reports stay honest.
        const used = servedBy ?? model;
        log.push({ label: call.label, model: used, ok: true, ms: Date.now() - started, attempts, promptTokens: usage.p, completionTokens: usage.c });
        return { value, model: used };
      } catch (e) {
        lastError = `invalid output: ${(e as Error).message}`;
        messages.push({ role: "assistant", content: text.slice(0, 6000) });
        messages.push({
          role: "user",
          content: `Your previous reply was rejected by the validator: ${lastError}. Return only the corrected JSON object that matches the schema.`,
        });
      }
    }
    log.push({ label: call.label, model, ok: false, ms: Date.now() - started, attempts, error: lastError.slice(0, 200) });
    errors.push(`${model}: ${lastError}`);
  }
  throw new LlmUnavailable(quotaHit ? "quota" : "exhausted", errors.join(" | "));
}
