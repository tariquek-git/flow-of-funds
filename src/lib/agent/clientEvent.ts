import type { StreamEvent } from "@/lib/agent/types";

/**
 * What a visitor's browser receives for each server event. The server keeps
 * the full event for its own accounting and logs; the public stream drops the
 * internals the beta flagged (2026-09-24): model name, token counts, classifier
 * refusal reasons (`diagnostics.stopReason`) and the numbers-only stage timings
 * with their knowledge-base stats. The owner's debug view (`x-fof-debug: 1`
 * plus a valid admin cookie, see the agent route) gets every event untouched.
 *
 * Returns null to skip the event entirely.
 */
export function clientEvent(event: StreamEvent, debug: boolean): StreamEvent | null {
  if (debug) return event;
  if (event.type === "timing") return null;
  // `provider` stays: the studio shows an "offline demo" badge for the fixture.
  if (event.type === "done") return { type: "done", provider: event.provider };
  return event;
}
