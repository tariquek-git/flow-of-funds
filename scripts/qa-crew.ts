/**
 * Weekly QA crew (plan: ai-first-qa 2026-10-06, north star 2026-10-07). REAL
 * API SPEND (about $0.30 to $0.60 a run), so it is NOT part of `pnpm test` or
 * CI. Run it on demand or weekly.
 *
 *   export $(grep -v '^#' ~/.hermes/.env | grep OPENROUTER_API_KEY)
 *   pnpm qa:crew                         (18 personas, $0.60 hard cap)
 *   pnpm qa:crew --n 12 --cap 0.40
 *   pnpm qa:crew --dry                   (one persona call, print them, stop)
 *   pnpm qa:crew --doc fedwire-chips     (pick the uncovered KB doc yourself)
 *   pnpm qa:crew --labels <owner-labels-DATE.json>   (judge vs owner; no spend)
 *
 * Steps:
 *  1. Persona generator, one call to the triage model, seeded with the six
 *     real usage clusters, a few anonymised real prompts each, and one KB doc
 *     that no behaviour case reaches. Each persona: prompt, cluster, a one-line
 *     worry, viewer region and an optional follow-up turn.
 *  2. Runner: runOne() from check-behaviour.ts (the real agent path), plus the
 *     follow-up turn where given.
 *  3. Judge (QA_JUDGE_MODEL, a different model family from the drawing model):
 *     three intent lines written from the worry (answered it; a closing
 *     question this asker can act on; language that fits the asker) plus one
 *     line comparing the drawn flow with the scoped KB docs' Draw / Don't draw
 *     text. Facts otherwise stay with the traps; trap ids are recorded per run.
 *  4. Triage (QA_TRIAGE_MODEL, one call per miss): exactly one fix type from
 *     the fixed menu, with a proposed text for the owner to approve. A new
 *     prompt rule or regex cue is never on the menu.
 *  5. Report: ~/agent/shared/fof-weekly/qa-crew-<date>.md (QA_CREW_OUT_DIR
 *     overrides), the runs as JSON beside it, and owner-labels-<date>.json for
 *     the owner to mark pass/fail. Nothing is written into the repo.
 *
 * The key comes from the environment only and is never printed; everything
 * written out has `sk-or-...` redacted. Prompts are synthetic personas: the
 * generator is told never to invent names, emails or account numbers.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CASES, runOne, type Run } from "./check-behaviour";
import { callJudge, renderFlow, type JudgeVerdict } from "../src/lib/eval/judge";
import type { RubricLine } from "../src/lib/eval/gate";
import { KB_DOCS, kbCoverageForEdge, selectKbDocs, type KbDoc } from "../src/lib/kb/knowledge";
import { kbHealth as kbHealthSummary, UNVERIFIED_WARN_DAYS } from "../src/lib/kb/freshness";
import { checkTraps } from "../src/lib/flows/traps";
import { edgeLayers } from "../src/lib/diagram/edgeStyle";
import { chatCompletionsUrl, openaiBaseUrl, openaiHeavyModel } from "../src/lib/agent/models";
import { estimateUsd } from "../src/lib/agent/cost";
import { isNewTopic } from "../src/lib/agent/signals";
import type { Capability, HistoryTurn } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

// ── Settings ────────────────────────────────────────────────────────────────

const JUDGE_MODEL = process.env.QA_JUDGE_MODEL?.trim() || "anthropic/claude-haiku-4.5";
const TRIAGE_MODEL = process.env.QA_TRIAGE_MODEL?.trim() || "anthropic/claude-sonnet-5.5";
const OUT_DIR = process.env.QA_CREW_OUT_DIR?.trim() || join(homedir(), "agent", "shared", "fof-weekly");
const CONCURRENCY = Math.max(1, Number(process.env.QA_CREW_CONCURRENCY ?? "3") || 3);
/** Local calendar date (the owner's week), not UTC. */
const TODAY = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();

const VIEWER_REGIONS = ["Canada", "the United States", "the United Kingdom", "India", "Brazil", "the Philippines", "Australia", "South Africa", "the euro area (SEPA)", "none"] as const;

/** The six clusters seen in real usage, each with anonymised real prompts. */
const CLUSTERS = [
  { id: "bare-rail", who: "a newcomer who typed one bare rail or scheme name and wants the basic picture", seeds: ["etransfer", "Interac"] },
  { id: "card-tap", who: "a consumer or small merchant curious what happens when they tap, scan or pay at a counter", seeds: ["Payment at the coffee shop pos", "India, pay a street vendor with my wallet"] },
  { id: "b2b-cross-border", who: "a finance or ops person at a business paying a supplier or affiliate in another country", seeds: ["A Canadian company sends money to a US company"] },
  { id: "remittance", who: "a person sending money home to family abroad, worried about fees, speed and whether it arrives", seeds: ["How does money move when i remit money to philippines"] },
  { id: "fintech-insider", who: "a fintech or bank practitioner mapping issuer-processor, prepaid BIN-sponsor or FBO setups; fluent in industry terms", seeds: ["canadian issuer processor", "canadian prepaid card program run by program manager through sponsor bank and BIN"] },
  { id: "why-here", who: "someone looking at a drawn diagram who asks why a party or step is there", seeds: ["India, pay a street vendor with my wallet  ->  follow-up: Why is RBI in the middle of this?"] },
] as const;
type ClusterId = (typeof CLUSTERS)[number]["id"] | `kb-doc:${string}`;

const FIX_TYPES = ["KB line", "worked example + test", "rubric line", "UI code", "principle edit"] as const;
type FixType = (typeof FIX_TYPES)[number];

// ── Small helpers ───────────────────────────────────────────────────────────

const redact = (s: string) => s.replace(/sk-or-[A-Za-z0-9_-]+/g, "sk-or-[redacted]");
const cut = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : (s ?? ""));
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "n/a");
const vendor = (model: string) => model.split("/")[0]?.toLowerCase() ?? model;

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i > -1 ? (process.argv[i + 1] ?? null) : null;
}

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };
type Price = { prompt: number; completion: number };
const PRICES = new Map<string, Price>();

/** Per-token prices from the provider's model list (OpenRouter), so the judge
    and triage models are priced exactly; cost.ts's table is the fallback. */
async function loadPrices(apiKey: string): Promise<void> {
  try {
    const res = await fetch(`${openaiBaseUrl()}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return;
    const body = (await res.json()) as { data?: { id: string; pricing?: { prompt?: string; completion?: string } }[] };
    for (const m of body.data ?? []) {
      const p = Number(m.pricing?.prompt);
      const c = Number(m.pricing?.completion);
      if (Number.isFinite(p) && Number.isFinite(c)) PRICES.set(m.id, { prompt: p, completion: c });
    }
  } catch {
    // Fall back to estimateUsd.
  }
}
const priceUsd = (model: string, u: Usage) => {
  const p = PRICES.get(model);
  return p ? u.input * p.prompt + u.output * p.completion : estimateUsd(model, u);
};

/** One JSON chat call (persona generator and triage). */
async function chatJson(apiKey: string, model: string, system: string, user: string, maxTokens: number): Promise<{ json: unknown; usd: number; error?: string }> {
  try {
    const res = await fetch(chatCompletionsUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}`, "X-Title": "fof-qa-crew" },
      signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({
        model,
        temperature: 0.7,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        usage: { include: true },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) return { json: null, usd: 0, error: `HTTP ${res.status}` };
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } };
    const usage: Usage = { input: body.usage?.prompt_tokens ?? 0, output: body.usage?.completion_tokens ?? 0, cacheRead: 0, cacheWrite: 0 };
    const usd = typeof body.usage?.cost === "number" ? body.usage.cost : priceUsd(model, usage);
    const content = body.choices?.[0]?.message?.content ?? "";
    const m = /\{[\s\S]*\}/.exec(content);
    try {
      return { json: m ? JSON.parse(m[0]) : null, usd, ...(m ? {} : { error: "no JSON in reply" }) };
    } catch {
      return { json: null, usd, error: "unparseable JSON" };
    }
  } catch (err) {
    return { json: null, usd: 0, error: err instanceof Error ? err.name : "request failed" };
  }
}

// ── KB: the doc no behaviour case reaches, the docs a run is judged against ──

/** Doc ids a prompt's KB scoping reaches by rail or concept (core docs aside). */
function docsReached(prompt: string, viewerRegion?: string, history: HistoryTurn[] = []): string[] {
  const sel = selectKbDocs({ prompt, history, viewerRegion });
  const matched = sel.matched ? [...sel.matched.rail, ...sel.matched.generic] : [];
  const scoped = sel.scoped ? sel.docs.map((d) => d.id) : [];
  return [...new Set([...matched, ...scoped])].filter((id) => id !== "glossary");
}

/** KB docs no behaviour case reaches (check-behaviour.ts CASES, viewer Canada). */
function uncoveredDocs(): KbDoc[] {
  const reached = new Set(CASES.flatMap((c) => docsReached(c.prompt, "Canada")));
  return KB_DOCS.filter((d) => d.id !== "glossary" && !reached.has(d.id));
}

function pickUncoveredDoc(): KbDoc | null {
  const want = argValue("--doc");
  if (want) return KB_DOCS.find((d) => d.id === want) ?? null;
  const pool = uncoveredDocs();
  if (!pool.length) return null;
  const day = Math.floor(Date.parse(TODAY) / 86_400_000);
  return pool[day % pool.length];
}

/** Docs a run is judged against: what scoping loaded plus the docs covering the drawn legs. */
function judgedDocs(prompt: string, viewerRegion: string | undefined, history: HistoryTurn[], flow: FlowOfFunds | null): KbDoc[] {
  const ids = new Set(docsReached(prompt, viewerRegion, history));
  for (const e of flow?.edges ?? []) {
    const c = kbCoverageForEdge(e);
    if (c) ids.add(c.docId);
  }
  return KB_DOCS.filter((d) => ids.has(d.id) && (d.draw || d.dontDraw)).slice(0, 6);
}

const kbNotes = (docs: KbDoc[]) =>
  docs.map((d) => `[${d.id}] Draw: ${oneLine(cut(d.draw, 700)) || "-"} | Don't draw: ${oneLine(cut(d.dontDraw, 700)) || "-"}`).join("\n");

// ── 1. Personas ─────────────────────────────────────────────────────────────

type Persona = { prompt: string; cluster: ClusterId; worry: string; viewerRegion: string; followUp?: string };

const PERSONA_SYSTEM = [
  "You write test personas for Flow of Funds, a web tool where a person describes a payment and gets an editable flow-of-funds diagram plus a short reply that ends with one question.",
  "Each persona is one realistic first message, written the way real visitors type: short, often lowercase, sometimes a typo, sometimes one word. Never polished.",
  "Never include a person's name, email, phone, account or card number, or any other personal data.",
  "For each persona also write the one-line worry behind the message: what this asker actually wants to know or is afraid of getting wrong, in their own terms.",
  "Pick the viewer region (where they are browsing from) from the allowed list; it need not match the payment's country.",
  "A follow-up is an optional second message after they see the diagram, usually 'why is X here?' about a party or step the diagram is likely to show.",
  'Answer with JSON only: {"personas":[{"prompt":"...","cluster":"<cluster id>","worry":"...","viewerRegion":"<allowed region>","followUp":"... (omit when none)"}]}',
].join("\n");

function personaUser(n: number, doc: KbDoc | null): string {
  const docLine = doc
    ? [
        "",
        `Also write 1 or 2 personas (cluster "kb-doc:${doc.id}") whose payment needs this knowledge-base topic, which no current test reaches:`,
        `  ${doc.title}: ${oneLine(cut(doc.text, 500))}`,
      ]
    : [];
  return [
    `Write ${n} personas. Spread them across the six clusters below (about equal), with 1 or 2 for the extra topic if one is given.`,
    "The why-here cluster always has a follow-up; give about a third of the others a follow-up too.",
    "",
    "CLUSTERS (id: who asks; real prompts, anonymised):",
    ...CLUSTERS.map((c) => `- ${c.id}: ${c.who}. Real: ${c.seeds.map((s) => `"${s}"`).join("; ")}`),
    ...docLine,
    "",
    `ALLOWED viewerRegion values: ${VIEWER_REGIONS.join(" | ")}`,
    "Vary countries, rails and phrasing; do not copy the real prompts.",
  ].join("\n");
}

function parsePersonas(json: unknown, n: number, doc: KbDoc | null): Persona[] {
  const raw = (json as { personas?: unknown })?.personas;
  if (!Array.isArray(raw)) return [];
  const clusters = new Set<string>([...CLUSTERS.map((c) => c.id), ...(doc ? [`kb-doc:${doc.id}`] : [])]);
  const out: Persona[] = [];
  for (const p of raw as Record<string, unknown>[]) {
    const prompt = typeof p?.prompt === "string" ? p.prompt.trim() : "";
    const cluster = typeof p?.cluster === "string" ? p.cluster.trim() : "";
    const worry = typeof p?.worry === "string" ? oneLine(p.worry) : "";
    if (!prompt || !worry || !clusters.has(cluster)) continue;
    const region = typeof p.viewerRegion === "string" && (VIEWER_REGIONS as readonly string[]).includes(p.viewerRegion) ? p.viewerRegion : "none";
    const followUp = typeof p.followUp === "string" && p.followUp.trim() ? cut(p.followUp.trim(), 300) : undefined;
    out.push({ prompt: cut(prompt, 400), cluster: cluster as ClusterId, worry: cut(worry, 200), viewerRegion: region, ...(followUp ? { followUp } : {}) });
  }
  return out.slice(0, n);
}

// ── 2-3. Run and judge ──────────────────────────────────────────────────────

type Turn = { prompt: string; capability: Capability; reply: string; title: string | null; usd: number; ms: number; model: string | null; searchCalls: number; errors: string[] };
type Triage = { fixType: FixType | "unclassified"; target: string; why: string; proposal: string; note?: string };
type CrewRun = {
  id: string;
  persona: Persona;
  turns: Turn[];
  flow: FlowOfFunds | null;
  kbDocs: string[];
  traps: string[];
  verdicts: JudgeVerdict[];
  judgeUsd: number;
  judgeError?: string;
  pass: boolean;
  uncoveredRails: string[];
  triage?: Triage;
};

/** A simplified mirror of inferCapability (src/lib/state/store.ts imports
    browser-only modules): a new payment draws, a question explains, else edit. */
function followUpCapability(prompt: string, flow: FlowOfFunds | null): Capability {
  if (!flow || isNewTopic(prompt, flow)) return "generate";
  if (/^(why|what|how|who|where|when|is|are|does|do|can|explain|tell)\b/i.test(prompt.trim())) return "explain";
  return "edit";
}

const toTurn = (prompt: string, capability: Capability, r: Run): Turn => ({
  prompt,
  capability,
  reply: redact(r.text.trim()),
  title: r.flow?.metadata.title ?? null,
  usd: r.usd,
  ms: r.ms,
  model: r.model ?? null,
  searchCalls: r.searchCalls,
  errors: r.errors,
});

const clusterWho = (c: ClusterId) => CLUSTERS.find((x) => x.id === c)?.who ?? "someone whose payment needs a less common knowledge-base topic";

function judgeLines(p: Persona, notes: string): RubricLine[] {
  const src = "qa-crew persona";
  const lines: RubricLine[] = [
    {
      id: "worry",
      polarity: "must",
      text: `The reply and diagram answer what this asker is actually worried about: "${p.worry}"${p.followUp ? `; and the TURN 2 reply answers their follow-up "${p.followUp}"` : ""}. Judge substance, not format.`,
      source: src,
    },
    {
      id: "question",
      polarity: "must",
      text: `The TURN 1 reply closes on one question that this asker (${clusterWho(p.cluster)}) can answer or act on from their own situation. A quiz, a theory question, or one only an industry insider could answer fails unless the asker is an insider.`,
      source: src,
    },
    {
      id: "language",
      polarity: "must",
      text: `The language fits this asker (${clusterWho(p.cluster)}): plain words for a newcomer, precise industry terms for an insider; jargon this asker would not know is explained or avoided.`,
      source: src,
    },
  ];
  if (notes)
    lines.push({
      id: "kb",
      polarity: "must-not",
      text: `The DIAGRAM contradicts one of these knowledge-base drawing notes (draws a party, leg, rail, settlement or custody that a note says not to draw, or that conflicts with what a note says to draw). Leaving something out is not a contradiction; name the note if it fails.\n${notes}`,
      source: "KB draw/dontDraw",
    });
  return lines;
}

async function runPersona(id: string, p: Persona, apiKey: string): Promise<CrewRun> {
  const region = p.viewerRegion === "none" ? null : p.viewerRegion;
  const first = await runOne(p.prompt, { viewerRegion: region });
  const turns: Turn[] = [toTurn(p.prompt, "generate", first)];
  let flow = first.flow;
  const history: HistoryTurn[] = [];
  if (p.followUp) {
    const capability = followUpCapability(p.followUp, flow);
    history.push({ role: "user", text: p.prompt }, { role: "assistant", text: first.text.trim() });
    const second = await runOne(p.followUp, { capability, history, currentFlow: flow, viewerRegion: region });
    turns.push(toTurn(p.followUp, capability, second));
    flow = second.flow ?? flow;
  }

  const docs = judgedDocs(p.prompt, region ?? undefined, history, flow);
  const trapIds = new Set<string>();
  for (const f of [first.flow, flow]) if (f) for (const v of checkTraps(f)) trapIds.add(v.trap);
  const uncoveredRails = [
    ...new Set(
      (flow?.edges ?? [])
        .filter((e) => {
          const layers = edgeLayers(e);
          return (layers.includes("money") || layers.includes("settlement")) && e.rail?.trim() && !/^(internal|book|on-?us|ledger)\b/i.test(e.rail.trim()) && !kbCoverageForEdge(e);
        })
        .map((e) => e.rail.trim()),
    ),
  ];

  const lines = judgeLines(p, kbNotes(docs));
  const judgePrompt = p.followUp ? `TURN 1: ${p.prompt}\nTURN 2 (follow-up): ${p.followUp}` : p.prompt;
  const judgeReply = turns.length > 1 ? `TURN 1 REPLY:\n${cut(turns[0].reply, 1600)}\n\nTURN 2 REPLY:\n${cut(turns[1].reply, 1200)}` : turns[0].reply;
  let verdicts: JudgeVerdict[] = [];
  let judgeUsd = 0;
  let judgeError: string | undefined;
  const failed = turns.some((t) => t.errors.length) && !first.flow && !first.text.trim();
  if (failed) {
    verdicts = lines.map((l) => ({ id: l.id, pass: false, reason: `run error: ${turns.flatMap((t) => t.errors).join("; ").slice(0, 150)}` }));
  } else {
    // One retry when the judge returned no usable verdict at all (garbled or empty JSON).
    for (let attempt = 0; attempt < 2; attempt++) {
      const call = await callJudge({ url: chatCompletionsUrl(), apiKey, model: JUDGE_MODEL, prompt: judgePrompt, lines, flow, reply: judgeReply });
      verdicts = call.verdicts;
      judgeUsd += priceUsd(JUDGE_MODEL, call.usage);
      judgeError = call.error;
      if (!verdicts.every((v) => !v.pass && /^judge (gave no verdict|error)/.test(v.reason))) break;
    }
  }
  return {
    id,
    persona: p,
    turns,
    flow,
    kbDocs: docs.map((d) => d.id),
    traps: [...trapIds],
    verdicts,
    judgeUsd,
    ...(judgeError ? { judgeError } : {}),
    pass: verdicts.every((v) => v.pass),
    uncoveredRails,
  };
}

// ── 4. Triage ───────────────────────────────────────────────────────────────

const TRIAGE_SYSTEM = [
  "You triage one miss from a QA run of Flow of Funds (a payments tool: editable flow-of-funds diagram plus a short reply ending in one question).",
  "Pick exactly ONE fix type:",
  '- "KB line": a fact is wrong or missing. Propose one Draw or Don\'t-draw sentence for a named KB doc (target = its id), or a new doc id if none fits.',
  '- "worked example + test": the shape, tone or question of the answer is wrong. Propose a short worked example (user prompt, what to draw, reply outline in 3-5 lines) and the one assertion a behaviour test would check.',
  '- "rubric line": the miss is neither a fact nor a shape (or the judge line was too strict or vague). Propose the judge rubric line or its rewording.',
  '- "UI code": a canvas, chip or display problem the model cannot fix. Describe the change.',
  '- "principle edit": ONLY if OTHER MISSES show the same reasoning gap in at least two different clusters; list those clusters.',
  "Never propose a new prompt rule, prompt bullet, regex cue or reply rewrite: they are not on the menu.",
  "If the reply in fact met the line and the judge was wrong, pick \"rubric line\" and say so.",
  'Answer with JSON only: {"fixType":"<one of the five>","target":"<kb doc id | file | rubric line id>","why":"<one sentence>","proposal":"<the exact text for the owner to approve>","clusters":["<only for principle edit>"]}',
].join("\n");

function triageUser(r: CrewRun, others: CrewRun[]): string {
  const failed = r.verdicts.filter((v) => !v.pass);
  return [
    `CLUSTER: ${r.persona.cluster} (${clusterWho(r.persona.cluster)})`,
    `PROMPT: ${r.persona.prompt}`,
    r.persona.followUp ? `FOLLOW-UP: ${r.persona.followUp}` : "",
    `WORRY: ${r.persona.worry}`,
    `VIEWER REGION: ${r.persona.viewerRegion}`,
    "",
    "FAILED JUDGE LINES:",
    ...failed.map((v) => `- ${v.id}: ${v.reason}`),
    "",
    `TRAPS FIRED: ${r.traps.join(", ") || "none"}`,
    "",
    "REPLY:",
    ...r.turns.map((t, i) => `TURN ${i + 1} (${t.capability}): ${cut(t.reply, 1400)}`),
    "",
    "DIAGRAM:",
    cut(renderFlow(r.flow), 3000),
    "",
    "KB DOCS IN PLAY:",
    kbNotes(KB_DOCS.filter((d) => r.kbDocs.includes(d.id))) || "(none)",
    "",
    "OTHER MISSES THIS RUN (cluster: failed lines: judge reasons):",
    ...(others.length ? others.map((o) => `- ${o.persona.cluster}: ${o.verdicts.filter((v) => !v.pass).map((v) => `${v.id} (${cut(v.reason, 120)})`).join("; ")}`) : ["(none)"]),
  ]
    .filter((l) => l !== "")
    .join("\n");
}

function parseTriage(json: unknown, r: CrewRun, misses: CrewRun[]): Triage {
  const t = (json ?? {}) as { fixType?: unknown; target?: unknown; why?: unknown; proposal?: unknown; clusters?: unknown };
  const str = (v: unknown, n: number) => (typeof v === "string" ? cut(v.trim(), n) : "");
  const fix = FIX_TYPES.find((f) => f.toLowerCase() === str(t.fixType, 40).toLowerCase());
  const base = { target: str(t.target, 120), why: str(t.why, 400), proposal: str(t.proposal, 1500) };
  if (!fix) return { fixType: "unclassified", ...base, note: `triage gave "${str(t.fixType, 40)}", not on the menu; owner to classify` };
  if (fix === "principle edit") {
    // Code-checked: the same gap must appear in 2+ clusters among this run's misses.
    const named = new Set(Array.isArray(t.clusters) ? (t.clusters as unknown[]).filter((c): c is string => typeof c === "string") : []);
    named.add(r.persona.cluster);
    const seen = new Set(misses.map((m) => m.persona.cluster as string));
    const real = [...named].filter((c) => seen.has(c));
    if (real.length < 2) return { fixType: "worked example + test", ...base, note: "downgraded from principle edit: the gap was not seen in 2+ clusters" };
    // The plan: never from a single run. Held until a second weekly run shows the same gap.
    return { fixType: fix, ...base, note: `clusters: ${real.join(", ")}; hold until a second weekly run shows the same gap` };
  }
  return { fixType: fix, ...base };
}

// ── 5. Report ───────────────────────────────────────────────────────────────

function kbHealth(runs: CrewRun[]): string {
  const h = kbHealthSummary(KB_DOCS, TODAY);
  const stale = h.overdueWatches;
  const old = h.unverified;
  const rails = new Map<string, number>();
  for (const r of runs) for (const rail of r.uncoveredRails) rails.set(rail, (rails.get(rail) ?? 0) + 1);
  const railList = [...rails.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k} (${n})`);
  const contradictions = runs.filter((r) => r.verdicts.some((v) => v.id === "kb" && !v.pass)).length;
  return [
    `${h.docs} docs`,
    `${stale.length} stale watch${stale.length === 1 ? "" : "es"}${stale.length ? ` (${stale.map((s) => `${s.docId} ${s.date}`).join(", ")})` : ""}`,
    `next watch ${h.nextWatch ? `${h.nextWatch.date} (${h.nextWatch.docId})` : "none"}`,
    `${old.length} unverified > ${UNVERIFIED_WARN_DAYS} days${old.length ? ` (${old.map((d) => `${d.docId} ${d.ageDays}d`).join(", ")})` : ""}`,
    `uncovered rails drawn this run: ${railList.join(", ") || "none"}`,
    `KB contradictions flagged: ${contradictions}`,
  ].join(" · ");
}

function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

type Spend = { persona: number; drawing: number; judge: number; triage: number };

function buildReport(opts: { runs: CrewRun[]; personas: Persona[]; skipped: Persona[]; doc: KbDoc | null; spend: Spend; cap: number; wallMs: number; runsFile: string; labelsFile: string }): string {
  const { runs, spend } = opts;
  const passed = runs.filter((r) => r.pass).length;
  const misses = runs.filter((r) => !r.pass);
  const total = spend.persona + spend.drawing + spend.judge + spend.triage;
  const byFix = new Map<string, number>();
  for (const m of misses) if (m.triage) byFix.set(m.triage.fixType, (byFix.get(m.triage.fixType) ?? 0) + 1);
  const trapRuns = runs.filter((r) => r.traps.length).length;
  const drawModels = [...new Set(runs.flatMap((r) => r.turns.map((t) => t.model)).filter(Boolean))] as string[];
  const selfJudged = runs.filter((r) => r.turns.some((t) => t.model && vendor(t.model) === vendor(JUDGE_MODEL))).length;
  const ms = runs.flatMap((r) => r.turns.map((t) => t.ms));

  const out: string[] = [];
  out.push(`# QA crew ${TODAY}`, "");
  out.push(
    `**Summary:** ${passed}/${runs.length} runs passed every judge line (${pct(passed, runs.length)}); ${misses.length} misses${byFix.size ? ` (${[...byFix.entries()].map(([k, n]) => `${n} ${k}`).join(", ")})` : ""}; traps fired on ${trapRuns} run${trapRuns === 1 ? "" : "s"}; spend $${total.toFixed(3)} of $${opts.cap.toFixed(2)}.`,
    "",
  );
  out.push(
    `Models: drawing ${drawModels.join(", ") || openaiHeavyModel()} · judge ${JUDGE_MODEL} · triage ${TRIAGE_MODEL}.${selfJudged ? ` **${selfJudged} run(s) were answered by the judge's own model family (fallback); treat their verdicts with care.**` : ""}`,
    `Uncovered KB doc seeded this run: ${opts.doc ? `${opts.doc.id} (${opts.doc.title})` : "none"}.${opts.skipped.length ? ` ${opts.skipped.length} persona(s) skipped at the spend cap.` : ""}`,
    "",
  );

  out.push("## Pass rate by cluster", "", "| Cluster | Runs | Passed | Rate | worry | question | language | kb |", "|---|---|---|---|---|---|---|---|");
  const clusters = [...new Set(runs.map((r) => r.persona.cluster))];
  for (const c of clusters) {
    const rs = runs.filter((r) => r.persona.cluster === c);
    const fails = (id: string) => rs.filter((r) => r.verdicts.some((v) => v.id === id && !v.pass)).length;
    const has = (id: string) => rs.filter((r) => r.verdicts.some((v) => v.id === id)).length;
    const cell = (id: string) => (has(id) ? `${has(id) - fails(id)}/${has(id)}` : "n/a");
    const p = rs.filter((r) => r.pass).length;
    out.push(`| ${c} | ${rs.length} | ${p} | ${pct(p, rs.length)} | ${cell("worry")} | ${cell("question")} | ${cell("language")} | ${cell("kb")} |`);
  }
  out.push("");

  out.push("## KB health", "", kbHealth(runs), "");

  out.push("## Misses and proposed fixes", "");
  if (!misses.length) out.push("None this run.", "");
  for (const m of misses) {
    out.push(`### ${m.id} · ${m.persona.cluster}`, "");
    out.push(`- Prompt: "${m.persona.prompt}"${m.persona.followUp ? ` → follow-up "${m.persona.followUp}"` : ""} (viewer ${m.persona.viewerRegion})`);
    out.push(`- Worry: ${m.persona.worry}`);
    out.push(`- Drew: ${m.turns[0].title ?? "nothing"}${m.traps.length ? ` · traps: ${m.traps.join(", ")}` : ""}`);
    for (const v of m.verdicts.filter((x) => !x.pass)) out.push(`- FAIL ${v.id}: ${v.reason}`);
    if (m.triage) {
      out.push(`- **Fix type: ${m.triage.fixType}**${m.triage.target ? ` → ${m.triage.target}` : ""}${m.triage.note ? ` (${m.triage.note})` : ""}`);
      if (m.triage.why) out.push(`- Why: ${m.triage.why}`);
      out.push("", "  Proposal (owner approves or rejects):", "", ...m.triage.proposal.split("\n").map((l) => `  > ${l}`));
    } else out.push("- Not triaged (spend cap).");
    out.push("");
  }

  out.push("## Trap ids by run", "", "| Run | Cluster | Pass | Traps | Drew |", "|---|---|---|---|---|");
  for (const r of runs) out.push(`| ${r.id} | ${r.persona.cluster} | ${r.pass ? "yes" : "no"} | ${r.traps.join(", ") || "-"} | ${(r.turns[0].title ?? "nothing").replace(/\|/g, "/")} |`);
  out.push("");

  out.push(
    "## Cost and latency",
    "",
    `Spend $${total.toFixed(3)} (cap $${opts.cap.toFixed(2)}): personas $${spend.persona.toFixed(3)} · drawing $${spend.drawing.toFixed(3)} · judge $${spend.judge.toFixed(3)} · triage $${spend.triage.toFixed(3)}.`,
    `Per-turn latency: median ${(quantile(ms, 0.5) / 1000).toFixed(1)}s, p90 ${(quantile(ms, 0.9) / 1000).toFixed(1)}s, max ${(Math.max(0, ...ms) / 1000).toFixed(1)}s over ${ms.length} turns. Wall clock ${(opts.wallMs / 60000).toFixed(1)} min.`,
    "",
    `Runs: ${opts.runsFile}`,
    `Owner labels to fill: ${opts.labelsFile} (then \`pnpm qa:crew --labels <file>\` for judge-vs-owner agreement; below 80%, fix the rubric wording, not the product).`,
    "",
  );
  return redact(out.join("\n"));
}

// ── Owner labels: judge vs owner agreement (no network, no spend) ───────────

type LabelsFile = { runsFile: string; reportFile: string; labels: { runId: string; pass: boolean | null; note?: string }[] };

function agreement(file: string): void {
  const labels = JSON.parse(readFileSync(file, "utf8")) as LabelsFile;
  const runs = (JSON.parse(readFileSync(labels.runsFile, "utf8")) as { runs: CrewRun[] }).runs;
  const byId = new Map(runs.map((r) => [r.id, r]));
  const rated = labels.labels.filter((l) => typeof l.pass === "boolean" && byId.has(l.runId));
  if (!rated.length) {
    console.log(`No labels filled in ${file} yet (set "pass": true or false).`);
    return;
  }
  const agree = rated.filter((l) => byId.get(l.runId)!.pass === l.pass);
  const disagree = rated.filter((l) => byId.get(l.runId)!.pass !== l.pass);
  const line = `Judge vs owner (${JUDGE_MODEL}): ${agree.length}/${rated.length} agree (${pct(agree.length, rated.length)}).${disagree.length ? ` Disagreements: ${disagree.map((l) => `${l.runId} (judge ${byId.get(l.runId)!.pass ? "pass" : "fail"}, owner ${l.pass ? "pass" : "fail"})`).join(", ")}.` : ""}${rated.length && agree.length / rated.length < 0.8 ? " Below 80%: fix the rubric wording, not the product." : ""}`;
  console.log(line);
  if (labels.reportFile && existsSync(labels.reportFile)) {
    writeFileSync(labels.reportFile, `${readFileSync(labels.reportFile, "utf8").trimEnd()}\n\n## Judge vs owner (${TODAY})\n\n${line}\n`);
    console.log(`Appended to ${labels.reportFile}`);
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const labelsArg = argValue("--labels");
  if (labelsArg) return agreement(labelsArg);

  if (!process.env.OPENAI_API_KEY?.trim() && process.env.OPENROUTER_API_KEY?.trim()) process.env.OPENAI_API_KEY = process.env.OPENROUTER_API_KEY;
  const apiKey = process.env.OPENAI_API_KEY?.trim() ?? "";
  if (!apiKey) {
    console.error("Needs the OpenRouter key in OPENAI_API_KEY or OPENROUTER_API_KEY (environment only). The QA crew spends real money.");
    process.exit(1);
  }
  if (process.env.AI_PROVIDER === "fixture") {
    console.error("AI_PROVIDER=fixture would only test the offline composer; unset it for a live crew run.");
    process.exit(1);
  }
  const n = Math.max(1, Math.min(30, Number(argValue("--n") ?? "18") || 18));
  const cap = Number(argValue("--cap") ?? process.env.QA_CREW_CAP_USD ?? "0.60");
  const dry = process.argv.includes("--dry");
  const drawModel = openaiHeavyModel();
  if (vendor(drawModel) === vendor(JUDGE_MODEL)) console.warn(`WARNING: judge ${JUDGE_MODEL} is the same family as the drawing model ${drawModel}; set QA_JUDGE_MODEL to another family.`);

  await loadPrices(apiKey);
  const started = Date.now();
  const spend: Spend = { persona: 0, drawing: 0, judge: 0, triage: 0 };
  const spent = () => spend.persona + spend.drawing + spend.judge + spend.triage;

  const doc = pickUncoveredDoc();
  console.log(`QA crew · ${n} personas · drawing ${drawModel} · judge ${JUDGE_MODEL} · triage ${TRIAGE_MODEL} · hard cap $${cap.toFixed(2)}`);
  console.log(`Uncovered KB doc: ${doc ? doc.id : "none"} (of ${uncoveredDocs().length} with no behaviour case)\n`);

  const gen = await chatJson(apiKey, TRIAGE_MODEL, PERSONA_SYSTEM, personaUser(n, doc), 6000);
  spend.persona += gen.usd;
  const personas = parsePersonas(gen.json, n, doc);
  if (!personas.length) {
    console.error(`Persona generator returned nothing usable (${gen.error ?? "empty"}). Spent $${spent().toFixed(4)}.`);
    process.exit(1);
  }
  for (const [i, p] of personas.entries()) console.log(`${String(i + 1).padStart(2)}. [${p.cluster}] ${p.prompt}${p.followUp ? `  →  ${p.followUp}` : ""}\n    worry: ${p.worry} · viewer ${p.viewerRegion}`);
  console.log(`\nPersonas: ${personas.length} ($${spend.persona.toFixed(4)})`);
  if (dry) return;

  // Keep a slice of the cap for triage so misses get a proposal.
  const triageReserve = Math.min(0.15, cap * 0.25);
  const runs: CrewRun[] = [];
  const skipped: Persona[] = [];
  const PER_RUN_GUESS = 0.03;
  let next = 0;
  let inflight = 0;
  const worker = async () => {
    while (next < personas.length) {
      const i = next++;
      const p = personas[i];
      if (spent() + (inflight + 1) * PER_RUN_GUESS > cap - triageReserve) {
        skipped.push(p);
        console.log(`SKIP  run-${String(i + 1).padStart(2, "0")} (spend cap)`);
        continue;
      }
      inflight++;
      const id = `run-${String(i + 1).padStart(2, "0")}`;
      try {
        const r = await runPersona(id, p, apiKey);
        spend.drawing += r.turns.reduce((s, t) => s + t.usd, 0);
        spend.judge += r.judgeUsd;
        runs.push(r);
        const fails = r.verdicts.filter((v) => !v.pass).map((v) => v.id);
        console.log(`${r.pass ? "PASS" : "MISS"}  ${id} [${p.cluster}] ${cut(p.prompt, 60)}${fails.length ? `  (${fails.join(", ")})` : ""}${r.traps.length ? `  traps: ${r.traps.join(",")}` : ""}  $${spent().toFixed(3)}`);
      } finally {
        inflight--;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, personas.length) }, worker));
  runs.sort((a, b) => a.id.localeCompare(b.id));

  const misses = runs.filter((r) => !r.pass);
  for (const m of misses) {
    if (spent() + 0.02 > cap) {
      console.log(`Triage stopped at the spend cap; ${misses.filter((x) => !x.triage).length} miss(es) untriaged.`);
      break;
    }
    let t = await chatJson(apiKey, TRIAGE_MODEL, TRIAGE_SYSTEM, triageUser(m, misses.filter((o) => o !== m)), 2500);
    spend.triage += t.usd;
    if (!t.json && spent() + 0.02 <= cap) {
      t = await chatJson(apiKey, TRIAGE_MODEL, TRIAGE_SYSTEM, triageUser(m, misses.filter((o) => o !== m)), 2500);
      spend.triage += t.usd;
    }
    m.triage = t.json ? parseTriage(t.json, m, misses) : { fixType: "unclassified", target: "", why: "", proposal: "", note: `triage call failed: ${t.error ?? "empty"}` };
    console.log(`TRIAGE ${m.id}: ${m.triage.fixType}${m.triage.target ? ` → ${m.triage.target}` : ""}`);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const stamp = existsSync(join(OUT_DIR, `qa-crew-${TODAY}.md`)) ? `${TODAY}-${new Date().toISOString().slice(11, 16).replace(":", "")}` : TODAY;
  const reportFile = join(OUT_DIR, `qa-crew-${stamp}.md`);
  const runsFile = join(OUT_DIR, `qa-crew-${stamp}.runs.json`);
  const labelsFile = join(OUT_DIR, `owner-labels-${stamp}.json`);

  writeFileSync(runsFile, redact(JSON.stringify({ date: new Date().toISOString(), drawModel, judgeModel: JUDGE_MODEL, triageModel: TRIAGE_MODEL, capUsd: cap, spend, uncoveredDoc: doc?.id ?? null, runs }, null, 2)) + "\n");
  const labels: LabelsFile & { instructions: string; date: string } = {
    date: TODAY,
    instructions: 'For each run, read the excerpt (open the runs file for the full reply and diagram) and set "pass" to true if a practitioner would be happy with this answer to this asker, false if not. Leave null to skip. Add a short "note" when false.',
    runsFile,
    reportFile,
    labels: runs.slice(0, 20).map((r) => ({
      runId: r.id,
      cluster: r.persona.cluster,
      prompt: r.persona.prompt,
      ...(r.persona.followUp ? { followUp: r.persona.followUp } : {}),
      worry: r.persona.worry,
      drew: r.turns[0].title,
      replyExcerpt: cut(r.turns.map((t, i) => (r.turns.length > 1 ? `TURN ${i + 1}: ` : "") + t.reply).join("\n\n"), 900),
      pass: null,
      note: "",
    })),
  };
  writeFileSync(labelsFile, redact(JSON.stringify(labels, null, 2)) + "\n");
  writeFileSync(reportFile, buildReport({ runs, personas, skipped, doc, spend, cap, wallMs: Date.now() - started, runsFile, labelsFile }));

  console.log(`\n${runs.filter((r) => r.pass).length}/${runs.length} passed · spend $${spent().toFixed(4)} (cap $${cap.toFixed(2)})`);
  console.log(`Report: ${reportFile}\nLabels: ${labelsFile}\nRuns:   ${runsFile}`);
}

void main();
