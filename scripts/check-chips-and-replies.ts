/**
 * Regression tests for the 2026-10-07 live end-to-end QA (Canada to
 * Philippines remittance, café tap, friend e-Transfer). Offline, no spend.
 *
 *  1. Chips are never dropped for length: a long follow-up gets a short label,
 *     the full prompt is still what is sent, and suggest_followups carries an
 *     optional `label`.
 *  2. A deeper-layer chip ("Show the settlement between the banks") on the
 *     remittance is an edit of THAT diagram, never a new one.
 *  3. The edit reply keeps its what-we-drew sentence and step 1 when the
 *     diagram already says the viewer's country, never leaves an empty "1.",
 *     and "Click any box to see why it's there." appears only on a first generate.
 *  4. The settlement cue (⇄) only on a leg the Settlement lens shows.
 *  5. Loaded, shared and undone diagrams open on All; undo restores the
 *     restored diagram's chips.
 *  6. A deeper-layer chip for a layer already drawn is dropped; the fallback
 *     question reads as one question.
 *  7. A first reply whose model wrote no prose (tools only, QA crew 4 of 18)
 *     still has the walkthrough and the closing question.
 *  8. A tapped deeper-layer chip ("Show the payout settlement") goes out as
 *     an add request for that layer, as an edit; answer chips and typed view
 *     requests are sent as written.
 *  9. The model never opens "full" detail: an agent set_view of "full" lands
 *     as "standard"; the reader's own detail dial still reaches "full".
 * 10. (2026-10-08, live 4261fe2) A tools-only first reply always ends on one
 *     question: from the answer chips, else the main assumption, else the
 *     party paying the money out.
 * 11. (2026-10-08, live 4261fe2) A chip the reader just tapped ("GCash
 *     wallet") never comes back on the next reply; answers that differ stay.
 */
import { CHIP_MAX, chipSend, chipText, pickChips, shortenChip, withoutChosen } from "../src/lib/flows/chipText";
import { edge, makeFlow, node } from "../src/lib/flows/builders";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import type { FlowOfFunds, FollowUp } from "../src/lib/schema/flow";
import { applyOp, parseOp } from "../src/lib/schema/ops";
import { validateFlow } from "../src/lib/schema/validate";
import { FLOW_TOOLS } from "../src/lib/agent/tools";
import { SYSTEM_PROMPT_BASE } from "../src/lib/agent/prompt";
import { drawnLayerChip, finalFollowups, moreRequestObject, viewerMentionGuard } from "../src/lib/agent/premise";
import { cleanProse, createProseFilter, fallbackQuestion, silentDiagramNote, walkthroughFromFlow } from "../src/lib/agent/reply";
import { heldProseToShow, runOpenAI } from "../src/lib/agent/openai";
import { buildViewEvent } from "../src/lib/agent/view";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { isLayerRequest } from "../src/lib/agent/signals";
import { edgeKind, edgeLayers } from "../src/lib/diagram/edgeStyle";
import { DEFAULT_LAYERS, inferCapability, isOwnFollowup, useStudio } from "../src/lib/state/store";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures++;
    console.log(`✗ ${label}${detail ? `\n    ${detail}` : ""}`);
  }
}

// The remittance the QA run drew (10-ph-c-settled.png): the customer legs, the
// payout instruction, and the transfer service's periodic prefund top-up.
const PH_FOLLOWUPS: FollowUp[] = [
  { id: "f1", prompt: "My family gets a bank deposit" },
  { id: "f2", prompt: "My family gets money in a GCash wallet" },
  { id: "f3", prompt: "Show the settlement between the banks" },
];
const ph: FlowOfFunds = makeFlow({
  id: "ph-remit",
  title: "Canada to Philippines Remittance",
  description: "A transfer service pays out in the Philippines from a prefunded PHP float.",
  narrative: "The sender pays the transfer service in CAD; its payout partner pays the family from a prefunded PHP float.",
  jurisdiction: ["CA", "PH"],
  primaryRails: ["Interac e-Transfer", "InstaPay"],
  currencies: ["CAD", "PHP"],
  source: "ai-generated",
  nodes: [
    node({ id: "sender", type: "endpoint", label: "Sender", jurisdiction: "CA" }),
    node({ id: "senderbank", type: "institution", label: "Sender's bank", jurisdiction: "CA", description: "The sender's Canadian bank." }),
    node({ id: "mto", type: "intermediary", label: "Transfer service", jurisdiction: "CA" }),
    node({ id: "partner", type: "institution", label: "Philippine payout partner", jurisdiction: "PH" }),
    node({ id: "recipient", type: "endpoint", label: "Recipient", jurisdiction: "PH" }),
  ],
  edges: [
    edge({ id: "e1", source: "sender", target: "senderbank", type: "transfer", layers: ["money"], rail: "Book transfer", currency: "CAD", label: "Sender funds bank account", ordinal: 1 }),
    edge({ id: "e2", source: "senderbank", target: "mto", type: "funding", layers: ["money"], rail: "Interac e-Transfer", currency: "CAD", label: "CAD pay-in", ordinal: 2 }),
    edge({ id: "e3", source: "mto", target: "partner", type: "notification", layers: ["message"], rail: "API", currency: "PHP", label: "Payout instruction", ordinal: 3 }),
    edge({ id: "e4", source: "partner", target: "recipient", type: "transfer", layers: ["money"], rail: "InstaPay", currency: "PHP", label: "PHP bank deposit", ordinal: 4 }),
    edge({ id: "e5", source: "mto", target: "partner", type: "funding", layers: ["settlement", "money"], rail: "Bank wire (treasury)", currency: "PHP", timing: "Periodic, not per transfer", label: "Top up PHP payout float", ordinal: 5 }),
  ],
  followups: PH_FOLLOWUPS,
});
check("fixture: the remittance validates", validateFlow(ph).ok, JSON.stringify(validateFlow(ph)).slice(0, 300));

// ─── 1. Chips are never dropped for length ─────────────────────────────────
{
  const deeper = chipText({ prompt: "Show the settlement between the banks" });
  check("1: the 37-character deeper-layer chip shows, short", deeper === "Show settlement between banks", String(deeper));
  const cafe = chipText({ prompt: "Show our café taking a debit card" });
  check("1: the 33-character café chip shows, at most 32", !!cafe && cafe.length <= CHIP_MAX, String(cafe));
  for (const prompt of [
    "Show how RTR settlement accounts are funded through Lynx.",
    "Send money from Canada to the Philippines by bank deposit",
    "The recipient collects cash at a pickup agent, not a bank",
    "Supercalifragilisticexpialidociousandmoreandmorewords",
  ]) {
    const t = chipText({ prompt });
    check(`1: a long prompt still gets a chip of at most ${CHIP_MAX}: "${prompt}"`, !!t && t.length <= CHIP_MAX && !/\s(?:the|a|of|to|by)…$/.test(t ?? ""), String(t));
  }
  check("1: a short authored label wins", chipText({ prompt: "Show the settlement between the two banks over Lynx", label: "Settlement between banks" }) === "Settlement between banks");
  check("1: an overlong label falls back to the short prompt", chipText({ prompt: "A bank deposit", label: "The family receives a deposit into their bank account" }) === "A bank deposit");
  check("1: jargon still leaves a chip out", chipText({ prompt: "Render this through the compliance lens." }) === null);
  check("1: shortening keeps a question mark", /\?$/.test(shortenChip("Who holds the customer's money between the pay-in and the payout?")) || /…$/.test(shortenChip("Who holds the customer's money between the pay-in and the payout?")));

  // The two answers and the deeper layer all reach the chip row.
  const picked = pickChips(PH_FOLLOWUPS, (f) => chipText(f), 3).map((c) => c.item.prompt);
  check("1: the two answer chips and the deeper-layer chip all show", picked.length === 3 && picked[2] === "Show the settlement between the banks", JSON.stringify(picked));
  const kept = finalFollowups(PH_FOLLOWUPS, { viewerLeak: null, flow: ph, prompt: "Sending money to family in the Philippines" });
  check("1: finalFollowups keeps all three on the remittance", kept.length === 3, JSON.stringify(kept));

  // suggest_followups carries an optional short label.
  const tool = FLOW_TOOLS.find((t) => t.name === "suggest_followups");
  const items = (tool?.input_schema as { properties: { followups: { items: { properties: Record<string, unknown>; required?: string[] } } } }).properties.followups.items;
  check("1: suggest_followups items have an optional label", !!items.properties.label && !(items.required ?? []).includes("label"), JSON.stringify(items));
  check("1: principle 8 says chips carry a short label", /short label of at most 32 characters/.test(SYSTEM_PROMPT_BASE));
  const op = parseOp("suggest_followups", {
    followups: [
      { prompt: "Show the settlement between the banks", label: "Settlement between banks" },
      { prompt: "A bank deposit", label: "x".repeat(60) },
    ],
  });
  check("1: an overlong label never rejects the whole op", !!op);
  if (op) {
    const next = applyOp(ph, op);
    check("1: a short label is kept, an overlong one dropped", next.suggestedFollowups?.[0].label === "Settlement between banks" && next.suggestedFollowups?.[1].label === undefined, JSON.stringify(next.suggestedFollowups));
    check("1: the flow still validates", validateFlow(next).ok);
  }
}

// ─── 2. A deeper-layer chip edits the diagram on screen ────────────────────
{
  const chip = "Show the settlement between the banks";
  check("2: the deeper chip, typed, is an edit of the remittance", inferCapability(chip, ph) === "edit", inferCapability(chip, ph));
  check("2: the deeper chip, tapped (with the chips on screen), is an edit", inferCapability(chip, ph, PH_FOLLOWUPS) === "edit");
  check("2: isLayerRequest: settlement on a remittance", isLayerRequest(chip, ph));
  for (const p of ["Show how the float gets topped up", "Show who holds the money overnight", "Show the settlement in the Philippines"]) {
    check(`2: a layer of the remittance stays on it (edit or explain): "${p}"`, inferCapability(p, ph) !== "generate", inferCapability(p, ph));
  }
  // A chip the diagram offered is never a new diagram, whatever its words.
  const odd: FollowUp[] = [{ id: "x", prompt: "Show the marketplace payout version" }];
  check("2: a chip with scene-setting words still edits when it is the diagram's own", inferCapability("Show the marketplace payout version", ph, odd) === "edit");
  check("2: isOwnFollowup matches a tapped chip (case and spaces aside)", isOwnFollowup("  show the settlement between the banks ", PH_FOLLOWUPS));
  // The frankenflow guard is unchanged.
  check("2: a different payment still regenerates", inferCapability("Show a US ACH payroll flow", ph) === "generate");
  check("2: no diagram: a chip is a generate", inferCapability(chip, null, PH_FOLLOWUPS) === "generate");
  check("2: an ACH settlement ask on a card flow is a new diagram", inferCapability("Show how ACH settlement works", FLOW_CATALOG["visa-four-party"]) === "generate");
}

// ─── 3. The edit reply keeps its first lines ────────────────────────────────
{
  const history = [
    { role: "user", text: "Sending money to family in the Philippines" },
    { role: "assistant", text: "We drew a remittance..." },
    { role: "user", text: "A bank deposit" },
  ];
  check("3 (repro): without the diagram, GCash pins the Philippines and Canada is a leak", !!viewerMentionGuard("add a GCash wallet payout", "Canada", history));
  check("3: the diagram on screen already says Canada, so it is not a leak", viewerMentionGuard("add a GCash wallet payout", "Canada", history, ph) === null);
  check("3: a fresh Jakarta QRIS ask still guards the viewer's country", !!viewerMentionGuard("a QRIS code at a Jakarta merchant", "Canada", [], null));

  // The QA reply (43-edit / 60-copy-link-toast), as the model wrote it.
  const raw =
    "We drew the GCash payout: the Canadian sender's transfer service now pays the recipient's GCash wallet from its prefunded PHP float. Click any box to see why it's there.\n\n" +
    "1. The sender pays the transfer service in CAD from their Canadian bank.\n" +
    "2. The service instructs its Philippine payout partner.\n" +
    "3. The partner pays the recipient's GCash wallet from its prefunded PHP float.\n" +
    "4. The service periodically tops up that float.\n\n" +
    "Does your family use GCash, or Maya?";
  const leak = /\bcanad\w*/i;
  const noEmpty = (t: string) => !/^[ \t]*\d{1,2}\.[ \t]*$/m.test(t);
  const edited = cleanProse(raw, { edit: true, drop: leak });
  check("3: a dropped list item never leaves an empty \"1.\"", noEmpty(edited), JSON.stringify(edited));
  check("3: \"Click any box to see why\" never on an edit", !/Click any box to see why/i.test(edited), JSON.stringify(edited));
  check("3: the list stays one list, numbered from 1", /^1\. The service[^\n]*\n2\. The partner[^\n]*\n3\. The service/m.test(edited) && !/\n\n\d\./.test(edited.trim()), JSON.stringify(edited));
  const streamed = (opts: Parameters<typeof createProseFilter>[0], size: number) => {
    const f = createProseFilter(opts);
    let out = "";
    for (let i = 0; i < raw.length; i += size) out += f.push(raw.slice(i, i + size));
    return out + f.flush();
  };
  for (const size of [1, 3, 7, 40]) {
    const s = streamed({ edit: true, drop: leak }, size);
    check(`3: streamed in ${size}-char chunks, no empty list item`, noEmpty(s) && !/Click any box to see why/i.test(s), JSON.stringify(s));
  }
  // With the guard off (the fix), the reply keeps its first sentence and step 1.
  const kept = cleanProse(raw, { edit: true, drop: viewerMentionGuard("add a GCash wallet payout", "Canada", history, ph) });
  check("3: with the diagram on screen, the what-we-drew sentence and step 1 survive", /^We drew the GCash payout/.test(kept) && /^1\. The sender pays/m.test(kept), JSON.stringify(kept));
  // Generate: the invitation is kept on a first diagram only.
  check("3: a first generate keeps the invitation", /Click any box to see why it's there\./.test(cleanProse(raw, { invite: true })));
  check("3: a later generate drops the invitation", !/Click any box to see why/.test(cleanProse(raw, { invite: false })));
  check("3: a list marker is never split from its item (held prose)", /^1\. The sender pays/m.test(heldProseToShow(raw, "")), heldProseToShow(raw, ""));
  check("3: an unrelated list passes byte for byte", cleanProse("1. One.\n2. Two.") === "1. One.\n2. Two.");
}

// ─── 4. Step cue and Settlement lens agree ──────────────────────────────────
{
  const e = (id: string) => ph.edges.find((x) => x.id === id)!;
  check("4: the sender's CAD pay-in (funding, money layer) is money ($)", edgeKind(e("e2")) === "money", edgeKind(e("e2")));
  check("4: the prefund top-up (funding, settlement layer) keeps ⇄", edgeKind(e("e5")) === "settlement", edgeKind(e("e5")));
  const cafe = FLOW_CATALOG["visa-four-party"].edges.find((x) => x.id === "e9")!;
  check("4: a merchant payout (funding, money layer) is money ($)", edgeKind(cafe) === "money", edgeKind(cafe));
  const bad: string[] = [];
  for (const f of [ph, ...Object.values(FLOW_CATALOG)]) {
    for (const x of f.edges) if (edgeKind(x) === "settlement" && !edgeLayers(x).includes("settlement")) bad.push(`${f.id}/${x.id}`);
  }
  check("4: every leg with the settlement cue is on the settlement layer", bad.length === 0, bad.join(", "));
}

// ─── 5. Loaded and undone diagrams open on All ──────────────────────────────
{
  check("5: DEFAULT_LAYERS is All", JSON.stringify(DEFAULT_LAYERS) === JSON.stringify(["all"]));
  const st = useStudio.getState();
  st.clear();
  useStudio.getState().loadFlow(FLOW_CATALOG["interac-etransfer"], "Loaded from My flows.");
  check("5: a loaded flow opens on All", JSON.stringify(useStudio.getState().layers) === JSON.stringify(["all"]) && useStudio.getState().lens === "all", JSON.stringify(useStudio.getState().layers));
  const etChips = useStudio.getState().followups.map((f) => f.prompt);
  useStudio.getState().setLens("settlement");
  useStudio.getState().loadFlow(ph, "Shared flow");
  check("5: a shared flow opened in the studio opens on All", useStudio.getState().lens === "all");
  useStudio.setState({ followups: [{ id: "u", prompt: "We fund the transfer by EFT" }] });
  useStudio.getState().setLens("money");
  useStudio.getState().undo();
  check("5: undo opens on All", useStudio.getState().lens === "all" && JSON.stringify(useStudio.getState().layers) === JSON.stringify(["all"]));
  check("6 (P3): undo restores the restored diagram's chips", JSON.stringify(useStudio.getState().followups.map((f) => f.prompt)) === JSON.stringify(etChips), JSON.stringify(useStudio.getState().followups));
  useStudio.getState().clear();
}

// ─── 6. Deeper-layer chips for a layer already drawn; the fallback question ─
{
  const settle = { prompt: "Show the settlement between the banks" };
  const et = FLOW_CATALOG["interac-etransfer"];
  check("6: e-Transfer with Lynx settlement drawn drops the settlement chip", drawnLayerChip(settle, et));
  check("6: the remittance (only a prefund top-up) keeps the settlement chip", !drawnLayerChip(settle, ph));
  check("6: the remittance drops a float top-up chip (already drawn)", drawnLayerChip({ prompt: "Show how the float gets topped up" }, ph));
  check("6: an answer chip is never judged a layer", !drawnLayerChip({ prompt: "Settled over Lynx" }, et));
  const offered = finalFollowups([{ prompt: "By Interac e-Transfer" }, { prompt: "By EFT" }, settle], { viewerLeak: null, flow: et, prompt: "Paying a friend from my bank app" });
  check("6: finalFollowups drops the drawn layer, keeps the two answers", offered.length === 2, JSON.stringify(offered));

  const q = fallbackQuestion({ suggestedFollowups: [
    { id: "a", prompt: "We fund the transfer by Interac e-Transfer" },
    { id: "b", prompt: "We fund the transfer by EFT" },
  ] });
  check("6: the fallback question asks once, in the reader's voice", q === " Do you fund the transfer by Interac e-Transfer, or by EFT?", q);
  const q2 = fallbackQuestion({ suggestedFollowups: [
    { id: "a", prompt: "Pay out to a bank account" },
    { id: "b", prompt: "Pay out to a mobile wallet" },
  ] });
  check("6: a shared opening is said once", q2 === " Which should it be: pay out to a bank account, or to a mobile wallet?", q2);
  const q3 = fallbackQuestion({ suggestedFollowups: [{ id: "a", prompt: "Bank deposit" }, { id: "b", prompt: "A bKash wallet" }] });
  check("6: unrelated options read as before", q3 === " Which should it be: bank deposit, or a bKash wallet?", q3);
}

// ─── 7. A tools-only generate still gets the reply shape ────────────────────
{
  const steps = walkthroughFromFlow(ph);
  check("7: the walkthrough lists the money legs in order, one line each", /^1\. Sender to Sender's bank: Sender funds bank account\.\n2\. Sender's bank to Transfer service: CAD pay-in\.\n/.test(steps), steps);
  check("7: the key mechanism (the prefund top-up) is always a line", /Top up PHP payout float, periodic, not per transfer\./.test(steps), steps);
  check("7: at most four lines, no message legs", steps.split("\n").length <= 4 && !/Payout instruction/.test(steps), steps);
  const note = silentDiagramNote(ph);
  check("7: the silent fallback: what we drew, the walkthrough, then the question", /^We drew the Canada to Philippines remittance\.\n\n1\. /.test(note) && /\?$/.test(note), note);
  const wire = { ...ph, suggestedFollowups: [
    { id: "f1", prompt: "Draw a domestic wire to a person or business at another U.S. bank.", label: "Domestic, another bank" },
    { id: "f2", prompt: "Draw an international wire.", label: "International wire" },
  ] };
  const q = fallbackQuestion(wire);
  check("7: version chips (\"Draw an international wire\") still give the question", q === " Which should it be: a domestic wire to a person or business at another U.S. bank, or an international wire?", q);
  check("7: \"Show a chargeback\" is still a request, not an option", fallbackQuestion({ suggestedFollowups: [{ id: "a", prompt: "Show a chargeback" }, { id: "b", prompt: "Show a refund" }] }) === "");
  const src = readFileSync("src/lib/agent/openai.ts", "utf8");
  check("7: the forced draw no longer forbids the closing question", !/Do not ask a question/.test(src));
}

// ─── 8. A tapped deeper-layer chip asks to ADD the layer ────────────────────
// 2026-10-07 owner decision: "Show the payout settlement" read as a view
// change (set the Settlement lens, "1 of 5 steps shown"); the tap must add the
// missing legs or parties to the diagram on screen.
{
  const payout = chipSend({ prompt: "Show the payout settlement" }, ph);
  check("8: the deeper chip goes out as an add request", payout.prompt === "Add the payout settlement to this diagram: draw the legs and parties it needs, keeping everything already drawn.", payout.prompt);
  check("8: ... as an edit of the diagram on screen", payout.capability === "edit");
  check("8: ... with no \"show\" left to read as a view change", !/\bshow\b/i.test(payout.prompt));
  check("8: ... and it still routes as an edit by its words alone", inferCapability(payout.prompt, ph) === "edit", inferCapability(payout.prompt, ph));
  const float = chipSend({ prompt: "Show the PHP float top-up settlement." }, ph);
  check("8: the float top-up chip adds its legs", float.prompt.startsWith("Add the PHP float top-up settlement to this diagram:") && float.capability === "edit", float.prompt);
  const me = chipSend({ prompt: "Show me who holds the money overnight" }, ph);
  check("8: \"Show me ...\" reads as plain English", me.prompt.startsWith("Add who holds the money overnight to this diagram:"), me.prompt);
  const visa = FLOW_CATALOG["visa-four-party"];
  const cafe = chipSend({ prompt: "Show the settlement between the banks" }, visa);
  check("8: the café's deeper chip adds its legs too", cafe.prompt.startsWith("Add the settlement between the banks to this diagram:") && cafe.capability === "edit", cafe.prompt);

  // Everything else is sent exactly as before.
  for (const prompt of ["Bank deposit", "GCash wallet", "My family gets money in a GCash wallet", "Settled over Lynx", "Acquirer pays the café directly"]) {
    const s = chipSend({ prompt }, ph);
    check(`8: an answer chip is sent as written: "${prompt}"`, s.prompt === prompt && s.capability === undefined, JSON.stringify(s));
  }
  for (const prompt of ["Draw an international wire.", "Show the in-store version", "Show a chargeback"]) {
    const s = chipSend({ prompt }, ph);
    check(`8: a version or other request is sent as written: "${prompt}"`, s.prompt === prompt && s.capability === undefined, JSON.stringify(s));
  }
  check("8: with no diagram a chip is sent as written", chipSend({ prompt: "Show the payout settlement" }, null).prompt === "Show the payout settlement");
  check("8: moreRequestObject: an answer is not a request for more", moreRequestObject("Bank deposit") === null && moreRequestObject("Show") === null);

  // Only a tapped chip is rewritten: what the reader types ("show me only the
  // settlement") goes out as typed, so the model still answers it with
  // set_view; the lens buttons never call the model.
  const dock = readFileSync("src/components/ChatDock.tsx", "utf8");
  check("8: ChatDock sends follow-up chips through chipSend", /const s = chipSend\(f, flow\); void send\(s\.prompt, s\.capability\)/.test(dock));
  check("8: and only follow-up chips", (dock.match(/chipSend\(/g) ?? []).length === 1);
  check("8: a typed view request is unchanged", inferCapability("show me only the settlement", ph) === "edit" && /"just the settlement"[^\n]*VIEW change/.test(SYSTEM_PROMPT_BASE));
}

// ─── 9. Cards stay at name, role and HOLDS after an agent view ──────────────
{
  check("9: an agent set_view of detail \"full\" lands as \"standard\"", buildViewEvent('{"detail":"full","lens":"settlement"}').detail === "standard" && buildViewEvent('{"detail":"full","lens":"settlement"}').lens === "settlement");
  check("9: an agent \"overview\" still applies", buildViewEvent('{"detail":"overview"}').detail === "overview");
  check("9: an agent \"standard\" still applies", buildViewEvent('{"detail":"standard"}').detail === "standard");
  useStudio.getState().setDetail("full");
  check("9: the reader's detail dial still reaches \"full\"", useStudio.getState().detail === "full", useStudio.getState().detail);
  useStudio.getState().setDetail("standard");
}

// ─── 10. A tools-only first reply always ends on one question ──────────────
// Live 2026-10-07 (4261fe2), "Sending money to family in the Philippines":
// the model called tools in every round, wrote no prose and offered no answer
// chips, so the fallback ended on the walkthrough with no question.
{
  const endsOnOneQuestion = (t: string) => /\?$/.test(t) && (t.match(/\?/g) ?? []).length === 1;
  // 1. From the model's answer chips.
  const byChips = silentDiagramNote({ ...ph, suggestedFollowups: [{ id: "a", prompt: "Bank deposit" }, { id: "b", prompt: "GCash wallet" }] });
  check("10: chips: the fallback asks the chips' question", byChips.endsWith("\n\nWhich should it be: bank deposit, or GCash wallet?") && endsOnOneQuestion(byChips), byChips);
  // 2. No answer chips: the flow's main assumption, checked with the reader.
  const assumed = { ...ph, suggestedFollowups: [{ id: "c", prompt: "Show the settlement between the banks" }], annotations: [{ id: "as1", type: "assumption" as const, targetType: "edge" as const, targetId: "e4", text: "Assumes a bank deposit payout over InstaPay" }] };
  const byAssumption = silentDiagramNote(assumed);
  check("10: assumption: the fallback ends by checking the main assumption", byAssumption.endsWith("\n\nWe assumed a bank deposit payout over InstaPay. Is that right for you?") && endsOnOneQuestion(byAssumption), byAssumption);
  check("10: assumption: said once, at the end, not also after the title", byAssumption.startsWith("We drew the Canada to Philippines remittance.\n\n1. ") && (byAssumption.match(/We assumed/g) ?? []).length === 1, byAssumption);
  // 3. No chips, no assumption: the party paying the money out.
  const bare = { ...ph, suggestedFollowups: [], annotations: [] };
  const byParty = silentDiagramNote(bare);
  check("10: party: the fallback asks about the party paying out", byParty.endsWith("\n\nWho pays the money out in your case: Philippine payout partner, as drawn, or someone else?") && endsOnOneQuestion(byParty), byParty);
  // The live reply, before and after.
  const live = { ...bare, metadata: { ...ph.metadata, title: "Remittance to the Philippines" } };
  console.log(`    live fallback now: ${JSON.stringify(silentDiagramNote(live))}`);
  // An edit asks only its chips' question (its assumptions are rarely about the change).
  check("10: an edit's backstop keeps to the chips' question", fallbackQuestion(assumed, { chipsOnly: true }) === "" && fallbackQuestion(assumed) !== "");
  // Plumbing chips are still never asked; the fallback moves on to the assumption.
  const plumbing = { ...assumed, suggestedFollowups: [{ id: "p1", prompt: "Use FedACH" }, { id: "p2", prompt: "Use EPN" }] };
  check("10: plumbing chips are skipped for the assumption check", fallbackQuestion(plumbing) === " We assumed a bank deposit payout over InstaPay. Is that right for you?", fallbackQuestion(plumbing));
}

// ─── 11. A chip already chosen does not come back ──────────────────────────
// Live 2026-10-07 (4261fe2): after tapping "GCash wallet", the next reply
// offered "GCash wallet" again beside "Bank deposit" and "Explain simply".
{
  const next: FollowUp[] = [
    { id: "n1", prompt: "GCash wallet" },
    { id: "n2", prompt: "Bank deposit" },
    { id: "n3", prompt: "Show the settlement between the banks" },
  ];
  const kept = withoutChosen(next, "GCash wallet").map((f) => f.prompt);
  check("11: the tapped chip is dropped", !kept.includes("GCash wallet"), JSON.stringify(kept));
  check("11: answer chips that differ survive", JSON.stringify(kept) === JSON.stringify(["Bank deposit", "Show the settlement between the banks"]), JSON.stringify(kept));
  check("11: matched as the chip row shows it (case, spacing, full stop)", withoutChosen([{ id: "x", prompt: "gcash  wallet." }], "GCash wallet").length === 0);
  // A tapped chip sends its prompt; its label is recognised through the chips on screen.
  const onScreen: FollowUp[] = [
    { id: "o1", prompt: "My family gets money in a GCash wallet", label: "GCash wallet" },
    { id: "o2", prompt: "My family gets a bank deposit", label: "Bank deposit" },
  ];
  const relabelled: FollowUp[] = [
    { id: "r1", prompt: "My family uses a GCash wallet", label: "GCash wallet" },
    { id: "r2", prompt: "My family gets a bank deposit instead", label: "Bank deposit" },
  ];
  const kept2 = withoutChosen(relabelled, "My family gets money in a GCash wallet", onScreen).map((f) => f.label);
  check("11: a re-offered chip with the tapped chip's label is dropped", JSON.stringify(kept2) === JSON.stringify(["Bank deposit"]), JSON.stringify(kept2));
  check("11: two answers sharing a cut chip head are not confused", withoutChosen([{ id: "y", prompt: "My family gets money in a bank account today" }], "My family gets money in a GCash wallet today").length === 1);
  check("11: nothing sent, nothing dropped", withoutChosen(next, "  ").length === 3);
  const src = readFileSync("src/lib/agent/openai.ts", "utf8");
  check("11: both places that emit follow-ups drop the chosen chip", (src.match(/withoutChosen\(/g) ?? []).length === 2);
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
  return (await runMockEvents(req, script)).text;
}

async function runMockEvents(req: AgentRequest, script: (round: number) => string) {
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
  return { events, text: events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("") };
}

const nodeArgs = (n: FlowOfFunds["nodes"][number]) => ({ id: n.id, type: n.type, label: n.label, jurisdiction: n.jurisdiction, description: n.description });
const edgeArgs = (e: FlowOfFunds["edges"][number]) => ({ id: e.id, source: e.source, target: e.target, type: e.type, layers: e.layers, rail: e.rail, currency: e.currency, label: e.label, timing: e.timing, ordinal: e.ordinal });

async function main() {
  // 7, end to end: the model calls tools only, in every round, and writes nothing.
  const silent = await runMock(
    { capability: "generate", prompt: "Sending money to family in the Philippines", history: [], currentFlow: null, viewerRegion: "Canada" },
    (round) =>
      round === 1
        ? sse([{ name: "set_metadata", args: { title: "Canada to Philippines Remittance", jurisdiction: ["CA", "PH"], primaryRails: ["Interac e-Transfer", "InstaPay"], currencies: ["CAD", "PHP"] } }, ...ph.nodes.map((n) => ({ name: "add_node", args: nodeArgs(n) }))])
        : round === 2
          ? sse(ph.edges.map((e) => ({ name: "add_edge", args: edgeArgs(e) })))
          : sse([{ name: "set_view", args: { lens: "all", detail: "standard" } }, { name: "suggest_followups", args: { followups: PH_FOLLOWUPS.map((f) => ({ prompt: f.prompt })) } }]),
  );
  check("7 (mock run): a tools-only generate reply has a numbered walkthrough", /^1\. /m.test(silent) && /^2\. /m.test(silent), JSON.stringify(silent));
  check("7 (mock run): and ends on the closing question", /\?\s*$/.test(silent.trim()), JSON.stringify(silent));

  // 10, end to end: the live case, tools only and no answer chips. With the
  // model's assumption note, the reply checks it; with none, it asks who pays out.
  for (const withNote of [true, false]) {
    const reply = await runMock(
      { capability: "generate", prompt: "Sending money to family in the Philippines", history: [], currentFlow: null, viewerRegion: "Canada" },
      (round) =>
        round === 1
          ? sse([{ name: "set_metadata", args: { title: "Remittance to the Philippines", jurisdiction: ["CA", "PH"], primaryRails: ["Interac e-Transfer", "InstaPay"], currencies: ["CAD", "PHP"] } }, ...ph.nodes.map((n) => ({ name: "add_node", args: nodeArgs(n) }))])
          : round === 2
            ? sse([
                ...ph.edges.map((e) => ({ name: "add_edge", args: edgeArgs(e) })),
                ...(withNote ? [{ name: "add_annotation", args: { id: "as1", type: "assumption", targetType: "edge", targetId: "e4", text: "Assumes a bank deposit payout over InstaPay" } }] : []),
              ])
            : sse([{ name: "set_view", args: { lens: "all", detail: "standard" } }]),
    );
    const want = withNote ? /We assumed a bank deposit payout over InstaPay\. Is that right for you\?$/ : /Who pays the money out in your case: Philippine payout partner, as drawn, or someone else\?$/;
    check(`10 (mock run): a tools-only reply with no answer chips ends on one question (${withNote ? "the assumption" : "the payout party"})`, want.test(reply.trim()) && (reply.match(/\?/g) ?? []).length === 1, JSON.stringify(reply));
  }

  // 11, end to end: the reader tapped "GCash wallet"; the edit's model offers it again.
  const tapped = await runMockEvents(
    {
      capability: "edit",
      prompt: "GCash wallet",
      history: [{ role: "user", text: "Sending money to family in the Philippines" }, { role: "assistant", text: "We drew the remittance." }],
      currentFlow: { ...ph, suggestedFollowups: [{ id: "g", prompt: "GCash wallet" }, { id: "b", prompt: "Bank deposit" }] },
      viewerRegion: "Canada",
    },
    (round) =>
      round === 1
        ? sse([{ name: "update_edge", args: { id: "e4", set: { label: "PHP GCash wallet payout" } } }], "We switched the payout to a GCash wallet.")
        : sse([{ name: "suggest_followups", args: { followups: [{ prompt: "GCash wallet" }, { prompt: "Bank deposit" }] } }]),
  );
  const offered = tapped.events.filter((e) => e.type === "followups").flatMap((e) => (e as { followups: FollowUp[] }).followups.map((f) => f.prompt));
  check("11 (mock run): the tapped chip does not come back; the other answer stays", JSON.stringify(offered) === JSON.stringify(["Bank deposit"]), JSON.stringify(offered));

  // 3, end to end: the edit reply as the QA run's model wrote it.
  const garbled =
    "We added a GCash payout: the Canadian sender's transfer service now pays the recipient's GCash wallet. Click any box to see why it's there.\n\n" +
    "1. The sender pays the transfer service in CAD from their Canadian bank.\n2. The partner pays the recipient's GCash wallet from its PHP float.\n\nDoes your family use GCash, or Maya?";
  const edited = await runMock(
    {
      capability: "edit",
      prompt: "add a GCash wallet payout",
      history: [{ role: "user", text: "Sending money to family in the Philippines" }, { role: "assistant", text: "We drew the remittance." }],
      currentFlow: ph,
      viewerRegion: "Canada",
    },
    (round) =>
      round === 1
        ? sse([{ name: "update_edge", args: { id: "e4", set: { label: "PHP GCash wallet payout" } } }], garbled)
        : sse([{ name: "set_view", args: { lens: "all" } }, { name: "suggest_followups", args: { followups: [{ prompt: "My family uses GCash" }, { prompt: "My family uses Maya" }] } }]),
  );
  check("3 (mock run): the edit reply keeps its what-changed sentence", /^We added a GCash payout/.test(edited.trim()), JSON.stringify(edited));
  check("3 (mock run): no empty list item, step 1 kept", !/^[ \t]*\d{1,2}\.[ \t]*$/m.test(edited) && /^1\. The sender pays/m.test(edited), JSON.stringify(edited));
  check("3 (mock run): no first-diagram invitation on an edit", !/Click any box to see why/.test(edited), JSON.stringify(edited));

  if (failures) {
    console.log(`\n${failures} e2e-fix check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll e2e-fix checks passed.");
}

void main();
