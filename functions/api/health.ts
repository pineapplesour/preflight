// GET /api/health -> bindings present + model chain (no secrets).
import type { Env } from "../../src/core/env";
import { modelChain } from "../../src/core/llm";

export const onRequestGet: PagesFunction<Env> = async (ctx) =>
  Response.json({ ok: true, ai: Boolean(ctx.env.AI), kv: Boolean(ctx.env.PREFLIGHT_KV), githubToken: Boolean(ctx.env.GITHUB_TOKEN), models: modelChain(ctx.env) });
