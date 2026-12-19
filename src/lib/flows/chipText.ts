import type { FollowUp } from "@/lib/schema/flow";
import type { Capability } from "@/lib/agent/types";
import { moreRequestObject } from "@/lib/agent/premise";
import { isLayerRequest, type FamilyFlow } from "@/lib/agent/signals";

/** Longest chip text shown above the prompt bar. Longer ideas stay in the
    conversation; the chips are short, plain questions. */
export const CHIP_MAX = 32;

/** Internal words that do not belong on a chip (docs/voice.md). */
const JARGON = /\b(lens|critique|critiquing|render|rendering)\b/i;

/** Words a shortened chip never ends on ("Show how the…"). */
const DANGLING = new Set(["a", "an", "the", "of", "to", "and", "or", "for", "in", "on", "at", "by", "with", "from", "how", "into", "between", "our", "their", "its", "your", "is", "are"]);

/**
 * A long chip text made short (2026-10-07 e2e QA: the model sends follow-ups
 * as full prompts with no label, and "Show the settlement between the banks",
 * 37 characters, was dropped every time). Deterministic, in order: drop the
 * trailing full stop, keep the head of a sentence split by a comma, drop the
 * articles after the first word, and only then cut at a word boundary with an
 * ellipsis. The chip still sends the whole prompt; this is only what it shows.
 */
export function shortenChip(text: string, max = CHIP_MAX): string {
  let t = text.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");
  if (t.length <= max) return t;
  const q = t.endsWith("?") ? "?" : "";
  const head = t.split(/,\s+/)[0];
  if (head !== t && head.length >= 12) {
    t = head.replace(/[?]+$/, "") + q;
    if (t.length <= max) return t;
  }
  const [first, ...rest] = t.split(" ");
  const bare = [first, ...rest.filter((w) => !/^(?:the|a|an)$/i.test(w))].join(" ");
  if (bare.length <= max) return bare;
  const words = bare.replace(/[?]+$/, "").split(" ");
  const out: string[] = [];
  for (const w of words) {
    if ([...out, w].join(" ").length + 1 > max) break;
    out.push(w);
  }
  while (out.length > 1 && DANGLING.has(out[out.length - 1].toLowerCase().replace(/[,;:]$/, ""))) out.pop();
  if (!out.length) return `${bare.slice(0, max - 1).trimEnd()}…`;
  return `${out.join(" ").replace(/[,;:]$/, "")}…`;
}

/**
 * The text a follow-up chip shows, or null to leave it out: the authored
 * `label` when it is short and plain, else the prompt itself when it already
 * is, else a shortened label (shortenChip). A follow-up is never dropped for
 * its length: the answer chips and the deeper-layer chip are how the reader
 * corrects us and goes deeper (principle 8). Only jargon leaves a chip out.
 */
export function chipText(f: Pick<FollowUp, "prompt" | "label">): string | null {
  const plain = [f.label, f.prompt].map((t) => t?.trim() ?? "").filter((t) => t && !JARGON.test(t));
  const short = plain.find((t) => t.length <= CHIP_MAX);
  if (short) return short;
  return plain.length ? shortenChip(plain[0]) : null;
}

/** Up to `max` chips, deduplicated by text (case-insensitive). */
export function pickChips<T>(items: T[], text: (item: T) => string | null, max = 3): { item: T; text: string }[] {
  const out: { item: T; text: string }[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const t = text(item);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push({ item, text: t });
    if (out.length >= max) break;
  }
  return out;
}

/** A chip's text compared the way the chip row shows it: spacing collapsed,
    the closing full stop dropped, case ignored. */
const chipKey = (t: string | null | undefined) => (t ?? "").trim().replace(/\s+/g, " ").replace(/[.!]+$/, "").toLowerCase();

/** Every text a follow-up can be recognised by: its prompt, its label and
    the chip it shows (chipText). A cut chip ("My family gets money in…") is
    not a key: two different answers can share its head. */
function chipKeys(f: Pick<FollowUp, "prompt" | "label">): Set<string> {
  return new Set([f.prompt, f.label, chipText(f)].map(chipKey).filter((k) => k && !k.endsWith("…")));
}

/**
 * The next reply's follow-ups without the choice the reader just made
 * (2026-10-07 e2e QA: after tapping "GCash wallet", the next reply offered
 * "GCash wallet" again beside "Bank deposit"). `sent` is what the request
 * said; `offered` is the chips the diagram on screen had, so a tapped chip
 * whose prompt was sent is also recognised by its label. A follow-up goes
 * when its prompt, label or chip text matches any of those; answers that
 * differ stay.
 */
export function withoutChosen<T extends Pick<FollowUp, "prompt" | "label">>(
  followups: readonly T[],
  sent: string,
  offered: ReadonlyArray<Pick<FollowUp, "prompt" | "label">> = [],
): T[] {
  const said = chipKey(sent);
  if (!said) return [...followups];
  const chosen = chipKeys({ prompt: sent });
  for (const f of offered) {
    const keys = chipKeys(f);
    if (keys.has(said)) for (const k of keys) chosen.add(k);
  }
  return followups.filter((f) => ![...chipKeys(f)].some((k) => chosen.has(k)));
}

/**
 * What a tapped follow-up chip sends. Most chips send their prompt as written
 * (the question's answers, "Bank deposit", "GCash wallet"). The deeper-layer
 * chip principle 11 offers ("Show the payout settlement", "Show the PHP float
 * top-up settlement") asks for a layer we did NOT draw, but its "Show ..."
 * words read as a view change (the edit rules: "show the settlement" is a
 * VIEW request), so the model set the Settlement lens, showed "1 of 5 steps"
 * and said the details were not specified (2026-10-07 owner decision: the tap
 * must ADD the missing legs or parties, as a design-partner edit). So the
 * tap sends an explicit add request for the same layer, as an edit of the
 * diagram on screen. Typing "show me only the settlement" and the lens
 * buttons are unchanged: they never pass through here.
 */
export function chipSend(
  f: Pick<FollowUp, "prompt">,
  flow: FamilyFlow | null,
): { prompt: string; capability?: Capability } {
  const asked = f.prompt.trim();
  const layer = moreRequestObject(asked);
  if (!flow || !layer || !isLayerRequest(asked, flow)) return { prompt: f.prompt };
  const what = layer.replace(/^me\s+/i, "").replace(/[.!?]+$/, "");
  return {
    prompt: `Add ${what} to this diagram: draw the legs and parties it needs, keeping everything already drawn.`,
    capability: "edit",
  };
}
