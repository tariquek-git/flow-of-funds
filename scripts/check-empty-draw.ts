/**
 * Regression: a generate on an empty canvas draws (2026-09-26). Hermetic: no
 * AI spend, no secrets. The live provider is driven against a loopback mock.
 *
 * The bug: the owner typed a short prompt on the landing page and got no
 * diagram. The model's first turn was prose only (118 output tokens, no tool
 * calls), the loop took that as a finished conversational answer, and the
 * run ended "success" with 0 nodes / 0 edges.
 *
 * The rule checked here:
 *  - an empty-canvas generate whose first turn is prose only gets ONE forced
 *    draw round (tool_choice "required" when the prompt is about payments),
 *    and the question it replaced never reaches the user;
 *  - a decline, a greeting, or a question WITH at least two one-tap options
 *    (suggest_followups, shown as chips) stands, with no forced round;
 *  - a normal draw, an edit, and a prompt with no payment words keep their
 *    old behaviour.
 *
 * Run: tsx scripts/check-empty-draw.ts
 */
import { createServer } from "node:http";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { DECLINE_REPLY, proseOnlyReplyStands, runOpenAI } from "../src/lib/agent/openai";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

type Call = { name: string; args: unknown };
function sse(calls: Call[], text = ""): string {
  const tc = calls.map((c, index) => ({
    index,
    id: `call_${index}`,
    type: "function",
    function: { name: c.name, arguments: JSON.stringify(c.args) },
  }));
  const chunks: unknown[] = [];
  // Prose streams in two chunks, like a real model.
  if (text) {
    const half = Math.ceil(text.length / 2);
    chunks.push({ choices: [{ delta: { content: text.slice(0, half) }, finish_reason: null }] });
    chunks.push({ choices: [{ delta: { content: text.slice(half) }, finish_reason: null }] });
  }
  if (tc.length) chunks.push({ choices: [{ delta: { tool_calls: tc }, finish_reason: null }] });
  chunks.push({
    choices: [{ delta: {}, finish_reason: tc.length ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 1000, completion_tokens: text ? 118 : 100 },
  });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

type Body = { tool_choice?: string; tools?: unknown[]; messages: { role: string; content: unknown }[] };
async function run(req: AgentRequest, script: (round: number) => string) {
  let round = 0;
  const bodies: Body[] = [];
  const server = createServer((r, res) => {
    round++;
    const n = round;
    let raw = "";
    r.on("data", (d) => (raw += d));
    r.on("end", () => {
      bodies.push(JSON.parse(raw) as Body);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(script(n));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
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
    });
  } finally {
    server.close();
  }
  const flow = ([...events].reverse().find((e) => e.type === "flow") as { flow: FlowOfFunds } | undefined)?.flow ?? null;
  const text = events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
  const done = events.find((e) => e.type === "done") as Extract<StreamEvent, { type: "done" }> | undefined;
  const error = events.find((e) => e.type === "error") as { message: string } | undefined;
  const followups = events.filter((e) => e.type === "followups").flatMap((e) => (e as { followups: { prompt: string }[] }).followups);
  const opEvents = events.filter((e) => e.type === "op");
  return { events, bodies, flow, text, done, error, followups, opEvents, acct };
}

// A small, complete flow the mock draws across three rounds.
const PARTIES: Call[] = [
  { name: "set_metadata", args: { title: "Visa card purchase", jurisdiction: ["CA"], primaryRails: ["Visa"], currencies: ["CAD"] } },
  { name: "add_node", args: { id: "holder", type: "endpoint", label: "Cardholder", swimlaneId: "customer" } },
  { name: "add_node", args: { id: "issuer", type: "institution", label: "Issuing bank", swimlaneId: "banking" } },
  { name: "add_node", args: { id: "merchant", type: "endpoint", label: "Merchant", swimlaneId: "merchant" } },
];
const LEGS: Call[] = [
  { name: "add_edge", args: { id: "e1", source: "holder", target: "issuer", type: "funding", rail: "Visa", currency: "CAD", label: "Card charged", layers: ["money"] } },
  { name: "add_edge", args: { id: "e2", source: "issuer", target: "merchant", type: "settlement", rail: "Visa", currency: "CAD", label: "Merchant paid", layers: ["money", "settlement"] } },
];
const FINISH: Call[] = [
  { name: "suggest_followups", args: { followups: [{ prompt: "Show the online version" }, { prompt: "Add the chargeback path" }] } },
  { name: "set_view", args: { detail: "standard", lens: "money" } },
];
const QUESTION = "Which Visa payment do you mean: a card purchase, a Visa Direct payout, or something else?";
const INTRO = "We drew a Canadian Visa card purchase in store; ask for the online version any time.";
const lastUser = (b: Body) => String([...b.messages].reverse().find((m) => m.role === "user")?.content ?? "");

async function main() {
  // -------------------------------------------------------------------------
  // 1. The bug: round 1 is a question with no options. A forced draw round
  //    runs, the diagram lands, and the question is never shown.
  // -------------------------------------------------------------------------
  {
    const r = await run({ capability: "generate", prompt: "visa", history: [], viewerRegion: "Canada" }, (n) =>
      n === 1 ? sse([], QUESTION) : n === 2 ? sse(PARTIES, INTRO) : n === 3 ? sse(LEGS) : sse(FINISH, "Ask us to add the chargeback path."),
    );
    check("text-only first turn: a forced draw round runs", r.bodies.length >= 3, `${r.bodies.length} requests`);
    check("forced round: tool_choice is required (payments prompt)", r.bodies[1]?.tool_choice === "required", String(r.bodies[1]?.tool_choice));
    check("forced round: carries the draw-now instruction", /draw the flow now instead of asking/i.test(lastUser(r.bodies[1] ?? { messages: [] })));
    check("forced round: the unseen reply stays in the model's context", r.bodies[1]?.messages.some((m) => m.role === "assistant" && m.content === QUESTION) ?? false);
    check("rounds after the forced one go back to tool_choice auto", r.bodies.slice(2).every((b) => b.tool_choice === "auto"));
    check("first round: tool_choice auto", r.bodies[0]?.tool_choice === "auto");
    check("the result has nodes", (r.flow?.nodes.length ?? 0) > 0, `${r.flow?.nodes.length ?? 0} nodes`);
    check("the result has edges", (r.flow?.edges.length ?? 0) > 0, `${r.flow?.edges.length ?? 0} edges`);
    check("the replaced question never reaches the user", !r.text.includes("Which Visa payment"), r.text.slice(0, 120));
    check("the forced round's intro (with its assumption) is shown", r.text.startsWith(INTRO), r.text.slice(0, 120));
    check("no fallback line when the forced round wrote its own intro", !r.text.includes("most typical version:"));
    check("no error event", !r.error, r.error?.message);
    check("done diagnostics record the forced draw", r.done?.diagnostics?.forcedDraw === true);
    check("followup chips arrive with the drawn flow", r.followups.length === 2);
  }

  // -------------------------------------------------------------------------
  // 2. An empty first turn (no prose, no calls) is forced to draw too.
  // -------------------------------------------------------------------------
  {
    const r = await run({ capability: "generate", prompt: "etransfer", history: [] }, (n) =>
      n === 1 ? sse([]) : n === 2 ? sse(PARTIES, INTRO) : n === 3 ? sse(LEGS) : sse(FINISH),
    );
    check("empty first turn: forced draw, flow has nodes", (r.flow?.nodes.length ?? 0) > 0 && r.done?.diagnostics?.forcedDraw === true);
    check("empty first turn: no error", !r.error, r.error?.message);
  }

  // -------------------------------------------------------------------------
  // 2b. A prose ANSWER (a definition, no question) is kept above the drawing,
  //     and a forced round that writes no intro still states its assumption.
  // -------------------------------------------------------------------------
  {
    const definition = "Interchange is the fee the merchant's bank pays the cardholder's bank on each card purchase.";
    const r = await run({ capability: "generate", prompt: "what is interchange?", history: [], viewerRegion: "Canada" }, (n) =>
      n === 1 ? sse([], definition) : n === 2 ? sse(PARTIES) : n === 3 ? sse(LEGS) : sse(FINISH),
    );
    check("definition: forced draw, flow has nodes", (r.flow?.nodes.length ?? 0) > 0 && r.done?.diagnostics?.forcedDraw === true);
    check("definition: the answer is kept, first", r.text.startsWith(definition), r.text.slice(0, 80));
    check("definition: the assumption line names what was drawn", r.text.includes("We drew the most typical version: Visa card purchase."), r.text);
    const firstText = r.events.findIndex((e) => e.type === "text");
    const firstOp = r.events.findIndex((e) => e.type === "op");
    check("definition: the answer comes before the drawing", firstText >= 0 && firstText < firstOp);
  }

  // -------------------------------------------------------------------------
  // 3. The forced round is ONE round: if it still draws nothing, its prose
  //    stands and no third attempt is made. A prompt with no payment words
  //    keeps its escape (tool_choice auto).
  // -------------------------------------------------------------------------
  {
    const r = await run({ capability: "generate", prompt: "tell me something interesting about banks", history: [] }, (n) =>
      n === 1 ? sse([], "What would you like to know?") : sse([], "Ask us how a card payment or a payroll run settles and we'll draw it."),
    );
    check("no payment words: the forced round keeps tool_choice auto", r.bodies[1]?.tool_choice === "auto", String(r.bodies[1]?.tool_choice));
    check("no payment words: the forced round offers the escape", /not about moving money at all/i.test(lastUser(r.bodies[1] ?? { messages: [] })));
    check("the forced round runs once (2 requests)", r.bodies.length === 2, `${r.bodies.length} requests`);
    check("its prose is shown, not the replaced question", r.text.includes("payroll run") && !r.text.includes("What would you like"), r.text);
    check("no error when the forced round answers in prose", !r.error, r.error?.message);
  }

  // -------------------------------------------------------------------------
  // 4. Replies that stand: a decline, a greeting, a question with options.
  // -------------------------------------------------------------------------
  {
    const decline = "We don't map SPEI yet. We can draw a SWIFT wire to Mexico with FX instead.";
    const r = await run({ capability: "generate", prompt: "how does a bank transfer in Narnia work", history: [] }, () => sse([], decline));
    check("decline: one round, no forced draw", r.bodies.length === 1 && !r.done?.diagnostics?.forcedDraw, `${r.bodies.length} requests`);
    check("decline: the decline is shown", r.text.includes("We don't map SPEI"));
    check("decline: no error", !r.error, r.error?.message);
  }
  {
    const r = await run({ capability: "generate", prompt: "hello", history: [] }, () => sse([], "Hello. What payment would you like to map?"));
    check("greeting: one round, the reply stands", r.bodies.length === 1 && r.text.startsWith("Hello."), `${r.bodies.length} requests`);
  }
  {
    const options: Call[] = [
      { name: "suggest_followups", args: { followups: [{ prompt: "Draw a Canada to India wire", label: "Canada to India" }, { prompt: "Draw a US to India wire", label: "US to India" }] } },
    ];
    const r = await run({ capability: "generate", prompt: "send money abroad", history: [] }, () => sse(options, "Where is the money going from, Canada or the US?"));
    check("clarify with options: one round, no forced draw", r.bodies.length === 1 && !r.done?.diagnostics?.forcedDraw, `${r.bodies.length} requests`);
    check("clarify with options: the question is shown", r.text.includes("Canada or the US?"));
    check("clarify with options: the options arrive as chips", r.followups.length === 2 && r.followups[0].prompt === "Draw a Canada to India wire");
    check("clarify with options: no op reaches an empty canvas", r.opEvents.length === 0, `${r.opEvents.length} ops`);
    check("clarify with options: no flow and no error", !r.flow && !r.error, r.error?.message);
  }
  {
    // A question WITHOUT options is not a clarify: it is drawn.
    const oneOption: Call[] = [{ name: "suggest_followups", args: { followups: [{ prompt: "Draw a card purchase" }] } }];
    const r = await run({ capability: "generate", prompt: "visa", history: [] }, (n) =>
      n === 1 ? sse(oneOption, QUESTION) : n === 2 ? sse(PARTIES, INTRO) : n === 3 ? sse(LEGS) : sse(FINISH),
    );
    check("a question with one option is still drawn", (r.flow?.nodes.length ?? 0) > 0 && r.done?.diagnostics?.forcedDraw === true);
    check(
      "its held option never reached the client as an op",
      !r.opEvents.some((e) => JSON.stringify(e).includes("Draw a card purchase")),
    );
  }

  // -------------------------------------------------------------------------
  // 5. Old behaviour kept: a normal draw streams its intro before the first
  //    op in one pass, and an edit's prose-only reply is not forced.
  // -------------------------------------------------------------------------
  {
    const r = await run({ capability: "generate", prompt: "visa", history: [] }, (n) =>
      n === 1 ? sse(PARTIES, INTRO) : n === 2 ? sse(LEGS) : sse(FINISH),
    );
    const firstText = r.events.findIndex((e) => e.type === "text");
    const firstOp = r.events.findIndex((e) => e.type === "op");
    check("normal draw: no forced round", !r.done?.diagnostics?.forcedDraw && r.bodies.every((b) => b.tool_choice === "auto"));
    check("normal draw: the intro streams before the first op", firstText >= 0 && firstText < firstOp, `${firstText} < ${firstOp}`);
    check("normal draw: the intro is shown once", r.text.split(INTRO).length === 2);
    check("normal draw: nodes and edges", (r.flow?.nodes.length ?? 0) === 3 && (r.flow?.edges.length ?? 0) === 2);
  }
  {
    const current = structuredClone(FLOW_CATALOG["interac-etransfer"]);
    const r = await run({ capability: "edit", prompt: "is this instant?", history: [], currentFlow: current }, () =>
      sse([], "Yes, the recipient is usually credited within seconds."),
    );
    check("edit: a prose-only reply is not forced to draw", r.bodies.length === 1 && !r.done?.diagnostics?.forcedDraw);
  }

  // -------------------------------------------------------------------------
  // 6. Unit: which prose-only replies stand.
  // -------------------------------------------------------------------------
  check("stands: we don't map", proseOnlyReplyStands("spei", "We don't map SPEI yet.", 0) === "decline");
  check("stands: not something we help with", proseOnlyReplyStands("write a poem about pay", "That's not something we help with. We map how money moves.", 0) === "decline");
  check("stands: fictional", DECLINE_REPLY.test("There's no such rail; the Galactic credit network is fictional."));
  check("stands: greeting", proseOnlyReplyStands("hi there", "Hello. What payment would you like to map?", 0) === "greeting");
  check("forced: 'test payment' is not a greeting", proseOnlyReplyStands("test payment", "What payment would you like to map?", 0) === null);
  check("stands: question with two options", proseOnlyReplyStands("send money abroad", "Canada or the US?", 2) === "clarify");
  check("forced: question with no options", proseOnlyReplyStands("visa", QUESTION, 0) === null);
  check("forced: a definition in prose", proseOnlyReplyStands("what is interchange", "Interchange is the fee the acquirer pays the issuer.", 0) === null);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll empty-canvas draw checks passed.");
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
