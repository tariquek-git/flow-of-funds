/**
 * One-liners for the on-canvas working panel (owner, 2026-11-09). One shows
 * under the steady wait line and the stage, starting at a random one and
 * moving on every few seconds; under reduced motion it stays on the first.
 * Never announced: the live region carries only the stage. Replaces the
 * thinking-lines asides as the waiting content. No em dashes.
 */
export const WAITING_QUIPS: readonly string[] = [
  "Netting your request against everyone else's. Only the difference is waiting.",
  'Checking whether this is T+0, T+1, or T+"it\'s with compliance".',
  "Asking the correspondent bank's correspondent bank. Please hold.",
  "Prefunding your diagram. Liquidity is tight today.",
  "Your boxes are in the batch. The batch runs when it runs.",
  "Reconciling. Something is off by one cent. It is always one cent.",
  "Confirming, again, that SWIFT carries the message and not the money.",
  "Settling. Finality is a state of mind.",
  "Routing you via the scenic correspondent network.",
  "Status: pending. Not failed. Not succeeded. Pending.",
  "Sending an MT199 asking where your diagram is.",
  "Your diagram was accepted without posting. Posting shortly.",
  "Nostro, vostro, loro. Drawing whichever one is ours.",
  "Converting jargon to arrows at a competitive spread.",
  "Checking the cutoff. You made it. Probably.",
];

/** Quips that only make sense for wires and correspondent banking (owner,
 *  2026-11-14: a debit card flow showed a SWIFT joke). They show only when
 *  the run is about wires or its rail is not known yet. */
export const WIRE_ONLY_QUIPS: ReadonlySet<string> = new Set([
  "Asking the correspondent bank's correspondent bank. Please hold.",
  "Confirming, again, that SWIFT carries the message and not the money.",
  "Routing you via the scenic correspondent network.",
  "Sending an MT199 asking where your diagram is.",
  "Nostro, vostro, loro. Drawing whichever one is ours.",
]);

/** How long each quip stays up. */
export const QUIP_ROTATE_MS = 4500;
