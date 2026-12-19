/**
 * Truncate text to at most `maxLength` characters (the ellipsis included),
 * cutting only at a word boundary — never mid-word — then appending "…".
 * Text already at or under the limit is returned unchanged (trimmed).
 *
 * Used for generated meta/og descriptions, which are assembled from several
 * pieces (see components/share/SharedFlowPage.tsx's sharedFlowMetadata) and so
 * can land at an arbitrary length; a raw `slice(0, n)` can cut mid-word (e.g.
 * "...transfer w…" instead of "...transfer…").
 */
export function truncateAtWordBoundary(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  const room = Math.max(0, maxLength - 1); // reserve a character for the ellipsis
  const window = trimmed.slice(0, room + 1);
  const lastSpace = window.lastIndexOf(" ");
  const cut = lastSpace > 0 ? window.slice(0, lastSpace) : window.slice(0, room);
  return `${cut.replace(/[\s,;:.!?\-–—]+$/, "")}…`;
}
