/**
 * Regression: a model round that never answers, or stalls mid-stream, ends the
 * run cleanly instead of hanging (2026-10-01). Hermetic: no AI spend, no
 * secrets. The live provider is driven against a loopback mock.
 *
 * The bug: a bench run (UAE IPP prompt, web search off) sat 920s in round 1.
 * The loop's only time budget was checked BETWEEN rounds, and nothing bounded
 * a single round, so a stream that stayed open without tokens (OpenRouter
 * keeps it open with ": OPENROUTER PROCESSING" comments) waited until the far
 * end hung up.
 *
 * Checked here:
 *  - no first token in time (no headers at all, or headers plus keepalive
 *    comments only) -> "first_token" timeout;
 *  - a stream that stalls after some ops -> "round" timeout, the half-drawn
 *    diagram is not shown, the error is the calm retryable copy;
 *  - a stall after a VALID partial diagram -> the partial is kept, with the
 *    incomplete caveat and no error;
 *  - the overall turn deadline;
 *  - the connection drops mid-stream (undici "terminated") after a valid
 *    partial diagram -> kept with the incomplete caveat; before any op ->
 *    still surfaced as an error;
 *  - a client abort is still an abort, not a timeout;
 *  - a healthy run is unaffected;
 *  - the agent_timeout log line carries timings only, never prompt text.
 *
 * Run: tsx scripts/check-agent-timeout.ts
 */
import { createServer, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { AgentTimeoutError, runOpenAI } from "../src/lib/agent/openai";
import { timeoutCopy } from "../src/lib/agent/providerError";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

type Call = { name: string; args: unknown };
const chunk = (c: unknown) => `data: ${JSON.stringify(c)}\n\n`;
const toolChunk = (calls: Call[]) =>
  chunk({
    choices: [
      {
        delta: {
          tool_calls: calls.map((c, index) => ({
            index,
            id: `call_${index}`,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.args) },
          })),
        },
        finish_reason: null,
      },
    ],
  });
const textChunk = (text: string) => chunk({ choices: [{ delta: { content: text }, finish_reason: null }] });
const endChunk = (reason: string) =>
  chunk({ choices: [{ delta: {}, finish_reason: reason }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }) + "data: [DONE]\n\n";

/** What the mock does for one request. */
type Behaviour =
  | { kind: "silent" } // accepts the request, never sends headers
  | { kind: "stall"; head: string } // sends `head`, then keepalive comments forever
  | { kind: "full"; body: string } // a complete stream
  | { kind: "drop"; head: string }; // sends `head`, then destroys the socket

const PROMPT = "UAE instant payment between two banks (marker-q7z)";
const PARTIES: Call[] = [
  { name: "set_metadata", args: { title: "UAE instant payment", jurisdiction: ["US"], primaryRails: ["FedNow"], currencies: ["USD"] } },
  { name: "add_node", args: { id: "payer", type: "endpoint", label: "Payer", swimlaneId: "customer" } },
  { name: "add_node", args: { id: "payer-bank", type: "institution", label: "Payer bank", swimlaneId: "banking" } },
  { name: "add_node", args: { id: "payee-bank", type: "institution", label: "Payee bank", swimlaneId: "banking" } },
  { name: "add_node", args: { id: "payee", type: "endpoint", label: "Payee", swimlaneId: "customer" } },
];
const LEGS: Call[] = [
  { name: "add_edge", args: { id: "e1", source: "payer", target: "payer-bank", type: "transfer", rail: "Book transfer", currency: "USD", label: "Payer debited", layers: ["money"] } },
  { name: "add_edge", args: { id: "e2", source: "payer-bank", target: "payee-bank", type: "settlement", rail: "FedNow", currency: "USD", label: "Settled gross", layers: ["money", "settlement"] } },
  { name: "add_edge", args: { id: "e3", source: "payee-bank", target: "payee", type: "funding", rail: "Book transfer", currency: "USD", label: "Payee credited", layers: ["money"] } },
];
const FINISH: Call[] = [
  { name: "suggest_followups", args: { followups: [{ prompt: "Show the return path" }, { prompt: "Add the fees" }] } },
  { name: "set_view", args: { detail: "standard", lens: "money" } },
];

async function run(
  req: AgentRequest,
  script: (round: number) => Behaviour,
  env: Record<string, string>,
  signal?: AbortSignal,
) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const timers = new Set<NodeJS.Timeout>();
  let round = 0;
  const server = createServer((r, res: ServerResponse) => {
    round++;
    const b = script(round);
    r.resume();
    r.on("end", () => {
      if (b.kind === "silent") return;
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
      const t = setInterval(() => res.write(": OPENROUTER PROCESSING\n\n"), 50);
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
    await runOpenAI(req, async (e) => void events.push(e), signal, acct, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "mock-key-not-a-secret",
      heavyModel: "gpt-4.1-mini",
      lightModel: "gpt-4.1-mini",
      reasoningEffort: "low",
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
  const ops = events.filter((e) => e.type === "op").length;
  const timeoutLog = logs.find((l) => l.includes('"evt":"agent_timeout"'));
  const parsedLog = timeoutLog ? (JSON.parse(timeoutLog) as Record<string, unknown>) : null;
  return { events, flow, text, done, errors, ops, acct, ms, thrown, rounds: round, timeoutLog, parsedLog };
}

const generate: AgentRequest = { capability: "generate", prompt: PROMPT, history: [], currentFlow: null, selected: null };
const FAST = { FOF_AGENT_FIRST_TOKEN_MS: "300", FOF_AGENT_ROUND_MS: "800", FOF_AGENT_TURN_DEADLINE_MS: "20000" };

async function main() {
  // 1. A provider that never answers (no headers): first-token timeout.
  {
    const r = await run(generate, () => ({ kind: "silent" }), FAST);
    check("never answers: the run ends on its own", r.ms < 3000, `${r.ms}ms`);
    check("never answers: no exception escapes", r.thrown === null, String(r.thrown));
    check("never answers: phase first_token", r.acct.timedOut === "first_token", String(r.acct.timedOut));
    check("never answers: one calm, retryable error", r.errors.length === 1 && r.errors[0].message === timeoutCopy() && r.errors[0].retryable === true, JSON.stringify(r.errors));
    check("never answers: nothing drawn", r.ops === 0 && !r.flow);
    check("never answers: done event closes the stream", r.done?.diagnostics?.stopReason === "timeout: first_token", String(r.done?.diagnostics?.stopReason));
    check("never answers: agent_timeout log line, round 0", r.parsedLog?.phase === "first_token" && r.parsedLog?.round === 0, r.timeoutLog);
    check("never answers: log has timings", typeof r.parsedLog?.roundMs === "number" && typeof r.parsedLog?.turnMs === "number" && r.parsedLog?.firstTokenMs === null);
    check("never answers: log carries no prompt text", !!r.timeoutLog && !r.timeoutLog.includes("marker-q7z") && !/UAE/i.test(r.timeoutLog));
  }

  // 2. Headers arrive, then only keepalive comments: comments are not tokens.
  {
    const r = await run(generate, () => ({ kind: "stall", head: chunk({ choices: [{ delta: { role: "assistant", content: "" }, finish_reason: null }] }) }), FAST);
    check("keepalive only: first_token timeout (comments and empty role chunks don't count)", r.acct.timedOut === "first_token", String(r.acct.timedOut));
    check("keepalive only: ends promptly", r.ms < 3000, `${r.ms}ms`);
  }

  // 3. Stalls mid-stream after some parties were drawn: round timeout; the
  //    half-drawn diagram is not shown and the error says it stopped partway.
  {
    const r = await run(
      generate,
      () => ({ kind: "stall", head: textChunk("We'll map an instant payment between two banks.") + toolChunk(PARTIES) }),
      FAST,
    );
    check("mid-stream stall: phase round", r.acct.timedOut === "round", String(r.acct.timedOut));
    check("mid-stream stall: ends promptly", r.ms < 3000, `${r.ms}ms`);
    check("mid-stream stall: parties reached the client before the stall", r.ops > 0, `${r.ops} ops`);
    check("mid-stream stall: no flow event (not a valid diagram)", !r.flow);
    check(
      "mid-stream stall: calm mid-diagram copy, retryable",
      r.errors.length === 1 && r.errors[0].message === timeoutCopy({ midDiagram: true }) && r.errors[0].retryable === true,
      JSON.stringify(r.errors),
    );
    check("mid-stream stall: log records the first token time", typeof r.parsedLog?.firstTokenMs === "number", r.timeoutLog);
  }

  // 4. Round 1 drew a valid flow, round 2 stalls: the partial diagram stays.
  {
    const r = await run(
      generate,
      (n) => (n === 1 ? { kind: "full", body: toolChunk([...PARTIES, ...LEGS]) + endChunk("tool_calls") } : { kind: "stall", head: "" }),
      FAST,
    );
    check("valid partial: phase first_token on round 2", r.acct.timedOut === "first_token" && r.parsedLog?.round === 1, r.timeoutLog);
    check("valid partial: the diagram is kept", (r.flow?.nodes.length ?? 0) >= 2 && (r.flow?.edges.length ?? 0) >= 1, `${r.flow?.nodes.length ?? 0}n/${r.flow?.edges.length ?? 0}e`);
    check("valid partial: no error event", r.errors.length === 0, JSON.stringify(r.errors));
    check("valid partial: carries the incomplete caveat", /stopped early, so this flow may be incomplete/i.test(r.text), r.text.slice(-200));
  }

  // 5. The overall turn deadline binds before the round limit.
  {
    const r = await run(
      generate,
      () => ({ kind: "stall", head: textChunk("Mapping it now.") }),
      { FOF_AGENT_FIRST_TOKEN_MS: "5000", FOF_AGENT_ROUND_MS: "5000", FOF_AGENT_TURN_DEADLINE_MS: "700" },
    );
    check("turn deadline: phase turn", r.acct.timedOut === "turn", String(r.acct.timedOut));
    check("turn deadline: ends near the deadline", r.ms < 2500, `${r.ms}ms`);
    check("turn deadline: retryable error, nothing drawn", r.errors.length === 1 && r.errors[0].retryable === true && r.ops === 0);
  }

  // 5b. The connection drops mid-stream (the fetch body throws TypeError
  //     "terminated") after a valid partial diagram: finalised like a timeout.
  {
    const r = await run(
      generate,
      () => ({ kind: "drop", head: textChunk("We'll map an instant payment between two banks.") + toolChunk([...PARTIES, ...LEGS]) }),
      FAST,
    );
    check("stream drop after ops: no exception escapes", r.thrown === null, String(r.thrown));
    check("stream drop after ops: ops reached the client", r.ops > 0, `${r.ops} ops`);
    check("stream drop after ops: the partial diagram is kept", (r.flow?.nodes.length ?? 0) >= 2 && (r.flow?.edges.length ?? 0) >= 1, `${r.flow?.nodes.length ?? 0}n/${r.flow?.edges.length ?? 0}e`);
    check("stream drop after ops: marked cut short, not complete", /stopped early, so this flow may be incomplete/i.test(r.text) && r.done?.diagnostics?.stopReason === "timeout: dropped", `${r.done?.diagnostics?.stopReason} / ${r.text.slice(-120)}`);
    check("stream drop after ops: no error event", r.errors.length === 0, JSON.stringify(r.errors));
  }

  // 5c. A drop before any op applied is still surfaced, as before.
  {
    const r = await run(generate, () => ({ kind: "drop", head: textChunk("We'll map it.") }), FAST);
    check("stream drop before ops: the error reaches the caller", r.thrown !== null && !(r.thrown instanceof AgentTimeoutError), String(r.thrown));
  }

  // 6. A client abort is still an abort (the route sees it), not a timeout.
  {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const r = await run(generate, () => ({ kind: "silent" }), { FOF_AGENT_FIRST_TOKEN_MS: "5000", FOF_AGENT_ROUND_MS: "5000" }, ac.signal);
    check("client abort: rethrown to the caller", r.thrown !== null && !(r.thrown instanceof AgentTimeoutError), String(r.thrown));
    check("client abort: not marked as a timeout", r.acct.timedOut === undefined);
    check("client abort: prompt", r.ms < 2000, `${r.ms}ms`);
  }

  // 7. A healthy run is unaffected by the limits.
  {
    const r = await run(
      generate,
      (n) =>
        n === 1
          ? { kind: "full", body: textChunk("We'll map it.") + toolChunk(PARTIES) + endChunk("tool_calls") }
          : n === 2
            ? { kind: "full", body: toolChunk(LEGS) + endChunk("tool_calls") }
            : { kind: "full", body: toolChunk(FINISH) + endChunk("tool_calls") },
      FAST,
    );
    check("healthy run: no timeout", r.acct.timedOut === undefined && !r.timeoutLog);
    check("healthy run: draws the flow", (r.flow?.edges.length ?? 0) >= 2, `${r.flow?.edges.length ?? 0} edges`);
    check("healthy run: no error", r.errors.length === 0, JSON.stringify(r.errors));
  }

  // 8. Prose path (explain): a silent provider ends with the same retryable copy.
  {
    const r = await run({ capability: "explain", prompt: "What is a payment rail?", history: [], currentFlow: null, selected: null }, () => ({ kind: "silent" }), FAST);
    check("explain: first_token timeout", r.acct.timedOut === "first_token");
    check("explain: one retryable error", r.errors.length === 1 && r.errors[0].retryable === true && r.errors[0].message === timeoutCopy());
  }

  // 9. Route wiring: a timed-out run hands back the daily quota token.
  {
    const route = readFileSync("src/app/api/agent/route.ts", "utf8");
    check("route: refunds the day bucket on a timeout", /if \(acct\.timedOut\) await refundDaily\(\);/.test(route));
  }

  if (failures) {
    console.error(`\n${failures} agent-timeout check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll agent-timeout checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
