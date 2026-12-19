/**
 * In-band tool-call markup checks (src/lib/agent/toolMarkup.ts + openai.ts).
 * Hermetic: fetch is mocked, no network, no API spend.
 *
 * Guards the 2026-09-24 live-QA finding: deepseek/deepseek-v4-flash on OpenRouter
 * wrote DeepSeek DSML tool-call markup into the assistant TEXT, and the chat
 * streamed it to the user for most of the run.
 */
import { createToolMarkupFilter, stripToolMarkup, type ToolMarkupKind } from "../src/lib/agent/toolMarkup";
import { runOpenAI, type OpenAICompatConfig } from "../src/lib/agent/openai";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import { isContentFreeTiming } from "../src/lib/agent/timing";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
};

// ---------------------------------------------------------------------------
// Recorded samples. The DSML one is the shape seen live (full-width bar U+FF5C).
const DSML =
  '<｜DSML｜tool_calls> <｜DSML｜invoke name="add_edge"> <｜DSML｜parameter name="id" string="true">e1</｜DSML｜parameter> ' +
  '<｜DSML｜parameter name="source" string="true">payer</｜DSML｜parameter> <｜DSML｜parameter name="target" string="true">bank</｜DSML｜parameter> ' +
  '</｜DSML｜invoke> <｜DSML｜invoke name="add_edge"> <｜DSML｜parameter name="id" string="true">e2</｜DSML｜parameter> </｜DSML｜invoke> </｜DSML｜tool_calls>';
const DEEPSEEK_NATIVE =
  "<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>add_node\n```json\n" +
  '{"id":"payer","type":"endpoint","label":"Payer"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>';
const DEEPSEEK_SINGLE_CALL =
  "<｜tool▁call▁begin｜>function<｜tool▁sep｜>add_node\n" + '{"id":"bank"}<｜tool▁call▁end｜>';
const TOOL_CALL_TAG = '<tool_call>\n{"name": "add_node", "arguments": {"id": "payer", "label": "Payer"}}\n</tool_call>';
const FUNCTION_TAG = '<function=add_node>{"id": "payer", "label": "Payer"}</function>';

const PRE = "Here is the flow: the payer's bank pushes funds.";
const POST = " Settlement is final in Lynx.";

const SAMPLES: { name: string; markup: string; kind: ToolMarkupKind }[] = [
  { name: "DeepSeek DSML", markup: DSML, kind: "dsml" },
  { name: "DeepSeek native calls block", markup: DEEPSEEK_NATIVE, kind: "deepseek-native" },
  { name: "DeepSeek native single call", markup: DEEPSEEK_SINGLE_CALL, kind: "deepseek-native" },
  { name: "<tool_call> tag", markup: TOOL_CALL_TAG, kind: "tool-call-tag" },
  { name: "<function=...> tag", markup: FUNCTION_TAG, kind: "function-tag" },
];

/** Any sign of markup (or a partial marker) in user-visible text. */
const LEAK = /[｜▁]|<tool_call|<\/tool_call|<function=|<\/function>|DSML|add_node|add_edge/;

/** Stream `chunks` through a fresh filter; return every visible prefix + the final text. */
function stream(chunks: string[]) {
  const f = createToolMarkupFilter();
  let visible = "";
  const prefixes: string[] = [];
  for (const c of chunks) {
    visible += f.push(c);
    prefixes.push(visible);
  }
  visible += f.end();
  prefixes.push(visible);
  return { visible, prefixes, kind: f.kind };
}

function splitAt(s: string, ...cuts: number[]): string[] {
  const out: string[] = [];
  let last = 0;
  for (const c of [...cuts].sort((a, b) => a - b)) {
    out.push(s.slice(last, c));
    last = c;
  }
  out.push(s.slice(last));
  return out;
}

// Deterministic PRNG so failures are reproducible.
let seed = 42;
const rand = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % n;
};

// ---------------------------------------------------------------------------
// 1. Suppression, whole-string and split across chunks at EVERY boundary.
for (const s of SAMPLES) {
  const full = PRE + s.markup + POST;
  const whole = stripToolMarkup(full);
  check(`${s.name}: stripped from a whole message`, whole.text === PRE + POST, JSON.stringify(whole.text));
  check(`${s.name}: marker kind detected`, whole.kind === s.kind, String(whole.kind));

  let splitOk = true;
  let leakOk = true;
  let detail = "";
  for (let i = 0; i <= full.length; i++) {
    const r = stream(splitAt(full, i));
    if (r.visible !== PRE + POST || r.kind !== s.kind) {
      splitOk = false;
      detail = `split@${i}: ${JSON.stringify(r.visible)}`;
      break;
    }
    const leaked = r.prefixes.find((p) => LEAK.test(p) || /<[｜/]?$/.test(p));
    if (leaked) {
      leakOk = false;
      detail = `split@${i} flashed: ${JSON.stringify(leaked.slice(-40))}`;
      break;
    }
  }
  check(`${s.name}: every 2-way chunk split suppresses correctly`, splitOk, detail);
  check(`${s.name}: no partial marker ever flashes mid-stream`, leakOk, detail);

  // Many-way splits, including 1-char chunks.
  let multiOk = true;
  for (let t = 0; t < 200 && multiOk; t++) {
    const cuts = Array.from({ length: 1 + rand(8) }, () => rand(full.length + 1));
    const r = stream(splitAt(full, ...cuts));
    if (r.visible !== PRE + POST || r.prefixes.some((p) => LEAK.test(p))) {
      multiOk = false;
      detail = `cuts ${cuts.join(",")}: ${JSON.stringify(r.visible)}`;
    }
  }
  const charwise = stream([...full]);
  check(
    `${s.name}: random multi-way and 1-char splits suppress correctly`,
    multiOk && charwise.visible === PRE + POST && !charwise.prefixes.some((p) => LEAK.test(p)),
    detail || JSON.stringify(charwise.visible),
  );
}

// Unterminated markup (model cut off mid-call): the rest of the turn is dropped.
{
  const r = stream([PRE, '<｜DSML｜tool_calls> <｜DSML｜invoke name="add_node"> <｜DSML｜parameter']);
  check("unterminated DSML block: prose kept, markup dropped", r.visible === PRE && r.kind === "dsml", JSON.stringify(r.visible));
  const partialOpener = stream([PRE, "<｜DSML"]);
  check("stream ends on a partial DSML opener: not shown", partialOpener.visible === PRE, JSON.stringify(partialOpener.visible));
}

// Streaming render backstop: a trailing possible-marker prefix stays hidden while
// streaming, and is released once the turn is over if it was just prose.
{
  const mid = stripToolMarkup("Fees apply <｜DS", { streaming: true });
  check("renderer: trailing partial marker hidden while streaming", mid.text === "Fees apply ", JSON.stringify(mid.text));
  const lt = stripToolMarkup("a <", { streaming: true });
  const ltDone = stripToolMarkup("a <");
  check("renderer: a lone '<' is held mid-stream, then released", lt.text === "a " && ltDone.text === "a <", `${lt.text}|${ltDone.text}`);
}

// OpenAI-style call text written into the reply (seen live 2026-11-11, gen-visa-credit:
// `to=functions.set_metadata json{...}` and `to=multi_tool_use.parallel {...}`).
// There is no closing marker, so the rest of the turn is dropped, like an unterminated block.
{
  const LEAKED = '{"title":"x"}';
  const HARMONY_TEXTS = [
    `${PRE}to=functions.set_metadata json${LEAKED} to=multi_tool_use.parallel {"tool_uses":[]}`,
    `${PRE}to=multi_tool_use.parallel {"tool_uses":[{"recipient_name":"functions.add_node"}]}`,
  ];
  const HARMONY_LEAK = /to=(?:functions|multi_tool_use)|tool_uses|set_metadata/;
  for (const full of HARMONY_TEXTS) {
    const name = JSON.stringify(full.slice(PRE.length, PRE.length + 24));
    const whole = stripToolMarkup(full);
    check(`harmony leak ${name}: stripped from a whole message`, whole.text === PRE && whole.kind === "harmony", JSON.stringify(whole.text));
    let ok = true;
    let leakOk = true;
    let detail = "";
    for (let i = 0; i <= full.length; i++) {
      const r = stream(splitAt(full, i));
      if (r.visible !== PRE || r.kind !== "harmony") {
        ok = false;
        detail = `split@${i}: ${JSON.stringify(r.visible)}`;
        break;
      }
      const leaked = r.prefixes.find((q) => HARMONY_LEAK.test(q) || /to=\S*$/.test(q));
      if (leaked) {
        leakOk = false;
        detail = `split@${i} flashed: ${JSON.stringify(leaked.slice(-30))}`;
        break;
      }
    }
    const charwise = stream([...full]);
    check(`harmony leak ${name}: every 2-way split suppresses`, ok, detail);
    check(
      `harmony leak ${name}: 1-char chunks suppress and never flash`,
      leakOk && charwise.visible === PRE && !charwise.prefixes.some((q) => HARMONY_LEAK.test(q) || /to=\S*$/.test(q)),
      detail || JSON.stringify(charwise.visible),
    );
  }
  // Ordinary prose around the word "to" is untouched, even when a chunk ends on "to".
  for (const text of [
    "Send money to functions.js is not a thing, but how to pay is.",
    "Funds go onto the card, then to",
    "Wire it to functions or to the bank; the total is 5 = 3 + 2.",
  ]) {
    let okProse = stripToolMarkup(text).text === text && stripToolMarkup(text).kind === null;
    for (let i = 0; okProse && i <= text.length; i++) {
      const r = stream(splitAt(text, i));
      if (r.visible !== text || r.kind !== null) okProse = false;
    }
    const cw = stream([...text]);
    check(`harmony: no false positive: ${JSON.stringify(text.slice(0, 36))}`, okProse && cw.visible === text && cw.kind === null, JSON.stringify(cw.visible));
  }
}

// ---------------------------------------------------------------------------
// 2. No false positives on normal prose containing "<" or "|".
const NORMAL = [
  "If fees < $5 the bank absorbs them; amounts > $10k need review.",
  "Use the Payer | Bank | Network columns, and a || b means either rail.",
  "The <b>bold</b> tag, a <-> b, x<=y, 3<4, and <T> generics are fine.",
  "Pipes in a table: | party | role |\n| --- | --- |\n| Payer | sender |",
  "A <function> without '=' and a <tool> tag, <tools_call>, and <｜other｜> stay.",
  "Full-width bar ｜ alone and the block ▁ alone are just characters.",
  "Ends with a less-than <",
];
for (const text of NORMAL) {
  const whole = stripToolMarkup(text);
  let ok = whole.text === text && whole.kind === null;
  let detail = JSON.stringify(whole.text);
  for (let i = 0; ok && i <= text.length; i++) {
    const r = stream(splitAt(text, i));
    if (r.visible !== text || r.kind !== null) {
      ok = false;
      detail = `split@${i}: ${JSON.stringify(r.visible)}`;
    }
  }
  const charwise = stream([...text]);
  if (ok && (charwise.visible !== text || charwise.kind !== null)) {
    ok = false;
    detail = `charwise: ${JSON.stringify(charwise.visible)}`;
  }
  check(`no false positive: ${JSON.stringify(text.slice(0, 40))}`, ok, detail);
}

// ---------------------------------------------------------------------------
// 3. Provider integration: a turn with DSML text and no structured tool_calls is
// a protocol failure. It is suppressed from the stream, logged content-free,
// recorded in acct + timing + done diagnostics, and repaired via a retry that
// asks for the tools API. A turn with markup AND real tool_calls is not a failure.
const sseBody = (frames: object[]) =>
  frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n";
const textFrames = (chunks: string[], finish = "stop") => [
  ...chunks.map((c) => ({ choices: [{ delta: { content: c }, finish_reason: null }] })),
  { choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 1000, completion_tokens: 100 } },
];
const nodeCall = (i: number, id: string) => ({
  index: i,
  id: `call_${id}`,
  type: "function",
  function: {
    name: "add_node",
    arguments: JSON.stringify({ id, type: "endpoint", label: id, swimlaneId: "customer" }),
  },
});
const toolFrames = (calls: object[], text?: string) => [
  ...(text ? [{ choices: [{ delta: { content: text }, finish_reason: null }] }] : []),
  { choices: [{ delta: { tool_calls: calls }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1000, completion_tokens: 100 } },
];

async function runMocked(rounds: object[][]) {
  const bodies: { messages: { role: string; content: string | null }[] }[] = [];
  const origFetch = globalThis.fetch;
  const origWarn = console.warn;
  const warns: string[] = [];
  let i = 0;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    const frames = rounds[i++] ?? textFrames(["Done."]);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(sseBody(frames)));
          c.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  }) as typeof fetch;
  console.warn = (...a: unknown[]) => {
    warns.push(a.map(String).join(" "));
  };
  const events: StreamEvent[] = [];
  const acct = newRunAccounting();
  const config: OpenAICompatConfig = {
    baseUrl: "http://mock.invalid/v1",
    apiKey: "mock-key-not-a-secret",
    heavyModel: "deepseek/deepseek-v4-flash",
    lightModel: "deepseek/deepseek-v4-flash",
    reasoningEffort: "low",
  };
  const req: AgentRequest = { capability: "generate", prompt: "map an interac e-transfer", history: [] };
  try {
    await runOpenAI(req, async (e) => void events.push(e), undefined, acct, config);
  } finally {
    globalThis.fetch = origFetch;
    console.warn = origWarn;
  }
  const text = events.map((e) => (e.type === "text" ? e.delta : "")).join("");
  const done = events.find((e) => e.type === "done") as Extract<StreamEvent, { type: "done" }> | undefined;
  return { bodies, warns, events, text, done, acct };
}

async function providerChecks() {
  // Round 1: prose + DSML split mid-marker, no structured calls. Round 2: the
  // model complies with real tool_calls. Round 3: it ends its turn.
  const dsmlChunks = splitAt(DSML, 3, 11, 40, 120);
  const r = await runMocked([
    textFrames(["Mapping the parties now. ", ...dsmlChunks]),
    toolFrames([nodeCall(0, "payer"), nodeCall(1, "bank")]),
    textFrames(["Done."]),
  ]);
  check("provider: no markup ever streamed to the chat", !LEAK.test(r.text), JSON.stringify(r.text.slice(0, 120)));
  check("provider: prose around the markup still streams", r.text.includes("Mapping the parties now."), JSON.stringify(r.text));
  check("provider: markup never enters the conversation log", !LEAK.test(r.acct.responseText), r.acct.responseText);
  check("provider: protocol failure counted on the run", r.acct.protocolFailures === 1, String(r.acct.protocolFailures));
  check(
    "provider: protocol failure in done diagnostics",
    r.done?.diagnostics?.protocolFailures === 1,
    JSON.stringify(r.done?.diagnostics),
  );
  const snap = r.acct.timing.snapshot();
  check("provider: protocol failure in timing snapshot", snap.protocolFailures === 1, JSON.stringify(snap.protocolFailures));
  check("provider: timing snapshot stays content-free", isContentFreeTiming(snap));
  const warn = r.warns.find((w) => w.includes("agent_protocol_failure"));
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(warn ?? "{}");
  } catch {
    parsed = {};
  }
  check(
    "provider: one content-free warning (model id + marker kind)",
    r.warns.filter((w) => w.includes("agent_protocol_failure")).length === 1 &&
      parsed.model === "deepseek/deepseek-v4-flash" &&
      parsed.marker === "dsml" &&
      !LEAK.test(warn ?? "") &&
      !(warn ?? "").includes("interac"),
    warn ?? "(none)",
  );
  const retry = r.bodies[1]?.messages ?? [];
  const lastUser = [...retry].reverse().find((m) => m.role === "user");
  check(
    "provider: retry asks the model to use the tools API",
    !!lastUser && /function-calling API/.test(lastUser.content ?? ""),
    JSON.stringify(lastUser?.content),
  );
  check(
    "provider: retry context never replays the markup",
    // The system prompt legitimately names the tools, so check the replayed
    // assistant turns plus every message for the DSML / DeepSeek characters.
    !retry.some((m) => /[｜▁]|DSML/.test(m.content ?? "") || (m.role === "assistant" && LEAK.test(m.content ?? ""))),
    JSON.stringify(retry.map((m) => m.role)),
  );
  check(
    "provider: ops from the compliant retry land",
    r.events.filter((e) => e.type === "op").length === 2,
    String(r.events.filter((e) => e.type === "op").length),
  );

  // Markup AND structured tool_calls in one turn: suppressed, but not a failure.
  const mixed = await runMocked([
    toolFrames([nodeCall(0, "payer"), nodeCall(1, "bank")], `Drawing. ${TOOL_CALL_TAG}`),
    textFrames(["Done."]),
  ]);
  check("provider: mixed turn still suppresses markup", !LEAK.test(mixed.text), JSON.stringify(mixed.text));
  check("provider: mixed turn with real tool_calls is not a protocol failure", mixed.acct.protocolFailures === 0);

  // A model that never complies: retries are bounded, run still ends honestly.
  const stuck = await runMocked(Array.from({ length: 8 }, () => textFrames([DSML])));
  check(
    "provider: protocol retries are bounded (1 try + 2 retries)",
    stuck.bodies.length === 3 && stuck.acct.protocolFailures === 3,
    `${stuck.bodies.length} requests, ${stuck.acct.protocolFailures} failures`,
  );
  check(
    "provider: a never-complying model ends with an honest error, no markup",
    stuck.events.some((e) => e.type === "error") && !LEAK.test(stuck.text),
    JSON.stringify(stuck.text),
  );

  // Clean run: no markup, no failure recorded, timing field absent.
  const clean = await runMocked([toolFrames([nodeCall(0, "payer"), nodeCall(1, "bank")]), textFrames(["Done."])]);
  check(
    "provider: clean run records no protocol failure",
    clean.acct.protocolFailures === 0 && clean.acct.timing.snapshot().protocolFailures === undefined,
  );
}

providerChecks()
  .catch((e) => {
    console.log(`✗ provider checks threw — ${e instanceof Error ? e.stack : String(e)}`);
    failed++;
  })
  .finally(() => {
    if (failed) {
      console.log(`\n${failed} tool-markup check(s) failed.`);
      process.exit(1);
    }
    console.log("✓ Tool-call markup: all checks passed.");
  });
