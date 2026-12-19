/**
 * Everything the studio says while a diagram is being drawn. Owner-editable:
 * this is the ONE file to change the wording. Two kinds of copy live here.
 *
 * 1. NARRATION: the live status line. It only ever describes something that
 *    really happened in the stream (a party arrived, a leg was drawn, the
 *    server started the repair round). Each entry is a small function so the
 *    real party names, leg counts and message standards can be dropped in.
 *    Before the first op the line also reports the real stages the client and
 *    server know about: request sent, stream opened, the knowledge-base notes
 *    the server loaded, the first model round starting, a web search host.
 *    Never a timer-driven stage (PRODUCT.md principle 10).
 *    The logic that decides WHEN each one is shown lives in
 *    src/lib/thinking/narration.ts; change the words here, not there.
 *
 * 2. ASIDES: dry, practitioner-flavoured lines for the long silent stretches.
 *    Shown one at a time, only after ~8s with no new op, rotating every ~7s,
 *    never repeated within a run. Topic lines are preferred when the prompt or
 *    the diagram mentions that rail (see TOPIC_PATTERNS).
 *
 * Rules for any line added here (docs/voice.md, "Humour"):
 * - Written for practitioners. Insider wit (cut-offs, netting, correspondents,
 *   recon breaks, rulebooks), never a beginner explanation of a concept.
 * - Dry and casual. No exclamation marks, no emojis, no em dashes
 *   (`pnpm check:nodash`), Canadian spelling.
 * - Never about the user, never mean, no jokes about lost money, failed
 *   payments or compliance breaches.
 * - An aside is a joke, not a status: no trailing ellipsis, no percentages,
 *   and never a claim that a specific step is running right now.
 * - Nothing about a named company beyond well-known public facts.
 * - At most 90 characters, so it fits a phone.
 */

/** Rails a run can be "about". Detected from the prompt and the ops. */
export type ThinkingTopic = "cards" | "etransfer" | "wires" | "batch" | "crypto" | "remittance" | "baas";

/** Words that mark a run as being about a topic. Matched against the prompt,
 *  the diagram title and rails, party names and leg rails. */
export const TOPIC_PATTERNS: Record<ThinkingTopic, RegExp> = {
  cards: /\b(cards?|visa|mastercard|amex|american express|discover|interchange|acquir\w*|issuer|issuing|merchant|point of sale|pos|chargebacks?|scheme fees?|card networks?|interac debit|tap to pay)\b/i,
  etransfer: /\b(e-?transfers?|autodeposit)\b/i,
  wires: /\b(wires?|swift|pacs\.0\d\d|mt103|mt202|correspondents?|nostro|vostro|fedwire|chips|target2|cross-border wire)\b/i,
  batch: /\b(ach|nacha|same[- ]day ach|eft|aft|acss|pads?|pre-authori[sz]ed debits?|direct deposit|payroll|bacs)\b/i,
  crypto: /\b(crypto|stablecoins?|usdc|usdt|bitcoin|btc|ethereum|on-?chain|blockchain|xrp|tokeni[sz]ed)\b/i,
  remittance: /\b(remit\w*|money transfer operators?|mto|wise|remitly|western union|payout partners?|send money (home|abroad)|corridor)\b/i,
  baas: /\b(baas|prepaid|program managers?|sponsor banks?|bin sponsor\w*|fbo|neobank|embedded finance|issuer processors?|issuer of record|ewa|earned wage)\b/i,
};

/** Truncate a name so a narration line stays one line on a phone. */
function clip(s: string, max = 28): string {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const leg = (from: string, to: string) => `${clip(from, 22)} → ${clip(to, 22)}`;

/** "A and B" for up to two names, then "A, B and 2 more" (one line on a phone). */
function nameList(names: readonly string[]): string {
  const shown = names.slice(0, 2).map((n) => clip(n, 28));
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  if (shown.length <= 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

export const NARRATION = {
  /** Nothing the stream has told us yet (before the request goes out, or when
   *  the server sent a status the narration does not use). */
  thinking: "Thinking it through…",

  // The quiet stretch before the first op. Each line below is shown only when
  // the matching real event happened (see reduceThinking); none advances on a
  // timer.
  /** The request has gone out to the server. */
  sent: "Sending your question…",
  /** The server accepted it and the stream is open. */
  reading: "Reading your question…",
  /** The server loaded these notes (static rail names from our knowledge base,
   *  never your text) for the request. */
  notes: (names: readonly string[]) => `Checking our notes on ${nameList(names)}…`,
  /** The server loaded the full knowledge base (the request was too broad or
   *  too open to narrow down). */
  notesAll: "Checking all of our rail notes…",
  /** The first model round has started. */
  round: "Passing it to the model…",

  /** set_metadata arrived: the model has named the flow. */
  scoping: (title: string) => `Scoping it… ${clip(title, 44)}`,
  /** add_node: the latest parties, newest last. */
  parties: (latest: string[]) => `Finding the parties… ${latest.map((n) => clip(n, 22)).join(", ")}`,
  /** add_edge with nothing more specific to say. */
  legs: (n: number) => `Following the money… ${n} ${n === 1 ? "leg" : "legs"} so far`,
  /** add_edge typed interchange. */
  interchange: (from: string, to: string) => `Placing interchange… ${leg(from, to)}`,
  /** add_edge carrying a real message standard (pacs.008, pain.001, ISO 8583),
   *  never free text. */
  message: (standard: string, from: string, to: string) => `Mapping the ${clip(standard, 20)} leg… ${leg(from, to)}`,
  /** add_edge typed settlement. */
  settlement: (from: string, to: string) => `Working out who settles with whom… ${leg(from, to)}`,
  /** add_edge typed authorization. */
  authorization: (from: string, to: string) => `Routing the authorization… ${leg(from, to)}`,
  /** add_edge typed clearing. */
  clearing: (from: string, to: string) => `Routing the clearing leg… ${leg(from, to)}`,
  /** add_edge typed notification. */
  notification: (from: string, to: string) => `Sending the notification… ${leg(from, to)}`,
  /** add_edge typed fee. */
  fee: (from: string, to: string) => `Placing the fee… ${leg(from, to)}`,
  /** add_edge on the exception layer (refund, chargeback, return). */
  exception: (what: string) => `Drawing the exception path… ${clip(what, 36)}`,
  /** update_edge that sets a timing. */
  timing: (timing: string) => `Labelling the timing… ${clip(timing, 30)}`,
  /** add_annotation by type. */
  assumption: "Writing down an assumption",
  caveat: "Adding a caveat",
  footnote: "Adding a regulatory footnote",
  note: "Adding a note",
  /** update_node / update_edge on an edit turn. */
  updating: (what: string) => `Updating ${clip(what, 36)}`,
  /** remove_node / remove_edge / remove_annotation. */
  removing: "Tidying up",
  /** The server started its one repair round (validation or accuracy lint
   *  found something; server status "Checking the details…"). */
  repair: "Second pass… tightening what the accuracy checks flagged",
  /** suggest_followups arrived. */
  followups: "Lining up follow-ups",
  /** The final validated flow arrived. */
  finishing: "Finishing the diagram",
  /** The server switched to a fresh diagram (start_new_diagram). */
  fresh: "Starting a fresh diagram",
  /** Quiet second line under the narration: live counts from the stream. */
  counts: (parties: number, legs: number) =>
    [parties ? `${parties} ${parties === 1 ? "party" : "parties"}` : "", legs ? `${legs} ${legs === 1 ? "leg" : "legs"}` : ""]
      .filter(Boolean)
      .join(" · "),
} as const;

/** The waiting state's one steady line (2026-11-09, owner: replaces the
 *  rotating asides on screen). 2026-11-14, owner: on Claude Sonnet a draw runs
 *  up to about a minute, so the copy says so and that the reasoning is live. */
export const WAIT_TITLE = "Reasoning through your flow…";
export const WAIT_LINE = "Live AI reasoning, not a template. Can take up to a minute";

/** The three stages the waiting state shows, in order (waitStage in
 *  lib/thinking/narration.ts reads them off the real stream). */
export const WAIT_STAGES = ["Working out who is involved", "Tracing where the money moves", "Checking it and writing it up"] as const;

/** Shown once the run passes 40s. Plain reassurance, not a joke. */
export const LONG_WAIT_LINE = "Still reasoning. Harder flows take a minute or so.";

/** Asides for any rail. */
export const GENERAL_LINES: readonly string[] = [
  "Tracing a payment the traditional way: asking three banks.",
  "Waiting for Lynx to open. Kidding, it's always 12:30 a.m. somewhere.",
  "Reconciling. Please hold, like a real treasury team.",
  "Settling. Not emotionally, just net.",
  "T+1 is a state of mind.",
  "Nostro, vostro, and one account nobody can explain.",
  "Matching the statement to the ledger to the spreadsheet named FINAL_v3.",
  "Checking the cut-off, then checking it again in Eastern.",
  "Checking the holiday calendar. Then the other country's holiday calendar.",
  "Value date: today, depending on your definition of today.",
  "Every payment is simple until someone asks about returns.",
  "Looking for the one fee nobody put in the pricing deck.",
  "Available balance and ledger balance are still not on speaking terms.",
  "Chasing a settlement file that is definitely on its way.",
  "Confirming the confirmation of the confirmation.",
  "Treating \"end of day\" as a time zone question.",
  "Business days only. The diagram, thankfully, works weekends.",
  "Clearing is not settlement. We say it so you don't have to.",
  "Netting positions. The money was never as busy as the messages.",
  "Checking whether \"instant\" means instant or instant-ish.",
  "Filing this under pending, optimistically.",
  "Drawing arrows. The money only follows some of them.",
  "Reconciling. Someone always forgets the fees.",
  "Somewhere, a suspense account is quietly growing.",
  "The recon break is always on the last row.",
  "Long weekend coming. Every settlement team just felt that.",
  "The cut-off was 4 p.m. It is now 4:01 p.m.",
  "Reading the rulebook. The real answer is in an appendix.",
  "Someone just asked if it can be real-time. Someone always does.",
  "Gross settlement: costly liquidity, excellent sleep.",
  "Treasury is asking who earns the float. Treasury is always asking.",
  "Exception queue at zero. A rare and beautiful sight.",
];

/** Asides chosen when the run is about a given rail. */
export const TOPIC_LINES: Record<ThinkingTopic, readonly string[]> = {
  cards: [
    "Explaining interchange without starting an argument.",
    "Reading the scheme rules. Well, the relevant chapter.",
    "Counting the parties behind one coffee. Still counting.",
    "Auth and clearing amounts disagree. Tips will do that.",
    "Somewhere, a chargeback is running out its clock.",
    "Approved at auth. Settled in a clearing file. Eventually.",
    "There is always one more reason code.",
    "Checking the BIN table. It has opinions.",
  ],
  etransfer: [
    "Waiting for the recipient to remember the security answer.",
    "Autodeposit: the security question's quiet retirement.",
    "Instant for the recipient. The banks settle up later, as is tradition.",
    "Interac moves the messages. The money has other plans.",
    "Checking the daily send limit. There is always a limit.",
  ],
  wires: [
    "Asking the correspondent bank. It's thinking about it.",
    "Waiting for a wire cut-off that passed in 1987.",
    "Remittance info: 140 characters of hope.",
    "Drafting a message with more fields than the payment has dollars.",
    "OUR, SHA or BEN. Somebody is paying for this.",
    "Waiting on a pacs.002. Any minute now.",
    "Serial or cover. Someone in ops has a strong opinion.",
    "The correspondent's correspondent would like a word.",
  ],
  batch: [
    "Batching this like it's ACSS on a Friday.",
    "Waiting for the file to land in the SFTP folder.",
    "Holding for the next batch window. Kidding. Mostly.",
    "Three Same Day ACH windows, and the file still wants a fourth.",
    "Two banking days for most returns. Sixty for the unauthorized ones.",
  ],
  crypto: [
    "On-chain it's final. The off-ramp has thoughts.",
    "Waiting for confirmations. The chain is also thinking about it.",
    "Reading the reserve attestation, footnotes first.",
    "Gas fees: interchange with extra steps.",
  ],
  remittance: [
    "Pre-funding the payout account. Optimism is not collateral.",
    "The FX spread is where \"free\" pays for itself.",
    "Somewhere, a payout partner is closed for a holiday you've never heard of.",
  ],
  baas: [
    "Finding out who the issuer of record is. Somebody has to sign.",
    "Compliance has a question. Compliance always has a question.",
    "Program manager, processor, sponsor bank. Three logos, one card.",
    "Reconciling the FBO to the ledger. To the penny, eventually.",
    "The program agreement covers this. Section 14, probably.",
  ],
};
