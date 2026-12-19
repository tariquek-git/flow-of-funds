/**
 * Regression: a stalled or runaway model round recovers on the fallback model
 * in seconds instead of burning the 120s round limit (2026-10-07). Hermetic:
 * no AI spend, no secrets. The live provider runs against a loopback mock that
 * answers per requested model.
 *
 * The two production failures:
 *  - stall: an edit's round 1 sent one reasoning delta at 4.8s and then no
 *    visible token for 120s (rounds[1].ttftMs = -1); the round limit ended the
 *    turn with "The build stopped early". An identical retry took ~30s.
 *  - runaway: a generate streamed ~20k output tokens of broken tool-call JSON
 *    and timed out.
 *
 * Checked here:
 *  - stall on the primary -> the round is retried once on the fallback, the
 *    conversation is resent unchanged, earlier rounds' ops stay, the rest of
 *    the turn stays on the fallback, and the whole turn is bounded;
 *  - runaway on the primary -> the ops it applied before the cap stay (no
 *    duplicates), they go back to the fallback as handled calls with a
 *    carry-on note, and the fallback finishes the flow;
 *  - the fallback stalling too ends the round (bounded, calm retryable error);
 *  - with no fallback, a runaway still stops at the cap;
 *  - the aborted attempt counts toward spend;
 *  - diagnostics record why and which model answered; the log line is
 *    content-free;
 *  - a connection drop on the primary before anything was shown or applied
 *    -> retried once on the fallback (no duplicated text); a drop on both
 *    still surfaces; a drop after ops or after shown prose is not retried;
 *  - a healthy run never touches the fallback.
 *
 * Run: tsx scripts/check-model-fallback.ts
 */
import { createServer, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { ROUND_OUTPUT_TOKEN_CAP, runOpenAI, STALL_FIRST_TOKEN_MS } from "../src/lib/agent/openai";
import { realUsdOf } from "../src/lib/agent/cost";
import { timeoutCopy } from "../src/lib/agent/providerError";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

const PRIMARY = "openai/gpt-6-luna";
const FALLBACK = "anthropic/claude-haiku-4.5";

type Call = { name: string; args: unknown };
const chunk = (c: unknown) => `data: ${JSON.stringify(c)}\n\n`;
const toolChunk = (calls: Call[], from = 0) =>
  chunk({
    choices: [
      {
        delta: {
          tool_calls: calls.map((c, i) => ({
            index: from + i,
            id: `call_${from + i}`,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.args) },
          })),
        },
        finish_reason: null,
      },
    ],
  });
const textChunk = (text: string) => chunk({ choices: [{ delta: { content: text }, finish_reason: null }] });
const reasoningChunk = (text: string) => chunk({ choices: [{ delta: { reasoning: text }, finish_reason: null }] });
const endChunk = (reason: string, model: string) =>
  chunk({ model, choices: [{ delta: {}, finish_reason: reason }], usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.001 } }) + "data: [DONE]\n\n";

/** What the mock does for one request. */
type Behaviour =
  | { kind: "stall"; head: string } // sends `head`, then keepalive comments forever
  | { kind: "runaway"; head: string } // sends `head`, then endless tool-call argument junk
  | { kind: "full"; body: string } // a complete stream
  | { kind: "drop"; head: string }; // sends `head`, then destroys the socket

const PARTIES: Call[] = [
  { name: "set_metadata", args: { title: "Canada to the Philippines remittance", jurisdiction: ["CA", "PH"], primaryRails: ["InstaPay"], currencies: ["CAD", "PHP"] } },
  { name: "add_node", args: { id: "sender", type: "endpoint", label: "Sender", swimlaneId: "customer" } },
  { name: "add_node", args: { id: "service", type: "institution", label: "Transfer service", swimlaneId: "banking" } },
  { name: "add_node", args: { id: "partner", type: "institution", label: "Payout partner", swimlaneId: "banking" } },
  { name: "add_node", args: { id: "recipient", type: "endpoint", label: "Recipient", swimlaneId: "customer" } },
];
const LEGS: Call[] = [
  { name: "add_edge", args: { id: "e1", source: "sender", target: "service", type: "transfer", rail: "Book transfer", currency: "CAD", label: "Sender pays", layers: ["money"] } },
  { name: "add_edge", args: { id: "e2", source: "service", target: "partner", type: "settlement", rail: "Book transfer", currency: "PHP", label: "Partner prefunded", layers: ["money", "settlement"] } },
  { name: "add_edge", args: { id: "e3", source: "partner", target: "recipient", type: "transfer", rail: "InstaPay", currency: "PHP", label: "Recipient credited", layers: ["money"] } },
];
const FINISH: Call[] = [
  { name: "suggest_followups", args: { followups: [{ prompt: "Show the cash pickup version" }, { prompt: "Add the FX fee" }] } },
  { name: "set_view", args: { detail: "standard", lens: "money" } },
];
const WALLET: Call[] = [
  { name: "add_node", args: { id: "gcash", type: "institution", label: "GCash wallet", swimlaneId: "banking" } },
  { name: "add_edge", args: { id: "e4", source: "partner", target: "gcash", type: "transfer", rail: "InstaPay", currency: "PHP", label: "Wallet credited", layers: ["money"] } },
];

type Req = { model: string; messages: { role: string; content: unknown; tool_calls?: { id: string; function: { name: string } }[] }[]; reasoning_effort?: string };

async function run(
  req: AgentRequest,
  script: (n: { primary: number; fallback: number; model: string }) => Behaviour,
  env: Record<string, string>,
  fallbackModel: string | null = FALLBACK,
) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const timers = new Set<NodeJS.Timeout>();
  const count = { primary: 0, fallback: 0 };
  const bodies: Req[] = [];
  const server = createServer((r, res: ServerResponse) => {
    let raw = "";
    r.on("data", (d) => (raw += d));
    r.on("end", () => {
      const body = JSON.parse(raw) as Req;
      bodies.push(body);
      if (body.model === FALLBACK) count.fallback++;
      else count.primary++;
      const b = script({ ...count, model: body.model });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (b.kind === "full") {
        res.end(b.body);
        return;
      }
      if (b.kind === "drop") {
        res.write(b.head, () => setTimeout(() => res.socket?.destroy(), 50));
        return;
      }
      res.write(b.head);
      const t = setInterval(() => {
        if (b.kind === "stall") res.write(": OPENROUTER PROCESSING\n\n");
        else res.write(chunk({ choices: [{ delta: { tool_calls: [{ index: 9, function: { arguments: '{"nodes":[{"id":"x","label":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"},' } }] }, finish_reason: null }] }));
      }, 5);
      timers.add(t);
      res.on("close", () => clearInterval(t));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  const events: StreamEvent[] = [];
  const logs: string[] = [];
  const origWarn = console.warn;
  const origLog = console.log;
  console.warn = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  const acct = newRunAccounting();
  const started = Date.now();
  let thrown: unknown = null;
  try {
    await runOpenAI(req, async (e) => void events.push(e), undefined, acct, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "mock-key-not-a-secret",
      heavyModel: PRIMARY,
      lightModel: PRIMARY,
      reasoningEffort: "low",
      fallbackModel,
    });
  } catch (error) {
    thrown = error;
  } finally {
    console.warn = origWarn;
    console.log = origLog;
    for (const t of timers) clearInterval(t);
    server.closeAllConnections();
    server.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const ms = Date.now() - started;
  const flow = ([...events].reverse().find((e) => e.type === "flow") as { flow: FlowOfFunds } | undefined)?.flow ?? null;
  const text = events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
  const done = events.find((e) => e.type === "done") as Extract<StreamEvent, { type: "done" }> | undefined;
  const errors = events.filter((e) => e.type === "error") as Extract<StreamEvent, { type: "error" }>[];
  const opIds = events.filter((e) => e.type === "op").map((e) => JSON.stringify((e as { op: unknown }).op));
  const fallbackLog = logs.find((l) => l.includes('"evt":"agent_fallback"')) ?? null;
  const timeoutLog = logs.find((l) => l.includes('"evt":"agent_timeout"')) ?? null;
  return { events, flow, text, done, errors, opIds, acct, ms, thrown, bodies, count, fallbackLog, timeoutLog };
}

const generate: AgentRequest = { capability: "generate", prompt: "Send money from Canada to the Philippines (marker-k3v)", history: [], currentFlow: null, selected: null };
// Short limits so the suite runs in seconds. The round and first-token limits
// stay long, so only the stall deadline and the output cap can fire.
const FAST = { FOF_AGENT_STALL_MS: "300", FOF_AGENT_ROUND_OUTPUT_TOKENS: "500", FOF_AGENT_FIRST_TOKEN_MS: "20000", FOF_AGENT_ROUND_MS: "20000", FOF_AGENT_TURN_DEADLINE_MS: "60000" };
const full = (body: string): Behaviour => ({ kind: "full", body });

async function main() {
  check("stall deadline is 25s", STALL_FIRST_TOKEN_MS === 25_000);
  check("round output cap is a few times normal round output (150-1,600 tokens)", ROUND_OUTPUT_TOKEN_CAP >= 3 * 1_600 && ROUND_OUTPUT_TOKEN_CAP <= 10_000, String(ROUND_OUTPUT_TOKEN_CAP));

  // A healthy generate (also the canvas the edit cases start from).
  const healthy = await run(
    generate,
    ({ primary }) =>
      primary === 1
        ? full(textChunk("We drew a Canada-to-Philippines remittance.") + toolChunk(PARTIES) + endChunk("tool_calls", PRIMARY))
        : primary === 2
          ? full(toolChunk(LEGS) + endChunk("tool_calls", PRIMARY))
          : full(toolChunk(FINISH) + endChunk("tool_calls", PRIMARY)),
    FAST,
  );
  check("healthy: draws the flow on the primary only", (healthy.flow?.edges.length ?? 0) === 3 && healthy.count.fallback === 0, `${healthy.count.fallback} fallback requests`);
  check("healthy: no fallback in diagnostics", healthy.done?.diagnostics?.fallbackReason === undefined && !healthy.fallbackLog);
  check("healthy: no error", healthy.errors.length === 0 && healthy.thrown === null, JSON.stringify(healthy.errors));
  const canvas = healthy.flow!;

  // 1. The incident: an edit whose round 1 sends a reasoning delta and then
  //    nothing visible. Round 0 applied an op on the primary.
  {
    const edit: AgentRequest = { capability: "edit", prompt: "add a GCash wallet payout", history: [], currentFlow: canvas, selected: null };
    const r = await run(
      edit,
      ({ primary, model }) =>
        model === FALLBACK
          ? full(textChunk("Added a GCash wallet payout.") + endChunk("stop", FALLBACK))
          : primary === 1
            ? full(toolChunk(WALLET) + endChunk("tool_calls", PRIMARY))
            : { kind: "stall", head: reasoningChunk("Thinking about the wallet leg.") },
      FAST,
    );
    const stalled = r.bodies[1];
    const retry = r.bodies[2];
    check("stall: one retry, on the fallback", r.count.primary === 2 && r.count.fallback === 1, JSON.stringify(r.count));
    check("stall: bounded (stall deadline + retry, not the round limit)", r.ms < 3000, `${r.ms}ms`);
    check("stall: no timeout, no error", r.acct.timedOut === undefined && r.errors.length === 0 && r.thrown === null, JSON.stringify(r.errors));
    check("stall: reasoning alone did not count as a first token", !!r.fallbackLog && JSON.parse(r.fallbackLog).reason === "stall");
    check(
      "stall: the conversation is resent unchanged",
      !!stalled && !!retry && JSON.stringify(stalled.messages) === JSON.stringify(retry.messages),
      `${stalled?.messages.length} vs ${retry?.messages.length} messages`,
    );
    check("stall: the retry names only the fallback and sends no reasoning_effort", retry?.model === FALLBACK && retry?.reasoning_effort === undefined);
    check("stall: round 0's ops are kept", (r.flow?.nodes ?? []).some((n) => n.id === "gcash") && (r.flow?.edges ?? []).some((e) => e.id === "e4"), (r.flow?.nodes ?? []).map((n) => n.id).join(","));
    check("stall: the canvas before the edit is kept", (r.flow?.edges.length ?? 0) === 4, `${r.flow?.edges.length ?? 0} edges`);
    check(
      "stall: diagnostics record why, where and who answered",
      r.done?.diagnostics?.fallbackReason === "stall" && r.done?.diagnostics?.fallbackRound === 1 && r.done?.diagnostics?.fallbackModel === FALLBACK,
      JSON.stringify(r.done?.diagnostics),
    );
    check("stall: billed at the pricier model of the two", r.done?.model === FALLBACK, String(r.done?.model));
    check("stall: no 'stopped early' caveat", !/stopped early/i.test(r.text), r.text.slice(-160));
    check("stall: fallback log is content-free", !!r.fallbackLog && !/GCash|marker-k3v|wallet/i.test(r.fallbackLog), r.fallbackLog ?? "");
    // The aborted attempt counts toward spend: an estimate of the whole
    // request, and the exact OpenRouter cost reads as unknown so the route
    // bills the estimate.
    check("stall: the aborted attempt is charged", r.acct.usage.input > 2 * 1000 + 1000, String(r.acct.usage.input));
    check("stall: exact cost read as incomplete (estimate is billed)", realUsdOf(r.acct.real) === null, JSON.stringify(r.acct.real));
  }

  // 2. Stall on round 0 of a generate, with nothing drawn yet: the fallback
  //    draws everything, and later rounds stay on it.
  {
    const r = await run(
      generate,
      ({ fallback, model }) =>
        model !== FALLBACK
          ? { kind: "stall", head: "" }
          : fallback === 1
            ? full(textChunk("We drew a Canada-to-Philippines remittance.") + toolChunk(PARTIES) + endChunk("tool_calls", FALLBACK))
            : fallback === 2
              ? full(toolChunk(LEGS) + endChunk("tool_calls", FALLBACK))
              : full(toolChunk(FINISH) + endChunk("tool_calls", FALLBACK)),
      FAST,
    );
    check("stall on round 0: the fallback finishes the turn", (r.flow?.edges.length ?? 0) === 3 && r.errors.length === 0, `${r.flow?.edges.length ?? 0} edges`);
    check("stall on round 0: one primary attempt, later rounds on the fallback", r.count.primary === 1 && r.count.fallback === 3, JSON.stringify(r.count));
    check("stall on round 0: the intro is shown once", (r.text.match(/We drew a Canada-to-Philippines remittance/g) ?? []).length === 1, r.text.slice(0, 200));
  }

  // 3. Runaway: the primary draws the parties, then streams endless broken
  //    tool-call JSON. The parties stay; the fallback draws the rest.
  {
    const r = await run(
      generate,
      ({ fallback, model }) =>
        model !== FALLBACK
          ? { kind: "runaway", head: textChunk("We drew a Canada-to-Philippines remittance.") + toolChunk(PARTIES) }
          : fallback === 1
            ? full(toolChunk(LEGS) + endChunk("tool_calls", FALLBACK))
            : full(toolChunk(FINISH) + endChunk("tool_calls", FALLBACK)),
      FAST,
    );
    const retry = r.bodies[1];
    const msgs = retry?.messages ?? [];
    const replayed = msgs.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
    check("runaway: retried once on the fallback", r.count.primary === 1 && r.count.fallback === 2, JSON.stringify(r.count));
    check("runaway: bounded", r.ms < 3000, `${r.ms}ms`);
    check("runaway: diagnostics say runaway", r.done?.diagnostics?.fallbackReason === "runaway" && r.done?.diagnostics?.fallbackRound === 0, JSON.stringify(r.done?.diagnostics));
    check("runaway: the parties drawn before the cap are kept", ["sender", "service", "partner", "recipient"].every((id) => (r.flow?.nodes ?? []).some((n) => n.id === id)));
    check("runaway: the fallback's legs complete the flow", (r.flow?.edges.length ?? 0) === 3 && r.errors.length === 0, `${r.flow?.edges.length ?? 0} edges, ${JSON.stringify(r.errors)}`);
    check("runaway: no op is sent twice", r.opIds.length > 0 && new Set(r.opIds).size === r.opIds.length, `${r.opIds.length} ops`);
    check(
      "runaway: the applied calls go back as handled calls with their results",
      !!replayed && replayed.tool_calls!.length === PARTIES.length && msgs.filter((m) => m.role === "tool").length === PARTIES.length,
      `${replayed?.tool_calls?.length ?? 0} calls`,
    );
    check("runaway: the half-streamed junk call is not replayed", !!replayed && !replayed.tool_calls!.some((c) => c.id === "call_9"));
    check("runaway: a carry-on note follows", msgs.at(-1)?.role === "user" && /cut off/i.test(String(msgs.at(-1)?.content)));
    check("runaway: the intro is shown once", (r.text.match(/We drew a Canada-to-Philippines remittance/g) ?? []).length === 1, r.text.slice(0, 200));
    check("runaway: the streamed output counts toward spend", r.acct.usage.output > 2 * 100 + 400, String(r.acct.usage.output));
  }

  // 4. The fallback stalls too: the round ends, bounded, with the calm copy.
  {
    const r = await run(generate, () => ({ kind: "stall", head: "" }), FAST);
    check("both stall: one retry only", r.count.primary === 1 && r.count.fallback === 1, JSON.stringify(r.count));
    check("both stall: bounded by two stall deadlines", r.ms < 2000, `${r.ms}ms`);
    check("both stall: ends as a first_token timeout", r.acct.timedOut === "first_token", String(r.acct.timedOut));
    check("both stall: one calm, retryable error", r.errors.length === 1 && r.errors[0].retryable === true && r.errors[0].message === timeoutCopy(), JSON.stringify(r.errors));
  }

  // 5. No fallback configured: a runaway still stops at the cap.
  {
    const r = await run(generate, () => ({ kind: "runaway", head: toolChunk(PARTIES) }), FAST, null);
    check("no fallback: runaway stops at the cap", r.acct.timedOut === "runaway" && r.ms < 2000, `${r.acct.timedOut} ${r.ms}ms`);
    check("no fallback: no retry", r.count.fallback === 0 && r.count.primary === 1, JSON.stringify(r.count));
    check("no fallback: retryable error, nothing shown as a flow", !r.flow && r.errors.length === 1 && r.errors[0].retryable === true, JSON.stringify(r.errors));
    check("no fallback: agent_timeout log says runaway", !!r.timeoutLog && JSON.parse(r.timeoutLog).phase === "runaway", r.timeoutLog ?? "");
  }

  // 6. The per-request token ceiling is spent: no retry is opened.
  {
    const r = await run(generate, () => ({ kind: "stall", head: "" }), { ...FAST, FOF_AGENT_MAX_REQUEST_TOKENS: "1000" });
    check("spent ceiling: no retry", r.count.fallback === 0 && r.acct.timedOut === "first_token", JSON.stringify(r.count));
  }

  // 7. Wiring: the production config resolves the fallback the same way the
  //    OpenRouter error fallback does (models.ts openaiFallbackModel).
  {
    const src = readFileSync("src/lib/agent/openai.ts", "utf8");
    check("config: fallback comes from openaiFallbackModel", /fallbackModel: openaiFallbackModel\(baseUrl\)/.test(src));
  }

  // 8. The primary's connection drops before anything reached the reader (the
  //    intro was still gated): retried once on the fallback, same conversation.
  {
    const r = await run(
      generate,
      ({ fallback, model }) =>
        model !== FALLBACK
          ? { kind: "drop", head: textChunk("We drew a Canada-to-Philippines remittance.") }
          : fallback === 1
            ? full(textChunk("We drew a Canada-to-Philippines remittance.") + toolChunk(PARTIES) + endChunk("tool_calls", FALLBACK))
            : fallback === 2
              ? full(toolChunk(LEGS) + endChunk("tool_calls", FALLBACK))
              : full(toolChunk(FINISH) + endChunk("tool_calls", FALLBACK)),
      FAST,
    );
    check("drop before output: one primary attempt, the rest on the fallback", r.count.primary === 1 && r.count.fallback >= 1, JSON.stringify(r.count));
    check("drop before output: the fallback finishes the flow, no error", (r.flow?.edges.length ?? 0) === 3 && r.errors.length === 0 && r.thrown === null, `${r.flow?.edges.length ?? 0} edges, ${String(r.thrown)}`);
    check("drop before output: the intro is shown once", (r.text.match(/We drew a Canada-to-Philippines remittance/g) ?? []).length === 1, r.text.slice(0, 200));
    check("drop before output: the conversation is resent unchanged", JSON.stringify(r.bodies[0]?.messages) === JSON.stringify(r.bodies[1]?.messages));
    check("drop before output: no op is sent twice", r.opIds.length > 0 && new Set(r.opIds).size === r.opIds.length, `${r.opIds.length} ops`);
    check("drop before output: fallback log says dropped", !!r.fallbackLog && JSON.parse(r.fallbackLog).reason === "dropped" && JSON.parse(r.fallbackLog).to === FALLBACK, r.fallbackLog ?? "");
    check("drop before output: fallback log is content-free", !!r.fallbackLog && !/Philippines|remittance|marker-k3v/i.test(r.fallbackLog), r.fallbackLog ?? "");
    check(
      "drop before output: diagnostics say dropped",
      r.done?.diagnostics?.fallbackReason === "dropped" && r.done?.diagnostics?.fallbackRound === 0 && r.done?.diagnostics?.fallbackModel === FALLBACK,
      JSON.stringify(r.done?.diagnostics),
    );
  }

  // 9. Both drop: one retry only, and the error surfaces as before.
  {
    const r = await run(generate, () => ({ kind: "drop", head: "" }), FAST);
    check("both drop: one retry only", r.count.primary === 1 && r.count.fallback === 1, JSON.stringify(r.count));
    check("both drop: the error reaches the caller once", r.thrown !== null && r.errors.length === 0 && r.acct.timedOut === undefined, `${String(r.thrown)} ${JSON.stringify(r.errors)}`);
  }

  // 10. A drop after ops reached the canvas is not retried: kept, cut short.
  {
    const r = await run(generate, () => ({ kind: "drop", head: textChunk("We drew a Canada-to-Philippines remittance.") + toolChunk(PARTIES) }), FAST);
    check("drop after ops: no retry", r.count.primary === 1 && r.count.fallback === 0 && !r.fallbackLog, JSON.stringify(r.count));
    check("drop after ops: ends as a dropped timeout, no exception", r.acct.timedOut === "dropped" && r.thrown === null, `${r.acct.timedOut} ${String(r.thrown)}`);
  }

  // 11. A drop after prose was shown (an edit streams its round-0 prose live)
  //     is not retried, so the text is never repeated.
  {
    const edit: AgentRequest = { capability: "edit", prompt: "add a GCash wallet payout", history: [], currentFlow: canvas, selected: null };
    const r = await run(edit, () => ({ kind: "drop", head: textChunk("Adding a GCash wallet payout now. ") }), FAST);
    check("drop after shown prose: no retry", r.count.fallback === 0 && !r.fallbackLog && r.text.length > 0, `${JSON.stringify(r.count)} text=${r.text.length}`);
    check("drop after shown prose: the error still surfaces", r.thrown !== null, String(r.thrown));
  }

  if (failures) {
    console.error(`\n${failures} model-fallback check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll model-fallback checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
