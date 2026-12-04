import { esc, safeUrl, streamAudit } from "./client.js";

const $ = (s) => document.querySelector(s);
let limit = null;
const CONCURRENCY = 2;
const MAX_PROJECTS = 12; // the shared free model quota is small; screen in batches

$("#sexample").onclick = () => {
  $("#sform").elements.hackathonUrl.value = "https://treehacks-2025.devpost.com/";
  $("#sform").elements.projects.value = "";
  limit = 6;
  $("#sform").requestSubmit();
};

function rowHtml(r) {
  const s = r.summary;
  const status = r.error
    ? `<span class="badge" style="background:var(--red50);color:var(--red)">error</span>`
    : !s
      ? `<span class="badge" style="background:var(--blue50);color:var(--blue)">${r.started ? "running" : "queued"}</span>`
      : s.fail
        ? `<span class="badge" style="background:var(--red50);color:var(--red)">${s.fail} fail</span>`
        : `<span class="badge" style="background:var(--green50);color:var(--green)">complete</span>`;
  const fails = r.error ? esc(r.error) : (r.fails || []).map((f) => `<div>${esc(f)}</div>`).join("") || (s ? "<small>none</small>" : "");
  const link = r.id ? `<a href="/?r=${esc(r.id)}" target="_blank" rel="noopener">open</a>` : "";
  return `<tr><td><a href="${esc(safeUrl(r.url) || "#")}" target="_blank" rel="noopener">${esc(r.url.replace("https://devpost.com/software/", ""))}</a></td><td>${status}${s ? `<br><small>${s.warn} warn · ${s.pass} pass</small>` : ""}</td><td>${fails}</td><td>${link}</td></tr>`;
}

$("#sform").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const hackathonUrl = f.elements.hackathonUrl.value.trim();
  let urls = f.elements.projects.value.split(/\s+/).map((s) => s.trim()).filter((s) => /^https:\/\/devpost\.com\/software\//.test(s));
  $("#serr").hidden = true;
  $("#srun").disabled = true;
  try {
    if (!urls.length) {
      const r = await fetch(`/api/gallery?url=${encodeURIComponent(hackathonUrl)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Could not load the gallery");
      urls = j.projects;
      if (!urls.length) throw new Error("The gallery is empty or hidden until judging starts. Paste project URLs instead.");
    }
    urls = [...new Set(urls)].slice(0, limit ?? MAX_PROJECTS);
    limit = null;
    const rows = urls.map((url) => ({ url }));
    const draw = () => {
      $("#srows").innerHTML = rows.map(rowHtml).join("");
      const done = rows.filter((r) => r.summary || r.error).length;
      $("#ssub").textContent = `${done} of ${rows.length} screened · ${rows.filter((r) => r.summary?.fail).length} with failures`;
    };
    $("#sresult").hidden = false;
    draw();
    let next = 0;
    const worker = async () => {
      while (next < rows.length) {
        const r = rows[next++];
        r.started = true;
        draw();
        const reqText = {};
        const results = {};
        try {
          await streamAudit({ projectUrl: r.url, hackathonUrl, mode: "screen" }, (ev) => {
            if (ev.type === "rules") for (const q of ev.digest.requirements) reqText[q.id] = q.text;
            if (ev.type === "check") for (const c of ev.results) results[c.requirementId] = c;
            if (ev.type === "report") (r.summary = ev.summary), (r.id = ev.id);
            if (ev.type === "fatal") r.error = ev.message;
          });
          r.fails = Object.values(results).filter((c) => c.verdict === "fail").map((c) => `${reqText[c.requirementId] || c.requirementId}: ${c.reason}`);
        } catch (ex) {
          r.error = ex.message;
        }
        draw();
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } catch (ex) {
    $("#serr").textContent = ex.message;
    $("#serr").hidden = false;
  } finally {
    $("#srun").disabled = false;
  }
});
