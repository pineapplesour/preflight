// One entry point for every model call: structured JSON out, validated, with
// timeouts, a repair pass for malformed output, and a fallback model chain.
// Agents never touch env.AI directly.

import type { Env } from "./env";
import type { LlmCallRecord } from "./types";

// Ordered by quality, then by cost: the fallbacks are 3-20x cheaper per token on the free quota.
export const DEFAULT_CHAIN = ["@cf/openai/gpt-oss-120b", "@cf/openai/gpt-oss-20b", "@cf/meta/llama-4-scout-17b-16e-instruct"];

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

function replyText(out: unknown): { text: string; promptTokens?: number; completionTokens?: number } {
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
  return custom?.length ? custom : DEFAULT_CHAIN;
}

export async function callJson<T>(env: Env, call: JsonCall<T>, log: LlmCallRecord[]): Promise<{ value: T; model: string }> {
  const chain = modelChain(env);
  const errors: string[] = [];
  let quotaHit = false;

  for (const model of chain) {
    const started = Date.now();
    const messages: Msg[] = [
      { role: "system", content: call.system },
      { role: "user", content: call.user },
    ];
    let attempts = 0;
    let lastError = "";
    let usage: { p?: number; c?: number } = {};
    // Two tries per model: the original, then one repair turn if the JSON was bad.
    while (attempts < 2) {
      attempts++;
      let text = "";
      try {
        const out = await withTimeout(
          env.AI.run(model as any, {
            messages,
            response_format: { type: "json_schema", json_schema: call.schema },
            max_tokens: call.maxTokens ?? 2500,
            temperature: 0.1,
            reasoning_effort: "low",
          } as any),
          call.timeoutMs ?? 45_000,
          `${model}`,
        );
        const r = replyText(out);
        text = r.text;
        usage = { p: r.promptTokens, c: r.completionTokens };
      } catch (e) {
        lastError = (e as Error).message;
        const kind = classifyAiError(lastError);
        if (kind === "quota") quotaHit = true;
        // Transport/capacity/quota problems: move on to the next model, don't repair.
        break;
      }
      try {
        const value = call.parse(extractJson(text));
        log.push({ label: call.label, model, ok: true, ms: Date.now() - started, attempts, promptTokens: usage.p, completionTokens: usage.c });
        return { value, model };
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
