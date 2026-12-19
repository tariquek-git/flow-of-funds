/**
 * Accessibility checks for the studio's text version of the flow and the
 * colour tokens. Same zero-dependency ✓/✗ harness as scripts/test.ts.
 *
 *  1. lib/flows/steps: the Steps text view lists the same legs, in ordinal
 *     order, that the canvas draws at each detail level; money vs message is
 *     classified from the leg's layers; provenance words never claim
 *     verification; the canvas summary names every party and the step count.
 *  2. globals.css tokens: text colours meet WCAG AA (4.5:1) on the cream and
 *     paper grounds.
 *  3. Wiring: the Steps toggle, skip link, canvas region and panel stay mounted.
 *
 * Run: pnpm exec tsx scripts/check-a11y.ts (part of `pnpm test`).
 */
import { readFileSync } from "node:fs";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { EDGE_KIND_ORDER, STEP_CUE_NAME, edgeKind, stepCueText } from "../src/lib/diagram/edgeStyle";
import { STEP_CUE_ICON } from "../src/components/edgeGlyph";
import { PILL, pillSize, stepCapsuleWidth } from "../src/lib/diagram/layoutV2";
import { shownStepCounts, visibleEdges } from "../src/lib/diagram/layout";
import { cardsMinZoom, fitToScreenMinZoom, LABEL_FONT_PX, READABLE_LABEL_PX } from "../src/lib/diagram/legibility";
import {
  buildPartyRows,
  roleLabelFor,
  ROLE_LABEL,
  MOVES_LABEL,
  buildStepRows,
  canvasSummary,
  provenanceLabel,
  provenanceNote,
  stepMoves,
  stepSentence,
} from "../src/lib/flows/steps";

let failures = 0;
let passes = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passes++;
    console.log(`✓ ${name}`);
  } else {
    failures++;
    console.error(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// 1. Steps text view ---------------------------------------------------------
const etransfer = FLOW_CATALOG["interac-etransfer"];
check("seed interac-etransfer exists", !!etransfer);
if (etransfer) {
  const full = buildStepRows(etransfer, "standard");
  check("standard detail lists every leg", full.length === etransfer.edges.length);
  const nums = full.map((r) => r.number);
  check(
    "steps are in ordinal order",
    nums.every((n, i) => i === 0 || n >= nums[i - 1]),
    nums.join(","),
  );
  const brief = buildStepRows(etransfer, "overview");
  const canvasBrief = visibleEdges(etransfer, "overview", null).map((e) => e.id).sort();
  check(
    "brief detail lists exactly the legs the canvas draws",
    JSON.stringify(brief.map((r) => r.id).sort()) === JSON.stringify(canvasBrief),
  );
  const byId = Object.fromEntries(full.map((r) => [r.id, r]));
  check("notification leg is message-only", byId.e3?.moves === "message");
  check("settlement leg moves money", byId.e7?.moves === "money");
  check("initiate-and-hold leg is message plus money", byId.e1?.moves === "both");
  check("refund leg counts as money", stepMoves({ type: "refund" }) === "money");
  check(
    "from/to use party labels, not ids",
    byId.e1?.from === "Sender" && byId.e1?.to === "Sender bank",
  );
  check(
    "seed legs read as curated template",
    full.every((r) => r.provenanceLabel === "From a curated example"),
    full.map((r) => r.provenanceLabel).join(","),
  );
  check(
    "step sentence carries route, moves, rail and provenance",
    /Step 7: Sender bank to Interbank settlement.*Money moves.*rail Lynx.*From a curated example/.test(
      stepSentence(byId.e7),
    ),
    stepSentence(byId.e7),
  );
  const parties = buildPartyRows(etransfer);
  check("parties list every node", parties.length === etransfer.nodes.length);
  check(
    "party roles use reader words, not schema words",
    parties.every((p) => !/^(End party|Institution|Intermediary|Where funds settle or sit)$/.test(p.role) && p.role.length > 0),
    parties.map((p) => p.role).join(","),
  );
  check(
    "role label is always non-empty, schema words kept as the fallback map",
    roleLabelFor({ type: "treasury", label: "x" }) !== "" && ROLE_LABEL.treasury === "Where funds settle or sit",
  );
  check("both-label reads as money with its instruction", MOVES_LABEL.both === "Money moves, with its instruction");
  const summary = canvasSummary(etransfer, "standard");
  check(
    "canvas summary names every party and the step count",
    etransfer.nodes.every((n) => summary.includes(n.label)) &&
      summary.includes(`${etransfer.edges.length} steps`),
    summary,
  );
  check(
    "canvas summary reports hidden legs at brief detail",
    canvasSummary(etransfer, "overview").includes(`of ${etransfer.edges.length} steps shown`),
  );
}
for (const kind of ["verified", "kb-grounded", "inferred"] as const) {
  check(
    `provenance label for ${kind} never says "verified"`,
    !/verified/i.test(provenanceLabel({ kind })),
  );
}
check("user-edited provenance reads as changed by you", provenanceLabel({ kind: "verified", userEdited: true }) === "Changed by you");
for (const kind of ["verified", "kb-grounded", "inferred"] as const) {
  check(
    `provenance label for ${kind} names no internals (beta 2026-09-24)`,
    !/KB|knowledge base|AI-inferred|grounded/i.test(provenanceLabel({ kind })),
  );
}

// 2026-10-02 QA: no per-step "Drawn by AI, check details"; edits and curated
// examples still say where they came from.
check("AI-drawn step carries no per-step provenance line", provenanceNote({ kind: "inferred" }) === null && provenanceNote({ kind: "kb-grounded" }) === null);
check("edited step keeps its provenance", provenanceNote({ kind: "inferred", userEdited: true }) === "Changed by you");
check("curated step keeps its provenance", provenanceNote({ kind: "verified" }) === "From a curated example");
{
  const ai = { ...buildStepRows(etransfer, "full")[0], provenance: { kind: "inferred" as const }, provenanceLabel: "Drawn by AI, check details" };
  check("step sentence drops the AI caveat", !/Drawn by AI/.test(stepSentence(ai)), stepSentence(ai));
}

// Hidden-steps cue: a layer view counts its lit legs against the whole flow.
{
  const all = shownStepCounts(etransfer, "standard", null, "all");
  const money = shownStepCounts(etransfer, "standard", null, ["money", "settlement"]);
  check("cue: All shows every step", all.shown === all.total && all.total === etransfer.edges.length, JSON.stringify(all));
  check("cue: a layer view hides some steps", money.shown > 0 && money.shown < money.total, JSON.stringify(money));
  const brief = shownStepCounts(etransfer, "overview", null, "all");
  check("cue: Brief labels count their dropped legs as hidden", brief.shown < brief.total, JSON.stringify(brief));
}

// Fit to screen floor: about 60%, party names readable at every label mode.
for (const d of ["overview", "standard", "full"] as const) {
  const z = fitToScreenMinZoom(d);
  check(
    `fit-to-screen floor keeps ${d} party names readable (${Math.round(z * 100)}%)`,
    z >= 0.6 && z >= cardsMinZoom(d) && z * LABEL_FONT_PX.cardName[d] >= READABLE_LABEL_PX - 1e-9,
  );
}

// 2. Colour tokens -----------------------------------------------------------
function lum(hex: string): number {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const css = readFileSync("src/app/globals.css", "utf8");
const token = (name: string) => css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
const grounds = { cream: token("bg"), paper: token("panel"), white: "#ffffff" };
for (const t of ["ink", "muted", "faint", "brand"]) {
  const fg = token(t);
  for (const [gname, bg] of Object.entries(grounds)) {
    if (!fg || !bg) {
      check(`token ${t} on ${gname} is defined`, false);
      continue;
    }
    const r = contrast(fg, bg);
    check(`--color-${t} on ${gname} meets AA (${r.toFixed(2)}:1)`, r >= 4.5);
  }
}

// 2b. Dark theme (look v2): the same names, dark values. The dark block is
//     the :root[data-theme="dark"] block that redefines --color-bg.
{
  const blocks = css.split(':root[data-theme="dark"]').slice(1);
  const darkBlock = blocks.find((b) => /--color-bg:/.test(b.slice(0, b.indexOf("}")))) ?? "";
  const dtok = (name: string) => darkBlock.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  const dgrounds = { canvas: dtok("bg"), panel: dtok("panel"), raised: dtok("soft") };
  for (const t of ["ink", "muted", "faint", "brand"]) {
    const fg = dtok(t);
    for (const [gname, bg] of Object.entries(dgrounds)) {
      if (!fg || !bg) {
        check(`dark token ${t} on ${gname} is defined`, false);
        continue;
      }
      const r = contrast(fg, bg);
      check(`dark --color-${t} on ${gname} meets AA (${r.toFixed(2)}:1)`, r >= 4.5);
    }
  }
}

// 2c. Look v2 (2026-09-26) text pairs, both themes: the white chrome and
//     the charcoal chrome, the role labels on the cards, step numbers on
//     their filled dots, and the go buttons. Values mirror globals.css.
{
  const hex = (name: string, dark = false): string | undefined => {
    const src = dark ? css.slice(css.indexOf(':root[data-theme="dark"] {')) : css;
    return src.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  };
  const pairs: Array<[string, string | undefined, string | undefined]> = [
    // Light: white top bar + chat card.
    ["light chrome text on chrome", hex("chrome-text"), hex("chrome-0")],
    ["light chrome secondary on composer", hex("chrome-text-2"), hex("chrome-2")],
    ["light chrome mute on chrome", hex("chrome-mute"), hex("chrome-1")],
    ["light chrome hint on composer", hex("chrome-hint"), hex("chrome-2")],
    ["light user bubble text", hex("chrome-text"), hex("chrome-3")],
    ["light mute on canvas", hex("mute"), hex("canvas")],
    ["light mute on segmented track", hex("mute"), hex("track")],
    ["light Send / Draw flow label", hex("go-text"), hex("go-bg")],
    ["light settlement text on card", hex("settle-text"), hex("surface")],
    ["light settlement text on canvas", hex("settle-text"), hex("canvas")],
    ["light person label", hex("role-person"), hex("surface")],
    ["light merchant label", hex("role-merchant"), hex("surface")],
    ["light bank label", hex("role-bank"), hex("surface")],
    ["light network label", hex("role-network"), hex("surface")],
    ["light wallet label", hex("role-wallet"), hex("surface")],
    ["light central bank label", hex("role-central"), hex("surface")],
    ["light step number on money", hex("on-money"), hex("money")],
    ["light step number on settlement", hex("on-accent"), hex("settle")],
    ["light step number on fee", hex("on-accent"), hex("fee-strong")],
    ["light step number on exception", hex("on-accent"), hex("exception")],
    ["Share label on red", "#FFFFFF", "#C41E3A"],
    // Dark: charcoal top bar + #1c1c24 chat card, #15151c cards.
    ["dark chrome text on top bar", hex("chrome-text", true), hex("chrome-0", true)],
    ["dark chrome secondary on panel", hex("chrome-text-2", true), hex("chrome-1", true)],
    ["dark chrome mute on panel", hex("chrome-mute", true), hex("chrome-1", true)],
    ["dark chrome mute on composer", hex("chrome-mute", true), hex("chrome-2", true)],
    ["dark chrome hint on composer", hex("chrome-hint", true), hex("chrome-2", true)],
    ["dark user bubble text", hex("chrome-text", true), hex("chrome-3", true)],
    ["dark mute on card", hex("mute", true), hex("surface", true)],
    ["dark mute on canvas", hex("mute", true), hex("canvas", true)],
    ["dark Send / Draw flow label", hex("go-text", true), hex("go-bg", true)],
    ["dark settlement text on card", hex("settle-text", true), hex("surface", true)],
    ["dark person label", hex("role-person", true), hex("surface", true)],
    ["dark merchant label", hex("role-merchant", true), hex("surface", true)],
    ["dark bank label", hex("role-bank", true), hex("surface", true)],
    ["dark network label", hex("role-network", true), hex("surface", true)],
    ["dark wallet label", hex("role-wallet", true), hex("surface", true)],
    ["dark central bank label", hex("role-central", true), hex("surface", true)],
    ["dark step number on money", hex("on-money", true), hex("money", true)],
    ["dark step number on settlement", hex("on-accent", true), hex("settle", true)],
    ["dark step number on fee", hex("on-accent", true), hex("fee-strong", true)],
    ["dark step number on exception", hex("on-accent", true), hex("exception", true)],
  ];
  for (const [name, fg, bg] of pairs) {
    if (!fg || !bg) {
      check(`${name}: tokens defined`, false, `${fg} on ${bg}`);
      continue;
    }
    const r = contrast(fg, bg);
    check(`${name} meets AA (${r.toFixed(2)}:1)`, r >= 4.5);
  }
}

// 3. Wiring -----------------------------------------------------------------
const studio = readFileSync("src/components/Studio.tsx", "utf8");
const toolbar = readFileSync("src/components/WorkspaceToolbar.tsx", "utf8");
check("studio mounts the desktop Steps panel", studio.includes("<StepsPanel />"));
check("studio mounts the skip link", studio.includes("<SkipToSteps />"));
{
  const a11y = readFileSync("src/components/StudioA11y.tsx", "utf8");
  const panel = readFileSync("src/components/StepsPanel.tsx", "utf8");
  const sheet = readFileSync("src/components/StepView.tsx", "utf8");
  check(
    "skip link targets the steps list and focuses it",
    a11y.includes("href={`#${STEPS_LIST_ID}`}") && a11y.includes('openSteps({ focus: "list" })') && !a11y.includes('href="#fof-studio-main"'),
  );
  check(
    "both step lists carry the skip link's target",
    [panel, sheet].every((src) => src.includes("id={STEPS_LIST_ID}") && src.includes("tabIndex={-1}")),
  );
}
check("studio names the canvas region", studio.includes("<CanvasRegion>"));
check(
  "toolbar renders before the canvas (tab order)",
  studio.indexOf("<WorkspaceToolbar />") < studio.indexOf("<FlowCanvas />"),
);
check("toolbar has the Steps toggle", toolbar.includes("<StepsToggle"));
// The custody pill is the phone's only "Where it sits" control. Ungated it
// offers a lens that dims the whole canvas and highlights nothing on the seeds
// with no money leg into a treasury node (see the custody floor in test.ts).
check("toolbar gates the custody pill on a custody story", toolbar.includes("hasCustodyStory(flow)"));
check(
  "legend gates the custody row on a custody story",
  readFileSync("src/components/Legend.tsx", "utf8").includes("hasCustodyStory(flow)"),
);

// Step type cues (2026-10-06): every drawn kind has a glyph AND words, the
// words are what a screen reader hears ("Step 2, money"), and the pill reserves
// room for the capsule so labels do not clip.
check(
  "step cue: every drawn kind has a glyph and a spoken name",
  EDGE_KIND_ORDER.every((k) => !!STEP_CUE_ICON[k] && !!STEP_CUE_NAME[k]),
);
check("step cue: money, message and settlement read distinctly", new Set([STEP_CUE_ICON.money, STEP_CUE_ICON.message, STEP_CUE_ICON.settlement]).size === 3);
// 2026-11-09: the number leads ("Step 8, interchange") so it is heard as a
// step number, never as an amount ("8% interchange").
check("step cue: spoken text is 'Step 2, money'", stepCueText({ type: "transfer", layers: ["money"] }, 2) === "Step 2, money", stepCueText({ type: "transfer", layers: ["money"] }, 2));
check("step cue: a message-only leg is 'Step 3, message'", stepCueText({ type: "notification", layers: ["message"] }, 3) === "Step 3, message");
check("step cue: a settlement leg is 'Step 5, settlement'", stepCueText({ type: "settlement" }, 5) === "Step 5, settlement");
check("step cue: an interchange leg is 'Step 8, interchange'", stepCueText({ type: "interchange", layers: ["money"] }, 8) === "Step 8, interchange", stepCueText({ type: "interchange", layers: ["money"] }, 8));
{
  const kinds = new Set<string>();
  for (const f of Object.values(FLOW_CATALOG)) for (const e of f.edges) kinds.add(edgeKind(e));
  check("step cue: the curated examples use more than one cue", kinds.size >= 3, [...kinds].join(","));
}
{
  const measure = (t: string) => t.length * 6;
  const one = pillSize(2, "Label", null, measure).w;
  const none = pillSize(undefined, "Label", null, measure).w;
  check("step cue: the pill reserves the capsule (cue + number)", one - none === stepCapsuleWidth(2) + PILL.gap, `${one} vs ${none}`);
  check("step cue: a two-digit step reserves more room", stepCapsuleWidth(12) > stepCapsuleWidth(2));
}
{
  const panel = readFileSync("src/components/StepsPanel.tsx", "utf8");
  const view = readFileSync("src/components/StepView.tsx", "utf8");
  const v2 = readFileSync("src/components/FofEdgeV2.tsx", "utf8");
  check("step cue: Steps panel, Steps sheet and map pill all draw the cue", [panel, view, v2].every((src) => src.includes("<StepCue")));
  check("step cue: the Steps rows say the type in words for screen readers", panel.includes("STEP_CUE_NAME[row.kind]") && view.includes("STEP_CUE_NAME[look.kind]"));
  check("step cue: the pill's accessible name leads with the type", v2.includes("stepCueText(data, data.ordinal)"));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) {
  console.error(`${failures} a11y check(s) FAILED`);
  process.exit(1);
}
console.log("All a11y checks passed.");
