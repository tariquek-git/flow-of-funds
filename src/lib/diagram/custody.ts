import type { Custody, CustodyKind, FlowOfFunds, FoFNode } from "@/lib/schema/flow";
import { edgeLayers } from "@/lib/diagram/layout";

/**
 * Custody lens derivations ("Where it sits") — the pure, unit-testable core the
 * custody view renders from (same contract style as parseTimingBucket: pure
 * functions, exported, no React/DOM).
 *
 * The honesty invariants live HERE, structurally, not in renderer discipline:
 *  - custodyOf() keeps authored custody and the keyword guess in SEPARATE fields,
 *    so downstream code can never mistake an inference for an authored claim.
 *    The heuristic may suggest `kind` (a chip) ONLY — holder / beneficiary /
 *    atRisk / finality / protection have no inferred counterpart at all, so
 *    deposit-insurance text (FDIC/CDIC) can only ever come from an explicitly
 *    authored `custody.protection`.
 *  - treasuryLegSchedule() returns a dwell window ONLY for treasury nodes whose
 *    money legs all carry ordinals — hide, never guess. Timing strings pass
 *    through VERBATIM (no bucketing, no normalization, no invention).
 */

export type CustodyView = {
  /** The explicitly authored custody object, verbatim — or null when the flow
      authored none (an empty/blank custody object counts as none). This is the
      ONLY field protection/atRisk/holder text may render from; when null the
      view degrades to "custody: not specified", never an invented claim. */
  authored: Custody | null;
  /** Keyword guess from label/description — chip only, clearly a guess, and only
      offered when no authored `kind` exists. Null when nothing matches. */
  inferredKind: CustodyKind | null;
};

/** Keyword → kind table for the chip-only fallback. First match wins, so the
    more specific phrases sit first: "Reserve Bank of India" must resolve as a
    central bank before the reserve-collateral patterns get a look, and an
    FBO/custodial phrase outranks the generic "wallet". Deliberately
    conservative — an unmatched label yields NO chip rather than a wrong one. */
const KIND_KEYWORDS: ReadonlyArray<readonly [CustodyKind, RegExp]> = [
  ["fbo-custodial", /\bfbo\b|for (the )?benefit of|custodial/],
  ["nostro", /\bnostro\b/],
  ["omnibus", /\bomnibus\b/],
  [
    "central-bank",
    /central bank|reserve bank|federal reserve|bank of canada|bank of england|banco central/,
  ],
  ["prefunded", /pre-?funded/],
  ["reserve-collateral", /collateral|reserve account/],
  ["wallet", /\bwallet\b/],
  ["bank-owned", /bank[- ]owned/],
];

/** Chip-only keyword inference from the node's label + description. Returns a
    CustodyKind or null — by construction it can never produce holder/atRisk/
    protection (those fields simply do not exist on its return type). */
export function inferCustodyKind(node: Pick<FoFNode, "label" | "description">): CustodyKind | null {
  const hay = `${node.label ?? ""} ${node.description ?? ""}`.toLowerCase();
  for (const [kind, re] of KIND_KEYWORDS) {
    if (re.test(hay)) return kind;
  }
  return null;
}

/**
 * The custody picture for one node. Precedence: the structured `custody` field
 * wins — when it carries an authored `kind`, the keyword guess is not even
 * computed. The heuristic only fills the kind CHIP gap (authored custody with
 * no kind, or no authored custody at all), and it is returned in its own
 * `inferredKind` slot so a renderer can (and must) present it as a guess.
 */
export function custodyOf(
  node: Pick<FoFNode, "label" | "description" | "custody">,
): CustodyView {
  const c = node.custody;
  // An authored object must actually SAY something: `{}` or all-blank strings
  // carry no claims and degrade to "not specified" exactly like a missing field.
  const authored =
    c && Object.values(c).some((v) => typeof v === "string" && v.trim() !== "") ? c : null;
  const inferredKind = authored?.kind ? null : inferCustodyKind(node);
  return { authored, inferredKind };
}

/** Ids of the flow's treasury nodes (settlement venues by type). */
export function treasuryIds(flow: FlowOfFunds): string[] {
  return flow.nodes.filter((n) => n.type === "treasury").map((n) => n.id);
}

/** Authored custody that only says the party holds nothing ("No funds (routes
    messages only)", the switch backstop in flowFixes): no kind, no money kind,
    a holder line that opens with "no funds". It still renders on the plate
    (the network holding nothing IS the answer to "where does it sit"), but the
    party is not a place value rests. */
function holdsNothing(c: Custody): boolean {
  return !c.kind && !c.moneyKind && /^\s*no funds\b/i.test(c.holder ?? "");
}

/**
 * True when value RESTS at this party: a treasury node (a settlement venue,
 * authored or not), or ANY node whose authored custody says it holds an
 * account, such as a sponsor bank carrying its FBO as fbo-custodial custody.
 * Custody lives on the box that holds the money (prompt.ts), and that box is
 * usually a bank, not a treasury node, so type alone would hide the very
 * account an FBO question is about.
 */
export function holdsValue(node: Pick<FoFNode, "type" | "label" | "description" | "custody">): boolean {
  if (node.type === "treasury") return true;
  const { authored } = custodyOf(node);
  return authored !== null && !holdsNothing(authored);
}

/**
 * The compact "holds" line every view shows on a card (2026-10-06 owner
 * decision: who holds the money belongs on the default canvas, not only under
 * the "Where it sits" lens). The authored custody of a party that holds value
 * on someone's behalf, or null: endpoints (the payer and payee are whose money
 * it is, not where it rests), parties that hold nothing ("No funds (routes
 * messages only)") and parties with no authored custody get no line. Authored
 * text only, never the keyword guess, and lens-independent by construction so
 * the card height (and so the layout) never changes with the lens.
 */
export function holdsLine(node: Pick<FoFNode, "type" | "label" | "description" | "custody">): Custody | null {
  if (node.type === "endpoint") return null;
  const { authored } = custodyOf(node);
  if (!authored || holdsNothing(authored)) return null;
  if (!authored.holder?.trim() && !authored.beneficiary?.trim() && !authored.kind) return null;
  return authored;
}

/** True when the custody lens stamps a plate on this party: every node that
    holds value (a treasury node with no authored custody gets the honest
    "not specified" nudge) plus any other node with authored custody. */
export function showsCustodyPlate(node: Pick<FoFNode, "type" | "label" | "description" | "custody">): boolean {
  return node.type === "treasury" || custodyOf(node).authored !== null;
}

/** Ids of the parties where value RESTS (holdsValue): the custody lens keeps
    these at full strength and focuses the money legs in and out of them. */
export function custodyIds(flow: FlowOfFunds): string[] {
  return flow.nodes.filter(holdsValue).map((n) => n.id);
}

/**
 * True when the custody lens ("Where it sits") actually has something to show.
 * There are TWO ways it can, and either one is enough:
 *
 *  1. A party that holds value (holdsValue: a treasury node, or any node
 *     whose authored custody names an account) carries an AUTHORED block. The lens stamps a
 *     custody plate on every treasury node (FlowCanvas' decoration memo sets
 *     `_custodyLens` under `lens === "custody"`), so authored holder /
 *     beneficiary / finality text is content THIS LENS AND ONLY THIS LENS can
 *     reach. Gate it away and the authored claim is unreachable in the UI.
 *  2. At least one MONEY leg touches a treasury node — the focus predicate
 *     buildEdges uses (layout.ts), so the lens lights legs up as well.
 *
 * Neither test is right alone. "Has a treasury node" is too loose: a flow can
 * own a settlement account that nothing authored and only message legs reach,
 * and then the lens dims every leg over plates with nothing to say. The
 * money-leg test is too tight in the other direction, and the shipped
 * `sepa-instant-eu` seed is exactly that shape: `eurosystem-settlement` authors
 * a full custody block (holder, beneficiary, kind, finality, central-bank
 * money) but is reached only by `e5`, layered ["message"], so a money-leg-only
 * gate silently buries that authored text. The plate earns the lens on its own;
 * the dimmed legs are the honest answer to "no money rests here on this rail".
 *
 * Deliberately flow-level, not detail-level: it ignores the Labels dial so the
 * control cannot appear and vanish as the user changes detail, and it ignores
 * the transient colour focus (edgeFilter) because that is a view state, not a
 * property of the flow.
 */
export function hasCustodyStory(flow: FlowOfFunds | null | undefined): boolean {
  if (!flow) return false;
  const holding = new Set(custodyIds(flow));
  if (!holding.size) return false;
  // (1) Authored custody on a party that holds value (a treasury node, or a
  //     sponsor bank carrying its FBO): the plate alone justifies the lens.
  if (flow.nodes.some((n) => holding.has(n.id) && custodyOf(n).authored !== null)) return true;
  // (2) A money leg touching a treasury node: the lens focuses legs too.
  return flow.edges.some(
    (e) => edgeLayers(e).includes("money") && (holding.has(e.source) || holding.has(e.target)),
  );
}

/** One side of a dwell window: which money leg, its ordinal, and its timing
    string exactly as authored (undefined when the leg carries none). */
export type TreasuryLeg = { edgeId: string; ordinal: number; timing?: string };

/** A treasury node's dwell window: value first arrives on `firstIn` (the lowest
    in-ordinal money leg) and last leaves on `lastOut` (the highest out-ordinal
    money leg) — e.g. rendered as "in 1 · T+1 → out 9 · end of day". */
export type TreasuryDwell = { nodeId: string; firstIn: TreasuryLeg; lastOut: TreasuryLeg };

/**
 * The single source for per-party money-leg schedules. For each party that
 * holds value (custodyIds: treasury nodes and authored-custody holders),
 * collect the MONEY legs touching it (edgeLayers — explicit `layers` tag
 * honored, same story-layer definition the lenses use) and derive the dwell
 * window from their ordinals.
 *
 * Ordinal-coverage rule (hide, never guess): a node earns a window ONLY when it
 * has at least one money leg in AND one out, and EVERY money leg touching it
 * carries a numeric ordinal. One un-ordinaled money leg could silently be the
 * true first-in or last-out, so such a node is omitted from the result — the
 * view simply shows no schedule rather than a wrong one. Message/exception legs
 * never count toward (or against) coverage.
 */
export function treasuryLegSchedule(flow: FlowOfFunds): Map<string, TreasuryDwell> {
  const out = new Map<string, TreasuryDwell>();
  for (const id of custodyIds(flow)) {
    const moneyLegs = flow.edges.filter(
      (e) => (e.source === id || e.target === id) && edgeLayers(e).includes("money"),
    );
    const ins = moneyLegs.filter((e) => e.target === id);
    const outs = moneyLegs.filter((e) => e.source === id);
    if (!ins.length || !outs.length) continue;
    if (moneyLegs.some((e) => typeof e.ordinal !== "number")) continue;
    const firstIn = ins.reduce((a, b) => (b.ordinal! < a.ordinal! ? b : a));
    const lastOut = outs.reduce((a, b) => (b.ordinal! > a.ordinal! ? b : a));
    out.set(id, {
      nodeId: id,
      firstIn: { edgeId: firstIn.id, ordinal: firstIn.ordinal!, timing: firstIn.timing },
      lastOut: { edgeId: lastOut.id, ordinal: lastOut.ordinal!, timing: lastOut.timing },
    });
  }
  return out;
}

/** Reader labels for the custody kind chip. The chip is the ONE place an
    inferred (keyword-guessed) kind may surface, and then it must read as a
    guess (trailing "?" + title); every other plate row renders exclusively
    from explicitly authored custody fields. */
export const CUSTODY_KIND_LABEL: Record<CustodyKind, string> = {
  "fbo-custodial": "FBO / custodial",
  "bank-owned": "Bank-owned",
  "central-bank": "Central bank",
  prefunded: "Prefunded",
  "reserve-collateral": "Reserve / collateral",
  nostro: "Nostro",
  omnibus: "Omnibus",
  wallet: "Wallet",
};

/** The text of the compact "holds" line: `shown` is the one-line form on the
    card, `full` the whole claim for the hover title. Null when the card has no
    holds line. One source for the studio card and the share page drawing. */
export function holdsText(node: Pick<FoFNode, "type" | "label" | "description" | "custody">): { shown: string; full: string } | null {
  const c = holdsLine(node);
  if (!c) return null;
  const holder = c.holder?.trim();
  const beneficiary = c.beneficiary?.trim();
  const finality = c.finality?.trim();
  const kind = c.kind ? CUSTODY_KIND_LABEL[c.kind] : null;
  const what = beneficiary ? `for ${beneficiary}` : (holder ?? "");
  const shown = [kind, what].filter(Boolean).join(" · ");
  const full = [holder, beneficiary ? `for ${beneficiary}` : null, kind, finality ? `until ${finality}` : null]
    .filter(Boolean)
    .join(" · ");
  return { shown, full };
}
