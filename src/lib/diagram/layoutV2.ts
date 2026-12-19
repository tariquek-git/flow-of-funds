/**
 * Layout v2 (the default map layout; ?layout=v1 falls back to dagre): role
 * columns + ELK layered layout with orthogonal routing and label-aware
 * spacing.
 *
 * Why: the v1 map is dagre for node x/y only. Edges are then drawn as React
 * Flow smooth-steps between fixed right/left handles, patched by a detour
 * planner, and every marker/label/timing tag is placed afterwards by a greedy
 * solver that can only move a label along a path that was never given room for
 * it. v2 hands nodes AND labels to one engine: ELK's layered algorithm turns
 * each centre label into a dummy node, so it reserves space for the label
 * before it places cards and routes legs. Nothing is placed after the fact.
 *
 * Structure (desktop "grid"): every party gets a SIDE (payer side, networks
 * and rails, payee side) and a TIER (people, banks, rails, settlement). ELK
 * runs top-down with one partition per tier, and the in-tier model order is
 * payer side, rails, payee side, so the diagram forms the classic four-corner
 * rectangle:
 *
 *     payer ............................ payee
 *     payer's bank ................ payee's bank
 *                networks & rails
 *            settlement / central bank
 *
 * Phone ("stack"): the five role columns become five rows in one narrow
 * column. "row" keeps the role columns left to right (wide; kept for
 * comparison).
 *
 * Pure except for the optional text measurer (canvas measureText in the
 * browser, a character-width estimate in Node), so scripts can check it.
 */
import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import type { FlowOfFunds, FoFEdge, FoFNode } from "@/lib/schema/flow";
import type { DetailLevel } from "@/lib/state/store";
import { DIMS } from "@/lib/diagram/layout";
import { partyRole } from "@/lib/diagram/roles";
import { shortTiming } from "@/lib/diagram/timingTags";

/** The layout a new visitor gets, and the one the share page draws unless
    its link says ?layout=v1 / v2. The studio flag lives in layoutFlag.ts. */
export const LAYOUT_V2_DEFAULT = true;

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type V2Edge = { points: Pt[]; label: Rect | null; text: string; lines: string[]; timing: string | null };
export type V2Result = {
  direction: "RIGHT" | "DOWN";
  nodes: Record<string, Rect>;
  edges: Record<string, V2Edge>;
  columns: Record<string, number>;
  width: number;
  height: number;
};

// ─── labels ────────────────────────────────────────────────────────────────

/** Max characters per line of leg text in the pill (the step number rides in
    front). A label that does not fit one line wraps to a second. */
export const V2_LABEL_MAX = 24;
/** Lines of leg text a pill may hold. */
export const V2_LABEL_LINES = 2;

const LABEL_SWAPS: Array<[RegExp, string]> = [
  [/\bauthori[sz]ation\b/gi, "auth"],
  [/\binstruction\b/gi, "instr."],
  [/\bconfirmation\b/gi, "confirm"],
  [/\bnotification\b/gi, "notice"],
];

/** Words a clean label should not end on ("Send USDC to", "Credit user"). */
const DANGLING = /\s+(?:to|via|with|of|for|from|and|or|&|\+|the|a|an|in|on|at|by|into|vs\.?|per)$/i;

/** Greedy word wrap into at most `lines` lines of `max` chars; null if it
    does not fit. An "a/b" word may break after its slash. */
function wrapWords(t: string, max: number, lines: number, slash = false): string[] | null {
  if (!slash) return wrapTokens(t, max, lines, false) ?? wrapTokens(t, max, lines, true);
  return wrapTokens(t, max, lines, true);
}

function wrapTokens(t: string, max: number, lines: number, slash: boolean): string[] | null {
  // Tokens: [text, joined-to-previous-without-space]
  const toks: Array<[string, boolean]> = [];
  for (const w of t.split(" ")) {
    if (slash && w.includes("/") && !/^\/|\/$/.test(w)) {
      const bits = w.split(/(?<=\/)/);
      bits.forEach((b, i) => toks.push([b, i > 0]));
    } else toks.push([w, false]);
  }
  const out: string[] = [];
  let cur = "";
  for (const [w, glued] of toks) {
    if (w.length > max) return null;
    const next = cur ? `${cur}${glued ? "" : " "}${w}` : w;
    if (next.length <= max) cur = next;
    else {
      out.push(cur);
      cur = w;
      if (out.length >= lines) return null;
    }
  }
  if (cur) out.push(cur);
  if (out.length > lines) return null;
  if (out.length !== 2) return out;
  // Balance a two-line pill ("Merchant funded / net of fees", not
  // "Merchant funded net of / fees"): the split with the shortest long line.
  const join = (ts: Array<[string, boolean]>) => ts.map(([w, g], i) => (i && !g ? ` ${w}` : w)).join("");
  let best = out;
  let bestMax = Math.max(out[0].length, out[1].length);
  for (let i = 1; i < toks.length; i++) {
    const a = join(toks.slice(0, i));
    const b = join(toks.slice(i));
    const m = Math.max(a.length, b.length);
    if (m <= max && m < bestMax) {
      best = [a, b];
      bestMax = m;
    }
  }
  return best;
}

function tidyEnd(t: string): string {
  let out = t.replace(/[\s,;:/&+·→–—-]+$/, "");
  while (DANGLING.test(out)) out = out.replace(DANGLING, "").replace(/[\s,;:/&+·→–—-]+$/, "");
  return out;
}

function swapWords(t: string): string {
  let out = t;
  for (const [re, to] of LABEL_SWAPS)
    out = out.replace(re, (m) => (m[0] === m[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to));
  return out;
}

/** Words that open a trailing phrase: cutting just before one leaves a
    complete statement ("Pay network gas fee | in the chain's native asset"). */
const PHRASE_START = /^(?:to|in|into|for|via|with|from|on|at|by|of|after|before|using|under|per|as|if|when|because|so|then|and|or|but|including|incl\.?)$/i;

/**
 * Short on-line text for a leg, as pill lines (1 or 2, each <= 24 chars).
 * In order of preference, every result reads as a clean phrase:
 *   1. the label itself (parentheticals dropped) on one line, else wrapped
 *      onto two lines (plain words first, then auth / instr. / confirm);
 *   2. the label's opening clause, cut at ":" ";" "," or a spaced dash
 *      ("RTGS finality: debit payer ..." -> "RTGS finality: debit payer PSP
 *      PI"), or before a "·" / "→" aside, when that clause is two words+;
 *   3. the label cut just before a trailing phrase ("to ...", "in ...",
 *      "after ...") so it still ends on a whole statement;
 *   4. only then a word-boundary cut with an ellipsis.
 * The full label stays in the tooltip, the hover card and the inspector.
 */
export function compactLabelLines(label: string, max = V2_LABEL_MAX, lines = V2_LABEL_LINES): string[] {
  let t = label.replace(/\s*\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  if (!t) t = label.replace(/\s+/g, " ").trim();
  if (t.length <= max) return [t];
  const fit = (x: string) => wrapWords(x, max, lines);
  const variants = [...new Set([t, swapWords(t)])];
  for (const v of variants) {
    const f = fit(v);
    if (f) return f;
  }
  for (const v of variants) {
    // "·" and "→" start an aside: keep only what comes before.
    const head = v.split(/\s*[·→]\s*/)[0];
    const parts = head.split(/(\s*[;:]\s*|,\s+|\s+[–—-]\s+)/);
    let best: string[] | null = null;
    let acc = "";
    for (let i = 0; i < parts.length; i += 2) {
      acc = i === 0 ? parts[0] : `${acc}${parts[i - 1]}${parts[i]}`;
      const clause = tidyEnd(acc);
      if (clause.split(" ").length < 2) continue;
      const f = fit(clause);
      if (f) best = f;
      else break;
    }
    if (best && (head !== v || best.join(" ").length >= 12 || parts.length > 1)) return best;
  }
  for (const v of variants) {
    const head = v.split(/\s*[;·→]\s*|,\s+/)[0];
    const words = head.split(" ");
    for (let n = words.length - 1; n >= 2; n--) {
      if (!PHRASE_START.test(words[n])) continue;
      const cut = tidyEnd(words.slice(0, n).join(" "));
      const f = cut.split(" ").length >= 2 ? fit(cut) : null;
      if (f) return f;
    }
  }
  // Last resort: fill the lines word by word, leave room for the ellipsis.
  const sw = variants[variants.length - 1];
  let cut = "";
  for (const w of sw.split(" ")) {
    const next = cut ? `${cut} ${w}` : w;
    if (!fit(`${next}…`)) break;
    cut = next;
  }
  cut = tidyEnd(cut) || sw.slice(0, max - 1);
  return fit(`${cut}…`) ?? [`${sw.slice(0, max - 1)}…`];
}

/** Max characters of timing text inside the pill. Room for the common short
    phrases whole ("on wire receipt", "before first debit"). */
export const V2_TIMING_MAX = 18;

/** Clean short forms for timing text too long for the pill, first match
    wins. Each one says what the full text says, only shorter; the full
    timing stays on hover and in the inspector. */
const TIMING_SHORT_FORMS: Array<[RegExp, string]> = [
  [/\bsame[- ]day\b/i, "same day"],
  [/\bnext (business )?day\b|\bnext-day\b/i, "next day"],
  [/\bend[- ]of[- ]day\b/i, "end of day"],
  [/\bintraday\b/i, "intraday"],
  [/\breal[- ]?time\b/i, "real-time"],
  [/\bnear[- ]instant/i, "near-instant"],
  [/\binstant/i, "instant"],
  [/^\s*(?:within |in |under )?(?:a few )?seconds?\b/i, "seconds"],
  [/^\s*(?:within |in )?(?:a few )?minutes?\b/i, "minutes"],
  [/\bafter\b[^;]*\bconfirm/i, "after confirmation"],
  [/\bconfirm/i, "on confirmation"],
  [/\bafter\b[^;]*\b(receipt|receives?|received)\b/i, "after receipt"],
  [/\b(receipt|received)\b/i, "on receipt"],
  [/\bdeadline\b/i, "before deadline"],
  [/\bcut-?off\b/i, "before cut-off"],
  [/\bnext settlement\b/i, "next settlement"],
  [/\bsettlement date\b/i, "settlement date"],
  [/\bafter\b[^;]*\bsettle/i, "after settlement"],
  [/^\s*on\b[^;]*\bsettle/i, "on settlement"],
];

/**
 * Timing text for the pill: the settlement token when there is one ("T+1",
 * "T+1–T+2", "≤30 days"), else the short phrase when it fits (18 characters,
 * articles dropped), else a clean short form of the same meaning ("after
 * settlement", "on receipt"), else nothing. Never a phrase cut off mid-way
 * ("on wire…", "after the…", beta QA3). The full timing is on hover and in
 * the inspector.
 */
export function compactTiming(raw: string | undefined): string | null {
  const short = shortTiming(raw);
  if (!short) return null;
  const tp = short.match(/T\+\d(?:\s?[–-]\s?T\+\d)?/);
  if (tp) return tp[0].replace(/\s/g, "").replace("-", "–");
  const days = (raw ?? "").match(/(≤|up to|within|by)?\s*(\d+)\s*(?:calendar |business )?days?\b/i);
  if (days) return `${days[1] ? "≤" : ""}${days[2]} days`;
  const swaps: Array<[RegExp, string]> = [
    [/^next business day$/i, "next day"],
    [/^end-of-day batch$/i, "end of day"],
    [/^real-time\b.*/i, "real-time"],
    [/^instant\b.*/i, "instant"],
    [/^next-day\b.*/i, "next day"],
  ];
  let t = short.endsWith("…") ? "" : short;
  for (const [re, to] of swaps) t = t.replace(re, to);
  if (t && t.length <= V2_TIMING_MAX) return t;
  const bare = t.replace(/\b(the|a|an) /gi, "");
  if (bare && bare.length <= V2_TIMING_MAX) return bare;
  // Read the short forms off the edge's own first clause (what shortTiming
  // kept), falling back to the whole text.
  const clause = (raw ?? "").replace(/\([^)]*\)/g, "").split(/[;,]/)[0];
  const clock = clause.match(/^\s*(by|before|at|after)\s+(\d{1,2}(?::\d{2})?\s?(?:am|pm)\b(?:\s?[A-Z]{2}\b)?)/i);
  if (clock) return `${clock[1].toLowerCase()} ${clock[2]}`;
  for (const src of [clause, raw ?? ""])
    for (const [re, to] of TIMING_SHORT_FORMS) if (re.test(src)) return to;
  // No clean short form: leave the pill without a time rather than show a
  // phrase cut off mid-way; the hover card carries the full text.
  return null;
}

export type Measure = (text: string, font: "label" | "mono") => number;

/** ELK's padding around the whole layout (flow units); the canvas fit frames
    the drawing inside it with its own margin. */
export const V2_PADDING = 24;

/** Character-width estimate (Outfit 12.5px medium / JetBrains Mono 10px). */
export const estimateMeasure: Measure = (text, font) =>
  Math.ceil(text.length * (font === "mono" ? 6.1 : 7.0));

/** Browser measurer: canvas measureText with the page's fonts. */
export function canvasMeasure(): Measure {
  if (typeof document === "undefined") return estimateMeasure;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return estimateMeasure;
  const cs = getComputedStyle(document.body);
  const sans = cs.getPropertyValue("--font-geist-sans").trim() || "system-ui, sans-serif";
  const mono = cs.getPropertyValue("--font-geist-mono").trim() || "ui-monospace, monospace";
  return (text, font) => {
    ctx.font = font === "mono" ? `400 10px ${mono}` : `500 12.5px ${sans}`;
    return Math.ceil(ctx.measureText(text).width);
  };
}

/** Pill geometry. Keep in step with the v2 pill in FofEdgeV2.tsx.
    `line` = line height of the leg text; a 2-line pill is h + line tall. */
export const PILL = { h: 26, line: 15, circle: 19, digit: 6.5, cue: 8, cueGap: 4, gap: 7, padL: 3, padR: 10, sep: 14, border: 2 };

/** Width of the step number's own circle; grows with a second digit. */
export function stepCircleWidth(ordinal: number): number {
  return Math.ceil(PILL.circle + PILL.digit * (String(ordinal).length - 1));
}

/** Width of the step capsule: the number in its own circle, then a small,
    muted type cue outside it (2026-11-09: a "%" cue touching the digit read
    as "8%"). Mirrors the capsule in FofEdgeV2.tsx. */
export function stepCapsuleWidth(ordinal: number): number {
  return stepCircleWidth(ordinal) + PILL.cueGap + PILL.cue;
}

export function pillSize(ordinal: number | undefined, text: string | string[], timing: string | null, measure: Measure): { w: number; h: number } {
  const lines = typeof text === "string" ? [text] : text;
  const dot = ordinal != null ? stepCapsuleWidth(ordinal) + PILL.gap : 0;
  const tw = Math.max(0, ...lines.map((l) => measure(l, "label")));
  const tm = timing ? PILL.sep + measure(timing, "mono") + 6 : 0;
  return { w: PILL.padL + dot + tw + tm + PILL.padR + PILL.border, h: PILL.h + (lines.length - 1) * PILL.line };
}

// ─── role columns ──────────────────────────────────────────────────────────

const PAYER_RE = /\b(payer|sender|sending|originat\w*|odfi|issuer|cardholder|customer|shopper|buyer|consumer|employer|debtor|importer|remitter)\b/i;
const PAYEE_RE = /\b(payee|recipient|receiving|receiver|beneficiary|rdfi|acquir\w*|merchant|supplier|seller|employee|creditor|exporter|biller)\b/i;

/* Stablecoin "sandwich" (fiat in, token across, fiat out). The ramps name
   their side outright: an on-ramp (and the bank that funds it, "On-Ramp
   Receiving Bank") is on the payer side and an off-ramp on the payee side,
   whatever other keyword the label carries. The chain and the token issuer
   are the rail in the middle, like a card network. Without this the on-ramp
   landed in the rails row, its bank on the payee side ("Receiving") and the
   issuer on the payer side ("issuer"), so the USDC leg bounced between rows
   (beta QA3, e4-usdc). */
const ON_RAMP_RE = /\bon[- ]?ramp\b/i;
const OFF_RAMP_RE = /\boff[- ]?ramp\b/i;
const CHAIN_RE =
  /\b(block ?chain|on-?chain|token contract|distributed ledger|ethereum|solana|polygon|stellar|arbitrum|tron)\b/i;
const TOKEN_ISSUER_RE =
  /\b(stablecoin|usdc|usdt|eurc|pyusd|token)\b[^,;]*\bissuer\b|\bissuer\b[^,;]*\b(stablecoin|usdc|usdt|eurc|pyusd)\b|^(circle|tether|paxos)\b/i;

/** The chain or the token issuer: the rail in the middle of a stablecoin
    payment (exported for the layout check). */
export function isTokenRail(n: Pick<FoFNode, "label" | "subtype" | "type">): boolean {
  if (n.type === "endpoint") return false;
  const text = `${n.label} ${(n.subtype ?? "").replace(/[-_]/g, " ")}`;
  return CHAIN_RE.test(text) || TOKEN_ISSUER_RE.test(text);
}

function bfs(start: string, adj: Map<string, Set<string>>): Map<string, number> {
  const d = new Map([[start, 0]]);
  const q = [start];
  while (q.length) {
    const n = q.shift()!;
    for (const m of adj.get(n) ?? []) {
      if (!d.has(m)) {
        d.set(m, d.get(n)! + 1);
        q.push(m);
      }
    }
  }
  return d;
}

/**
 * Role column (0..4) for every party plus whether it belongs in the
 * settlement row. Payer = the endpoint that acts first; payee = the endpoint
 * farthest from it. Label keywords (issuer / acquirer / ODFI / RDFI /
 * beneficiary …) decide a bank's side; graph distance breaks the rest.
 */
export function roleColumns(flow: FlowOfFunds): Map<string, { col: number; settle: boolean }> {
  const adj = new Map<string, Set<string>>();
  for (const n of flow.nodes) adj.set(n.id, new Set());
  for (const e of flow.edges) {
    adj.get(e.source)?.add(e.target);
    adj.get(e.target)?.add(e.source);
  }
  const endpoints = flow.nodes.filter((n) => n.type === "endpoint");
  const firstOut = (id: string) =>
    Math.min(...flow.edges.filter((e) => e.source === id).map((e) => e.ordinal ?? 999), 999);
  const payer = [...endpoints].sort((a, b) => firstOut(a.id) - firstOut(b.id))[0];
  const dPayer = payer ? bfs(payer.id, adj) : new Map<string, number>();
  const payee = endpoints
    .filter((n) => n.id !== payer?.id)
    .sort((a, b) => {
      const kw = Number(PAYEE_RE.test(b.label)) - Number(PAYEE_RE.test(a.label));
      return kw || (dPayer.get(b.id) ?? 0) - (dPayer.get(a.id) ?? 0);
    })[0];
  const dPayee = payee ? bfs(payee.id, adj) : new Map<string, number>();

  const out = new Map<string, { col: number; settle: boolean }>();
  const side = (n: FoFNode): "payer" | "payee" | "middle" => {
    const on = ON_RAMP_RE.test(n.label);
    const off = OFF_RAMP_RE.test(n.label);
    if (on !== off) return on ? "payer" : "payee";
    const p = PAYER_RE.test(n.label);
    const q = PAYEE_RE.test(n.label);
    if (p && !q) return "payer";
    if (q && !p) return "payee";
    const a = dPayer.get(n.id) ?? 99;
    const b = dPayee.get(n.id) ?? 99;
    return a < b ? "payer" : b < a ? "payee" : "middle";
  };
  for (const n of flow.nodes) {
    const role = partyRole(n);
    const settleRole = role === "central-bank" || role === "settlement" || n.type === "treasury";
    const settle = settleRole || /\bsettlement\b/i.test(n.label);
    let col: number;
    if (n.id === payer?.id) col = 0;
    else if (n.id === payee?.id) col = 4;
    else if (role === "network" || role === "central-bank" || role === "settlement" || role === "correspondent" || role === "regulator") col = 2;
    else if (isTokenRail(n)) col = 2;
    else {
      const s = side(n);
      if (n.type === "endpoint") col = s === "payee" ? 4 : s === "payer" ? 0 : 2;
      else col = s === "payer" ? 1 : s === "payee" ? 3 : 2;
    }
    out.set(n.id, { col, settle });
  }
  return out;
}

// ─── layout ────────────────────────────────────────────────────────────────

/** Rough card height for a label that wraps (standard/full cards). */
export function estimateNodeHeight(n: FoFNode, detail: DetailLevel): number {
  const d = DIMS[detail] ?? DIMS.standard;
  if (detail !== "standard") return d.h;
  // Look v2 card: 14px padding + 1px border each side, a 40px tile and a
  // 12px gap beside the name; 17px semibold names (~8.6px a character) at
  // 1.2 line height, then the 10.5px role line.
  const textW = d.w - 28 - 2 - 40 - 12;
  const lines = Math.max(1, Math.ceil((n.label.length * 8.6 + 20) / textW));
  return Math.max(d.h, 30 + lines * 21 + 17);
}

let elk: InstanceType<typeof ELK> | null = null;
let elkWorkerFactory: (() => Worker) | null = null;
let elkInThread: InstanceType<typeof ELK> | null = null;

/** Run ELK in a web worker from now on (browser; see elkWorkerClient.ts). */
export function setElkWorkerFactory(factory: (() => Worker) | null): void {
  elkWorkerFactory = factory;
  elk = null;
}

/** Boot the ELK worker (parse + JIT) before the first real layout needs it. */
export function warmElk(): void {
  void runElk({ id: "warm", layoutOptions: { "elk.algorithm": "layered" }, children: [{ id: "a", width: 10, height: 10 }], edges: [] }).catch(() => {});
}

/** Worker ELK when registered, else in-thread. A worker that fails to start
    or does not answer within 5 s is dropped for the page's lifetime and the
    layout reruns in-thread, so the canvas never waits on a broken worker. */
async function runElk(graph: ElkNode): Promise<ElkNode> {
  const inThread = () => (elkInThread ??= new ELK());
  if (elkWorkerFactory) {
    try {
      elk ??= new ELK({ workerFactory: elkWorkerFactory });
      const worker = elk;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("ELK worker timeout")), 5000);
      });
      try {
        return await Promise.race([worker.layout(structuredClone(graph)), timeout]);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      console.warn("layout v2: ELK worker unavailable, laying out on the main thread", err);
      try {
        elk?.terminateWorker();
      } catch {
        // already gone
      }
      elk = null;
      elkWorkerFactory = null;
    }
  }
  return inThread().layout(graph);
}

export type V2Options = {
  detail?: DetailLevel;
  /** grid: people on top, banks, rails, settlement at the bottom; payer side
      left, payee side right (desktop default). stack: role columns turned
      into rows, one narrow column (phone). row: role columns left to right. */
  shape?: "grid" | "stack" | "row";
  timing?: boolean;
  measure?: Measure;
  /** Measured card sizes (React Flow), when known. */
  sizes?: Record<string, { w: number; h: number }>;
  /** Legs to lay out (default: all). */
  edges?: FoFEdge[];
};

/** Scale at which a w x h diagram fits the viewport. */
export function fitScale(r: { width: number; height: number }, vp: { w: number; h: number }): number {
  return Math.min(vp.w / Math.max(1, r.width), vp.h / Math.max(1, r.height));
}

export async function layoutFlowV2(flow: FlowOfFunds, opts: V2Options = {}): Promise<V2Result> {
  const detail = opts.detail ?? "standard";
  const shape = opts.shape ?? "grid";
  const dir: "RIGHT" | "DOWN" = shape === "row" ? "RIGHT" : "DOWN";
  const measure = opts.measure ?? estimateMeasure;
  const d = DIMS[detail] ?? DIMS.standard;
  const legs = opts.edges ?? flow.edges;
  const cols = roleColumns(flow);
  // Phone chain: a party with no drawn leg (ghosted by the detail dial, or
  // outside the isolated layer) must not take a slot beside the chain. Only
  // endpoints and parties on a drawn leg are laid out; the rest are parked in
  // a row under the chain (the canvas hides them when a layer is isolated).
  const touched = new Set(legs.flatMap((e) => [e.source, e.target]));
  const parkedIds = new Set(
    shape === "stack" ? flow.nodes.filter((n) => n.type !== "endpoint" && !touched.has(n.id)).map((n) => n.id) : [],
  );
  const laid = flow.nodes.filter((n) => !parkedIds.has(n.id));
  // Collapse empty columns so partitions stay dense.
  const used = [...new Set([...cols.values()].map((c) => c.col))].sort((a, b) => a - b);
  const dense = new Map(used.map((c, i) => [c, i]));

  const nodeIndex = new Map(flow.nodes.map((n, i) => [n.id, i]));
  const grid = shape === "grid";
  const tierOf = (n: FoFNode): number => {
    const c = cols.get(n.id)!;
    const role = partyRole(n);
    if (n.type === "endpoint") return 0;
    if (role === "central-bank" || role === "settlement" || n.type === "treasury") return 3;
    if (c.col === 2) return 2;
    return 1;
  };
  const key = (n: FoFNode) => {
    const c = cols.get(n.id)!;
    return grid ? tierOf(n) * 1e6 + c.col * 1e4 + Number(c.settle) * 1e3 + (nodeIndex.get(n.id) ?? 0) : Number(c.settle) * 1e3 + (nodeIndex.get(n.id) ?? 0);
  };
  const ordered = [...laid].sort((a, b) => key(a) - key(b));
  const tiersUsed = [...new Set(laid.map(tierOf))].sort((a, b) => a - b);
  const tierDense = new Map(tiersUsed.map((t, i) => [t, i]));
  const children: ElkNode[] = ordered.map((n) => {
    const c = cols.get(n.id)!;
    const size = opts.sizes?.[n.id];
    const w = size?.w ?? d.w;
    const h = size?.h ?? estimateNodeHeight(n, detail);
    const part = grid ? tierDense.get(tierOf(n))! * 2 : dense.get(c.col) ?? 0;
    return {
      id: n.id,
      width: w,
      height: h,
      layoutOptions: {
        "elk.partitioning.partition": String(part),
      },
    };
  });

  // A leg between two parties in the same tier (payer -> payee "Purchase",
  // acquirer -> issuer interchange) cannot be layered top-down: ELK would push
  // the target a row lower and break the grid. Route it through its own label
  // instead: the label becomes a small node in the gap BELOW the tier, the leg
  // runs down into it and back up, and the two halves are stitched together.
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const via = new Set<string>();
  const edges: ElkExtendedEdge[] = [];
  for (const e of legs) {
    if (!cols.has(e.source) || !cols.has(e.target) || e.source === e.target) continue;
    if (parkedIds.has(e.source) || parkedIds.has(e.target)) continue;
    const lines = compactLabelLines(e.label ?? e.type);
    const text = lines.join(" ");
    const timing = opts.timing ? compactTiming(e.timing) : null;
    const sz = pillSize(e.ordinal, lines, timing, measure);
    const ts = tierOf(byId.get(e.source)!);
    if (grid && ts === tierOf(byId.get(e.target)!)) {
      via.add(e.id);
      children.push({
        id: `${e.id}__via`,
        width: sz.w,
        height: sz.h,
        labels: [{ text }],
        layoutOptions: { "elk.partitioning.partition": String(tierDense.get(ts)! * 2 + 1) },
      });
      edges.push({ id: `${e.id}__a`, sources: [e.source], targets: [`${e.id}__via`] });
      edges.push({ id: `${e.id}__b`, sources: [`${e.id}__via`], targets: [e.target] });
      continue;
    }
    edges.push({
      id: e.id,
      sources: [e.source],
      targets: [e.target],
      labels: [{ id: `${e.id}__label`, text, width: sz.w, height: sz.h, layoutOptions: { "elk.edgeLabels.inline": "true", "elk.edgeLabels.placement": "CENTER" } }],
    });
  }

  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": dir,
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.partitioning.activate": "true",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
      "elk.layered.thoroughness": "30",
      "elk.layered.mergeEdges": "false",
      "elk.edgeLabels.inline": "true",
      "elk.edgeLabels.placement": "CENTER",
      "elk.layered.edgeLabels.sideSelection": "SMART_DOWN",
      "elk.spacing.nodeNode": dir === "RIGHT" ? "36" : "28",
      "elk.layered.spacing.nodeNodeBetweenLayers": dir === "RIGHT" ? "32" : "24",
      "elk.spacing.edgeNode": "16",
      "elk.layered.spacing.edgeNodeBetweenLayers": dir === "RIGHT" ? "16" : "12",
      "elk.spacing.edgeEdge": "12",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "12",
      "elk.spacing.edgeLabel": "4",
      "elk.spacing.labelNode": "8",
      "elk.padding": `[top=${V2_PADDING},left=${V2_PADDING},bottom=${V2_PADDING},right=${V2_PADDING}]`,
      "elk.randomSeed": "1",
    },
    children,
    edges,
  };

  const res = await runElk(graph);

  const nodes: Record<string, Rect> = {};
  const vias: Record<string, Rect & { text: string }> = {};
  for (const c of res.children ?? []) {
    const r = { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? d.w, h: c.height ?? d.h };
    if (c.id.endsWith("__via")) vias[c.id.slice(0, -5)] = { ...r, text: c.labels?.[0]?.text ?? "" };
    else nodes[c.id] = r;
  }
  const sectionPts = (e: ElkExtendedEdge | undefined): Pt[] => {
    const s = e?.sections?.[0];
    return s ? [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => ({ x: p.x, y: p.y })) : [];
  };
  const resEdges = new Map(((res.edges ?? []) as ElkExtendedEdge[]).map((e) => [e.id, e]));
  const out: Record<string, V2Edge> = {};
  for (const leg of legs) {
    const timing = opts.timing ? compactTiming(leg.timing) : null;
    const lines = compactLabelLines(leg.label ?? leg.type);
    if (via.has(leg.id)) {
      const v = vias[leg.id];
      const a = sectionPts(resEdges.get(`${leg.id}__a`));
      const b = sectionPts(resEdges.get(`${leg.id}__b`));
      if (!v || !a.length || !b.length) continue;
      // Stitch the halves through the pill's centre line (hidden under it).
      const cy = v.y + v.h / 2;
      const ae = a[a.length - 1];
      const bs = b[0];
      out[leg.id] = {
        points: [...a.slice(0, -1), { x: ae.x, y: cy }, { x: bs.x, y: cy }, ...b.slice(1)],
        label: { x: v.x, y: v.y, w: v.w, h: v.h },
        text: v.text,
        lines,
        timing,
      };
      continue;
    }
    const e = resEdges.get(leg.id);
    if (!e) continue;
    const l = e.labels?.[0];
    out[leg.id] = {
      points: sectionPts(e),
      label: l ? { x: l.x ?? 0, y: l.y ?? 0, w: l.width ?? 0, h: l.height ?? 0 } : null,
      text: l?.text ?? "",
      lines,
      timing,
    };
  }
  const columns: Record<string, number> = {};
  for (const [id, c] of cols) columns[id] = c.col;
  let width = res.width ?? 0;
  let height = res.height ?? 0;
  if (parkedIds.size) {
    // Parked parties: one wrapped row under the chain, never beside it.
    const pad = 24;
    const gap = 16;
    const rowW = Math.max(width - pad * 2, d.w);
    let x = pad;
    let y = height;
    let rowH = 0;
    for (const n of flow.nodes) {
      if (!parkedIds.has(n.id)) continue;
      const w = opts.sizes?.[n.id]?.w ?? d.w;
      const h = opts.sizes?.[n.id]?.h ?? estimateNodeHeight(n, detail);
      if (x > pad && x + w > pad + rowW) {
        x = pad;
        y += rowH + gap;
        rowH = 0;
      }
      nodes[n.id] = { x, y, w, h };
      x += w + gap;
      rowH = Math.max(rowH, h);
    }
    width = Math.max(width, pad * 2 + d.w);
    height = y + rowH + pad;
  }
  // Extent without the stitched helpers (they sit inside the drawing).
  return { direction: dir, nodes, edges: out, columns, width, height };
}

// ─── cache ─────────────────────────────────────────────────────────────────

/** FNV-1a 32-bit, hex. Cheap content hash for the layout cache key. */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** What the layout reads from a flow: parties and legs, not notes, metadata
    or stored positions (v2 ignores manual positions). */
export function flowLayoutHash(flow: FlowOfFunds): string {
  return fnv(
    JSON.stringify([
      flow.nodes.map((n) => [n.id, n.label, n.type, n.subtype ?? ""]),
      flow.edges.map((e) => [e.id, e.source, e.target, e.type, e.label ?? "", e.timing ?? "", e.ordinal ?? null]),
    ]),
  );
}

const CACHE_MAX = 32;
const cache = new Map<string, Promise<V2Result>>();

/** Cache key: flow content hash + the visible legs + detail + shape (the
    viewport class: grid desktop, stack phone) + timing on/off + measured
    card sizes. The measurer is assumed stable for a page. */
export function layoutV2Key(flow: FlowOfFunds, opts: V2Options = {}): string {
  const legs = (opts.edges ?? flow.edges).map((e) => e.id).join(",");
  const sizes = opts.sizes
    ? Object.entries(opts.sizes)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([id, s]) => `${id}:${Math.round(s.w)}x${Math.round(s.h)}`)
        .join(",")
    : "";
  return [flowLayoutHash(flow), fnv(legs), opts.detail ?? "standard", opts.shape ?? "grid", opts.timing ? "t" : "-", fnv(sizes)].join("|");
}

/**
 * layoutFlowV2 with a small LRU cache, so toggling a layer, the Timing layer,
 * the detail level or the viewport class back reuses the earlier result
 * instead of re-running ELK. A failed layout is not cached.
 */
export function layoutFlowV2Cached(flow: FlowOfFunds, opts: V2Options = {}): Promise<V2Result> {
  const key = layoutV2Key(flow, opts);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const p = layoutFlowV2(flow, opts);
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return p;
}
