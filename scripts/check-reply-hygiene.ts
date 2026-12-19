/**
 * Design-partner and slop-fix checks (2026-10-02, from the 2026-10-01 audit
 * and spec). Hermetic: no AI spend, no secrets; the live provider is driven
 * against a loopback mock.
 *
 *  1. Reply hygiene (reply.ts): narration, internal words, filler and
 *     future tense on an edit come off; everything else passes through.
 *  2. Never a silent diagram: a build with no prose says what we drew.
 *  3. The "Check this" flag splits out for its two chips.
 *  4. A hand edit flips an AI-drawn flow's badge to "Edited"; agent ops don't.
 *  5. The system prompt carries R0 to R6 and the party/custody rules.
 *  6. Guided reply (2026-10-02): the acknowledge-then-correct opening and the
 *     short walkthrough survive the hygiene filter, and a clarifying question
 *     stands once per conversation, with at most three option chips.
 *  7. A clarifying reply sent as chips with no prose gets a supplied question.
 *
 * Trap exemption, flag dedupe and custody dedupe regressions live in
 * check-traps.ts with the other accuracy fixtures.
 *
 * Run: pnpm check:reply-hygiene
 */
import { createServer } from "node:http";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { flowToOps } from "../src/lib/flows/toOps";
import { heldProseToShow, proseOnlyReplyStands, runOpenAI, silentClarifyQuestion } from "../src/lib/agent/openai";
import { premiseNote } from "../src/lib/agent/premise";
import { cleanProse, createProseFilter, dedupeParagraphs, fallbackQuestion, flagFixPrompt, nearDuplicateParagraphs, silentDiagramNote, splitTrapFlag, withoutRepeats } from "../src/lib/agent/reply";
import { SYSTEM_PROMPT_BASE } from "../src/lib/agent/prompt";
import { withEditedSource, withHandEditedSource } from "../src/lib/state/store";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail && !ok ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

// ---------------------------------------------------------------------------
// 1. Reply hygiene, on the audited replies verbatim.
// ---------------------------------------------------------------------------
{
  // Live 146 (USDC): narration and "now represented" / "standard detail".
  const usdc =
    "We drew the Canadian-dollar on-ramp: CAD is paid to a Canadian on-ramp, converted to USDC, then delivered to the payer’s wallet. The exact pay-in rail and provider setup can vary, so we’ve shown a representative Interac e-Transfer route.\n\nThe core CAD pay-in and USDC delivery are now represented. We’re completing the confirmation and assumption notes, then leaving the diagram at standard detail.";
  const out = cleanProse(usdc);
  check("hygiene: progress narration comes off (live 146)", !/now represented|We’re completing|standard detail/.test(out), out);
  check("hygiene: the real content stays byte for byte", out.startsWith(usdc.split("\n\n")[0]), out);

  // Live 143: "the covered correspondent-bank route".
  const wire = cleanProse("We drew a Canadian company’s USD wire payment to a US supplier, using the covered correspondent-bank route. SWIFT carries instructions only.");
  check("hygiene: \"covered\" becomes \"usual\" (live 143)", /using the usual correspondent-bank route\./.test(wire) && !/covered/.test(wire), wire);

  // Live 148: "We've kept this at the standard level".
  const interac = cleanProse("We drew the Interac e-Transfer flow.\n\nWe’ve kept this at the standard level; ask for the debit-at-a-terminal version.");
  check("hygiene: \"standard level\" sentence comes off (live 148)", !/standard level/.test(interac) && /We drew the Interac e-Transfer flow\./.test(interac), interac);

  // Live 140 (edit): future tense for a change already made.
  const merge = "We’ll merge the issuer, cardholder’s bank, and issuer settlement bank into the single issuer node.";
  check("hygiene: \"We'll merge\" on an edit becomes \"We merged\" (live 140)", cleanProse(merge, { edit: true }).startsWith("We merged the issuer"));
  check("hygiene: \"We'll\" on a generate is left alone", cleanProse(merge) === merge);
  check("hygiene: an offer in the future tense is left alone on an edit", cleanProse("We'll add the chargeback path if you want it.", { edit: true }) === "We'll add the chargeback path if you want it.");

  // Filler and exclamation marks.
  check("hygiene: \"Great question\" comes off", cleanProse("Great question. The banks settle over Lynx.") === "The banks settle over Lynx.");
  check("hygiene: \"let us know if anything is off\" comes off", cleanProse("We drew the wire. Let us know if anything is off.") === "We drew the wire.");
  check("hygiene: \"You're absolutely right\" becomes \"Right.\"", cleanProse("You're absolutely right, one bank. Merged.") === "Right, one bank. Merged." && cleanProse("You’re right. One bank.") === "Right. One bank.");
  check("hygiene: no exclamation marks", cleanProse("Done! The banks settle later.") === "Done. The banks settle later.");

  // Markdown structure survives.
  const list = "1. The payer approves with their PIN.\n2. The **Interac** switch routes the request.\n\nThe banks settle net over Lynx.";
  check("hygiene: a numbered walkthrough passes through untouched", cleanProse(list) === list);

  // Streaming: any chunking gives the same result as cleaning the whole.
  for (const size of [1, 3, 7, 40]) {
    const f = createProseFilter();
    let streamed = "";
    for (let i = 0; i < usdc.length; i += size) streamed += f.push(usdc.slice(i, i + size));
    streamed += f.flush();
    check(`hygiene: streamed in ${size}-char chunks matches the whole`, streamed === out, JSON.stringify(streamed));
  }
}

// ---------------------------------------------------------------------------
// 2. Never a silent diagram.
// ---------------------------------------------------------------------------
const seed = (id: string): FlowOfFunds => structuredClone(FLOW_CATALOG[id]);
{
  const f = seed("interac-etransfer");
  f.annotations = [{ id: "a1", type: "assumption", targetType: "canvas", text: "Assumes both banks settle directly over Lynx" }] as FlowOfFunds["annotations"];
  // Then the walkthrough read off the diagram (2026-10-07 QA crew: tools-only first replies).
  // With no pair of answer chips, the first assumption moves to the end, as
  // the closing question's check (2026-10-08).
  check("silent: the fallback names the title, walks through, and checks the first assumption", silentDiagramNote(f).startsWith(`We drew the ${f.metadata.title}.\n\n1. `) && silentDiagramNote(f).endsWith("\n\nWe assumed both banks settle directly over Lynx. Is that right for you?"), silentDiagramNote(f));
  check("silent: an edit says it updated, with no unrelated assumption", silentDiagramNote(f, "edit") === `We updated ${f.metadata.title}.`);
  f.annotations = [];
  check("silent: no assumption, just the title and the walkthrough", silentDiagramNote(f).startsWith(`We drew the ${f.metadata.title}.\n\n1. `), silentDiagramNote(f));
}

function sse(calls: Array<{ name: string; args: unknown }>, text = ""): string {
  const tc = calls.map((c, index) => ({ index, id: `call_${index}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  const chunks: unknown[] = [];
  if (text) chunks.push({ choices: [{ delta: { content: text }, finish_reason: null }] });
  if (tc.length) chunks.push({ choices: [{ delta: { tool_calls: tc }, finish_reason: null }] });
  chunks.push({ choices: [{ delta: {}, finish_reason: tc.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

async function runMock(req: AgentRequest, script: (round: number) => string) {
  let round = 0;
  const server = createServer((r, res) => {
    round++;
    r.on("data", () => {});
    r.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(script(round));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const events: StreamEvent[] = [];
  const acct = newRunAccounting();
  try {
    await runOpenAI(req, async (e) => void events.push(e), undefined, acct, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "mock-key-not-a-secret",
      heavyModel: "gpt-4.1-mini",
      lightModel: "gpt-4.1-mini",
      reasoningEffort: "low",
    } as never);
  } finally {
    server.close();
  }
  const text = events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
  return { events, text, acct };
}

async function main() {
  // Near-duplicate paragraphs (2026-10-02 live, Jakarta QRIS): one reply said
  // "We drew the IDR 100,000 QRIS purchase..." twice; a decline said the same
  // thing in two paragraphs.
  {
    const a = "We drew the IDR 100,000 QRIS purchase from your Indonesian bank app to the Jakarta merchant.";
    const b = "We drew the IDR 100,000 QRIS purchase from your bank app to the Jakarta merchant, with the issuer, acquirer and the switch between them. Our best guess is that the banks settle net over BI-RTGS. Is the merchant credited before or after interbank settlement?";
    check("dedupe: same opening clause is a near duplicate", nearDuplicateParagraphs(a, b));
    const out = dedupeParagraphs(`${a}\n\n${b}`);
    check("dedupe: keeps the later, more complete paragraph", out === b, out);
    const decline =
      "We can't draw QRIS/BI-FAST as an Indonesian flow from the official material returned, because it doesn't confirm the settlement route.\n\n" +
      "We can't draw QRIS/BI-FAST as an Indonesian flow from the official material returned. We can't reliably map the settlement route, so we haven't drawn it. Want the Pix or UPI QR flow instead?";
    const d = dedupeParagraphs(decline);
    check("dedupe: a decline said twice is said once, question kept", d.split("\n\n").length === 1 && /instead\?$/.test(d), d);
    const qFirst = `${b}\n\nWe drew the IDR 100,000 QRIS purchase from your bank app to the Jakarta merchant, with the issuer, acquirer, the switch between them and the settlement leg in IDR.`;
    check("dedupe: never drops the paragraph holding the question", /settlement\?/.test(dedupeParagraphs(qFirst)) && dedupeParagraphs(qFirst).split("\n\n").length === 1, dedupeParagraphs(qFirst));
    const distinct = "We drew the Interac e-Transfer from your bank to your friend's bank.\n\nThe money settles later between the two banks over Lynx, in CAD. Does your friend use Autodeposit?";
    check("dedupe: two different paragraphs pass through byte for byte", dedupeParagraphs(distinct) === distinct);
    const steps = "1. The customer scans the QR code and approves.\n\n1. The customer scans the QR code and approves the payment.";
    check("dedupe: numbered steps are never compared", dedupeParagraphs(steps) === steps);
    check("dedupe: short paragraphs are never compared", dedupeParagraphs("We drew it.\n\nWe drew it.") === "We drew it.\n\nWe drew it.");
    check("repeats: a paragraph already shown goes", withoutRepeats(a, b) === "", withoutRepeats(a, b));
    const later = `${a} Which fits: a net settlement over BI-RTGS, or a gross one?`;
    check("repeats: ...but its question stays when the reply has not asked it", withoutRepeats(later, a) === "Which fits: a net settlement over BI-RTGS, or a gross one?", withoutRepeats(later, a));
    check("repeats: new prose passes through", withoutRepeats(distinct, a) === distinct);
  }

  // A first turn that says it drew, but drew nothing, then the forced round's
  // own intro: the reader sees the line once (live 2026-10-02, QRIS).
  {
    const flow = seed("interac-etransfer");
    const calls = flowToOps(flow).map(({ op, ...args }) => ({ name: op, args }));
    const line = "We drew the $40 Interac e-Transfer from your bank to your friend's bank.";
    const { text } = await runMock(
      { capability: "generate", prompt: "send $40 by e-Transfer", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) => (round === 1 ? sse([], line) : round === 2 ? sse(calls, `${line} Does your friend use Autodeposit?`) : sse([])),
    );
    check("forced round: a 'We drew' line with nothing drawn is not shown above the real intro", (text.match(/We drew the \$40 Interac/g) ?? []).length === 1, text);
  }

  // A build whose rounds wrote no prose at all (stored 111 and 121).
  {
    const flow = seed("interac-etransfer");
    flow.annotations = [...(flow.annotations ?? []), { id: "a-guess", type: "assumption", targetType: "canvas", text: "Assumes both banks settle directly over Lynx." }] as FlowOfFunds["annotations"];
    const calls = flowToOps(flow).map(({ op, ...args }) => ({ name: op, args }));
    const { text, acct } = await runMock(
      { capability: "generate", prompt: "send $40 by e-Transfer", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) => (round === 1 ? sse(calls) : sse([])),
    );
    check("silent: a wordless build still says what we drew", new RegExp(`^We drew the ${flow.metadata.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`).test(text.trim()), text.slice(0, 160));
    check("silent: the first assumption is in the reply", /We assumed|Scope/.test(text), text.slice(0, 200));
    check("silent: the conversation log matches what the reader saw", acct.responseText.trim().startsWith("We drew"));
  }

  // The intro written in a later, non-closing round (live 2026-10-02, "send
  // money to Kenya from Toronto": round 1 set_metadata alone, the intro with
  // the parties in round 2) is the reply, not dropped narration.
  {
    const flow = seed("interac-etransfer");
    const calls = flowToOps(flow).map(({ op, ...args }) => ({ name: op, args }));
    const meta = calls.filter((c) => c.name === "set_metadata");
    const parties = calls.filter((c) => c.name === "add_swimlane" || c.name === "add_node");
    const legs = calls.filter((c) => c.name === "add_edge");
    const finish = [
      { name: "suggest_followups", args: { followups: [{ prompt: "The recipient uses Autodeposit" }, { prompt: "The recipient accepts it by hand" }] } },
      { name: "set_view", args: { detail: "standard", lens: "money" } },
    ];
    const intro = "We drew the Interac e-Transfer flow. The banks settle later over Lynx.";
    const { text } = await runMock(
      { capability: "generate", prompt: "send $40 by e-Transfer", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) =>
        round === 1 ? sse(meta) : round === 2 ? sse(parties, intro) : round === 3 ? sse(legs, "The legs are in place.") : round === 4 ? sse(finish, "Does the recipient use Autodeposit, or accept it by hand?") : sse([]),
    );
    check("late intro: shown, not dropped as narration", text.trim().startsWith(intro), text.slice(0, 160));
    check("late intro: the closing question follows it", /Autodeposit, or accept it by hand\?$/.test(text.trim()), text);
    check("late intro: build narration from other rounds stays out", !/legs are in place/.test(text), text);
    check("late intro: no fallback note", !/We assumed|Which should it be/.test(text), text);
    // The walkthrough in its own round between the build and the closing
    // (live 2026-10-02, "how does a card tap at a café work").
    const walk = "1. The terminal sends the tap through **Interac** to the cardholder's bank.\n2. The acquirer pays the café.\n3. The banks settle net over **Lynx**.";
    const tap = await runMock(
      { capability: "generate", prompt: "how does an e-Transfer work", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) =>
        round === 1 ? sse([...meta, ...parties], intro) : round === 2 ? sse(legs, walk) : round === 3 ? sse(finish, "Does the recipient use Autodeposit, or accept it by hand?") : sse([]),
    );
    check("walkthrough round: shown between the intro and the question, as a list", tap.text.trim() === `${intro}\n\n${walk}\n\nDoes the recipient use Autodeposit, or accept it by hand?`, JSON.stringify(tap.text));
    // An intro that already asked R1's question gets no restating closing (live
    // 2026-10-02, "ACH payroll to employees": two paragraphs, the same question twice).
    const asked = "You asked for ACH payroll, so we drew the U.S. ACH credit-push version. Employees are credited on the settlement date, while the banks settle their net positions separately across Federal Reserve accounts. Does the employer use next-day ACH or Same Day ACH?";
    const twice = await runMock(
      { capability: "generate", prompt: "ACH payroll to employees", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) => (round === 1 ? sse([...meta, ...parties], asked) : round === 2 ? sse(legs) : round === 3 ? sse(finish, "We drew the U.S. ACH payroll path, with net bank settlement separate from the employees’ credits. Payroll credits can be returned for administrative account errors, not as card-style chargebacks. Does the employer use next-day ACH or Same Day ACH?") : sse([])),
    );
    check("one question: a closing that repeats the asked question is not shown", twice.text.trim() === asked, JSON.stringify(twice.text));
    check("held prose: a numbered list keeps its line breaks", heldProseToShow(walk, "") === walk, heldProseToShow(walk, ""));
    check("hygiene: a generate intro in the future tense reads past", cleanProse("We’ll draw a Canadian-funded remittance to Kenya.") === "We drew a Canadian-funded remittance to Kenya." && cleanProse("We'll draw the cash version if you want it.") === "We'll draw the cash version if you want it.");
  }

  // An edit whose prose narrates in the future tense and leaks a banned phrase.
  {
    const before = seed("interac-etransfer");
    const edge = before.edges[0];
    const { text } = await runMock(
      { capability: "edit", prompt: "rename the first step", history: [], currentFlow: before, viewerRegion: "Canada" },
      (round) =>
        round === 1
          ? sse([{ name: "update_edge", args: { id: edge.id, set: { label: "Sender approves" } } }], "We’ll rename the first step to Sender approves. We’ve kept this at the standard level. Was the sender's bank TD or another bank?")
          : sse([]),
    );
    check("edit stream: future tense becomes past tense", /^We renamed the first step/.test(text.trim()), text);
    check("edit stream: the banned sentence comes off", !/standard level/.test(text), text);
    check("edit stream: the question survives", /\?$/.test(text.trim().split("\n")[0]) || /TD or another bank\?/.test(text), text);
  }

  // -------------------------------------------------------------------------
  // 3. The flag splits out for its chips.
  // -------------------------------------------------------------------------
  {
    const reply = "We drew the Interac Debit flow.\n\nCheck this: The step \"Bilateral settlement\" says ACSS, but Interac e-Transfer settles over Lynx. (1 more under Core mechanics.)\n\nCorrection: Payments Canada operates Lynx.";
    const s = splitTrapFlag(reply);
    check("flag: split finds the Check this paragraph", !!s && s.before === "We drew the Interac Debit flow." && /^Check this:/.test(s.flag) && s.after === "Correction: Payments Canada operates Lynx.", JSON.stringify(s));
    check("flag: the fix prompt carries the one sentence, no tail", flagFixPrompt(s!.sentence) === "Fix: The step \"Bilateral settlement\" says ACSS, but Interac e-Transfer settles over Lynx.", flagFixPrompt(s!.sentence));
    check("flag: a reply with no flag is left whole", splitTrapFlag("We drew it. Check this out.") === null);
  }

  // The fallback question never asks about internal plumbing (Stage 0,
  // 2026-10-04: an FBO payout closed on "direct FedACH participants, or
  // settling through an agent?").
  {
    const ask = (a: string, b: string) => fallbackQuestion({ suggestedFollowups: [{ prompt: a }, { prompt: b }] } as Parameters<typeof fallbackQuestion>[0]);
    check("fallback question: a reader's choice is asked", ask("Bank deposit", "A bKash wallet") === " Which should it be: bank deposit, or a bKash wallet?", ask("Bank deposit", "A bKash wallet"));
    check("fallback question: an agent-vs-direct settlement pair is not asked", ask("Our users' banks settle through an agent", "Our users' banks settle directly") === "");
    check("fallback question: an ACH operator pair is not asked", ask("Use FedACH", "Use EPN") === "");
    check("fallback question: a master account pair is not asked", ask("Our bank has a master account", "It uses a correspondent") === "");
  }

  // -------------------------------------------------------------------------
  // 4. The Edited badge.
  // -------------------------------------------------------------------------
  {
    const ai = { ...seed("interac-etransfer") };
    ai.metadata = { ...ai.metadata, source: "ai-generated" };
    check("badge: a hand edit on an AI-drawn flow reads Edited", withHandEditedSource(ai).metadata.source === "user-edited");
    check("badge: an agent op on an AI-drawn flow stays AI", withEditedSource(ai).metadata.source === "ai-generated");
    const curated = seed("interac-etransfer");
    check("badge: a hand edit on a curated example reads Edited", withHandEditedSource(curated).metadata.source === "user-edited");
    const edited = withHandEditedSource(ai);
    check("badge: already edited is returned as is", withHandEditedSource(edited) === edited);
  }

  // -------------------------------------------------------------------------
  // 5. The prompt carries the rules.
  // -------------------------------------------------------------------------
  {
    const p = SYSTEM_PROMPT_BASE;
    // Stage 1 (2026-10-04): R0 to R6 are principles 3, 8, 9 and 10 (and 7 for hand edits), each with its reason.
    check("prompt: one specific closing question, its two options the first two chips", /8\. \*\*End with one question the reader can act on\.\*\*/.test(p) && /exactly one question/.test(p) && /FIRST two suggest_followups/.test(p));
    check("prompt: best guess on a named choice only", /"our best guess" \(or "we're not sure whether X or Y"\) is said once, about one named choice/.test(p));
    check("prompt: user-edited elements are facts", /7\. \*\*Their edits and their canvas are facts\.\*\*/.test(p) && /metadata\.provenance\\?` is "user-edited"/.test(p));
    check("prompt: pushback both ways, yes or no on are-you-sure", /Pushback both ways/.test(p) && /"Are you sure\?" gets yes or no first/.test(p));
    check("prompt: answer first, short, peer to peer; timing is a time or blank", /9\. \*\*Answer first, then walk it through, short and peer to peer\.\*\*/.test(p) && /a time .* or left out/.test(p));
    check(
      "prompt: hedge once, plain first sentence, at most three concrete notes",
      /10\. \*\*Hedge once, where it belongs\.\*\*/.test(p) && /stacked hedges in the reply/.test(p) && /to three, emitted most relevant first/.test(p) && /never "may vary"/.test(p),
    );
    check("prompt: every principle carries its reason (eleven numbered principles)", Array.from({ length: 11 }, (_, i) => `${i + 1}. **`).every((m) => p.includes(m)) && /Each principle says what we do and why/.test(p));
    check("prompt: banned reply words listed", ["represented", "standard level", "standard detail", "service-dependent", "covered"].every((w) => p.includes(`"${w}"`)));
    check("prompt: one institution, one party", /One institution, one party/.test(p));
    check("prompt: FBO is custody on the sponsor bank, not a box", /FBO account at a sponsor bank is custody on the sponsor bank's box/.test(p));
    // Stage 0 (2026-10-04): intent over fixed defaults, said as principles.
    check(
      "prompt: R1 asks the choice that most changes the answer, never plumbing",
      /the open choice that would most change the diagram or the answer for this person/.test(p) && /Never ask about internal plumbing/.test(p) && !/least sure/.test(p),
    );
    check(
      "prompt: return and exception legs only when asked or when the scenario is a failure",
      /Draw return or exception legs .* only when the person asks about failures, returns, disputes or risk/.test(p) && !/AND the exception\/return path/.test(p) && !/Eight-question check/.test(p),
    );
    check(
      "prompt: a new diagram starts on all (its key mechanism visible), custody or settlement when that is the question, with its reason",
      /A new diagram starts on \`all\`\.\*\* The first view is the first answer they see, and its key mechanism \(principle 11\) must be visible in it/.test(p) &&
        /Start on `custody` instead when they ask where money sits/.test(p) &&
        /on `settlement` when they ask about settlement or finality/.test(p) &&
        !/Start with lens "money" unless/.test(p),
    );
    check("prompt: set_view before suggest_followups, so a split pair keeps the model's view", /then call set_view .* then call suggest_followups LAST/.test(p));
    check(
      "prompt: premise first acknowledges their words, firm only when certain, else \"If you mean X\"",
      /3\. \*\*Premise first\.\*\* When the request rests on something that does not hold/.test(p) &&
        /open with their words, then the correction/.test(p) &&
        /"You asked for an e-Transfer to Bangladesh\./.test(p) &&
        /Be firm only when the fact is certain/.test(p) &&
        /say "If you mean X, \.\.\." and draw X/.test(p),
    );
    check(
      "prompt: a generate answers the question first (never \"We drew\"), walks through in up to four numbered lines matching the arrows, one Worth knowing line; an edit gets no list",
      /The first line answers the question they asked, directly/.test(p) &&
        /never open with "We drew"/.test(p) &&
        /The walkthrough: a numbered list of up to four lines, one short plain sentence each, in the order the money moves, whose numbers match the numbered arrows/.test(p) &&
        /One line that starts "Worth knowing:"/.test(p) &&
        /An edit is one past-tense sentence saying what changed, plus the question, with no list/.test(p),
    );
    check(
      "prompt: principle 11 draws the customer leg plus the one certain mechanism, custody only where certain, deeper layers as chips, with its reason",
      /11\. \*\*Draw the one mechanism that matters, and offer the rest\.\*\*/.test(p) &&
        /plus the ONE mechanism that matters most for that flow and that the knowledge base states as certain/.test(p) &&
        /custody only on a party that certainly holds money between hops/.test(p) &&
        /is a follow-up chip \(principle 8\), not drawn/.test(p) &&
        /The more we draw, the more we can get wrong/.test(p),
    );
    check(
      "prompt: the closing question is the design-partner check-in, and the third chip offers the next layer",
      /the question is also our check-in, design partner to design partner/.test(p) &&
        /the third offers the next layer we did not draw/.test(p) &&
        /The list never ends the reply: the closing question follows it/.test(p),
    );
    check(
      "prompt: ask first only when too open to pick a structure, 2 or 3 standalone options, once",
      /\*\*Ask first, rarely\.\*\*/.test(p) &&
        /names no destination AND no rail or channel \("send money abroad"/.test(p) &&
        /suggest_followups with 2 or 3 options/.test(p) &&
        /at most once per conversation/.test(p),
    );
    check("prompt: \"send money abroad\" is no longer a draw-the-likeliest fork", !/"send money abroad" with no corridor/.test(p));
    check("prompt: no em dashes in the base prompt", !/—/.test(p));
  }

  // -------------------------------------------------------------------------
  // 6. Guided reply.
  // -------------------------------------------------------------------------
  {
    // The new shape passes the hygiene filter byte for byte.
    const lead = premiseNote("e-transfer to Bangladesh")!.lead;
    const guided = `${lead}\n\n1. The sender pays the transfer service by **Interac e-Transfer**.\n2. The service converts CAD to BDT.\n3. Its partner credits the recipient's **bKash** wallet.\n\nDoes the recipient get it in a bKash wallet, or a bank account?`;
    check("guided: acknowledge, correct, walk through and ask survives cleanProse untouched", cleanProse(guided) === guided, cleanProse(guided));
    check("guided: the lead opens with their words", /^You asked for Interac e-Transfer to Bangladesh\. /.test(lead), lead);
    const hedged = "If you mean a Visa Direct payout, we drew the push to the card. The card network carries it.";
    check("guided: an \"If you mean X\" opening is kept", cleanProse(hedged) === hedged);

    // Clarify-first: once per conversation.
    const q = "We need the corridor to pick the payout. Where is the money going?";
    check("clarify: stands on the opening request", proseOnlyReplyStands("send money abroad", q, 2, []) === "clarify");
    check("clarify: a greeting before it does not use it up", proseOnlyReplyStands("send money abroad", q, 2, [{ role: "user", text: "hi" }, { role: "assistant", text: "Hello. What payment would you like to map?" }]) === "clarify");
    check(
      "clarify: never twice; after a payment request in the conversation we draw",
      proseOnlyReplyStands("send money abroad", q, 2, [{ role: "user", text: "send money abroad" }, { role: "assistant", text: q }]) === null,
    );

    const four = [1, 2, 3, 4].map((i) => ({ prompt: `Send money from Canada to place ${i}`, label: `Place ${i}` }));
    const opening = await runMock(
      { capability: "generate", prompt: "send money abroad", history: [], currentFlow: null, viewerRegion: "Canada" },
      () => sse([{ name: "suggest_followups", args: { followups: four } }], q),
    );
    const chips = opening.events.filter((e) => e.type === "followups").flatMap((e) => (e as { followups: unknown[] }).followups);
    check("clarify: the question is shown and nothing is drawn", opening.text.includes("Where is the money going?") && !opening.events.some((e) => e.type === "op"), opening.text);
    check("clarify: at most three option chips", chips.length === 3, `${chips.length} chips`);

    const flow = seed("interac-etransfer");
    const calls = flowToOps(flow).map(({ op, ...args }) => ({ name: op, args }));
    let rounds = 0;
    const second = await runMock(
      { capability: "generate", prompt: "somewhere in Asia", history: [{ role: "user", text: "send money abroad" }, { role: "assistant", text: q }], currentFlow: null, viewerRegion: "Canada" },
      (round) => {
        rounds = round;
        return round === 1 ? sse([{ name: "suggest_followups", args: { followups: four } }], "Which country in Asia?") : round === 2 ? sse(calls, "We drew a Canada to India transfer.") : sse([]);
      },
    );
    check("clarify: a second question in the conversation is replaced by a drawing", rounds >= 2 && second.events.some((e) => e.type === "op") && !second.text.includes("Which country in Asia?"), second.text.slice(0, 120));
  }

  // -------------------------------------------------------------------------
  // 7. Silent ask-first (2026-10-02, pnpm behaviour about 1 in 4): the model
  //    sends the chips but writes no question. We supply the question and
  //    keep the chips; no forced draw, no "couldn't turn this" error.
  // -------------------------------------------------------------------------
  {
    const where = "The destination decides how the money pays out, so we need it first. Where are you sending it?";
    const byPlace = [
      { prompt: "Send money from Canada to India", label: "Canada to India" },
      { prompt: "Send money from Canada to the Philippines", label: "Canada to the Philippines" },
      { prompt: "Send money from Canada to Mexico", label: "Canada to Mexico" },
    ];
    const byChannel = [{ prompt: "Send money from Canada to India by bank deposit" }, { prompt: "Send money from Canada to India for cash pickup" }];
    check("silent clarify: chips by destination ask where", silentClarifyQuestion("send money abroad", "", byPlace) === where);
    check("silent clarify: other chips ask which one", silentClarifyQuestion("send money abroad", "", byChannel) === "Which of these is closest to what you mean?");
    check("silent clarify: not when there is prose", silentClarifyQuestion("send money abroad", "We drew it.", byPlace) === null);
    check("silent clarify: not with one chip", silentClarifyQuestion("send money abroad", "", byPlace.slice(0, 1)) === null);
    check("silent clarify: not when a chip is not a complete request", silentClarifyQuestion("send money abroad", "", [byPlace[0], { prompt: "Show the online version" }]) === null);
    check("silent clarify: never twice in a conversation", silentClarifyQuestion("somewhere in Asia", "", byPlace, [{ role: "user", text: "send money abroad" }]) === null);

    let rounds = 0;
    const silent = await runMock(
      { capability: "generate", prompt: "send money abroad", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) => {
        rounds = round;
        return sse([{ name: "suggest_followups", args: { followups: byPlace } }]);
      },
    );
    const chips = silent.events.filter((e) => e.type === "followups").flatMap((e) => (e as { followups: { prompt: string }[] }).followups);
    const error = silent.events.find((e) => e.type === "error") as { message: string } | undefined;
    check("silent clarify: one round, no forced draw", rounds === 1, `${rounds} rounds`);
    check("silent clarify: the supplied question is shown", silent.text.trim() === where, silent.text);
    check("silent clarify: ends with one question", (silent.text.match(/\?/g) ?? []).length === 1 && silent.text.trim().endsWith("?"));
    check("silent clarify: the chips arrive", chips.length === 3 && chips[0].prompt === byPlace[0].prompt, `${chips.length} chips`);
    check("silent clarify: nothing drawn", !silent.events.some((e) => e.type === "op" || e.type === "flow"));
    check("silent clarify: no error", !error && !/couldn't turn this/i.test(silent.text), error?.message);

    // Once per conversation: the same silent chips after an earlier payment
    // request are not a clarify; the turn is forced to draw.
    const flow = seed("interac-etransfer");
    const calls = flowToOps(flow).map(({ op, ...args }) => ({ name: op, args }));
    let later = 0;
    const again = await runMock(
      { capability: "generate", prompt: "somewhere in Asia", history: [{ role: "user", text: "send money abroad" }, { role: "assistant", text: where }], currentFlow: null, viewerRegion: "Canada" },
      (round) => {
        later = round;
        return round === 1 ? sse([{ name: "suggest_followups", args: { followups: byPlace } }]) : round === 2 ? sse(calls, "We drew a Canada to India transfer.") : sse([]);
      },
    );
    check("silent clarify: a second one in the conversation is drawn instead", later >= 2 && again.events.some((e) => e.type === "op") && !again.text.includes("Where are you sending it?"), again.text.slice(0, 120));
  }

  if (failures) {
    console.log(`\n${failures} design-partner check(s) FAILED`);
    process.exit(1);
  }
  console.log("\nAll design-partner checks passed.");
}

void main();
