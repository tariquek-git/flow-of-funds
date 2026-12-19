/**
 * Follow-the-newest-reply rules for the chat thread (QA 2026-10-07: after the
 * 2nd-4th turns the card stayed on an older exchange, so the newest reply and
 * its check-in question were off-screen).
 *
 * The thread follows while the reader is "pinned" near the bottom. Only the
 * READER can unpin it, by scrolling UP away from the bottom. Content growing
 * under a pinned reader (a streamed chunk, the chips row appearing below and
 * shrinking the thread, a "Drew N parties" card) never unpins, which is what
 * used to strand the thread on an earlier exchange.
 */

/** How close to the bottom still counts as "at the bottom", in CSS px. */
export const PIN_SLACK = 80;

export interface ScrollSample {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function distanceFromBottom(s: ScrollSample): number {
  return s.scrollHeight - s.scrollTop - s.clientHeight;
}

/** The pin state after a scroll event. `lastTop` is the previous scrollTop. */
export function nextPinned(pinned: boolean, s: ScrollSample, lastTop: number): boolean {
  const near = distanceFromBottom(s) < PIN_SLACK;
  if (near) return true;
  // Moved up, away from the bottom: the reader chose to read earlier text.
  if (s.scrollTop < lastTop - 1) return false;
  // Not moved up (our own snap, or the content grew): keep following.
  return pinned;
}
