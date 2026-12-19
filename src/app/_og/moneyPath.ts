import type { FlowOfFunds } from "@/lib/schema/flow";

/** Legs that move principal forward along the main path. Fees, interchange,
 *  refunds and chargebacks are real money, but they run sideways or backwards,
 *  so they are left out of a one-line thumbnail. */
const FORWARD = new Set(["settlement", "funding", "transfer"]);

export type MoneyPath = {
  /** Party labels in the order the money reaches them. */
  stops: string[];
  /** True when middle hops were dropped to fit; the last leg is then a jump. */
  elided: boolean;
};

/**
 * The share-card schematic: a real walk along the flow's forward money legs,
 * so every arrow on the card is a leg that exists in the diagram (never a
 * made-up hop, e.g. "payee pays the central bank"). Start at a party that pays
 * but is never paid, then follow the lowest-ordinal outgoing money leg to an
 * unvisited party until the chain ends. Capped at `max` stops: the origin, the
 * first hops, then the final destination, with `elided` set so the card can
 * mark the jump.
 */
export function moneyPath(flow: FlowOfFunds, max = 5): MoneyPath {
  const labelOf = new Map(flow.nodes.map((n) => [n.id, n.label]));
  const legs = flow.edges
    .filter(
      (e) =>
        e.layers?.includes("money") &&
        FORWARD.has(e.type) &&
        e.source !== e.target &&
        labelOf.has(e.source) &&
        labelOf.has(e.target),
    )
    .sort((a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999));
  if (legs.length === 0) return { stops: [], elided: false };

  const paid = new Set(legs.map((e) => e.target));
  const start = (legs.find((e) => !paid.has(e.source)) ?? legs[0]).source;

  const chain = [start];
  for (;;) {
    const here = chain[chain.length - 1];
    const next = legs.find((e) => e.source === here && !chain.includes(e.target));
    if (!next) break;
    chain.push(next.target);
  }

  const stops = chain.map((id) => labelOf.get(id) as string);
  if (stops.length <= max) return { stops, elided: false };
  return { stops: [...stops.slice(0, max - 1), stops[stops.length - 1]], elided: true };
}
