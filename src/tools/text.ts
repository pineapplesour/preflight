// HTML -> readable text, and the quote-grounding check that keeps the rules
// agent honest: a requirement only survives if its quote is really on the page.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", mdash: "-", ndash: "-", hellip: "...", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z0-9]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16) || 32);
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10) || 32);
    return m;
  });
}

/** Strip chrome (scripts, nav, footer, forms) and keep block structure as lines. */
export function htmlToText(html: string): string {
  let h = html;
  // Devpost: page content starts after the challenge tab bar.
  const nav = h.indexOf('id="challenge-navigation"');
  if (nav > 0) {
    const after = h.indexOf("</nav>", nav);
    const close = after > 0 && after - nav < 6000 ? after + 6 : h.indexOf(">", nav) + 1;
    h = h.slice(close);
  }
  const foot = h.search(/<footer\b/i);
  if (foot > 0) h = h.slice(0, foot);
  h = h
    .replace(/<(script|style|noscript|svg|template|iframe|form|select)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|aside)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<h([1-6])\b[^>]*>/gi, "\n## ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|tr|table|ul|ol|h[1-6]|blockquote|pre|dd|dt)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const lines = decodeEntities(h)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l) => l && l !== "-" && l !== "##");
  // Collapse "- " / "## " markers that ended up on their own line.
  const out: string[] = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    if ((prev === "-" || prev === "##") && l) out[out.length - 1] = `${prev} ${l}`;
    else out.push(l);
  }
  return out.join("\n");
}

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‛`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^a-z0-9$%@.'"/:+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const tokens = (s: string) => normalize(s).split(/[\s/]+/).filter((t) => t.length > 1);

/**
 * Is `quote` present in `source`? "exact" after normalization; "fuzzy" when a
 * window of the source holds >= 85% of the quote's tokens and >= 80% of them in
 * the same order (models drop a word or merge a list item); otherwise null.
 */
export function groundQuote(quote: string, source: string): "exact" | "fuzzy" | null {
  const q = normalize(quote);
  if (q.length < 12) return null;
  const s = normalize(source);
  if (s.includes(q)) return "exact";
  const qt = tokens(quote);
  if (qt.length < 4) return null;
  const st = tokens(source);
  const want = new Map<string, number>();
  for (const t of qt) want.set(t, (want.get(t) ?? 0) + 1);
  // Sliding window over the source; `hit` = sum over tokens of min(have, need).
  const win = Math.ceil(qt.length * 1.6);
  const have = new Map<string, number>();
  let hit = 0;
  for (let j = 0; j < st.length; j++) {
    const t = st[j];
    const c = (have.get(t) ?? 0) + 1;
    have.set(t, c);
    if (c <= (want.get(t) ?? 0)) hit++;
    if (j >= win) {
      const o = st[j - win];
      const oc = have.get(o)!;
      if (oc <= (want.get(o) ?? 0)) hit--;
      have.set(o, oc - 1);
    }
    // A window that holds enough of the quote's words must also hold them in order.
    if (hit / qt.length >= 0.85 && lcs(qt, st.slice(Math.max(0, j - win + 1), j + 1)) / qt.length >= 0.8) return "fuzzy";
  }
  return null;
}

/** Longest common subsequence length of two token lists. */
function lcs(a: string[], b: string[]): number {
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}

/** Numbers that literally appear in a quote ("3 minutes", "up to 4 members"). */
export function numbersIn(quote: string): number[] {
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const out = [...quote.matchAll(/\b\d+(?:\.\d+)?\b/g)].map((m) => Number(m[0]));
  for (const [w, n] of Object.entries(words)) if (new RegExp(`\\b${w}\\b`, "i").test(quote)) out.push(n);
  return out;
}

export function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
