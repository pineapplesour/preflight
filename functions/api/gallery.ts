// GET /api/gallery?url=https://<event>.devpost.com/project-gallery&page=1 -> project URLs (organizer screening).
import type { Env } from "../../src/core/env";
import { makePageFetch } from "../../src/tools/fetcher";
import { isDevpostHackathon, parseGallery } from "../../src/tools/devpost";

export const onRequestGet: PagesFunction<Env> = async (ctx) => {
  const u = new URL(ctx.request.url);
  const target = u.searchParams.get("url") ?? "";
  const page = Math.min(50, Math.max(1, Number(u.searchParams.get("page") ?? 1) || 1));
  if (!isDevpostHackathon(target)) return Response.json({ error: "url must be a Devpost hackathon (https://<name>.devpost.com/...)" }, { status: 400 });
  const origin = new URL(target).origin;
  const r = await makePageFetch(ctx.env)(`${origin}/project-gallery?page=${page}`, { timeoutMs: 12_000 });
  if (!r.ok) return Response.json({ error: `gallery: ${r.error ?? `HTTP ${r.status}`}` }, { status: 502 });
  const projects = parseGallery(r.text);
  return Response.json({ hackathonUrl: `${origin}/`, page, projects, hasMore: projects.length >= 24 });
};
