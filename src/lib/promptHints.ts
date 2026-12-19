/**
 * Placeholder hints for the prompt box on the landing and the empty studio.
 *
 * These are never submitted. They only rotate through the textarea's
 * placeholder to show HOW to ask: a question, a scenario, a what-if. Plain
 * words, spanning someone new to payments through someone who runs them.
 * Because they are placeholders (not chips or links), they cannot trigger a
 * generation or any spend on their own.
 *
 * Every hint must be something we draw in full: never a rail the decline gate
 * refuses (lib/agent/declineGate.ts) or a destination we only cover with an
 * AI-inferred caveat. scripts/test.ts checks this (beta 2026-09-24: a Mexico
 * hint invited a SPEI question we decline).
 */
export const PROMPT_HINTS = [
  "How does my pay get from my employer to my bank?",
  "Show a marketplace paying out its sellers",
  "What changes if the payment is instant?",
  "Where does the money go when I get a refund on a card purchase?",
  "A Canadian company pays a US supplier in US dollars",
  "Where does the money sit when I send an Interac e-Transfer?",
  "A US shopper buys from a Canadian online store",
] as const;

/**
 * The hints minus any that repeat a starter on screen (case-insensitive), so
 * the placeholder never shows the same sentence as a button under the box.
 */
export function hintsExcluding(hints: readonly string[], starters: readonly string[]): string[] {
  const shown = new Set(starters.map((t) => t.trim().toLowerCase()));
  const out = hints.filter((h) => !shown.has(h.trim().toLowerCase()));
  return out.length ? out : [...hints];
}

/** How long each hint stays in the placeholder before the next one. */
export const HINT_INTERVAL_MS = 4200;

/**
 * Starters under the landing's prompt box. A tap fills the box and submits it
 * exactly as if it had been typed, so the diagram is drawn live: these are
 * plain sentences, not examples, templates or saved diagrams. Same rule as
 * PROMPT_HINTS: each must be something we draw in full, never declined and
 * never an off-KB rail that would carry an AI-inferred caveat (scripts/test.ts).
 *
 * A visit shows STARTERS_SHOWN of them, one from each group where it can, so
 * a visitor sees a person-to-person payment, a card payment and a business or
 * cross-border one rather than three of a kind (pickStarters). Dropped on
 * review (2026-11-09): Zelle and cheque deposits, both off-KB rails.
 */
export const STARTER_GROUPS = {
  people: [
    "Paying a friend from my bank app",
    "Paying rent by Interac e-Transfer",
    "Getting my paycheque by direct deposit",
    "Paying a bill by pre-authorized debit",
    "Sending an instant payment over FedNow",
  ],
  cards: [
    "Tapping a card at a café",
    "Buying something online with a credit card",
    "Paying for groceries with a debit card",
    "Getting a refund on a card purchase",
    "Disputing a card charge",
    "A subscription charged to a card on file",
  ],
  business: [
    "Sending money to family in the Philippines",
    "A marketplace paying out its sellers",
    "A Canadian company paying a US supplier",
    "A US shopper buying from a Canadian online store",
    "Paying a contractor by ACH",
  ],
} as const;

type StarterGroup = keyof typeof STARTER_GROUPS;
const GROUP_ORDER: readonly StarterGroup[] = ["people", "cards", "business"];

/** Every starter, in group order. */
export const STARTER_POOL: readonly string[] = GROUP_ORDER.flatMap((g) => STARTER_GROUPS[g]);

/** How many starters a visit shows. */
export const STARTERS_SHOWN = 3;

/**
 * The stable default the server renders (and what a visitor without
 * JavaScript sees): the first of each group. The client swaps in a random set
 * after mount, so server HTML and hydration always match.
 */
export const LANDING_STARTERS: readonly string[] = GROUP_ORDER.map((g) => STARTER_GROUPS[g][0]);

/**
 * One random starter from each group, in a shuffled order, avoiding any in
 * `exclude` (the set on screen, so "Show other examples" always changes all
 * three). `random` is injectable for tests.
 */
export function pickStarters(exclude: readonly string[] = [], random: () => number = Math.random): string[] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length) % xs.length];
  const out = GROUP_ORDER.map((g) => {
    const fresh = STARTER_GROUPS[g].filter((t) => !exclude.includes(t));
    return pick(fresh.length ? fresh : STARTER_GROUPS[g]);
  });
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1)) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.slice(0, STARTERS_SHOWN);
}
