/**
 * The waiting experience while a diagram draws (2026-10-01). Hermetic: no AI
 * spend, no network, no secrets.
 *
 *  1. Copy: the asides in src/content/thinking-lines.ts follow the voice rules
 *     (short, no exclamation marks, emojis, em dashes, trailing ellipses or
 *     percentages, no beginner explainers, unique across every pool).
 *  2. Topics: detection from prompts and ops, and topic-aware picking.
 *  3. No repeats within a run; a long run goes quiet instead of repeating.
 *  4. Reduced motion: one static aside per run, never rotated.
 *  5. Timing: asides only after 8s of silence, every 7s after; elapsed after
 *     15s; the long-wait line at 40s.
 *  6. Honesty: replaying real op streams, the narration only ever names a
 *     party that has arrived, counts exactly the legs drawn, and claims the
 *     repair pass only after the server's own repair status.
 *  7. The real store send() path, driven by a stubbed SSE stream from the
 *     offline fixture provider: narration tracks the stream, the run state is
 *     cleared at the end, agent_turn carries thinking_lines, and
 *     diagram_rendered still fires.
 *
 * Run: tsx scripts/check-thinking.ts
 */
import { quipPool } from "../src/components/GenerationProgress";
import { WAITING_QUIPS, WIRE_ONLY_QUIPS } from "../src/content/waiting-quips";
import { GENERAL_LINES, LONG_WAIT_LINE, NARRATION, TOPIC_LINES, type ThinkingTopic } from "../src/content/thinking-lines";
import {
  ASIDE_AFTER_MS,
  ASIDE_ROTATE_MS,
  LONG_WAIT_MS,
  advanceAside,
  asideKey,
  asideSlot,
  detectTopics,
  elapsedLabel,
  messageStandardName,
  narrate,
  narrateCounts,
  silentMs,
  pickThinkingLine,
  reduceThinking,
  startThinking,
  type ThinkingRun,
} from "../src/lib/thinking/narration";
import { KB_CORE_DOC_IDS, KB_DOCS } from "../src/lib/kb/knowledge";
import { composeSystemPrompt, kbShortName, kbStreamEvent } from "../src/lib/agent/kbScope";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { flowToOps } from "../src/lib/flows/toOps";
import type { FlowOp } from "../src/lib/schema/ops";

let failures = 0;
let passed = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  if (ok) passed++;
  else {
    failures++;
    console.log(`✗ ${label}${detail === "" ? "" : `\n    ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  }
}

/** Small deterministic RNG (mulberry32) so picks are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOPICS = Object.keys(TOPIC_LINES) as ThinkingTopic[];
const ALL_ASIDES = [...GENERAL_LINES, ...TOPICS.flatMap((t) => TOPIC_LINES[t])];

// ─── 1. copy rules ─────────────────────────────────────────────────────────
{
  check("copy: at least 50 asides in total", ALL_ASIDES.length >= 50, ALL_ASIDES.length);
  check("copy: every topic has at least 3 lines", TOPICS.every((t) => TOPIC_LINES[t].length >= 3));
  check("copy: no duplicates across general and topic pools", new Set(ALL_ASIDES).size === ALL_ASIDES.length);
  const bad = ALL_ASIDES.filter(
    (l) =>
      l.trim() !== l ||
      l.length === 0 ||
      l.length > 90 ||
      /!/.test(l) ||
      /[—–]/.test(l) ||
      /(…|\.\.\.)$/.test(l) ||
      /\d+\s*%/.test(l) ||
      /\p{Extended_Pictographic}/u.test(l),
  );
  check("copy: asides are short, calm, no emoji, never styled as a status", bad.length === 0, bad);
  // Owner, 2026-10-01: "I don't think we need to dumb things down."
  const explainers = ALL_ASIDES.filter((l) =>
    /most people|it's like|is like a|dinner bill|in other words|simply put|basically|think of it as|for beginners/i.test(l),
  );
  check("copy: no beginner explainers", explainers.length === 0, explainers);
  const aboutUser = ALL_ASIDES.filter((l) => /\byour (prompt|question|request|typing)\b|\byou (asked|typed|got it wrong)\b/i.test(l));
  check("copy: never about the user", aboutUser.length === 0, aboutUser);
  const narr = [
    NARRATION.thinking,
    NARRATION.scoping("Interac e-Transfer"),
    NARRATION.parties(["Sender's bank", "Interac", "Lynx"]),
    NARRATION.legs(4),
    NARRATION.repair,
    LONG_WAIT_LINE,
  ];
  check("copy: narration has no exclamation marks or em dashes", narr.every((l) => !/[!—]/.test(l)), narr);
  check("copy: owner's example narration reads as briefed", NARRATION.parties(["Sender's bank", "Interac", "Lynx"]) === "Finding the parties… Sender's bank, Interac, Lynx" && NARRATION.legs(4) === "Following the money… 4 legs so far");
  {
    const debit = quipPool(["cards"]);
    check("quips: a card run never shows a wire-only quip", debit.every((q) => !WIRE_ONLY_QUIPS.has(q)) && debit.length >= 10);
    check("quips: a card run leads with card lines", TOPIC_LINES.cards.every((l) => debit.includes(l)));
    check("quips: wires or an unknown rail keep the full set", quipPool(["wires"]).length === WAITING_QUIPS.length && quipPool([]).length === WAITING_QUIPS.length);
  }
  check("copy: long-wait line is exactly the briefed text", LONG_WAIT_LINE === "Still reasoning. Harder flows take a minute or so.");
}

// ─── 2. topics ─────────────────────────────────────────────────────────────
{
  const cases: Array<[string, ThinkingTopic[], ThinkingTopic[]]> = [
    ["Send $50 to a friend by Interac e-Transfer", ["etransfer"], ["cards", "wires"]],
    ["A Visa credit card purchase at a merchant, with interchange", ["cards"], ["etransfer"]],
    ["We're a BaaS program manager issuing prepaid cards with a sponsor bank", ["baas", "cards"], []],
    ["Wire $10k from Toronto to Mumbai over SWIFT with a correspondent", ["wires"], ["cards"]],
    ["How payroll arrives by ACH direct deposit", ["batch"], ["wires"]],
    ["Pay a supplier in USDC stablecoin on-chain", ["crypto"], ["cards"]],
    ["Remitly remittance from Canada to the Philippines", ["remittance"], ["cards"]],
    ["Netting positions each day", [], ["cards", "batch", "etransfer", "wires", "crypto", "remittance", "baas"]],
  ];
  for (const [prompt, want, notWant] of cases) {
    const got = detectTopics(prompt);
    check(`topics: "${prompt}"`, want.every((t) => got.includes(t)) && notWant.every((t) => !got.includes(t)), got);
  }
  // Topic-aware picks: with an e-Transfer run, most picks are e-Transfer lines.
  const r = rng(7);
  let topical = 0;
  const N = 400;
  for (let i = 0; i < N; i++) {
    const l = pickThinkingLine(["etransfer"], [], r);
    if (l && TOPIC_LINES.etransfer.includes(l)) topical++;
  }
  check("topics: about 60% of picks come from the run's topic", topical > N * 0.5 && topical < N * 0.7, `${topical}/${N}`);
  check("topics: no topic means only general lines", Array.from({ length: 50 }, () => pickThinkingLine([], [], r)).every((l) => l !== null && GENERAL_LINES.includes(l)));
  // Topics found later in the stream join the run.
  let run = startThinking("draw this for me", 0);
  check("topics: a vague prompt starts with none", run.topics.length === 0, run.topics);
  run = reduceThinking(run, { type: "op", op: { op: "set_metadata", title: "Interac e-Transfer between friends", primaryRails: ["Interac e-Transfer", "Lynx"], currencies: ["CAD"] } }, 1);
  check("topics: set_metadata adds the rail", run.topics.includes("etransfer"), run.topics);
}

// ─── 3. no repeats within a run ────────────────────────────────────────────
{
  let run: ThinkingRun = startThinking("A card program with a BIN sponsor and a sponsor bank", 0);
  const r = rng(42);
  const shown: string[] = [];
  for (let slot = 0; slot < 200; slot++) {
    const before = run.aside;
    run = advanceAside(run, asideKey(run, slot), false, r);
    if (run.aside && run.aside !== before) shown.push(run.aside);
  }
  check("no repeats: every aside shown in a run is unique", new Set(shown).size === shown.length, shown.length);
  const eligible = new Set([...GENERAL_LINES, ...run.topics.flatMap((t) => TOPIC_LINES[t])]);
  check("no repeats: a long run uses up every eligible line, then goes quiet", shown.length === eligible.size, `${shown.length} of ${eligible.size}`);
  check("no repeats: linesShown counts each distinct line once", run.linesShown === shown.length, run.linesShown);
  check("no repeats: picks never return a used line", pickThinkingLine(run.topics, run.usedLines, r) === null);
  // Idempotent per slot: two surfaces ticking the same slot draw one line.
  let r2 = startThinking("e-Transfer", 0);
  r2 = advanceAside(r2, "0:0", false, rng(1));
  const once = r2;
  r2 = advanceAside(r2, "0:0", false, rng(2));
  check("no repeats: advancing the same slot twice is a no-op", r2 === once && r2.linesShown === 1);
}

// ─── 4. reduced motion ─────────────────────────────────────────────────────
{
  check("reduced motion: no aside before 8s", asideSlot(ASIDE_AFTER_MS - 1, true) === -1);
  check("reduced motion: the slot never advances (no rotation)", [8_000, 15_000, 30_000, 120_000].every((ms) => asideSlot(ms, true) === 0));
  let run = startThinking("Interac e-Transfer", 0);
  run = advanceAside(run, asideKey(run, 0), true, rng(3));
  const first = run.aside;
  // A new op starts a new silence; the next silence must show the SAME line.
  run = reduceThinking(run, { type: "op", op: { op: "add_node", id: "a", type: "endpoint", label: "Sender" } }, 20_000);
  run = advanceAside(run, asideKey(run, 0), true, rng(4));
  check("reduced motion: one static aside for the whole run", !!first && run.aside === first && run.linesShown === 1, run);
}

// ─── 5. timing ─────────────────────────────────────────────────────────────
{
  check("timing: no aside before 8s of silence", asideSlot(7_999, false) === -1);
  check("timing: first aside at 8s", asideSlot(8_000, false) === 0);
  check("timing: rotates every 7s", asideSlot(8_000 + ASIDE_ROTATE_MS - 1, false) === 0 && asideSlot(8_000 + ASIDE_ROTATE_MS, false) === 1 && asideSlot(8_000 + 2 * ASIDE_ROTATE_MS, false) === 2);
  check("timing: rotation is between 6 and 8 seconds", ASIDE_ROTATE_MS >= 6_000 && ASIDE_ROTATE_MS <= 8_000);
  check("timing: no elapsed counter before 15s", elapsedLabel(14_999) === null);
  check("timing: quiet elapsed counter after 15s", elapsedLabel(23_400) === "0:23" && elapsedLabel(75_000) === "1:15");
  check("timing: long-wait line at 40s", LONG_WAIT_MS === 40_000);
}

// ─── 6. honesty: narration only claims what happened ───────────────────────
{
  // A hand-written stream that touches every beat.
  const ops: FlowOp[] = [
    { op: "set_metadata", title: "Visa card purchase", primaryRails: ["Visa"], currencies: ["CAD"] },
    { op: "add_node", id: "ch", type: "endpoint", label: "Cardholder" },
    { op: "add_node", id: "iss", type: "institution", label: "Issuer" },
    { op: "add_node", id: "net", type: "intermediary", subtype: "card-network", label: "Visa" },
    { op: "add_node", id: "acq", type: "institution", label: "Acquirer" },
    { op: "add_edge", id: "e1", source: "acq", target: "net", type: "authorization", rail: "Visa", currency: "CAD", messageStandard: "ISO 8583" },
    { op: "add_edge", id: "e2", source: "acq", target: "iss", type: "interchange", rail: "Visa", currency: "CAD" },
    { op: "add_edge", id: "e3", source: "iss", target: "acq", type: "settlement", rail: "VSS", currency: "CAD" },
    { op: "add_edge", id: "e4", source: "acq", target: "iss", type: "chargeback", rail: "Visa", currency: "CAD", label: "Chargeback" },
    { op: "add_edge", id: "e5", source: "ch", target: "iss", type: "transfer", rail: "Book", currency: "CAD" },
    { op: "update_edge", id: "e3", set: { timing: "T+1 net" } },
    { op: "add_annotation", id: "a1", type: "assumption", targetType: "canvas", text: "Assumes a domestic card." },
  ];
  let run = startThinking("visa card", 0);
  const seen: string[] = [];
  const lines: string[] = [narrate(run)];
  check("honesty: before anything streams, it only says it is thinking", lines[0] === NARRATION.thinking, lines[0]);
  const quiet = reduceThinking(run, { type: "status", message: "Working, composing the flow…" }, 1);
  check("honesty: the generic heartbeat keeps the thinking line", quiet === run && narrate(quiet) === NARRATION.thinking, narrate(quiet));
  check("honesty: a store fallback heartbeat keeps the thinking line too", narrate(null, "Working, composing the flow…") === NARRATION.thinking);
  const review = reduceThinking(run, { type: "status", message: "Reviewing the flow against the rails…" }, 1);
  check("honesty: a specific server status shows before the first op", narrate(review) === "Reviewing the flow against the rails…", narrate(review));
  let t = 2;
  for (const op of ops) {
    run = reduceThinking(run, { type: "op", op }, t++);
    lines.push(narrate(run));
    if (op.op === "add_node") seen.push(op.label);
  }
  const expect = [
    "Scoping it… Visa card purchase",
    "Finding the parties… Cardholder",
    "Finding the parties… Cardholder, Issuer",
    "Finding the parties… Cardholder, Issuer, Visa",
    "Finding the parties… Issuer, Visa, Acquirer",
    "Mapping the ISO 8583 leg… Acquirer → Visa",
    "Placing interchange… Acquirer → Issuer",
    "Working out who settles with whom… Issuer → Acquirer",
    "Drawing the exception path… Chargeback",
    "Following the money… 5 legs so far",
    "Labelling the timing… T+1 net",
    "Writing down an assumption",
  ];
  check("honesty: each op gets the matching narration", JSON.stringify(lines.slice(1)) === JSON.stringify(expect), lines.slice(1));
  check("honesty: counts come straight from the stream", narrateCounts(run) === "4 parties · 5 legs", narrateCounts(run));
  check("honesty: no repair claim without the server's repair status", !lines.some((l) => l === NARRATION.repair));
  run = reduceThinking(run, { type: "status", message: "Checking the details…" }, t++);
  check("honesty: the repair line follows the server's repair status", narrate(run) === NARRATION.repair, narrate(run));
  run = reduceThinking(run, { type: "op", op: { op: "suggest_followups", followups: [{ prompt: "Show the refund" }] } }, t++);
  check("honesty: follow-ups narrated when they arrive", narrate(run) === NARRATION.followups);
  run = reduceThinking(run, { type: "flow" }, t++);
  check("honesty: finishing only on the final flow event", narrate(run) === NARRATION.finishing);
  run = reduceThinking(run, { type: "reset" }, t++);
  check("honesty: a reset clears parties and legs", run.parties.length === 0 && run.legIds.length === 0 && narrate(run) === NARRATION.fresh);
  check("honesty: an aside never replaces the narration", narrate({ ...run, aside: GENERAL_LINES[0] }) === NARRATION.fresh);

  // Only a real message standard is narrated as one (live run 2026-10-01:
  // the model put "Bilateral net settlement file" in messageStandard).
  check("honesty: standards are extracted, free text is not one", messageStandardName("ISO 20022 pacs.008") === "pacs.008" && messageStandardName("pacs.009 COV (MT202 COV legacy)") === "pacs.009" && messageStandardName("ISO 8583") === "ISO 8583" && messageStandardName("Payments Canada Standard 005") === "Payments Canada Standard 005" && messageStandardName("Interac e-Transfer messaging") === null && messageStandardName("Bilateral net settlement file") === null && messageStandardName(undefined) === null);
  {
    let r = startThinking("", 0);
    r = reduceThinking(r, { type: "op", op: { op: "add_node", id: "a", type: "institution", label: "Sender's bank" } }, 1);
    r = reduceThinking(r, { type: "op", op: { op: "add_node", id: "b", type: "intermediary", label: "Interac" } }, 2);
    r = reduceThinking(r, { type: "op", op: { op: "add_edge", id: "x", source: "a", target: "b", type: "notification", rail: "Interac e-Transfer", currency: "CAD", messageStandard: "Interac e-Transfer messaging" } }, 3);
    check("honesty: a free-text messageStandard falls back to the leg type", narrate(r) === "Sending the notification… Sender's bank → Interac", narrate(r));
  }

  // Every curated example, replayed op by op the way the fixture streams it.
  let checkedSeeds = 0;
  for (const [id, flow] of Object.entries(FLOW_CATALOG)) {
    let r = startThinking(flow.metadata.title, 0);
    const arrived = new Set<string>();
    let nodesSeen = 0;
    let legsSeen = 0;
    let ok = true;
    let why = "";
    let i = 0;
    for (const op of flowToOps(flow)) {
      r = reduceThinking(r, { type: "op", op }, ++i);
      if (op.op === "add_node") {
        arrived.add(op.label);
        nodesSeen++;
      }
      if (op.op === "add_edge") legsSeen++;
      const line = narrate(r);
      // Never a party that has not arrived: test every not-yet-arrived label
      // that is not also contained in something already on screen.
      const shown = [...arrived, flow.metadata.title, ...flow.edges.map((e) => e.label ?? ""), ...flow.edges.map((e) => e.messageStandard ?? "")];
      for (const n of flow.nodes) {
        if (arrived.has(n.label) || n.label.length < 5) continue;
        if (shown.some((s) => s.includes(n.label))) continue;
        if (line.includes(n.label)) {
          ok = false;
          why = `"${line}" names ${n.label} before it arrived`;
        }
      }
      if (r.legIds.length !== legsSeen || r.parties.length !== nodesSeen) {
        ok = false;
        why = `counts ${r.parties.length}/${r.legIds.length} vs ops ${nodesSeen}/${legsSeen}`;
      }
      if (legsSeen === 0 && /Following the money|legs? so far/.test(line)) {
        ok = false;
        why = `"${line}" before any leg`;
      }
      if (nodesSeen === 0 && /Finding the parties/.test(line)) {
        ok = false;
        why = `"${line}" before any party`;
      }
      if (line === NARRATION.repair) {
        ok = false;
        why = "repair claimed with no repair status";
      }
      if (!ok) break;
    }
    check(`honesty: ${id} narration only names what streamed`, ok, why);
    checkedSeeds++;
  }
  check("honesty: replayed every curated example", checkedSeeds >= 10, checkedSeeds);
}

// ─── 6b. honesty before the first op: only real events set a stage ─────────
{
  const names = ["Interac e-Transfer", "EFT / AFT"];
  let run = startThinking("send money to a friend", 0);
  check("pre: a fresh run only says it is thinking", narrate(run) === NARRATION.thinking);
  const sent = reduceThinking(run, { type: "request" }, 5);
  check("pre: request sent", narrate(sent) === NARRATION.sent);
  const opened = reduceThinking(sent, { type: "opened" }, 6);
  check("pre: stream opened", narrate(opened) === NARRATION.reading);
  const kb = reduceThinking(opened, { type: "kb", scoped: true, notes: names }, 7);
  check("pre: names the rails the server really loaded", narrate(kb) === NARRATION.notes(names) && /Interac e-Transfer and EFT \/ AFT/.test(narrate(kb)), narrate(kb));
  const all = reduceThinking(opened, { type: "kb", scoped: false, notes: [] }, 7);
  check("pre: full knowledge base says so, names nothing", narrate(all) === NARRATION.notesAll);
  const coreOnly = reduceThinking(opened, { type: "kb", scoped: true, notes: [] }, 7);
  check("pre: a scoped pick naming no rail changes nothing", coreOnly === opened && narrate(coreOnly) === NARRATION.reading);
  const round = reduceThinking(kb, { type: "round" }, 8);
  check("pre: first round started", narrate(round) === NARRATION.round);
  const search = reduceThinking(round, { type: "status", message: "Checking Payments Canada (payments.ca)…" }, 9);
  check("pre: a web-search status shows the host the server sent", narrate(search) === "Checking Payments Canada (payments.ca)…", narrate(search));
  const beat = reduceThinking(round, { type: "op", op: { op: "set_metadata", title: "e-Transfer", primaryRails: ["Interac e-Transfer"], currencies: ["CAD"] } }, 10);
  check("pre: the first op replaces every pre-stream stage", narrate(beat).startsWith("Scoping it"), narrate(beat));
  const late = reduceThinking(beat, { type: "round" }, 11);
  check("pre: a late stage event never overrides a drawn beat", narrate(late) === narrate(beat));
  // Stage events are not ops: the silence clock (asides) keeps counting.
  check("pre: stage events do not reset the silence clock", round.lastOpAt === null && silentMs(round, 9000) === 9000);
  check("pre: nothing advances on a timer", narrate(run) === narrate(startThinking("x", 99_999)) && narrate(sent) === NARRATION.sent);
  run = reduceThinking(run, { type: "kb", scoped: true, notes: ["A", "B", "C", "D", "E"] }, 1);
  check("pre: a long list is cut to two names and a count", narrate(run) === "Checking our notes on A, B and 3 more…", narrate(run));
  const long = NARRATION.notes(["Canadian fintech prepaid program", "US neobank debit program", "USD stablecoins and on-chain settlement"]);
  check("pre: names are clipped to fit one line", long.length <= 96, long.length);
  // Copy rules for the new lines (same voice rules as the asides).
  const preCopy = [NARRATION.sent, NARRATION.reading, NARRATION.notesAll, NARRATION.round, NARRATION.notes(names), NARRATION.notes(["A", "B", "C", "D"])];
  const badPre = preCopy.filter((l) => /!/.test(l) || /[\u2014\u2013]/.test(l) || /\p{Extended_Pictographic}/u.test(l) || l.length > 90 || /\d+\s*%/.test(l));
  check("pre: copy follows the voice rules (no !, dashes, emojis, percentages; 90 chars)", badPre.length === 0, badPre);
}

// ─── 6c. the server's kb event: static names only, every doc names cleanly ──
{
  const bad = KB_DOCS.map((d) => ({ id: d.id, name: kbShortName(d) })).filter(
    (d) => !d.name || d.name.length > 44 || /[(),;:\u00b7]|->/.test(d.name),
  );
  check("kb: every doc has a short plain rail name", bad.length === 0, bad);
  const full = kbStreamEvent({ docs: KB_DOCS, scoped: false, reason: "no-specific-match" });
  check("kb: the full knowledge base is reported as unscoped with no names", full.type === "kb" && !full.scoped && full.notes.length === 0, full);
  const etransfer = composeSystemPrompt({ prompt: "Interac e-Transfer from one person to another", currentFlow: null, history: [] });
  const ev = kbStreamEvent(etransfer.selection);
  check("kb: a scoped request names the picked rails, not the core notes", ev.scoped && ev.notes.includes("Interac e-Transfer") && !ev.notes.includes("Glossary & conventions"), ev);
  const core = new Set<string>(KB_CORE_DOC_IDS);
  check("kb: scoped names never exceed the picked non-core docs", ev.notes.length <= etransfer.selection.docs.filter((d) => !core.has(d.id)).length);
  // Content-free: the event carries corpus names only. The prompt's own words
  // never appear in it.
  const secret = composeSystemPrompt({ prompt: "Interac e-Transfer for Zebediah Quartermaine 4111111111111111", currentFlow: null, history: [] });
  const evSecret = JSON.stringify(kbStreamEvent(secret.selection));
  check("kb: no user text reaches the event", !/Zebediah|4111/.test(evSecret), evSecret);
}

// ─── 7. the real store path, against a stubbed stream ─────────────────────
async function storeCheck() {
  // Minimal browser globals so the store and track() run in Node. Analytics
  // POSTs to /api/event land in `events` instead of the network.
  const mem = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, String(v)),
      removeItem: (k: string) => void m.delete(k),
      clear: () => m.clear(),
      key: () => null,
      length: 0,
    };
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = globalThis;
  g.localStorage = mem();
  g.sessionStorage = mem();
  // Production host on purpose: localhost, *.vercel.app and webdriver send
  // nothing (isTrackingExcluded). This check is here to prove the store still
  // fires diagram_rendered and agent_turn when a real visitor would.
  const prevNode = process.env.NODE_ENV;
  const prevVercel = process.env.NEXT_PUBLIC_VERCEL_ENV;
  (process.env as { NODE_ENV?: string }).NODE_ENV = "production";
  process.env.NEXT_PUBLIC_VERCEL_ENV = "production";
  g.location = new URL("https://flows.fintechnorth.ca/studio");
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.document = { visibilityState: "visible", cookie: "", referrer: "" };

  const { runFixture } = await import("../src/lib/agent/fixture");
  const { useStudio } = await import("../src/lib/state/store");
  const events: Array<{ event: string; props: Record<string, unknown> }> = [];
  const enc = new TextEncoder();
  g.fetch = async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/api/event")) {
      events.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response("{}", { status: 200 });
    }
    if (u.includes("/api/agent")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (e: unknown) => controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
          // What the live server sends before the first op (openai.ts).
          send({ type: "kb", scoped: true, notes: ["Interac e-Transfer", "EFT / AFT"] });
          send({ type: "round", round: 1 });
          send({ type: "status", message: "Working, composing the flow…" });
          let n = 0;
          await runFixture({ capability: "generate", prompt: body.prompt, history: [] }, async (e) => {
            // Inject the server's repair status halfway, the way openai.ts does.
            if (e.type === "op" && ++n === 12) send({ type: "status", message: "Checking the details…" });
            send(e);
          });
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return new Response("{}", { status: 404 });
  };

  useStudio.setState({ flow: null, messages: [], busy: false, history: [], thinking: null });
  const narrations: string[] = [];
  const offenders: string[] = [];
  let sawRepair = false;
  let maxCounts = "";
  const unsub = useStudio.subscribe((s) => {
    if (!s.thinking) return;
    const line = narrate(s.thinking, s.statusMessage);
    if (narrations[narrations.length - 1] !== line) narrations.push(line);
    if (line === NARRATION.repair) sawRepair = true;
    const labels = new Set((s.flow?.nodes ?? []).map((n) => n.label));
    // The parties beat may only name parties that are on the canvas.
    if (line.startsWith("Finding the parties… ")) {
      for (const name of line.slice("Finding the parties… ".length).split(", ")) {
        if (![...labels].some((l) => l.startsWith(name.replace(/…$/, "")))) offenders.push(`${name} not on canvas`);
      }
    }
    if (s.thinking.legIds.length > (s.flow?.edges.length ?? 0)) offenders.push("more legs claimed than drawn");
    maxCounts = narrateCounts(s.thinking) || maxCounts;
  });
  await useStudio.getState().send("Send money to a friend by Interac e-Transfer", "generate");
  unsub();
  // track() is fire-and-forget; let the stubbed POSTs land.
  await new Promise((r) => setTimeout(r, 20));
  const s = useStudio.getState();
  check("store: the fixture e-Transfer drew a diagram", (s.flow?.nodes.length ?? 0) > 0, s.flow?.nodes.length);
  // Pre-stream stages come from real events only: the request going out, the
  // stream opening, the server's notes event, the round event, then its status.
  check(
    "store: narration walks the real pre-stream events in order",
    JSON.stringify(narrations.slice(0, 6)) ===
      JSON.stringify([
        NARRATION.thinking,
        NARRATION.sent,
        NARRATION.reading,
        NARRATION.notes(["Interac e-Transfer", "EFT / AFT"]),
        NARRATION.round,
        "Drawing the flow…",
      ]),
    narrations.slice(0, 7),
  );
  check("store: narration walked through parties and legs", narrations.some((l) => l.startsWith("Finding the parties… ")) && narrations.some((l) => /→|legs? so far/.test(l)), narrations);
  check("store: narration only named parties on the canvas", offenders.length === 0, offenders);
  check("store: repair line shown only because the server sent it", sawRepair);
  check("store: counts match the final diagram", maxCounts === NARRATION.counts(s.flow!.nodes.length, s.flow!.edges.length), `${maxCounts}`);
  check("store: run state cleared when the turn ends", s.thinking === null && !s.busy);
  const turn = events.find((e) => e.event === "agent_turn");
  check("store: agent_turn carries a thinking_lines count", typeof turn?.props.thinking_lines === "number", turn?.props);
  const rendered = events.find((e) => e.event === "diagram_rendered");
  check("store: diagram_rendered still fires for an AI draw", rendered?.props.origin === "ai" && typeof rendered?.props.nodes === "number", rendered?.props);
  const leak = JSON.stringify(events).match(/Interac e-Transfer|friend/i);
  check("store: no prompt text or labels in analytics", !leak, leak?.[0]);
  (process.env as { NODE_ENV?: string }).NODE_ENV = prevNode;
  if (prevVercel === undefined) delete process.env.NEXT_PUBLIC_VERCEL_ENV;
  else process.env.NEXT_PUBLIC_VERCEL_ENV = prevVercel;
}

storeCheck()
  .catch((e) => check("store: the send() path ran", false, String(e)))
  .finally(() => {
    console.log(`\ncheck-thinking: ${passed} passed, ${failures} failed`);
    process.exit(failures ? 1 : 0);
  });
