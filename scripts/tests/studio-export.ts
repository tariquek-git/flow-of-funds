// Unit tests: annotation text, studio UI fixes, sharing and export. Moved verbatim from scripts/test.ts; run by it in order.

import { declineSignal } from "../../src/lib/agent/declineGate";
import { calloutDisplayText, isAiInferredNote, stripTypeLabel } from "../../src/lib/schema/annotationText";
import { LANDING_STARTERS, PROMPT_HINTS, STARTER_GROUPS, STARTER_POOL, STARTERS_SHOWN, hintsExcluding, pickStarters } from "../../src/lib/promptHints";
import { counterText, sensitiveKind } from "../../src/lib/composerGuard";
import { clientEvent } from "../../src/lib/agent/clientEvent";
import { readFileSync } from "node:fs";
import { useStudio } from "../../src/lib/state/store";
import { OFF_KB_RAIL_RE } from "../../src/lib/kb/knowledge";
import { FLOW_CATALOG } from "../../src/lib/flows/catalog";
import { legendForEdges } from "../../src/lib/export/legend";
import { staticDiagram, staticDiagramV2, wrapLabel } from "../../src/lib/export/staticDiagram";
import { countOverlaps } from "../../src/lib/diagram/overlap";
import { flowLayoutHash, layoutFlowV2Cached, layoutV2Key } from "../../src/lib/diagram/layoutV2";
import { generateShareId, isShareId, MAX_SHARED_FLOW_BYTES, prepareFlowForSharing } from "../../src/lib/sharedFlows";
import { exportDateStamp } from "../../src/lib/export/exhibit";
import { analyticsPageTitle as sharePageTitle, redactUrl as shareRedactUrl } from "../../src/lib/analytics-scrub";
import { edgeStyle as legendEdgeStyle } from "../../src/lib/diagram/edgeStyle";
import { truncateAtWordBoundary } from "../../src/lib/text/truncate";
import { check } from "./harness";

export async function run(): Promise<void> {

// ---------------------------------------------------------------------------
// annotationText.ts: no "Assumption Assumption:" double label on callouts
// ---------------------------------------------------------------------------
{
  check(
    "annotationText: strips leading 'Assumption:' matching the badge",
    stripTypeLabel("Assumption: The recipient manually accepts.", "assumption", "Assumption") ===
      "The recipient manually accepts.",
  );
  check(
    "annotationText: case-insensitive, extra spaces",
    stripTypeLabel("  ASSUMPTION :  Funds settle T+1", "assumption", "Assumption") === "Funds settle T+1",
  );
  check(
    "annotationText: strips type label for warning/note/regulatory footnote",
    stripTypeLabel("Warning: FX spread applies", "warning", "\u26a0") === "FX spread applies" &&
      stripTypeLabel("note: sandbox only", "note", "Note") === "sandbox only" &&
      stripTypeLabel("Regulatory footnote: Reg E applies", "regulatory_footnote", "Rule note") === "Reg E applies" &&
      stripTypeLabel("Rule note: Reg E applies", "regulatory_footnote", "Rule note") === "Reg E applies",
  );
  check(
    "annotationText: leaves text alone when the label is mid-sentence or a different type",
    stripTypeLabel("The assumption: none", "assumption", "Assumption") === "The assumption: none" &&
      stripTypeLabel("Warning: keep", "assumption", "Assumption") === "Warning: keep" &&
      stripTypeLabel("Assumptions are listed below", "assumption", "Assumption") === "Assumptions are listed below",
  );
  check(
    "annotationText: never blanks a label-only note",
    stripTypeLabel("Assumption:", "assumption", "Assumption") === "Assumption:",
  );
}

// ---------------------------------------------------------------------------
// Beta 2026-09-24 studio UI fixes: hints vs decline gate, composer guards,
// redacted client stream, plain callouts, busy/413 client handling
// ---------------------------------------------------------------------------
{
  for (const hint of PROMPT_HINTS) {
    check(`prompt hint is drawable, never a declined rail: "${hint}"`, declineSignal(hint) === null && !/mexico|peso|spei/i.test(hint));
  }
  check("prompt hints: the café hint is gone (it repeated a starter)", !PROMPT_HINTS.some((h) => /café/i.test(h)));
  check(
    "prompt hints: a hint equal to a visible starter (any case) is skipped",
    !hintsExcluding(["Tapping a card at a café", "Other hint"], ["tapping a CARD at a café"]).includes("Tapping a card at a café") &&
      hintsExcluding(PROMPT_HINTS, LANDING_STARTERS).length === PROMPT_HINTS.length,
  );
  check(
    "prompt hints: no hint ever matches any starter in the pool",
    hintsExcluding(PROMPT_HINTS, STARTER_POOL).length === PROMPT_HINTS.length,
  );
  check("landing starters: the stable default is three, one per group", LANDING_STARTERS.length === 3 && STARTERS_SHOWN === 3);
  check(`landing starters: the pool has at least 12 (${STARTER_POOL.length}), all unique`, STARTER_POOL.length >= 12 && new Set(STARTER_POOL).size === STARTER_POOL.length);
  check("landing starters: the stable default is in the pool", LANDING_STARTERS.every((t) => STARTER_POOL.includes(t)));
  check("landing starters: no em or en dashes", STARTER_POOL.every((t) => !/[\u2013\u2014]/.test(t)));
  for (const starter of STARTER_POOL) {
    check(
      `landing starter is drawable, never a declined or off-KB rail, short enough for a phone: "${starter}"`,
      declineSignal(starter) === null && !/mexico|peso|spei/i.test(starter) && !OFF_KB_RAIL_RE.test(starter) && starter.length <= 48,
    );
  }
  {
    // Seeded so the check is repeatable.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let varied = true;
    let fresh = true;
    let shown = [...LANDING_STARTERS];
    for (let i = 0; i < 200; i++) {
      const next = pickStarters(shown, rnd);
      const groups = next.map((t) => (Object.keys(STARTER_GROUPS) as (keyof typeof STARTER_GROUPS)[]).find((g) => (STARTER_GROUPS[g] as readonly string[]).includes(t)));
      if (next.length !== 3 || new Set(groups).size !== 3) varied = false;
      if (next.some((t) => shown.includes(t))) fresh = false;
      shown = next;
    }
    check("landing starters: each pick is one per group (person-to-person, card, business or cross-border)", varied);
    check("landing starters: \"Show other examples\" never repeats one on screen", fresh);
  }
  check("composer: counter hidden far from the limit", counterText(1200) === null);
  check("composer: counter shows near the limit", counterText(3600) === "3,600 / 4,000");
  check("composer: over the limit says how to fix it", /Shorten it a little to send/.test(counterText(4210) ?? ""));
  check("composer: a Luhn-valid card number warns", sensitiveKind("my card is 4111 1111 1111 1111") === "card");
  check("composer: an 18-digit CLABE warns", sensitiveKind("CLABE 032180000118359719") === "clabe");
  check("composer: an IBAN warns", sensitiveKind("pay DE89 3704 0044 0532 0130 00 please") === "iban");
  check("composer: an email warns", sensitiveKind("send it to priya@example.com") === "email");
  check("composer: a long account number warns", sensitiveKind("account 0012345678") === "account");
  check(
    "composer: amounts, years and counts stay quiet",
    sensitiveKind("Pay $1,250.00 to 500 employees in 2026 via ACH, T+1") === null &&
      sensitiveKind("A Canadian company pays a US supplier in US dollars") === null &&
      sensitiveKind("call 416-555-0199") === null,
  );
  const done = { type: "done", provider: "openai", model: "openai/gpt-6-luna", usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, diagnostics: { droppedOps: 0, stopReason: "refused: Creative writing" } } as const;
  const redacted = clientEvent(done as never, false) as Record<string, unknown>;
  check(
    "stream: visitors never receive model, token counts or refusal reasons",
    redacted.type === "done" && redacted.provider === "openai" && !("model" in redacted) && !("usage" in redacted) && !("diagnostics" in redacted),
  );
  check("stream: visitors never receive stage timings / KB stats", clientEvent({ type: "timing", timing: {} } as never, false) === null);
  check("stream: the admin debug view keeps every field", clientEvent(done as never, true) === (done as never));
  check("stream: prose and ops pass through untouched", (clientEvent({ type: "text", delta: "hi" }, false) as { delta?: string })?.delta === "hi");
  const inferred = { id: "ai-inferred-note", type: "warning", text: "AI-inferred: Mastercard debit mechanics inferred beyond the knowledge base (Visa is the reviewed neighbour)." };
  check("callouts: the AI-inferred note is flagged", isAiInferredNote(inferred));
  check(
    "callouts: no internal wording reaches the studio",
    !/AI-inferred|knowledge base|reviewed/i.test(calloutDisplayText(inferred)),
    calloutDisplayText(inferred),
  );
  check(
    "callouts: an assumption drops its repeated label",
    calloutDisplayText({ type: "assumption", text: "Assumption: The recipient accepts." }, "Assumption") === "The recipient accepts.",
  );
  const stepsSrc = readFileSync(new URL("../../src/lib/flows/steps.ts", import.meta.url), "utf8");
  check("provenance: user-facing labels are plain", /return "Drawn by AI, check details";/.test(stepsSrc) && /return "From a curated example";/.test(stepsSrc));
  const chatSrc = readFileSync(new URL("../../src/components/ChatDock.tsx", import.meta.url), "utf8");
  check("chat: model and token footer only in the debug view", /m\.meta && !streaming && debug/.test(chatSrc));
}
{
  // Client: a busy refusal (429 run_in_progress) stops at once with a calm
  // note, never retries and never waits out the 120s watchdog; a 413 keeps the
  // user's text and never claims a restore when there was no diagram.
  const savedFetch = globalThis.fetch;
  let calls = 0;
  const reply = (status: number, body: unknown) => {
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
  };
  try {
    useStudio.setState({ flow: null, messages: [], busy: false, history: [], composerPrefill: null });
    reply(429, { error: "We're still working on your last request. Give it a moment, then try again.", code: "run_in_progress" });
    calls = 0;
    const t = Date.now();
    await useStudio.getState().send("How does a wire to the US work?", "generate");
    const s1 = useStudio.getState();
    const last = s1.messages[s1.messages.length - 1];
    check("client busy: stops immediately", !s1.busy && Date.now() - t < 2000, `${Date.now() - t}ms`);
    check("client busy: one request, no silent retry", calls === 1, String(calls));
    check("client busy: calm note, not an error bubble", !last.isError && /^We're still working/.test(last.text), last.text);
    check("client busy: no restore line without a diagram", !/diagram back|restored/i.test(last.text));

    useStudio.setState({ flow: null, messages: [], busy: false, history: [], composerPrefill: null });
    const long = "x".repeat(50);
    reply(413, { error: "That message is too long. Keep it under 4,000 characters." });
    await useStudio.getState().send(long, "generate");
    const s2 = useStudio.getState();
    const last2 = s2.messages[s2.messages.length - 1];
    check("client 413: the text goes back into the composer", s2.composerPrefill === long);
    check("client 413: no false 'restored' line with no diagram", !/restored|diagram back/i.test(last2.text), last2.text);
  } finally {
    globalThis.fetch = savedFetch;
    useStudio.setState({ flow: null, messages: [], busy: false, history: [], composerPrefill: null });
  }
}

// ---------------------------------------------------------------------------
// Sharing + export (beta fixes): legend mapping, local date, short links,
// static share diagram, analytics scrubbing of /s/<id>.
// ---------------------------------------------------------------------------
{
  // Legend rows follow whether money moves (lib/diagram/edgeStyle.ts), not the
  // edge type (beta round 2). The full cross-surface check lives in
  // scripts/check-money-vs-messages.ts.
  const rows = legendForEdges([
    { type: "transfer", label: "Book transfer" },
    { type: "settlement", label: "Net settlement" },
    { type: "notification", label: "Credit notification" },
    { type: "clearing", label: "Payment instruction" },
  ]);
  check(
    "legend: a transfer leg is on the money row",
    rows.some((r) => r.key === "money" && /money moves/i.test(r.label) && !r.dashed),
  );
  const msg = rows.find((r) => r.key === "message");
  check(
    "legend: the dashed row is the message row and says no money moves",
    !!msg && msg.dashed && msg.label.includes("no money moves"),
  );
  check("legend: kinds with no legs are left out", !rows.some((r) => r.key === "fee" || r.key === "exception" || r.key === "netted"));
  check(
    "legend: an authorization-only flow is messages only",
    legendForEdges([{ type: "authorization", label: "Authorization request" }]).map((r) => r.key).join("|") === "message",
  );
  let everyEdgeMatched = true;
  let firstMiss = "";
  for (const flow of Object.values(FLOW_CATALOG)) {
    const legend = legendForEdges(flow.edges);
    for (const e of flow.edges) {
      const look = legendEdgeStyle(e);
      const hit = legend.some((r) => r.color === look.color && r.dash === look.dash);
      if (!hit) {
        everyEdgeMatched = false;
        firstMiss = `${flow.id}:${e.id}`;
      }
    }
    const looks = legend.map((r) => `${r.color}|${r.dash}`);
    if (new Set(looks).size !== looks.length) {
      everyEdgeMatched = false;
      firstMiss = `${flow.id}: duplicate legend row`;
    }
  }
  check("legend: every curated leg's colour + dash has exactly one legend row", everyEdgeMatched, firstMiss);

  check(
    "exportDateStamp uses the local calendar date, not UTC",
    exportDateStamp(new Date(2026, 8, 24, 23, 30)) === "2026-09-24" && exportDateStamp(new Date(2026, 0, 5, 0, 5)) === "2026-01-05",
  );

  const ids = Array.from({ length: 200 }, () => generateShareId());
  check("share id: 10 chars of base62", ids.every((id) => /^[A-Za-z0-9]{10}$/.test(id) && isShareId(id)));
  check("share id: no repeats across 200 draws", new Set(ids).size === ids.length);
  check("share id: rejects bad shapes", !isShareId("short") && !isShareId("AAAAAAAAAA/") && !isShareId("AAAAAAAAA-") && !isShareId(42));
  // All-255 bytes must be skipped (bias guard), not mapped.
  let calls = 0;
  const biased = generateShareId((n) => new Uint8Array(n).fill(calls++ === 0 ? 255 : 61));
  check("share id: skips biased bytes (>= 248)", biased === "z".repeat(10), biased);

  const seed = Object.values(FLOW_CATALOG)[0];
  const ok = prepareFlowForSharing({ ...seed, suggestedFollowups: [{ id: "f", prompt: "private prompt" }] });
  check("share prepare: accepts a valid flow and drops follow-up prompts", ok.ok && !("suggestedFollowups" in ok.flow));
  check("share prepare: rejects junk", !prepareFlowForSharing({ nope: true }).ok && !prepareFlowForSharing(null).ok);
  const bloated = {
    ...seed,
    nodes: seed.nodes.map((n) => ({ ...n, description: "x".repeat(1_900) })),
    edges: seed.edges.map((e) => ({ ...e, description: "y".repeat(1_900) })),
    metadata: { ...seed.metadata, narrative: "z".repeat(11_000) },
    annotations: Array.from({ length: 12 }, (_, i) => ({ id: `big-${i}`, type: "note" as const, targetType: "canvas" as const, text: "w".repeat(3_900) })),
  };
  const big = prepareFlowForSharing(bloated);
  check(
    `share prepare: refuses a flow over ${MAX_SHARED_FLOW_BYTES} bytes`,
    !big.ok && big.reason === "too_large",
    JSON.stringify(big.ok ? big.bytes : big.reason),
  );
  const forged = prepareFlowForSharing({ ...seed, id: "not-a-seed", metadata: { ...seed.metadata, source: "seed" } });
  check("share prepare: a forged curated stamp is downgraded", forged.ok && forged.flow.metadata.source === "user-edited");

  for (const dir of ["LR", "TB"] as const) {
    const d = staticDiagram(seed, dir);
    const inside = d.nodes.every((n) => n.x >= 0 && n.y >= 0 && n.x + n.w <= d.width + 1 && n.y + n.h <= d.height + 1);
    check(`static diagram (${dir}): every party fits inside the drawing`, inside && d.nodes.length === seed.nodes.length);
    check(
      `static diagram (${dir}): every leg has a path in its canvas colour`,
      d.edges.length === seed.edges.filter((e) => e.source !== e.target).length &&
        d.edges.every((e) => e.d.startsWith("M") && e.color === legendEdgeStyle(seed.edges.find((x) => x.id === e.id)!).color),
    );
  }
  for (const shape of ["grid", "stack"] as const) {
    const d = await staticDiagramV2(seed, shape);
    const inside = d.nodes.every((n) => n.x >= 0 && n.y >= 0 && n.x + n.w <= d.width + 1 && n.y + n.h <= d.height + 1);
    check(`static diagram v2 (${shape}): every party fits inside the drawing`, inside && d.nodes.length === seed.nodes.length);
    check(
      `static diagram v2 (${shape}): every leg has a path + label pill in its canvas colour`,
      d.edges.length === seed.edges.filter((e) => e.source !== e.target).length &&
        d.edges.every((e) => e.d.startsWith("M") && !!e.pill && e.pill.lines.length >= 1 && e.color === legendEdgeStyle(seed.edges.find((x) => x.id === e.id)!).color),
    );
    const c = countOverlaps({
      nodes: Object.fromEntries(d.nodes.map((n) => [n.id, { x: n.x, y: n.y, w: n.w, h: n.h }])),
      labels: d.edges.filter((e) => e.pill).map((e) => ({ id: e.id, kind: "pill", owner: e.id, rect: e.pill! })),
      edges: d.edges.map((e) => {
        const leg = seed.edges.find((x) => x.id === e.id)!;
        const pts = [...e.d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
        return { id: e.id, source: leg.source, target: leg.target, points: pts };
      }),
    });
    check(
      `static diagram v2 (${shape}): no pill on a card, pill on pill, or leg through a card / pill`,
      c.labelNode + c.labelLabel + c.edgeThroughNode + c.edgeThroughLabel === 0,
      JSON.stringify(c),
    );
  }
  {
    // Layout v2 cache: same content + options hit; any option that changes the
    // drawing (legs, timing, viewport class, detail) is a different key; notes
    // and stored positions are not part of the layout.
    const a = layoutV2Key(seed, { shape: "grid", timing: true });
    const moved = { ...seed, nodes: seed.nodes.map((n, i) => (i ? n : { ...n, position: { x: 1, y: 2 } })), annotations: [] };
    check(
      "layout v2 cache key: content + legs + detail + viewport class + timing",
      a === layoutV2Key(moved, { shape: "grid", timing: true }) &&
        a !== layoutV2Key(seed, { shape: "stack", timing: true }) &&
        a !== layoutV2Key(seed, { shape: "grid", timing: false }) &&
        a !== layoutV2Key(seed, { shape: "grid", timing: true, detail: "full" }) &&
        a !== layoutV2Key(seed, { shape: "grid", timing: true, edges: seed.edges.slice(1) }) &&
        flowLayoutHash(seed) !== flowLayoutHash({ ...seed, edges: seed.edges.map((e, i) => (i ? e : { ...e, label: `${e.label} x` })) }),
    );
    const p1 = layoutFlowV2Cached(seed, { shape: "grid", timing: true });
    const p2 = layoutFlowV2Cached(moved, { shape: "grid", timing: true });
    check("layout v2 cache: a repeat layout reuses the cached result", p1 === p2 && (await p1) === (await p2));
  }
  check(
    "static diagram: labels wrap to two lines and ellipsize",
    wrapLabel("Marketplace's Canadian bank").length === 2 &&
      wrapLabel("A very long party name that keeps going and going and going").length === 2 &&
      wrapLabel("A very long party name that keeps going and going and going")[1].endsWith("…"),
  );

  check(
    "analytics: /s/<id> is collapsed and titled generically",
    shareRedactUrl("https://flows.fintechnorth.ca/s/Ab3dE6gH9k?x=1") === "https://flows.fintechnorth.ca/s/[id]" &&
      sharePageTitle("/s/Ab3dE6gH9k", "Secret payout · Flow of Funds") === "Shared flow" &&
      sharePageTitle("/studio", "Studio") === "Studio",
  );

  // ---------------------------------------------------------------------------
  // text/truncate.ts — truncateAtWordBoundary, used to build og:description /
  // meta description for shared flows (and available to any other generated
  // description). Regression coverage for the bug where a raw slice(0, 199)
  // cut mid-word ("...transfer w…" instead of "...transfer…").
  // ---------------------------------------------------------------------------
  check(
    "truncateAtWordBoundary: text at or under the limit is returned unchanged",
    truncateAtWordBoundary("short text", 155) === "short text" &&
      truncateAtWordBoundary("x".repeat(155), 155) === "x".repeat(155),
  );
  {
    // Mirrors the shape of a real sharedFlowMetadata description (see
    // components/share/SharedFlowPage.tsx): several sentences joined with
    // spaces, long enough to need cutting.
    const longWords =
      "Typical flow, simplified. 6 parties, 11 steps (Interac e-Transfer, Lynx (deferred bilateral, " +
      "next business day)). Curated example; human review not recorded. Alias-based account-to-account " +
      "transfer with an alias resolved to a real account number by Interac before the banks settle later.";
    const cut = truncateAtWordBoundary(longWords, 155);
    check(
      "truncateAtWordBoundary: cuts at a word boundary, never mid-word, and ends with an ellipsis",
      cut.length <= 155 &&
        cut.endsWith("…") &&
        longWords.startsWith(cut.slice(0, -1)) &&
        // The character right after the cut in the source must be a space (or
        // the string end) — i.e. the cut landed exactly between two words.
        (longWords[cut.slice(0, -1).length] === " " || cut.slice(0, -1).length === longWords.length),
      cut,
    );
  }
  check(
    "truncateAtWordBoundary: never leaves a trailing dangling punctuation before the ellipsis",
    !/[\s,;:.!?\-–—]…$/.test(truncateAtWordBoundary("One, two, three, four, five, six, seven, eight, nine, ten,", 20)),
  );
  check(
    "truncateAtWordBoundary: a single word longer than the limit is hard-cut (only case sliced mid-word)",
    truncateAtWordBoundary("a".repeat(300), 155).length === 155 && truncateAtWordBoundary("a".repeat(300), 155).endsWith("…"),
  );
}
}
