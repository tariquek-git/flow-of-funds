import type { FlowOfFunds, FoFEdge } from "@/lib/schema/flow";
import { edgeKind, edgeMoves } from "@/lib/diagram/edgeStyle";

/**
 * Reply hygiene (2026-10-01 design-partner spec). The prompt asks for short,
 * past-tense, peer-to-peer prose; this is the cheap backstop for the obvious
 * offenders that still get through: progress narration ("We're completing
 * the notes"), internal words ("the covered route", "the standard level"),
 * filler ("Great question", "Let us know if anything is off") and future
 * tense on an edit that already happened ("We'll merge" -> "We merged").
 *
 * Sentence-level and conservative: a sentence is dropped or rewritten only on
 * an unambiguous pattern; everything else passes through byte for byte.
 */

/** Sentences that say nothing to a practitioner: dropped whole. */
const DROP: RegExp[] = [
  // Progress narration and internal view words.
  /^(we['’]re|we are|i['’]m|i am) (now )?(completing|adding|finishing|building|drawing|wrapping up|setting up|placing|connecting|mapping|leaving)\b/i,
  /\b(is|are) now (represented|in place)\b/i,
  /^the (flow|diagram) is (now )?complete\b/i,
  /\bstandard (level|detail|view|money-flow (view|level))\b/i,
  /\bservice[- ]dependent\b/i,
  // Filler.
  /^(great|good|excellent) question\b/i,
  /\blet us know if (anything|something)\b/i,
  /^(sorry|apologies|we apologi[sz]e)\b/i,
];

const REWRITE: [RegExp, string][] = [
  [/\bthe covered\b/g, "the usual"],
  [/\bThe covered\b/g, "The usual"],
  [/\b(is|are|was|were) represented (as|by)\b/gi, "$1 drawn as"],

  [/!(?=\s|$)/g, "."],
];

/** Past tense for the verbs an edit reply opens with. */
const PAST: Record<string, string> = {
  add: "added", merge: "merged", remove: "removed", rename: "renamed", relabel: "relabelled",
  move: "moved", switch: "switched", update: "updated", replace: "replaced", drop: "dropped",
  collapse: "collapsed", change: "changed", split: "split", keep: "kept", draw: "drew",
  connect: "connected", label: "labelled", reroute: "rerouted", fold: "folded", combine: "combined",
  show: "showed", set: "set", mark: "marked", correct: "corrected", fix: "fixed", swap: "swapped",
};
const FUTURE_EDIT = /^We(['’]ll| will) (\w+)\b/;

/** Options for the prose filter. `edit` puts an edit's opener in the past
 *  tense; `drop` names words no clause may say (premise.ts viewerMentionGuard:
 *  the viewer's country, when the request pinned another one); `invite: false`
 *  drops the "Click any box to see why it's there." invitation, which principle 9 allows
 *  once, on the first diagram of a conversation (never on an edit either);
 *  `cite` rewrites a sentence's source clause (webSearch.ts dropUnbackedCitation,
 *  agentic search only). */
export type ProseOptions = { edit?: boolean; drop?: RegExp | null; invite?: boolean; cite?: (sentence: string) => string };

/** The first-diagram invitation (prompt principle 9). */
const INVITE = /^(?:ask (?:us )?why any (?:box|party|step) is (?:here|there|on the page)|click any (?:box|party) to see why it(?:['’]s| is) (?:here|there|on the page))\b/i;

/** A list item's marker at a line start ("1. "): never a sentence end. */
const LIST_MARKER_END = /(?:^|\n)[ \t]*\d{1,2}\.$/;

/** A sentence without its clauses that say `drop`: "The Canadian version is
 *  not applicable here; we drew the Indonesian QRIS flow." keeps "We drew the
 *  Indonesian QRIS flow." Empty when every clause says it. */
function withoutClauses(sentence: string, drop: RegExp): string {
  if (!drop.test(sentence)) return sentence;
  const lead = /^\s*/.exec(sentence)?.[0] ?? "";
  const kept = sentence.trim().split(/;\s+/).filter((c) => !drop.test(c));
  if (!kept.length) return "";
  const out = kept.join("; ").replace(/^[a-z]/, (c) => c.toUpperCase());
  return `${lead}${/[.!?]["')\]]*$/.test(out) ? out : `${out.replace(/[,;:\s]+$/, "")}.`}`;
}

function cleanSentence(sentence: string, edit: boolean, drop?: RegExp | null, invite = true, cite?: (sentence: string) => string): string {
  if (!sentence.trim()) return sentence;
  if (drop) {
    sentence = withoutClauses(sentence, drop);
    if (!sentence) return "";
  }
  if (cite) sentence = cite(sentence);
  const bare = sentence.replace(/^\s*(\d+\.|[-*])\s+/, "").replace(/^\*\*[^*]+\*\*\s*/, "");
  if (DROP.some((re) => re.test(bare))) return "";
  if ((edit || !invite) && INVITE.test(bare)) return "";
  let out = sentence.replace(/^(you['’]re|you are) (absolutely |completely |totally |quite )?right\b([,.!]?)\s*/i, (_m, _a, _b, p: string) => (p === "," ? "Right, " : "Right. ")).replace(/^Right\. $/, "Right.");
  for (const [re, to] of REWRITE) out = out.replace(re, to);
  // A generate's intro in the future tense ("We'll draw a remittance...", live
  // 2026-10-02): the diagram is already there, so it reads "We drew".
  if (!edit && !/\bif\b|\?/i.test(out)) out = out.replace(/^We(['’]ll| will) (draw|map)\b/, (_w, _will: string, verb: string) => `We ${verb === "draw" ? "drew" : "mapped"}`);
  if (edit && !/\bif\b|\?/i.test(out)) {
    out = out.replace(FUTURE_EDIT, (whole, _will: string, verb: string) => {
      const past = PAST[verb.toLowerCase()];
      return past ? `We ${past}` : whole;
    });
  }
  return out;
}

/** Where a numbered list stands in the text emitted so far (renumberLists). */
type ListState = { atLineStart: boolean; n: number };

/**
 * Number a list's items 1, 2, 3 again after one was dropped, so "2. 3. 4."
 * reads "1. 2. 3.". Stateful across streamed pieces: a piece that starts mid
 * line is not a line start, and a line of plain text ends the list (a blank
 * line does not, so a loose list keeps counting).
 */
function renumberLists(text: string, state: ListState): string {
  if (!text) return text;
  const out = text.split("\n").map((line, i) => {
    if (i === 0 && !state.atLineStart) return line;
    const m = /^([ \t]*)\d{1,2}\.(?=[ \t])/.exec(line);
    if (m) {
      state.n += 1;
      return `${m[1]}${state.n}.${line.slice(m[0].length)}`;
    }
    if (line.trim()) state.n = 0;
    return line;
  });
  state.atLineStart = text.endsWith("\n");
  return out.join("\n");
}

/**
 * Clean a complete piece of prose. Whitespace between sentences is kept as it
 * was (so a streamed piece joins its neighbours exactly); a dropped sentence
 * takes its trailing spaces with it, and a paragraph left empty goes.
 */
export function cleanProse(text: string, opts: ProseOptions = {}, list: ListState = { atLineStart: true, n: 0 }): string {
  if (!text) return text;
  // A list marker ("1. ") is never a sentence end, so a dropped list item goes
  // whole instead of leaving an empty "1." (2026-10-07 e2e QA).
  const parts = text.split(/((?<=[.!?])(?<!(?:^|\n)[ \t]*\d{1,2}\.)[ \t]+|\n)/);
  for (let i = 0; i < parts.length; i += 2) {
    const cleaned = cleanSentence(parts[i], !!opts.edit, opts.drop, opts.invite ?? true, opts.cite);
    if (cleaned === "" && parts[i] !== "") {
      parts[i] = "";
      if (i + 1 < parts.length && parts[i + 1] !== "\n") parts[i + 1] = "";
      else if (i > 0 && parts[i - 1] !== "\n") parts[i - 1] = "";
      // A whole line gone takes its line break with it, so a list stays one list.
      else if (i + 1 < parts.length && (i === 0 || parts[i - 1] === "\n")) parts[i + 1] = "";
    } else parts[i] = cleaned;
  }
  const joined = parts
    .join("")
    .replace(/^[ \t]*\d{1,2}\.[ \t]*(?:\n|$)/gm, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return renumberLists(joined, list);
}

/**
 * Near-duplicate paragraphs (2026-10-02 live, Jakarta QRIS): a reply said
 * "We drew the IDR 100,000 QRIS purchase..." in two paragraphs, and a decline
 * said the same thing twice. Conservative: two plain paragraphs are the same
 * only when they open with the same clause (four or more words) and share at
 * least half their content words, or when nearly all the shorter one's
 * content words (80%, six or more of them) are in the other. Numbered steps
 * and the "Check this:" flag are never compared.
 */
const DUP_STOP = new Set(["the", "and", "for", "our", "we", "you", "your", "that", "this", "with", "from", "they", "their", "then", "than", "have", "has", "had", "will", "into", "what", "when", "where", "which", "there", "these", "those", "also", "only", "just", "more", "each", "some", "such", "were", "been", "does", "about", "over", "after", "before", "are", "was", "its", "it's", "we'll", "we've", "we're", "can", "not", "but", "all", "any", "one", "use", "uses", "used"]);
function contentWords(t: string): Set<string> {
  const words = t.toLowerCase().replace(/[\u2018\u2019]/g, "'").match(/[a-z0-9][a-z0-9'.,-]*[a-z0-9]|[a-z0-9]/g) ?? [];
  return new Set(words.map((w) => w.replace(/[.,]+$/, "")).filter((w) => w.length >= 3 && !DUP_STOP.has(w)));
}
function openingClause(p: string): string {
  const first = p.trim().split(/[,;:.!?](?:\s|$)|\s[-\u2013]\s/)[0] ?? "";
  const words = first.toLowerCase().replace(/[\u2018\u2019]/g, "'").split(/\s+/).filter(Boolean);
  return words.length >= 4 ? words.join(" ") : "";
}
const NEVER_COMPARED = /^\s*(?:\d+\.\s|[-*]\s|Check this:)/;

/** True when two paragraphs say the same thing (see above). Exported for tests. */
export function nearDuplicateParagraphs(a: string, b: string): boolean {
  if (NEVER_COMPARED.test(a) || NEVER_COMPARED.test(b)) return false;
  const wa = contentWords(a);
  const wb = contentWords(b);
  const small = Math.min(wa.size, wb.size);
  if (small < 4) return false;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  const overlap = shared / small;
  const open = openingClause(a);
  if (open && open === openingClause(b) && overlap >= 0.5) return true;
  return small >= 6 && overlap >= 0.8;
}

const hasQuestion = (p: string) => /\?\s*["')\]]*\s*$/.test(p.trim()) || /\?\s/.test(p);

/**
 * One paragraph of each near-duplicate pair goes: the later one stays (it is
 * usually the more complete, the closing), unless the earlier says strictly
 * more; and a paragraph holding a question the other lacks always stays, so
 * the reply's final question is never dropped. Text with one paragraph, or
 * none alike, comes back byte for byte.
 */
export function dedupeParagraphs(text: string): string {
  if (!text || !/\n\s*\n/.test(text)) return text;
  const paras = text.split(/\n\s*\n/);
  const gone = new Set<number>();
  for (let j = 1; j < paras.length; j++) {
    for (let i = 0; i < j; i++) {
      if (gone.has(i) || gone.has(j) || !paras[i].trim() || !paras[j].trim()) continue;
      if (!nearDuplicateParagraphs(paras[i], paras[j])) continue;
      const qi = hasQuestion(paras[i]);
      const qj = hasQuestion(paras[j]);
      let drop: number;
      if (qi !== qj) drop = qi ? j : i;
      else drop = contentWords(paras[i]).size > contentWords(paras[j]).size + 2 ? j : i;
      gone.add(drop);
    }
  }
  if (!gone.size) return text;
  return paras.filter((_, k) => !gone.has(k)).join("\n\n");
}

/**
 * New prose against what this turn already showed: a paragraph that repeats
 * a shown one goes (the shown one cannot be taken back), but its question
 * stays when the reply has not asked it, so the closing question survives.
 */
export function withoutRepeats(text: string, shown: string): string {
  const said = shown.split(/\n\s*\n/).filter((p) => p.trim());
  if (!text || !said.length) return text;
  const kept = text.split(/\n\s*\n/).map((p) => {
    if (!said.some((s) => nearDuplicateParagraphs(s, p))) return p;
    if (!hasQuestion(p)) return "";
    const questions = p.trim().split(/(?<=[.!?])\s+/).filter((x) => /\?/.test(x) && !shown.includes(x.trim()));
    return questions.join(" ");
  });
  return kept.filter((p) => p.trim()).join("\n\n");
}

/**
 * Streaming wrapper: holds back the unfinished sentence, so each emitted
 * piece ends on a sentence boundary and can be cleaned whole. `flush` hands
 * over whatever is left when the round ends.
 */
export function createProseFilter(opts: ProseOptions = {}) {
  let buf = "";
  const list: ListState = { atLineStart: true, n: 0 };
  const boundary = (s: string) => {
    let at = -1;
    const re = /[.!?](?=[ \t\n])[ \t]*|\n/g;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (m[0] !== "\n" && LIST_MARKER_END.test(s.slice(0, m.index + 1))) continue;
      at = m.index + m[0].length;
    }
    return at;
  };
  return {
    push(chunk: string): string {
      buf += chunk;
      const at = boundary(buf);
      if (at <= 0) return "";
      const ready = buf.slice(0, at);
      buf = buf.slice(at);
      return cleanProse(ready, opts, list);
    },
    flush(): string {
      const rest = buf;
      buf = "";
      return cleanProse(rest, opts, list);
    },
  };
}

/**
 * Never a silent diagram (2026-10-01 audit: two real visitors got a diagram
 * and no words). When a build or edit ends with no prose, say what we drew
 * and the first assumption on the canvas, or the caught premise when there is one.
 */
export function silentDiagramNote(flow: FlowOfFunds, mode: "generate" | "edit" = "generate", premiseLead?: string): string {
  const title = flow.metadata.title?.trim();
  const named = title && !/^untitled flow$/i.test(title) ? title : "the flow";
  // An edit's first assumption is rarely about the change, so it says only
  // that the diagram changed.
  if (mode === "edit") return `We updated ${named}.`;
  const lead = `We drew ${plainTitle(named)}.`;
  const closing = closingQuestion(flow);
  // A caught premise ("e-Transfer to Bangladesh") leads, and stands in for the
  // first assumption and the "We drew" line: it already says what we drew.
  if (premiseLead) return `${premiseLead}${closing.text}`;
  // When the question checks the assumption, the assumption is said there,
  // next to it, and not twice.
  const said = closing.from === "assumption" ? "" : assumedSentence(flow);
  const sentence = said ? ` ${said}` : "";
  const steps = walkthroughFromFlow(flow);
  const question = closing.text;
  if (!steps) return `${lead}${sentence}${question}`;
  return `${lead}${sentence}\n\n${steps}${question ? `\n\n${question.trim()}` : ""}`;
}

/** The flow's first assumption as a reply sentence: "Assumes X" is canvas
 *  shorthand, and in the reply it reads "We assumed X." Empty when the flow
 *  has none. The model puts the assumption that matters most first
 *  (principle 10), so the first is the flow's main one. */
function assumedSentence(flow: Pick<FlowOfFunds, "annotations">): string {
  const assumption = (flow.annotations ?? []).find((a) => a.type === "assumption" && a.text?.trim())?.text.trim();
  if (!assumption) return "";
  const said = assumption.replace(/^Assumes\s+/, "We assumed ");
  return /[.!?]$/.test(said) ? said : `${said}.`;
}

/**
 * The walkthrough a generate reply owes (principle 9), read off the drawn
 * diagram when the model wrote none (2026-10-07 QA crew: 4 of 18 first replies
 * were "We drew X. Assumption." and nothing else; the model had called tools
 * only, in every round). Up to four money legs in the order the money moves,
 * one line each, with the key mechanism (a settlement-layer leg, such as a
 * prefund top-up) always among them. Empty when nothing moves money.
 */
export function walkthroughFromFlow(flow: Pick<FlowOfFunds, "nodes" | "edges">): string {
  const label = (id: string) => flow.nodes.find((n) => n.id === id)?.label ?? id;
  const money = [...flow.edges]
    .filter((e) => edgeMoves(e) !== "message" && edgeMoves(e) !== "netted" && e.type !== "refund" && e.type !== "chargeback")
    .sort((a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999));
  if (!money.length) return "";
  let picked = money.slice(0, 4);
  const key = money.find((e) => edgeKind(e) === "settlement");
  if (key && !picked.includes(key)) picked = [...picked.slice(0, 3), key];
  const line = (e: FoFEdge, i: number) => {
    const what = e.label?.trim() ? `: ${e.label.trim().replace(/[.]+$/, "")}` : "";
    const when = edgeKind(e) === "settlement" && e.timing?.trim() ? `, ${e.timing.trim().replace(/[.]+$/, "").replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}` : "";
    return `${i + 1}. ${label(e.source)} to ${label(e.target)}${what}${when}.`;
  };
  return picked.map(line).join("\n");
}

/** A diagram title in a sentence: "Canada to Kenya Remittance" -> "Canada to
 *  Kenya remittance". Only generic payment nouns lose their capital; names
 *  (Interac Debit, e-Transfer, Lynx) keep theirs. */
const GENERIC_NOUN = /(?<![-\w])(Remittances?|Payments?|Transfers?|Payouts?|Purchases?|Flow|Payroll|Route|Funding|Collections?|Disbursements?)\b/g;
function plainTitle(title: string): string {
  if (title === "the flow") return title;
  const plain = title.replace(GENERIC_NOUN, (w) => w.toLowerCase());
  return /^(?:the|a|an)\s/i.test(plain) ? plain : `the ${plain}`;
}

/** The flow a closing question is read from. Only the follow-ups are needed
 *  for the chips' question; the assumption and the drawn legs give the rest. */
type QuestionFlow = Pick<FlowOfFunds, "suggestedFollowups"> & Partial<Pick<FlowOfFunds, "annotations" | "nodes" | "edges">>;

/**
 * The one closing question a reply owes (principle 8), when the model wrote
 * none (2026-10-07 live: a tools-only first reply on "Sending money to family
 * in the Philippines" ended on the walkthrough, with no question and only the
 * generic chips). In order:
 *  1. the model's answer chips: "Which should it be: a bank deposit, or a
 *     GCash wallet?" (chipQuestion);
 *  2. else the flow's main assumption, checked with the reader: "We assumed
 *     a bank deposit payout. Is that right for you?";
 *  3. else the party we are least sure of, the one paying the money out at
 *     the end: "Who pays the money out in your case: Philippine payout
 *     partner, as drawn, or someone else?".
 * `chipsOnly` keeps to the first (an edit: its assumptions are rarely about
 * the change). Empty only when nothing is drawn.
 */
export function fallbackQuestion(flow: QuestionFlow, opts: { chipsOnly?: boolean } = {}): string {
  return closingQuestion(flow, opts.chipsOnly).text;
}

function closingQuestion(flow: QuestionFlow, chipsOnly = false): { text: string; from: "chips" | "assumption" | "party" | null } {
  const chips = chipQuestion(flow);
  if (chips) return { text: chips, from: "chips" };
  if (chipsOnly) return { text: "", from: null };
  const assumed = assumedSentence(flow);
  if (assumed) return { text: ` ${assumed} Is that right for you?`, from: "assumption" };
  const payer = payoutParty(flow);
  if (payer) return { text: ` Who pays the money out in your case: ${payer}, as drawn, or someone else?`, from: "party" };
  return { text: "", from: null };
}

/**
 * The party we are least sure of when nothing else names it: the one paying
 * the last money leg into an end party (the payout partner, the recipient's
 * bank, the acquirer), else the payer of the last money leg. Read off the
 * drawn legs and parties only.
 */
function payoutParty(flow: Partial<Pick<FlowOfFunds, "nodes" | "edges">>): string {
  const nodes = flow.nodes ?? [];
  const money = [...(flow.edges ?? [])]
    .filter((e) => edgeMoves(e) !== "message" && edgeMoves(e) !== "netted" && e.type !== "refund" && e.type !== "chargeback")
    .sort((a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999));
  const type = (id: string) => nodes.find((n) => n.id === id)?.type;
  const payout = [...money].reverse().find((e) => type(e.target) === "endpoint" && type(e.source) !== "endpoint") ?? money[money.length - 1];
  if (!payout) return "";
  return nodes.find((n) => n.id === payout.source)?.label?.trim() ?? "";
}

/**
 * R1 even when the model wrote nothing (2026-10-02, live run 152): its first
 * two suggest_followups are the two options of the open choice that would
 * most change the diagram or the answer, so the fallback asks that question
 * from them. Empty when there are fewer than two, or when either option is
 * internal plumbing (which ACH operator, a master account or a settlement
 * agent): no question beats one the reader cannot act on.
 */
function chipQuestion(flow: Pick<FlowOfFunds, "suggestedFollowups">): string {
  const [a, b] = (flow.suggestedFollowups ?? []).map((f) => f.prompt?.trim()).filter((p): p is string => !!p);
  const optionLike = (p: string) => OPTION_LIKE.test(p) || VERSION_CHIP.test(p);
  if (!a || !b || !optionLike(a) || !optionLike(b)) return "";
  if (PLUMBING.test(a) || PLUMBING.test(b)) return "";
  // A chip reads as a command ("Use a bKash wallet payout instead"); in the
  // question it reads as the option itself ("a bKash wallet payout").
  const option = (p: string) => {
    const bare = p
      .replace(/[.!?]+$/, "")
      .replace(/,?\s+instead$/i, "")
      .replace(/^(?:use|keep|switch to|go with|make it)\s+/i, "")
      // A version chip ("Draw an international wire") reads as its version.
      .replace(/^draw\s+(?=(?:a|an)\s)/i, "");
    // Lower the first word only when it is a plain word, never a name ("Interac").
    const first = bare.split(/\s+/)[0]?.toLowerCase() ?? "";
    return PLAIN_FIRST.has(first) ? bare.charAt(0).toLowerCase() + bare.slice(1) : bare;
  };
  const [oa, ob] = [option(a), option(b)];
  // Two options in the user's voice that share their opening ("We fund the
  // transfer by Interac e-Transfer" / "We fund the transfer by EFT", 2026-10-07
  // e2e QA) read as one question: "Do you fund the transfer by Interac
  // e-Transfer, or by EFT?". Otherwise the shared opening is said once.
  const wa = oa.split(/\s+/);
  const wb = ob.split(/\s+/);
  let common = 0;
  while (common < wa.length - 1 && common < wb.length - 1 && wa[common].toLowerCase() === wb[common].toLowerCase()) common++;
  // Keep a shared article and preposition with the second option: "or by
  // EFT", "or to a mobile wallet".
  let from = common;
  while (from > 0 && /^(?:a|an|the)$/i.test(wb[from - 1])) from--;
  if (from > 0 && LINKING.has(wb[from - 1].toLowerCase())) from--;
  const restB = wb.slice(from).join(" ");
  const voice = (t: string) => t.replace(/\bwe\b/gi, "you").replace(/\bour\b/gi, "your").replace(/\bus\b/g, "you");
  if (common >= 2 && /^we$/i.test(wa[0]) && !NOT_BASE_VERB.test(wa[1])) {
    return ` Do ${voice(oa.charAt(0).toLowerCase() + oa.slice(1))}, or ${voice(restB)}?`;
  }
  if (common >= 2) return ` Which should it be: ${oa}, or ${restB}?`;
  return ` Which should it be: ${oa}, or ${ob}?`;
}
/** A version offered as a request to draw it ("Draw an international wire"):
 *  still one of two options. */
const VERSION_CHIP = /^draw\s+(?:a|an)\s[^?]{3,80}$/i;
/** Words a shared opening hands on to the second option ("or by EFT"). */
const LINKING = new Set(["by", "through", "via", "to", "into", "with", "in", "on", "at", "from", "as"]);
/** A second word after "we" that is not a plain verb "Do we ..." can take. */
const NOT_BASE_VERB = /^(?:\w+ed|are|were|was|have|had|has|will|would|can|could|should|do|did|don't|already|also|then)$/i;
const PLAIN_FIRST = new Set(["a", "an", "the", "pay", "paid", "send", "sent", "through", "by", "via", "into", "cash", "bank", "deposit", "recipient", "acquirer", "issuer", "it", "we", "our", "net", "gross", "same", "next", "mobile", "wallet", "settle", "settled", "collect", "credit", "funds"]);
/** Internal settlement plumbing, as an option: the ACH operator, a master
 *  account, a settlement agent. */
const PLUMBING = /\b(?:fedach|epn|ach operators?|master accounts?|settlement agents?|(?:through|via) an agent)\b/i;
/** A follow-up phrased as one of two options ("The recipient collects cash"),
 *  not a request for more ("Show the custody view", "What could go wrong?"). */
const OPTION_LIKE = /^(?!(?:show|add|explain|draw|map|include|remove|compare|what|who|how|where|why|which|when)\b)[^?]{3,80}$/i;

/**
 * The "Check this" paragraph of a settled reply, split out so the chat can
 * give it its own line and two chips (U1). `sentence` is the flag without its
 * lead-in or the "(N more under Core mechanics.)" tail.
 */
export function splitTrapFlag(text: string): { before: string; flag: string; sentence: string; after: string } | null {
  const m = /(^|\n\n)(Check this: [^\n]+)/.exec(text);
  if (!m) return null;
  const start = m.index + m[1].length;
  const flag = m[2];
  const sentence = flag.replace(/^Check this:\s*/, "").replace(/\s*\(\d+ more under Core mechanics\.\)\s*$/, "").trim();
  return { before: text.slice(0, m.index).trimEnd(), flag, sentence, after: text.slice(start + flag.length).trim() };
}

/** The edit "Fix it" sends: the one flag, nothing else. */
export const flagFixPrompt = (sentence: string) => `Fix: ${sentence}`;
