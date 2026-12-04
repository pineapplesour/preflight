// POST /api/audit -> Server-Sent Events stream of AuditEvent objects.
import type { Env } from "../../src/core/env";
import type { AuditEvent } from "../../src/core/types";
import { InputError, runAudit, validateInput } from "../../src/orchestrator";
import { admitVisitor } from "../../src/core/ratelimit";

export const MAX_BODY = 64_000; // JSON escaping can grow 30,000 characters of rules text

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

export const onRequestPost: PagesFunction<Env> = async (ctx) => {
  const raw = await ctx.request.text();
  // Pasted rules text may be up to 30,000 characters (validateInput); leave room for the other fields.
  if (raw.length > MAX_BODY) return json(413, { error: "request body too large" });
  let input;
  try {
    input = validateInput(JSON.parse(raw || "{}"));
  } catch (e) {
    if (e instanceof InputError || e instanceof SyntaxError) return json(400, { error: (e as Error).message });
    throw e;
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let open = true;
  const send = async (ev: AuditEvent) => {
    if (!open) return;
    try {
      await writer.write(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
    } catch {
      open = false; // client went away; keep auditing so the report is still stored
    }
  };
  // Comment line every 15 s keeps proxies from closing a quiet stream during long model calls.
  const beat = setInterval(() => open && writer.write(enc.encode(`: keep-alive\n\n`)).catch(() => (open = false)), 15_000);
  const ip = ctx.request.headers.get("cf-connecting-ip");
  const done = runAudit(ctx.env, input, send, { admit: () => admitVisitor(ctx.env, ip) })
    .catch((e) => send({ type: "fatal", message: `Audit crashed: ${(e as Error).message}` }))
    .finally(async () => {
      clearInterval(beat);
      if (open) await writer.close().catch(() => {});
    });
  ctx.waitUntil(done);
  return new Response(readable, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
};
