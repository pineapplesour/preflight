import { esc, safeUrl, streamAudit } from "./client.js";

const $ = (s, el = document) => el.querySelector(s);

const AGENTS = [
  ["scout", "Scout", "Reads the Devpost project page for links"],
  ["rules", "Rules agent", "Extracts quote-grounded requirements · LLM"],
  ["repo", "Repo collector", "GitHub API, raw-file fallback"],
  ["site", "Site probe", "Loads the live demo"],
  ["video", "Video probe", "oEmbed + length"],
  ["checks", "Rule checkers", "Deterministic verdicts"],
  ["judge", "Judge agent", "Undecided items only; can read repo files and site pages · LLM"],
  ["coach", "Rubric coach", "Weighted fixes · LLM"],
];

const EXAMPLES = {
  self: {
    tab: "links",
    hackathonUrl: "https://zyrelyx-global-ai-hackathon.devpost.com/",
    repoUrl: "https://github.com/pineapplesour/preflight",
    siteUrl: "https://preflight-audit.pages.dev/",
    videoUrl: window.PREFLIGHT_DEMO_VIDEO || "",
  },
  devpost: { tab: "devpost", projectUrl: "https://devpost.com/software/yakguk-korean-pharmacy-explained" },
};

const SEVERITY = { fail: 0, warn: 1, unknown: 2, manual: 3, pass: 4, pending: 5 };
const VERDICT_LABEL = { pass: "Pass", warn: "Warn", fail: "Fail", unknown: "Unknown", manual: "Check by hand", pending: "Checking" };

let state;
function reset() {
  state = { steps: {}, links: null, rules: null, evidence: [], checks: {}, baseline: [], coach: undefined, coachNote: null, usage: [], report: null, fatal: null, started: Date.now(), replayed: false };
}

// ---------- form ----------
let tab = "devpost";
function setTab(t) {
  tab = t;
  document.querySelectorAll(".seg button").forEach((b) => {
    const on = b.dataset.tab === t;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on);
  });
  document.querySelectorAll(".tab").forEach((p) => (p.hidden = p.dataset.pane !== t));
}
document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
document.querySelectorAll("[data-example]").forEach((b) =>
  b.addEventListener("click", () => {
    const ex = EXAMPLES[b.dataset.example];
    const f = $("#form");
    f.reset();
    setTab(ex.tab);
    for (const [k, v] of Object.entries(ex)) if (f.elements[k]) f.elements[k].value = v;
    f.requestSubmit();
  }),
);

function readForm() {
  const f = $("#form");
  const v = (n) => f.elements[n].value.trim();
  return tab === "devpost"
    ? { projectUrl: v("projectUrl") }
    : { hackathonUrl: v("hackathonUrl"), repoUrl: v("repoUrl"), siteUrl: v("siteUrl"), videoUrl: v("videoUrl"), rulesText: v("rulesText") };
}

let controller = null;
$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#formError");
  err.hidden = true;
  const body = readForm();
  controller?.abort();
  controller = new AbortController();
  reset();
  $("#result").hidden = false;
  render();
  $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  const btn = $("#run");
  btn.disabled = true;
  btn.textContent = "Running…";
  try {
    await streamAudit(body, onEvent, controller.signal);
  } catch (ex) {
    if (ex.name !== "AbortError") {
      err.textContent = ex.message;
      err.hidden = false;
      if (!state.steps.scout && !state.steps.rules) $("#result").hidden = true;
      $("#hero").scrollIntoView({ behavior: "smooth" });
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Run preflight";
    render();
  }
});

function onEvent(ev) {
  switch (ev.type) {
    case "step":
      if (ev.agent === "report") state.replayed = true;
      else state.steps[ev.agent] = { ...state.steps[ev.agent], ...ev, at: Date.now() };
      break;
    case "links":
      state.links = ev.links;
      break;
    case "rules":
      state.rules = ev.digest;
      break;
    case "evidence":
      state.evidence = ev.items;
      break;
    case "check":
      for (const r of ev.results) state.checks[r.requirementId] = r;
      break;
    case "baseline":
      state.baseline = ev.items;
      break;
    case "coach":
      state.coach = ev.items;
      state.coachNote = ev.note || null;
      break;
    case "usage":
      state.usage = ev.calls;
      break;
    case "report":
      state.report = ev;
      if (ev.id) history.replaceState(null, "", `?r=${ev.id}`);
      break;
    case "fatal":
      state.fatal = ev.message;
      break;
  }
  render();
}

// ---------- render ----------
const evLink = (id) => `<a class="evchip" href="#${esc(id)}">${esc(id)}</a>`;

function renderTrace() {
  const running = !state.report && !state.fatal;
  $("#trace").innerHTML = AGENTS.map(([key, name, sub]) => {
    const s = state.steps[key];
    const status = s?.status ?? (running ? "wait" : "skip");
    const ms = s?.ms != null ? `<span class="ms">${s.ms >= 1000 ? (s.ms / 1000).toFixed(1) + " s" : s.ms + " ms"}</span>` : "";
    return `<li class="st-${status}"><span class="dot"></span><div><b>${esc(name)}</b>${ms}<small>${esc(s?.note || sub)}</small></div></li>`;
  }).join("");
  const calls = state.usage || [];
  if (calls.length) {
    const tok = calls.reduce((n, c) => n + (c.promptTokens || 0) + (c.completionTokens || 0), 0);
    $("#usage").innerHTML = `<h3>Model calls</h3><table>${calls
      .map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.model.split("/").pop())}</td><td>${c.ok ? "ok" : "failed"}${c.attempts > 1 ? ` (${c.attempts} tries)` : ""}</td><td>${(c.ms / 1000).toFixed(1)} s</td></tr>`)
      .join("")}</table><small>${tok.toLocaleString()} tokens total. Failed calls fall through to the next model in the chain.</small>`;
  } else $("#usage").innerHTML = "";
}

function renderSummary() {
  const el = $("#summary");
  if (state.fatal) {
    el.className = "card summary bad";
    el.innerHTML = `<h2>The audit stopped</h2><p>${esc(state.fatal)}</p>`;
    return;
  }
  const rep = state.report;
  if (!rep) {
    const n = Object.keys(state.checks).length;
    const total = state.rules?.requirements.length;
    el.className = "card summary";
    el.innerHTML = `<div class="spinner"></div><div><h2>Auditing…</h2><p>${total ? `${n} of ${total} requirements checked` : "Reading the rules and collecting evidence in parallel"}</p></div>`;
    return;
  }
  const s = rep.summary;
  let cls = "good",
    head = "Ready to submit",
    sub = "Nothing in the checklist failed.";
  if (s.mustFail) (cls = "bad"), (head = `${s.mustFail} must-fix item${s.mustFail > 1 ? "s" : ""} before you submit`), (sub = "These break a requirement the rules call mandatory.");
  else if (s.fail) (cls = "bad"), (head = `${s.fail} item${s.fail > 1 ? "s" : ""} will likely be flagged`), (sub = "Fix the failed items below.");
  else if (s.mustUnverified) (cls = "mid"), (head = `Not ready yet: ${s.mustUnverified} mandatory item${s.mustUnverified > 1 ? "s" : ""} to check by hand`), (sub = "Nothing failed, but these could not be verified from the evidence.");
  else if (s.warn || s.unknown) (cls = "mid"), (head = "No blockers found"), (sub = `${s.warn + s.unknown} item(s) are worth a second look.`);
  if (!Object.keys(state.checks).length)
    (cls = "mid"), (head = "No rules to check against"), (sub = state.rules ? "The event's pages list no submission requirements. Baseline checks are below; paste the rules if they live elsewhere." : "Add a hackathon URL or paste the rules text.");
  el.className = `card summary ${cls}`;
  const tile = (n, label, k) => `<div class="tile t-${k}"><b>${n}</b><span>${label}</span></div>`;
  el.innerHTML = `<div><h2>${esc(head)}</h2><p>${esc(sub)}${state.replayed ? " (replayed from a run in the last 15 minutes)" : ""}</p></div>
    <div class="tiles">${tile(s.fail, "fail", "fail")}${tile(s.warn, "warn", "warn")}${tile(s.unknown + s.manual, "by hand", "manual")}${tile(s.pass, "pass", "pass")}</div>`;
}

function renderLinks() {
  const l = state.links;
  const el = $("#links");
  if (!l) return (el.hidden = true);
  el.hidden = false;
  const row = (label, u) => `<div><span>${label}</span>${safeUrl(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, ""))}</a>` : `<em>not found</em>`}</div>`;
  el.innerHTML = `<div class="linkrow">${row("Hackathon", l.hackathonUrl)}${row("Repository", l.repoUrl)}${row("Live demo", l.siteUrl)}${row("Video", l.videoUrl)}</div>${
    l.notes?.length ? `<small>${l.notes.map(esc).join(" · ")}</small>` : ""
  }`;
}

function checkRow(title, res, extra = "") {
  const v = res?.verdict ?? "pending";
  const by = res?.by === "ai" ? `<span class="by ai">judge model</span>` : res?.by === "rule" ? `<span class="by">rule</span>` : "";
  return `<li class="check v-${v}">
    <span class="badge">${VERDICT_LABEL[v]}</span>
    <div class="body">
      <div class="title">${title}</div>
      ${res ? `<p class="reason">${esc(res.reason)}</p>` : ""}
      ${extra}
      ${res?.support ? `<p class="support"><span>Verified in evidence</span>“${esc(res.support)}”</p>` : ""}
      ${res?.fix ? `<p class="fix"><b>Fix:</b> ${esc(res.fix)}</p>` : ""}
      <div class="meta">${by}${(res?.evidence || []).map(evLink).join("")}</div>
    </div></li>`;
}

function renderChecks() {
  const reqs = state.rules?.requirements || [];
  const h = state.rules?.hackathon;
  $("#rulesMeta").textContent = state.rules
    ? `${reqs.length} requirements from ${h?.name || "the rules"}${state.rules.model ? ` · extracted by ${state.rules.model.split("/").pop()}` : " · keyword fallback (model unavailable)"}`
    : state.steps.rules?.status === "error"
      ? "The rules page could not be read."
      : state.steps.rules?.status === "skip"
        ? "No hackathon given."
        : "Reading the rules…";
  if (state.steps.rules?.status === "error" && !state.rules) {
    $("#checks").innerHTML = `<li class="empty">${esc(state.steps.rules.note)}<br><button type="button" class="chip" id="pasteRules">Paste the rules text instead</button></li>`;
    $("#pasteRules").onclick = () => {
      setTab("links");
      const f = $("#form");
      if (state.links) for (const k of ["hackathonUrl", "repoUrl", "siteUrl", "videoUrl"]) if (state.links[k]) f.elements[k].value = state.links[k];
      $("details.paste").open = true;
      f.elements.rulesText.focus();
      $("#hero").scrollIntoView({ behavior: "smooth" });
    };
  } else {
    const sorted = [...reqs].sort((a, b) => SEVERITY[state.checks[a.id]?.verdict ?? "pending"] - SEVERITY[state.checks[b.id]?.verdict ?? "pending"] || (a.level === "must" ? -1 : 1));
    $("#checks").innerHTML = sorted
      .map((q) => {
        const src = safeUrl(q.source);
        const quote = `<details class="quote"><summary>Rule says</summary><blockquote>“${esc(q.quote)}”</blockquote><small>${src ? `<a href="${esc(src)}" target="_blank" rel="noopener">${esc(src.replace(/^https?:\/\//, ""))}</a> · ` : ""}${q.grounding === "exact" ? "quote found verbatim" : "quote found with minor differences"}</small></details>`;
        return checkRow(`${esc(q.text)} <span class="lvl ${q.level}">${q.level}</span>`, state.checks[q.id], quote);
      })
      .join("");
  }
  const dropped = state.rules?.dropped || [];
  const d = $("#dropped");
  d.hidden = !dropped.length;
  if (dropped.length) {
    $("summary", d).textContent = `${dropped.length} extracted item(s) were dropped because their quote is not on the page`;
    $("ul", d).innerHTML = dropped.map((x) => `<li><b>${esc(x.text)}</b> - ${esc(x.reason)}${x.quote ? `<br><small>“${esc(x.quote)}”</small>` : ""}</li>`).join("");
  }
}

function renderBaseline() {
  $("#baselineCard").hidden = !state.baseline.length;
  $("#baseline").innerHTML = state.baseline.map((b) => checkRow(esc(b.title), { ...b, by: "rule" })).join("");
}

function renderCoach() {
  const card = $("#coachCard");
  if (state.coach === undefined) {
    const running = state.steps.coach?.status === "start";
    card.hidden = !running;
    if (running) $("#coach").innerHTML = `<p class="muted">The coach is reading the rubric…</p>`;
    return;
  }
  card.hidden = false;
  if (!state.coach) return ($("#coach").innerHTML = `<p class="muted">${esc(state.coachNote || "No rubric coaching for this run.")}</p>`);
  $("#coach").innerHTML = state.coach
    .map(
      (c) => `<div class="crit">
      <div class="crit-head"><b>${esc(c.criterion)}</b>${c.weight != null ? `<span class="weight">${c.weight}%</span>` : ""}</div>
      ${c.verifiable ? `<p>${esc(c.verifiable)}</p>` : ""}
      ${c.gaps.length ? `<ul class="gaps">${c.gaps.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>` : ""}
      ${c.fixes.length ? `<ol class="fixes">${c.fixes.map((f) => `<li><b>${esc(f.action)}</b>${f.why ? `<span> ${esc(f.why)}</span>` : ""} ${f.evidence.map(evLink).join("")}</li>`).join("")}</ol>` : ""}
    </div>`,
    )
    .join("");
}

function renderEvidence() {
  $("#evidenceCard").hidden = !state.evidence.length;
  $("#evidence").innerHTML = state.evidence
    .map((e) => {
      const u = safeUrl(e.url);
      return `<li id="${esc(e.id)}"><span class="evid">${esc(e.id)}</span><div><b>${esc(e.label)}</b>${u ? ` <a href="${esc(u)}" target="_blank" rel="noopener">open</a>` : ""}<p>${esc(e.detail)}</p></div></li>`;
    })
    .join("");
}

function fixesMarkdown() {
  const reqs = new Map((state.rules?.requirements || []).map((q) => [q.id, q]));
  const lines = [`# Preflight fixes${state.rules?.hackathon?.name ? ` for ${state.rules.hackathon.name}` : ""}`, ""];
  for (const c of Object.values(state.checks).sort((a, b) => SEVERITY[a.verdict] - SEVERITY[b.verdict]))
    if (c.verdict !== "pass") lines.push(`- [ ] **${c.verdict.toUpperCase()}** ${reqs.get(c.requirementId)?.text ?? c.requirementId}: ${c.reason}${c.fix ? ` Fix: ${c.fix}` : ""}`);
  for (const b of state.baseline) if (b.verdict !== "pass") lines.push(`- [ ] **${b.verdict.toUpperCase()}** ${b.title}: ${b.reason}${b.fix ? ` Fix: ${b.fix}` : ""}`);
  for (const c of state.coach || []) for (const f of c.fixes) lines.push(`- [ ] (${c.criterion}${c.weight != null ? `, ${c.weight}%` : ""}) ${f.action}`);
  return lines.join("\n");
}

function renderShare() {
  const el = $("#share");
  if (!state.report) return (el.hidden = true);
  el.hidden = false;
  const link = state.report.id ? `${location.origin}/?r=${state.report.id}` : null;
  el.innerHTML = `${link ? `<div class="perma"><span>Permalink (30 days)</span><input readonly value="${esc(link)}"><button type="button" class="chip" data-copy="link">Copy</button></div>` : ""}
    <div class="row"><button type="button" class="chip" data-copy="md">Copy fixes as a Markdown checklist</button><button type="button" class="chip" data-dl="json">Download JSON</button></div>`;
  el.querySelectorAll("[data-copy]").forEach(
    (b) =>
      (b.onclick = async () => {
        await navigator.clipboard.writeText(b.dataset.copy === "link" ? link : fixesMarkdown());
        b.textContent = "Copied";
      }),
  );
  $("[data-dl]", el).onclick = () => {
    const blob = new Blob([JSON.stringify({ links: state.links, rules: state.rules, evidence: state.evidence, checks: state.checks, baseline: state.baseline, coach: state.coach, usage: state.usage, report: state.report }, null, 2)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `preflight-${state.report.id || "report"}.json` });
    a.click();
  };
}

function render() {
  renderTrace();
  renderSummary();
  renderLinks();
  renderChecks();
  renderBaseline();
  renderCoach();
  renderEvidence();
  renderShare();
}

// ---------- permalink replay ----------
const rid = new URLSearchParams(location.search).get("r");
if (rid && /^[A-Za-z0-9]{6,16}$/.test(rid)) {
  reset();
  $("#result").hidden = false;
  render();
  fetch(`/api/report/${rid}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error("This report has expired or does not exist."))))
    .then((stored) => {
      const inp = stored.input || {};
      if (inp.projectUrl) $("#form").elements.projectUrl.value = inp.projectUrl;
      else {
        setTab("links");
        for (const k of ["hackathonUrl", "repoUrl", "siteUrl", "videoUrl"]) if (inp[k]) $("#form").elements[k].value = inp[k];
      }
      for (const ev of stored.events) onEvent(ev);
    })
    .catch((e) => onEvent({ type: "fatal", message: e.message }));
}
