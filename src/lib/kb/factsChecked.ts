/**
 * Latest source-verification date recorded in the knowledge base. One tiny
 * module so client components (the
 * simplifies popover, the export footer) can show the stamp without bundling
 * the KB corpus. scripts/check-kb-freshness.ts asserts it matches the newest
 * doc `verifiedOn`.
 */
export const KB_FACTS_CHECKED_ON = "2026-10-07";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Facts checked Sep 2026." */
export function factsCheckedNote(iso: string = KB_FACTS_CHECKED_ON): string {
  const [y, m] = iso.split("-");
  return `Facts checked ${MONTHS[Number(m) - 1]} ${y}.`;
}

export const FACTS_CHECKED_NOTE = factsCheckedNote();
