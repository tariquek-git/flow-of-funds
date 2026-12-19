// Unit tests: gate, schema ops, cost. Moved verbatim from scripts/test.ts; run by it in order.

import { constantTimeEqual, gateToken, adminToken, adminTokensAccepted, isoWeekKey } from "../../src/lib/gate";
import { applyOp, applyOps } from "../../src/lib/schema/ops";
import type { FlowOp } from "../../src/lib/schema/ops";
import { validateFlow } from "../../src/lib/schema/validate";
import { estimateUsd, type Usage } from "../../src/lib/agent/cost";
import { check } from "./harness";
import { baseFlow } from "./helpers";

export async function run(): Promise<void> {
// ---------------------------------------------------------------------------
// 1. gate.ts — constantTimeEqual + token tag separation
// ---------------------------------------------------------------------------

check("constantTimeEqual: equal strings → true", constantTimeEqual("abc123", "abc123"));
check(
  "constantTimeEqual: single-char difference → false",
  constantTimeEqual("abc123", "abc124") === false,
);
check(
  "constantTimeEqual: single-char difference at start → false",
  constantTimeEqual("Xbc123", "abc123") === false,
);
check(
  "constantTimeEqual: different lengths → false",
  constantTimeEqual("abc", "abc1") === false,
);
check(
  "constantTimeEqual: prefix is not equal (different lengths) → false",
  constantTimeEqual("abc123", "abc") === false,
);
check("constantTimeEqual: two empty strings → true", constantTimeEqual("", ""));
check(
  "constantTimeEqual: empty vs non-empty → false",
  constantTimeEqual("", "a") === false,
);
check(
  "constantTimeEqual: non-empty vs empty → false",
  constantTimeEqual("a", "") === false,
);
// A 64-hex-char token (the real cookie shape) flips on exactly one nibble.
{
  const tok = "a".repeat(64);
  const flipped = "a".repeat(63) + "b";
  check(
    "constantTimeEqual: 64-char token, one nibble flipped → false",
    constantTimeEqual(tok, flipped) === false,
  );
}

// Async token checks.
{
  const secret = "shared-secret-value";

  const g = await gateToken(secret);
  const a = await adminToken(secret);

  check(
    "gateToken: deterministic for the same secret",
    g === (await gateToken(secret)),
  );
  check(
    "adminToken: deterministic for the same secret",
    a === (await adminToken(secret)),
  );
  check(
    "TAG SEPARATION: gateToken !== adminToken for the SAME secret",
    g !== a,
    `gate=${g.slice(0, 12)}… admin=${a.slice(0, 12)}…`,
  );
  // Defense-in-depth: a gate cookie must not constant-time-equal an admin token.
  check(
    "TAG SEPARATION: a gate token can't authenticate as an admin token",
    constantTimeEqual(g, a) === false,
  );
  check(
    "gateToken: hex-shaped HMAC-SHA256 (64 hex chars)",
    /^[0-9a-f]{64}$/.test(g),
  );
  check(
    "adminToken: hex-shaped HMAC-SHA256 (64 hex chars)",
    /^[0-9a-f]{64}$/.test(a),
  );
  // Different secrets must yield different tokens (sanity on the keying).
  check(
    "gateToken: different secret → different token",
    g !== (await gateToken(secret + "x")),
  );

  // Admin token expiry: the UTC ISO week is folded into the HMAC message.
  check("isoWeekKey: mid-week date", isoWeekKey(new Date("2026-10-01T12:00:00Z")) === "2026-W40");
  check("isoWeekKey: Monday 00:00 UTC starts a new week", isoWeekKey(new Date("2026-10-05T00:00:00Z")) === "2026-W41");
  check("isoWeekKey: Sunday 23:59 UTC is still the old week", isoWeekKey(new Date("2026-10-04T23:59:59Z")) === "2026-W40");
  check("isoWeekKey: 2021-01-01 belongs to ISO year 2020", isoWeekKey(new Date("2021-01-01T00:00:00Z")) === "2020-W53");
  check("isoWeekKey: 2024-12-30 belongs to ISO year 2025", isoWeekKey(new Date("2024-12-30T00:00:00Z")) === "2025-W01");

  const wk40 = new Date("2026-10-01T12:00:00Z");
  const wk41 = new Date("2026-10-08T12:00:00Z");
  const wk42 = new Date("2026-10-15T12:00:00Z");
  const t40 = await adminToken(secret, wk40);
  const t41 = await adminToken(secret, wk41);
  check("adminToken: same week -> same token", t40 === (await adminToken(secret, new Date("2026-10-04T23:59:59Z"))));
  check("adminToken: different week -> different token", t40 !== t41);
  check("adminToken: same ISO week number a year later -> different token", t40 !== (await adminToken(secret, new Date("2027-10-07T12:00:00Z"))));
  check("adminToken: still hex-shaped HMAC-SHA256 with a week folded in", /^[0-9a-f]{64}$/.test(t40));
  check("adminToken: week-folded token is not the gate token", t40 !== g);

  const nowOk = await adminTokensAccepted(secret, wk41);
  check("admin cookie: this week's token is accepted", nowOk.some((t) => constantTimeEqual(t, t41)));
  check("admin cookie: last week's token is accepted", nowOk.some((t) => constantTimeEqual(t, t40)));
  const later = await adminTokensAccepted(secret, wk42);
  check("admin cookie: a token two weeks old is rejected", !later.some((t) => constantTimeEqual(t, t40)));
  const t42 = await adminToken(secret, wk42);
  check("admin cookie: a token from next week is rejected", !nowOk.some((t) => constantTimeEqual(t, t42)));
}

// update_node on a non-existent id: must not throw, must stay valid, no-op.
{
  const before = baseFlow();
  let threw = false;
  let after = before;
  try {
    after = applyOp(before, {
      op: "update_node",
      id: "does-not-exist",
      set: { label: "ghost" },
    } as FlowOp);
  } catch {
    threw = true;
  }
  check("applyOp update_node missing id: does not throw", !threw);
  check("applyOp update_node missing id: result stays schema-valid", validateFlow(after).ok);
  check(
    "applyOp update_node missing id: node set unchanged (no-op)",
    after.nodes.length === before.nodes.length &&
      after.nodes[0].label === "Cardholder",
  );
}

// update_edge on a non-existent id: must not throw, must stay valid, no-op.
{
  const before = baseFlow();
  let threw = false;
  let after = before;
  try {
    after = applyOp(before, {
      op: "update_edge",
      id: "no-such-edge",
      set: { label: "ghost" },
    } as FlowOp);
  } catch {
    threw = true;
  }
  check("applyOp update_edge missing id: does not throw", !threw);
  check("applyOp update_edge missing id: result stays schema-valid", validateFlow(after).ok);
  check(
    "applyOp update_edge missing id: edge set unchanged (no-op)",
    after.edges.length === before.edges.length,
  );
}

// remove_edge on a non-existent id: must not throw, must stay valid, no-op.
{
  const before = baseFlow();
  let threw = false;
  let after = before;
  try {
    after = applyOp(before, { op: "remove_edge", id: "no-such-edge" } as FlowOp);
  } catch {
    threw = true;
  }
  check("applyOp remove_edge missing id: does not throw", !threw);
  check("applyOp remove_edge missing id: result stays schema-valid", validateFlow(after).ok);
  check(
    "applyOp remove_edge missing id: edge count unchanged (no-op)",
    after.edges.length === before.edges.length,
  );
}

// remove_node on a non-existent id: must not throw, must stay valid, no-op.
{
  const before = baseFlow();
  let threw = false;
  let after = before;
  try {
    after = applyOp(before, { op: "remove_node", id: "no-such-node" } as FlowOp);
  } catch {
    threw = true;
  }
  check("applyOp remove_node missing id: does not throw", !threw);
  check("applyOp remove_node missing id: result stays schema-valid", validateFlow(after).ok);
  check(
    "applyOp remove_node missing id: node count unchanged (no-op)",
    after.nodes.length === before.nodes.length,
  );
}

// Happy add_node + add_edge, then remove_edge + remove_node round-trips clean.
{
  const start = baseFlow();
  const built = applyOps(start, [
    { op: "add_node", id: "n-src", type: "institution", label: "Acquirer" } as FlowOp,
    {
      op: "add_edge",
      id: "e-1",
      source: "n-src",
      target: "n-keep",
      type: "settlement",
      rail: "Visa",
      currency: "USD",
    } as FlowOp,
  ]);
  const builtValid = validateFlow(built);
  check("applyOp add_node+add_edge: result schema-valid", builtValid.ok, builtValid.ok ? "" : builtValid.errors.join("; "));
  check(
    "applyOp add_node+add_edge: counts increased",
    built.nodes.length === 2 && built.edges.length === 1,
  );

  const removed = applyOps(built, [
    { op: "remove_edge", id: "e-1" } as FlowOp,
    { op: "remove_node", id: "n-src" } as FlowOp,
  ]);
  const removedValid = validateFlow(removed);
  check(
    "applyOp remove round-trip: back to base, schema-valid",
    removedValid.ok,
    removedValid.ok ? "" : removedValid.errors.join("; "),
  );
  check(
    "applyOp remove round-trip: counts restored to base",
    removed.nodes.length === 1 && removed.edges.length === 0,
  );

  // remove_node also cascades: removing an endpoint must drop its dangling edges
  // so the flow can never reference a missing node (which would fail validation).
  const cascade = applyOp(built, { op: "remove_node", id: "n-src" } as FlowOp);
  const cascadeValid = validateFlow(cascade);
  check(
    "applyOp remove_node: cascades to dangling edges, stays valid",
    cascadeValid.ok && cascade.edges.length === 0,
    cascadeValid.ok ? "" : cascadeValid.errors.join("; "),
  );
}

// ---------------------------------------------------------------------------
// 3. agent/cost.ts — unknown-model fail-safe
// ---------------------------------------------------------------------------
{
  const usage: Usage = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };
  // Priciest known row is claude-fable-5 ([10, 50]).
  const priciest = estimateUsd("claude-fable-5", usage);
  const unknown = estimateUsd("totally-made-up-model-name", usage);
  check("estimateUsd unknown model: returns a number", typeof unknown === "number");
  check("estimateUsd unknown model: strictly positive", unknown > 0, `got ${unknown}`);
  check(
    "estimateUsd unknown model: >= priciest known rate (cap stays armed)",
    unknown >= priciest,
    `unknown=${unknown} priciest=${priciest}`,
  );
}

// Known-model branches: a recognized model returns a sane, strictly-positive
// estimate that scales with token volume (no caching here, so it's a clean
// proportionality check on the pure pricing math).
{
  const noCache = (input: number, output: number): Usage => ({
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
  });
  // gpt-5-mini pricing row [0.25, 2.0] per 1M in/out — exercises the cache-aware math; the live heavy model is the configured OPENAI_MODEL.
  const small = estimateUsd("gpt-5-mini", noCache(1_000_000, 0));
  check("estimateUsd gpt-5-mini: input-only run is a positive number", small > 0, `got ${small}`);
  // 1M input @ $0.25/1M with zero output ≈ $0.25.
  check(
    "estimateUsd gpt-5-mini: 1M input-only ≈ $0.25 (input rate)",
    Math.abs(small - 0.25) < 1e-6,
    `got ${small}`,
  );
  // Doubling output tokens raises the estimate (output is billed).
  const out1 = estimateUsd("gpt-5-mini", noCache(0, 1_000_000));
  const out2 = estimateUsd("gpt-5-mini", noCache(0, 2_000_000));
  check("estimateUsd gpt-5-mini: 1M output-only is positive", out1 > 0, `got ${out1}`);
  check(
    "estimateUsd gpt-5-mini: 2x output tokens → ~2x estimate (proportional)",
    Math.abs(out2 - 2 * out1) < 1e-6,
    `out1=${out1} out2=${out2}`,
  );
  // OpenAI cache path: prompt_tokens INCLUDES cached, billed once at ~0.1x — so a
  // fully-cached prompt costs ~10x LESS than the same volume billed at full input.
  const fullInput = estimateUsd("gpt-5-mini", noCache(1_000_000, 0));
  const allCached = estimateUsd("gpt-5-mini", {
    input: 1_000_000,
    output: 0,
    cacheRead: 1_000_000,
    cacheWrite: 0,
  });
  check(
    "estimateUsd gpt-5-mini: a fully-cached prompt is cheaper than full-rate input",
    allCached < fullInput && allCached > 0,
    `cached=${allCached} full=${fullInput}`,
  );
  // OpenRouter defaults (models.ts): the primary and the fallback both price
  // from their own rows, never the fail-safe maximum.
  const lunaInput = estimateUsd("openai/gpt-6-luna", noCache(1_000_000, 0));
  check("estimateUsd openai/gpt-6-luna: 1M input-only ≈ $0.10", Math.abs(lunaInput - 0.1) < 1e-6, `got ${lunaInput}`);
  const haikuInput = estimateUsd("anthropic/claude-haiku-4.5", noCache(1_000_000, 0));
  check("estimateUsd anthropic/claude-haiku-4.5: 1M input-only ≈ $1", Math.abs(haikuInput - 1) < 1e-6, `got ${haikuInput}`);
  // Zero usage on a known model → exactly $0 (no spurious floor).
  check(
    "estimateUsd gpt-5-mini: zero usage → exactly 0",
    estimateUsd("gpt-5-mini", noCache(0, 0)) === 0,
  );
}
}
