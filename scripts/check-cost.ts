/**
 * Cost table checks (src/lib/agent/cost.ts). No network, no API spend.
 *
 * Guards the 2026-09-24 incident: an OpenRouter id (deepseek/deepseek-v4-flash)
 * had no PRICING row, fell back to the priciest known rates, and one generation
 * logged at $0.86 instead of a fraction of a cent.
 */
import { estimateUsd, fallbackPrice, resolvePrice, type Usage } from "../src/lib/agent/cost";
import { isReasoningModelId, needsReasoningBudget, rejectsForcedToolChoice, shortVerdictParams } from "../src/lib/agent/models";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
};

// 1M in + 1M out, nothing cached: the estimate is exactly in + out per M.
const ONE_M: Usage = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

const BENCHMARK: [string, number, number][] = [
  ["deepseek/deepseek-v4-flash", 0.082, 0.165],
  ["qwen/qwen3.8-flash", 0.15, 0.47],
  ["z-ai/glm-5.3-flash", 0.15, 0.5],
  ["openai/gpt-6-luna", 0.1, 0.5],
  ["google/gemini-3.8-flash", 0.75, 3.75],
  ["openai/gpt-5.4-mini", 0.75, 4.5],
  ["anthropic/claude-haiku-4.5", 1, 5],
  ["anthropic/claude-sonnet-5", 2, 10],
  ["anthropic/claude-opus-5.5", 4, 20],
  ["anthropic/claude-sonnet-5.5", 2, 10],
  ["anthropic/claude-haiku-5.5", 0.1, 0.5],
];

delete process.env.OPENAI_MODEL;
delete process.env.FOF_MODEL_PRICE_IN;
delete process.env.FOF_MODEL_PRICE_OUT;

const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...args: unknown[]) => {
  warnings.push(args.map(String).join(" "));
};

try {
  for (const [id, inM, outM] of BENCHMARK) {
    const p = resolvePrice(id);
    check(`${id} resolves to $${inM}/$${outM}`, !!p && p[0] === inM && p[1] === outM, `got ${JSON.stringify(p)}`);
    const usd = estimateUsd(id, ONE_M);
    check(`${id} estimate for 1M+1M = $${inM + outM}`, near(usd, Math.round((inM + outM) * 10000) / 10000), `got ${usd}`);
  }
  check("benchmark models never warn", warnings.length === 0, warnings.join(" | "));

  // Bare-id fallback: an OpenRouter id with no own row uses the direct-vendor row.
  const bare = resolvePrice("openai/gpt-4.1-mini");
  check("vendor/model falls back to the bare id row", !!bare && bare[0] === 0.4 && bare[1] === 1.6, JSON.stringify(bare));
  const dotted = resolvePrice("anthropic/claude-sonnet-4.6");
  check("dotted OpenRouter version maps to the dashed Anthropic id", !!dotted && dotted[0] === 3, JSON.stringify(dotted));

  // The live-QA case: a mostly-cached DeepSeek Flash round via OpenRouter must
  // cost cents at most, never the $0.86 the fallback produced.
  const qa: Usage = { input: 60_000, output: 6_000, cacheRead: 40_000, cacheWrite: 0 };
  const qaUsd = estimateUsd("deepseek/deepseek-v4-flash", qa);
  check("realistic deepseek-v4-flash run costs under $0.01", qaUsd > 0 && qaUsd < 0.01, `got $${qaUsd}`);

  // Unknown model: conservative fallback, warns exactly once, content-free.
  const unknownId = "acme/never-heard-of-it-9000";
  const before = warnings.length;
  const u1 = estimateUsd(unknownId, ONE_M);
  const u2 = estimateUsd(unknownId, ONE_M);
  const [fin, fout] = fallbackPrice();
  check("unknown model uses the fallback price", near(u1, fin + fout) && u1 === u2, `got ${u1}, fallback ${fin}+${fout}`);
  check("fallback is the priciest known rate (>= Fable 5)", fin >= 10 && fout >= 50, `${fin}/${fout}`);
  const newWarnings = warnings.slice(before);
  check("unknown model warns exactly once", newWarnings.length === 1, `${newWarnings.length} warnings`);
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(newWarnings[0] ?? "");
  } catch {
    parsed = null;
  }
  check(
    "fallback warning is a content-free evt line",
    !!parsed && parsed.evt === "cost_price_fallback" && parsed.model === unknownId,
    newWarnings[0] ?? "",
  );
  check("resolvePrice returns null for an unknown model", resolvePrice(unknownId) === null);

  // Env override for the active build model only.
  process.env.OPENAI_MODEL = "acme/brand-new";
  process.env.FOF_MODEL_PRICE_IN = "0.2";
  process.env.FOF_MODEL_PRICE_OUT = "0.8";
  const o = resolvePrice("acme/brand-new");
  check("FOF_MODEL_PRICE_IN/OUT prices the active model", !!o && o[0] === 0.2 && o[1] === 0.8, JSON.stringify(o));
  check("override does not leak to other models", resolvePrice("acme/other") === null);
  process.env.FOF_MODEL_PRICE_OUT = "not-a-number";
  check("malformed override is ignored (fails safe)", resolvePrice("acme/brand-new") === null);
} finally {
  console.warn = realWarn;
  delete process.env.OPENAI_MODEL;
  delete process.env.FOF_MODEL_PRICE_IN;
  delete process.env.FOF_MODEL_PRICE_OUT;
}

// Claude 5.5 request shape: no sampling fields, no forced tool choice,
// reasoning-sized loops, but no reasoning_effort (OpenAI-only field).
for (const m of ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "anthropic/claude-haiku-5.5"]) {
  const v = shortVerdictParams(m, 24) as Record<string, unknown>;
  check(`${m}: verdict call sends no temperature`, !("temperature" in v) && (v.max_tokens as number) > 24);
  check(`${m}: forced tool choice becomes auto`, rejectsForcedToolChoice(m));
  check(`${m}: gets the reasoning loop budget`, needsReasoningBudget(m));
  check(`${m}: never sent reasoning_effort`, !isReasoningModelId(m));
}
check("Haiku 4.5 keeps forced tool choice", !rejectsForcedToolChoice("anthropic/claude-haiku-4.5"));
check("gpt-6-luna keeps forced tool choice and reasoning_effort", !rejectsForcedToolChoice("openai/gpt-6-luna") && isReasoningModelId("openai/gpt-6-luna"));

if (failed) {
  console.log(`\n${failed} cost check(s) failed.`);
  process.exit(1);
}
console.log("✓ Cost table: all checks passed.");
