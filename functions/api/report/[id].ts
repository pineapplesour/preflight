// GET /api/report/:id -> the stored event log of a finished audit (30-day permalink).
import type { Env } from "../../../src/core/env";
import { cacheGet } from "../../../src/core/cache";

export const onRequestGet: PagesFunction<Env> = async (ctx) => {
  const id = String(ctx.params.id ?? "");
  if (!/^[A-Za-z0-9]{6,16}$/.test(id)) return new Response(JSON.stringify({ error: "bad id" }), { status: 400 });
  const stored = await cacheGet(ctx.env, `report:${id}`);
  if (!stored) return new Response(JSON.stringify({ error: "report not found or expired" }), { status: 404, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify(stored), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
};
