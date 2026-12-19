/**
 * Per-request agent budget proof — hermetic, no AI spend, no secrets.
 *
 * The 2026-07-03 production incident spent ~238k input tokens over 14 rounds in
 * 97s and still returned a fee-only draft: every individual round looked legal,
 * and the round cap was the only exit. `openai.ts` now also bounds a run in the
 * two units a runaway actually burns (cumulative tokens, wall clock).
 *
 * Static assertions live in scripts/test.ts. This proves the loop ACTUALLY
 * terminates, by driving runOpenAI against a mock provider that never stops
 * emitting tool calls — the exact shape that ran away in production.
 *
 * The mock binds an ephemeral loopback port and is torn down at the end; nothing
 * leaves the machine. Run: pnpm check:budgets
 */
import { createServer } from "node:http";
import { runOpenAI } from "../src/lib/agent/openai";
import { newRunAccounting } from "../src/lib/agent/types";
import type { AgentRequest } from "../src/lib/agent/types";

const INPUT_TOKENS_PER_ROUND = 20_000;
let inputPerRound = INPUT_TOKENS_PER_ROUND;
let roundsServed = 0;
// Cached portion reported inside prompt_tokens (OpenAI shape: a SUBSET of it).
let cachedPerRound = 0;
// Optional scripted response per round (terminal-batch / decline trials); null
// keeps the never-stopping runaway mock.
let script: ((round: number) => string) | null = null;
let lastBody: Record<string, unknown> | null = null;
let failures = 0;

function check(label: string, ok: boolean, detail: string) {
  console.log(`${ok ? "✓" : "✗"} ${label} — ${detail}`);
  if (!ok) failures++;
}

/** One SSE round: a valid add_node tool call, then finish_reason "tool_calls" —
    so the model always wants another turn and never volunteers to stop. */
function sseRound(i: number): string {
  const call = {
    index: 0,
    id: `call_${i}`,
    type: "function",
    function: {
      name: "add_node",
      arguments: JSON.stringify({
        id: `n${i}`,
        type: "endpoint",
        label: `Party ${i}`,
        swimlaneId: "customer",
      }),
    },
  };
  return (
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: null }] })}\n\n` +
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "tool_calls" }],
      usage: {
        prompt_tokens: inputPerRound,
        completion_tokens: 500,
        prompt_tokens_details: { cached_tokens: cachedPerRound },
      },
    })}\n\n` +
    `data: [DONE]\n\n`
  );
}

/** A scripted SSE round: the given tool calls (or prose when none), then the
    matching finish_reason. */
function sseCalls(
  calls: Array<{ name: string; args: unknown }>,
  text = "",
  usage: Record<string, unknown> = { prompt_tokens: 1000, completion_tokens: 100 },
): string {
  const tc = calls.map((c, index) => ({
    index,
    id: `call_${roundsServed}_${index}`,
    type: "function",
    function: { name: c.name, arguments: JSON.stringify(c.args) },
  }));
  const chunks: unknown[] = [];
  if (text) chunks.push({ choices: [{ delta: { content: text }, finish_reason: null }] });
  if (tc.length) chunks.push({ choices: [{ delta: { tool_calls: tc }, finish_reason: null }] });
  chunks.push({
    choices: [{ delta: {}, finish_reason: tc.length ? "tool_calls" : "stop" }],
    usage,
  });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

async function main() {
  // Each mocked round burns a measurable tick of wall clock. Without it a round
  // can finish inside the same millisecond it started, so `Date.now() - startedAt`
  // is still 0 when the loop re-checks the budget and a 1ms ceiling does not trip
  // — the wall-clock trial below then runs a second round and the check fails
  // roughly one run in six. The ceiling logic is correct; it was the mock that was
  // faster than the clock's resolution.
  const server = createServer((req, res) => {
    roundsServed++;
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      try {
        lastBody = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        lastBody = null;
      }
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(script ? script(roundsServed) : sseRound(roundsServed));
      }, 2);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;

  const config = {
    name: "openai",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "mock-key-not-a-secret",
    heavyModel: "gpt-4.1-mini",
    lightModel: "gpt-4.1-mini",
    maxTokenField: "max_completion_tokens",
    reasoningEffort: "low",
  };

  async function trial(env: Record<string, string>, prompt = "map an interac e-transfer") {
    for (const [k, v] of Object.entries(env)) process.env[k] = v;
    roundsServed = 0;
    flowShipped = false;
    viewEvents = 0;
    let prose = "";
    let followups = 0;
    const acct = newRunAccounting();
    await runOpenAI(
      { capability: "generate", prompt, history: [] } as AgentRequest,
      async (e) => {
        const ev = e as { type: string; delta?: string; followups?: unknown[] };
        if (ev.type === "flow") flowShipped = true;
        if (ev.type === "view") viewEvents++;
        if (ev.type === "text") prose += ev.delta ?? "";
        if (ev.type === "followups") followups += ev.followups?.length ?? 0;
      },
      undefined,
      acct,
      config as never,
    );
    for (const k of Object.keys(env)) delete process.env[k];
    // Raw tokens: prompt_tokens already include the cached portion.
    const tokens = acct.usage.input + acct.usage.output + acct.usage.cacheWrite;
    return { rounds: roundsServed, tokens, flowShipped, viewEvents, prose, followups };
  }
  let flowShipped = false;
  let viewEvents = 0;

  // Control FIRST: with no ceilings the only exit is the round cap, so a model
  // that never stops burns the full 8 rounds. This is the runaway shape, and it
  // is what makes the two results below attributable to the budgets.
  const control = await trial({});
  check(
    "control: with no ceilings the loop runs to the round cap",
    control.rounds === 8,
    `${control.rounds} rounds, ${control.tokens} tokens (this is the runaway)`,
  );

  // Token ceiling. Checked before each round (never mid-stream), so the stop can
  // overshoot by at most one round's cost — bounded, and far under the control.
  const tok = await trial({ FOF_AGENT_MAX_REQUEST_TOKENS: "45000" });
  check(
    "token ceiling stops the loop early",
    tok.rounds < control.rounds && tok.tokens < control.tokens,
    `${tok.rounds} rounds, ${tok.tokens} tokens vs control ${control.rounds}/${control.tokens}`,
  );

  // Wall-clock ceiling. The first round is never gated, so a 1ms ceiling must
  // stop at exactly one round — every request still gets one honest attempt.
  const ms = await trial({ FOF_AGENT_MAX_REQUEST_MS: "1" });
  check(
    "wall-clock ceiling stops the loop after the one ungated round",
    ms.rounds === 1,
    `${ms.rounds} round, ${ms.tokens} tokens`,
  );

  // A non-positive override must fall back to the default, never disable the cap.
  const bogus = await trial({ FOF_AGENT_MAX_REQUEST_TOKENS: "0" });
  check(
    "a non-positive override fails safe to the default rather than disabling the cap",
    bogus.rounds === control.rounds,
    `${bogus.rounds} rounds (default ceiling still applies)`,
  );

  // Cached input counts at 10% (ceilingTokens), each cached token once.
  // OpenAI-shaped prompt_tokens already include the cached portion. The
  // production shape (2026-10-02): a large-KB build re-sends ~31k prompt
  // tokens a round, ~85% of them cached.
  const BIG_PROMPT = 31_000;
  const BIG_CACHED = 26_350;

  // (a) An UNCACHED runaway at that size is still stopped by the default
  // 150k ceiling: 5 rounds x ~31.5k crosses it. The mock draws parties and no
  // legs, so it gets the one grace round (capped at 1.6x) and then stops.
  inputPerRound = BIG_PROMPT;
  const uncached = await trial({});
  check(
    "default ceiling still stops an uncached runaway (31k prompt tokens a round, none cached)",
    uncached.rounds === 6 && uncached.rounds < control.rounds,
    `${uncached.rounds} rounds, ${uncached.tokens} tokens`,
  );

  // (b) The same runaway at 85% cached is now bounded by the round cap and
  // the time limits, not the token ceiling: it reaches the cap like the
  // control (~7.8k weighted tokens a round, ~62k after 8).
  cachedPerRound = BIG_CACHED;
  const cachedRunaway = await trial({});
  check(
    "a cached-heavy runaway is bounded by the round cap, not stopped early by cached tokens",
    cachedRunaway.rounds === control.rounds,
    `${cachedRunaway.rounds} rounds (round cap ${control.rounds})`,
  );

  // (c) The incident shape: a cached-heavy build that needs 7 rounds and
  // closes with prose + suggest_followups + set_view. At full weight the
  // ceiling stopped it after round 5 (5 x 31.5k >= 150k), before the closing
  // turn: no prose and no question. It now finishes.
  const big = { prompt_tokens: BIG_PROMPT, completion_tokens: 500, prompt_tokens_details: { cached_tokens: BIG_CACHED } };
  script = (round) =>
    round === 1
      ? sseCalls(
          [
            { name: "add_node", args: { id: "a", type: "endpoint", label: "Sender", swimlaneId: "customer" } },
            { name: "add_node", args: { id: "b", type: "endpoint", label: "Recipient", swimlaneId: "customer" } },
            { name: "add_edge", args: { id: "e1", source: "a", target: "b", type: "transfer", rail: "Interac e-Transfer", currency: "CAD", label: "Funds sent" } },
          ],
          "",
          big,
        )
      : round < 7
        ? sseCalls([{ name: "update_node", args: { id: "b", set: { description: `Detail pass ${round}` } } }], "", big)
        : sseCalls(
            [
              { name: "suggest_followups", args: { followups: [{ prompt: "Pay out to a bKash wallet" }, { prompt: "Pay out to a bank account" }] } },
              { name: "set_view", args: { detail: "standard", lens: "money" } },
            ],
            "We drew the remittance. Should the payout land in a bKash wallet or a bank account?",
            big,
          );
  const finished = await trial({});
  script = null;
  cachedPerRound = 0;
  inputPerRound = INPUT_TOKENS_PER_ROUND;
  check(
    "a cached-heavy 7-round build finishes with its closing prose and follow-ups",
    finished.rounds === 7 && finished.flowShipped && /\?/.test(finished.prose) && finished.followups === 2,
    `${finished.rounds} rounds, ${finished.tokens} raw tokens, prose: ${JSON.stringify(finished.prose.slice(0, 60))}, followups: ${finished.followups}`,
  );

  // Terminal batch: suggest_followups + set_view on a flow with structure ends
  // the build. No extra round just to collect a closing sentence.
  script = (round) =>
    round === 1
      ? sseCalls(
          [
            { name: "add_node", args: { id: "a", type: "endpoint", label: "Payer", swimlaneId: "customer" } },
            { name: "add_node", args: { id: "b", type: "endpoint", label: "Payee", swimlaneId: "customer" } },
            { name: "add_edge", args: { id: "e1", source: "a", target: "b", type: "settlement", rail: "Interac e-Transfer", currency: "CAD", label: "Funds" } },
          ],
          "Here is the flow.",
        )
      : round === 2
        ? sseCalls(
            [
              { name: "suggest_followups", args: { followups: [{ prompt: "Show the fees" }] } },
              { name: "set_view", args: { detail: "standard", lens: "money" } },
            ],
            "Say show more for the messaging.",
          )
        : sseCalls([], "Closing sentence.");
  const terminal = await trial({});
  check(
    "terminal suggest_followups + set_view ends the build without an extra round",
    terminal.rounds === 2 && terminal.flowShipped,
    `${terminal.rounds} rounds, flow shipped: ${terminal.flowShipped}`,
  );

  // Same, when the model splits the pair and ends on suggest_followups alone:
  // the build still ends, and the prompt's default view is applied once.
  const withView = script;
  script = (round) =>
    round === 2
      ? sseCalls([{ name: "suggest_followups", args: { followups: [{ prompt: "Show the fees" }] } }], "Done.")
      : withView!(round);
  const followupsOnly = await trial({});
  check(
    "terminal suggest_followups alone ends the build and applies the default view",
    followupsOnly.rounds === 2 && followupsOnly.flowShipped && followupsOnly.viewEvents === 1,
    `${followupsOnly.rounds} rounds, view events: ${followupsOnly.viewEvents}`,
  );

  // Pre-flight decline: a fictional / uncovered-scheme generate gets ONE
  // prose-only round with no tools in the request.
  script = () => sseCalls([], "There is no interstellar credit rail; want FedNow instead?");
  const declined = await trial({}, "map a payment on the Galactic Federation's interstellar credit rail");
  const toolsSent = !!(lastBody && "tools" in lastBody);
  check(
    "pre-flight decline runs one prose-only round with no tools sent",
    declined.rounds === 1 && !toolsSent && !declined.flowShipped,
    `${declined.rounds} round(s), tools sent: ${toolsSent}`,
  );
  script = null;

  server.close();
  console.log(failures ? `\n${failures} budget check(s) FAILED` : "\nAll budget checks pass.");
  process.exit(failures ? 1 : 0);
}

main();
