import type { EdgeLayer, FoFEdge } from "@/lib/schema/flow";

/**
 * Money vs messages: the ONE source of truth for what a leg carries and how it
 * is drawn. The studio canvas, the on-canvas legend, the Steps list, the share
 * page and the exported exhibit all read from here, so a leg that the Steps
 * list calls "Message only" can never be drawn as a solid money line.
 *
 * Why: beta round 2 (2026-09-25) found authorization, clearing records, SWIFT
 * instructions and settlement advices drawn as solid charcoal "money" lines,
 * because the canvas styled by edge TYPE (authorization / clearing were in the
 * charcoal bucket) while the Steps list read the leg's layers. Style now
 * follows whether money moves on the step, not the type.
 *
 * Pure and DOM-free; tested in scripts/test.ts.
 */

type EdgeLike = Pick<FoFEdge, "type" | "layers"> & { label?: string };

/** Types that are messages unless a leg is explicitly tagged as moving money. */
const MESSAGE_TYPES = new Set(["authorization", "clearing", "notification", "reconciliation"]);

/** Words that make a leg's own label a message: an advice, an instruction, a
    notice. Only consulted when the leg is NOT explicitly tagged as money, so a
    curated "Authorization & hold funds" tagged money + message stays solid. */
const MESSAGE_LABEL =
  /\b(advice|advices|notification|notifications|notify|notified|notice|instruction|instructions|message|messages|confirmation|response|request|records?|alert|report|approval|approved|declined)\b/i;

export function isMessageLabel(label: string | undefined): boolean {
  return !!label && MESSAGE_LABEL.test(label);
}

/**
 * The STORY layer(s) a leg belongs to (money / message / exception /
 * settlement / ledger), the unit the layer chips select. Honours an explicit
 * `edge.layers` tag; otherwise falls back to the type. Either way, a leg that
 * is not tagged as money and whose own label names a message ("Net settlement
 * advice", "Transfer instruction") is a message, whatever its type.
 */
export function edgeLayers(edge: EdgeLike): EdgeLayer[] {
  const tagged = edge.layers && edge.layers.length ? edge.layers : null;
  const explicitMoney = !!tagged?.includes("money");
  const messageByLabel = edge.type !== "interchange" && !explicitMoney && isMessageLabel(edge.label);
  if (tagged) {
    // A message-labelled leg (never tagged money here) keeps its other tags but
    // loses "settlement", which would otherwise count it as money moving.
    if (messageByLabel) return [...new Set([...tagged.filter((l) => l !== "settlement"), "message" as const])];
    if (edge.type === "settlement") return [...new Set([...tagged, "settlement" as const])];
    return tagged;
  }
  if (messageByLabel) {
    return edge.type === "refund" || edge.type === "chargeback" ? ["message", "exception"] : ["message"];
  }
  switch (edge.type) {
    case "settlement": return ["money", "settlement"];
    case "funding":
    case "fee":
    case "interchange":
    case "transfer":
      return ["money"];
    case "refund":
    case "chargeback":
      return ["exception"];
    default: // authorization, clearing, notification, reconciliation
      return ["message"];
  }
}

/** What a leg carries. "money" = value moves or is committed; "message" = an
    instruction or notice only; "both" = a message that also commits money
    (e.g. "Initiate & hold funds"); "netted" = a fee such as interchange that is
    taken inside another leg's settlement amount, not paid on its own. */
export type StepMoves = "money" | "message" | "both" | "netted";

export function edgeMoves(edge: EdgeLike): StepMoves {
  if (edge.type === "interchange") return "netted";
  const layers = edgeLayers(edge);
  // A refund or chargeback returns money unless its own label names a message.
  const refundMoney =
    (edge.type === "refund" || edge.type === "chargeback") && !isMessageLabel(edge.label);
  const money = layers.includes("money") || layers.includes("settlement") || refundMoney;
  const message = layers.includes("message") || (!money && MESSAGE_TYPES.has(edge.type));
  if (money && message) return "both";
  return money ? "money" : "message";
}

/** How a leg is drawn. One kind per leg; every kind has one colour + dash. */
export type EdgeKind = "money" | "settlement" | "fee" | "netted" | "exception" | "message";

export function edgeKind(edge: EdgeLike): EdgeKind {
  const moves = edgeMoves(edge);
  if (moves === "netted") return "netted";
  if (moves === "message") return "message";
  if (edge.type === "refund" || edge.type === "chargeback") return "exception";
  if (edge.type === "fee") return "fee";
  // The settlement cue (cobalt, ⇄) only on a leg the Settlement lens shows,
  // so the cue and the lens never disagree (2026-10-07 e2e QA: a sender's
  // "CAD pay-in" and a café's "Merchant payout" typed funding but on the
  // money layer only showed ⇄, while the Settlement lens hid them). On that
  // layer, a settlement or funding leg (a prefund top-up) gets the cue; a
  // customer leg that also carries a settlement tag still reads as money (the
  // payer's funds moving) unless it is drawn on the settlement layer alone.
  const layers = edgeLayers(edge);
  if (layers.includes("settlement") && (edge.type === "settlement" || edge.type === "funding" || !layers.includes("money"))) {
    return "settlement";
  }
  return "money";
}

/** How a step reads aloud: "money step 2", "message step 3", "settlement step 5".
    One word per drawn kind, keyed like EDGE_KIND_STYLE so the glyph on a pill
    (edgeGlyph.tsx), the Steps list and the screen-reader text cannot drift. */
export const STEP_CUE_NAME: Record<EdgeKind, string> = {
  money: "money",
  settlement: "settlement",
  fee: "fee",
  netted: "netted fee",
  exception: "refund or chargeback",
  message: "message",
};

/** The spoken type of a step: the drawn kind's name, except an interchange
    leg, which says "interchange" (it is drawn as a netted fee). */
export function stepCueName(edge: EdgeLike): string {
  return edge.type === "interchange" ? "interchange" : STEP_CUE_NAME[edgeKind(edge)];
}

/** "Step 8, interchange": the number first, so it is heard as a step number
    and never as an amount (2026-11-09: the owner read the "%" cue beside a
    "8" as "8% interchange"). With no ordinal, "Interchange step". */
export function stepCueText(edge: EdgeLike, ordinal?: number | null): string {
  const name = stepCueName(edge);
  if (ordinal != null) return `Step ${ordinal}, ${name}`;
  const text = `${name} step`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Look v2 (2026-09-26): colours are theme tokens (globals.css), so every DOM
// surface (canvas, legend, Key popover, Steps, share page) flips between the
// white light theme and the charcoal dark theme with no per-surface code.
// Money is solid ink (light) or cream (dark) at 2px; messages grey dashed;
// settlement cobalt 2px; a fee NETTED inside settlement is dotted amber (the
// only dotted line); a fee paid on its own is solid amber; exceptions red
// dashed. `cap` is the stroke line cap (the dotted fee needs round caps).
// EDGE_TOKEN_HEX holds the literal values for surfaces that cannot read CSS
// variables (the canvas-2D PNG export, OG cards): edgeHex() resolves a token
// to its hex for a given theme.
export const EDGE_KIND_STYLE: Record<
  EdgeKind,
  { color: string; dash?: string; width?: number; cap?: "round" | "butt"; label: string; short: string }
> = {
  money: { color: "var(--money)", width: 2, cap: "round", label: "Money moves", short: "Money" },
  settlement: { color: "var(--settle)", width: 2, cap: "round", label: "Settlement / funding (money moves)", short: "Settlement / funding" },
  fee: { color: "var(--fee)", width: 2, cap: "round", label: "Fee paid", short: "Fee" },
  netted: { color: "var(--fee)", dash: "0.1 5.5", width: 2.2, cap: "round", label: "Fee netted inside settlement", short: "Fee, netted" },
  exception: { color: "var(--exception)", dash: "6 4", width: 1.75, label: "Refund / chargeback", short: "Refund / chargeback" },
  message: { color: "var(--msg)", dash: "5 5", width: 1.5, label: "Message only, no money moves", short: "Message" },
};

/** Literal colours behind the edge tokens, per theme. Keep in sync with the
    --money / --settle / --fee / --exception / --msg tokens in globals.css. */
export const EDGE_TOKEN_HEX: Record<string, { light: string; dark: string }> = {
  "var(--money)": { light: "#16181D", dark: "#F5F0EB" },
  "var(--settle)": { light: "#2563EB", dark: "#5E95FF" },
  "var(--fee)": { light: "#B7791F", dark: "#E3AA45" },
  "var(--exception)": { light: "#C41E3A", dark: "#F0566F" },
  "var(--msg)": { light: "#8C929E", dark: "#737884" },
};

/** Resolve an edge colour (a token or a literal) to a hex, for canvas-2D and
    image renderers that cannot read CSS variables. */
export function edgeHex(color: string, theme: "light" | "dark" = "light"): string {
  return EDGE_TOKEN_HEX[color]?.[theme] ?? color;
}

/** Fill for a step number's dot ON a leg colour. The fee amber is too light
    to carry white text at AA, so its dot uses the deeper --fee-strong. */
export function dotFill(color: string): string {
  return color === EDGE_KIND_STYLE.fee.color ? "var(--fee-strong)" : color;
}

/** Text colour for a step number printed ON a filled leg colour: the money
    colour flips with the theme (ink / cream); the accents carry white in
    light and charcoal in dark (--on-accent), so both pass AA. */
export function onEdgeColor(color: string): string {
  return color === EDGE_KIND_STYLE.money.color ? "var(--on-money)" : "var(--on-accent)";
}

/** Legend order: money first, messages last. */
export const EDGE_KIND_ORDER: EdgeKind[] = ["money", "settlement", "fee", "netted", "exception", "message"];

export type EdgeStyle = { kind: EdgeKind; color: string; dashed: boolean; dash?: string; width?: number; cap?: "round" | "butt"; message: boolean };

export function edgeStyle(edge: EdgeLike): EdgeStyle {
  const kind = edgeKind(edge);
  const s = EDGE_KIND_STYLE[kind];
  return { kind, color: s.color, dashed: !!s.dash, dash: s.dash, width: s.width, cap: s.cap, message: kind === "message" };
}

/** The rendered look of every leg, keyed by edge id: what the export (and
    every other surface) draws. One call, so a presentation check can compare
    exactly what is drawn against what each leg carries. */
export function edgeLooks(edges: Iterable<EdgeLike & { id: string }>): Map<string, EdgeStyle> {
  const out = new Map<string, EdgeStyle>();
  for (const e of edges) out.set(e.id, edgeStyle(e));
  return out;
}

/**
 * Presentation invariant (2026-09-25 expert review, step 4): a leg that only
 * carries a message is never drawn as money, and a money leg is never drawn
 * as a message. Returns the ids of legs whose look disagrees with
 * edgeMoves(). Empty = coherent. `looks` defaults to what edgeLooks renders.
 */
export function lookMismatches(
  edges: readonly (EdgeLike & { id: string })[],
  looks: Map<string, EdgeStyle> = edgeLooks(edges),
): string[] {
  return edges
    .filter((e) => {
      const look = looks.get(e.id);
      return !!look && (edgeMoves(e) === "message") !== look.message;
    })
    .map((e) => e.id);
}

export type LegendRow = { key: EdgeKind; label: string; color: string; dashed: boolean; dash?: string; cap?: "round" | "butt" };

/** Legend rows for the legs actually drawn: one row per kind present, in a
    fixed order, with the same colour and dash the drawing uses. */
export function legendForEdges(edges: Iterable<EdgeLike>): LegendRow[] {
  const present = new Set<EdgeKind>();
  for (const e of edges) present.add(edgeKind(e));
  return EDGE_KIND_ORDER.filter((k) => present.has(k)).map((k) => {
    const s = EDGE_KIND_STYLE[k];
    return { key: k, label: s.label, color: s.color, dashed: !!s.dash, dash: s.dash, cap: s.cap };
  });
}

/** Every kind, for the always-on legend in the studio's info panel. */
export const EDGE_KIND_LEGEND: LegendRow[] = EDGE_KIND_ORDER.map((k) => ({
  key: k,
  label: EDGE_KIND_STYLE[k].label,
  color: EDGE_KIND_STYLE[k].color,
  dashed: !!EDGE_KIND_STYLE[k].dash,
  dash: EDGE_KIND_STYLE[k].dash,
  cap: EDGE_KIND_STYLE[k].cap,
}));
