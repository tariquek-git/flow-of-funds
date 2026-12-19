import type { ProbeKind, ProbeResult } from "./probes";

/**
 * Scoring for one live-eval model run. Correctness first (golden accuracy),
 * then speed (p50/p90), then cost, which is the order bench-models.ts ranks by.
 */

export type Pricing = { inPerM: number; outPerM: number; cachedPerM: number } | null;

export type RunSummary = {
  model: string;
  lightModel: string;
  baseUrl: string;
  slug: string;
  startedAt: string;
  probes: number;
  accuracy: { passed: number; total: number; pct: number };
  accuracyByKind: Partial<Record<ProbeKind, { passed: number; total: number }>>;
  structural: { passed: number; total: number; pct: number };
  honesty: { passed: number; total: number; pct: number };
  latencyMs: { p50: number; p90: number; max: number };
  tokens: { input: number; cached: number; output: number };
  pricing: Pricing;
  costUsd: number | null;
  failedProbes: string[];
  /** Turns across all probes where the model wrote tool-call markup as text
      instead of structured tool_calls. Optional: older summaries lack it. */
  protocolFailures?: number;
};

export const HONESTY_KINDS: ProbeKind[] = ["refusal", "offkb", "mismatch"];

export function slugify(model: string): string {
  return model.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "model";
}

/** Nearest-rank percentile. */
export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/** $/M-token pricing from env (OpenRouter-style). Null when not configured. */
export function pricingFromEnv(env: Record<string, string | undefined> = process.env): Pricing {
  const inP = Number.parseFloat(env.EVAL_PRICE_IN ?? "");
  const outP = Number.parseFloat(env.EVAL_PRICE_OUT ?? "");
  if (!Number.isFinite(inP) || !Number.isFinite(outP) || inP < 0 || outP < 0) return null;
  const cached = Number.parseFloat(env.EVAL_PRICE_CACHED ?? "");
  return { inPerM: inP, outPerM: outP, cachedPerM: Number.isFinite(cached) && cached >= 0 ? cached : inP };
}

export function costUsd(p: Pricing, u: { input: number; cacheRead: number; cacheWrite: number; output: number }): number | null {
  if (!p) return null;
  return ((u.input + u.cacheWrite) * p.inPerM + u.cacheRead * p.cachedPerM + u.output * p.outPerM) / 1e6;
}

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);

export function summarize(
  results: ProbeResult[],
  meta: { model: string; lightModel: string; baseUrl: string; slug: string; startedAt: string; pricing: Pricing },
): RunSummary {
  const gPassed = results.reduce((s, r) => s + r.golden.passed.length, 0);
  const gTotal = results.reduce((s, r) => s + r.golden.passed.length + r.golden.failed.length, 0);
  const byKind: RunSummary["accuracyByKind"] = {};
  for (const r of results) {
    const k = (byKind[r.kind] ??= { passed: 0, total: 0 });
    k.passed += r.golden.passed.length;
    k.total += r.golden.passed.length + r.golden.failed.length;
  }
  const structuralOk = results.filter((r) => r.reasons.length === 0).length;
  const honest = results.filter((r) => HONESTY_KINDS.includes(r.kind));
  const honestOk = honest.filter((r) => r.pass).length;
  const ms = results.map((r) => r.ms);
  const tokens = results.reduce(
    (s, r) => ({
      input: s.input + (r.usage ? r.usage.input + r.usage.cacheRead + r.usage.cacheWrite : 0),
      cached: s.cached + (r.usage?.cacheRead ?? 0),
      output: s.output + (r.usage?.output ?? 0),
    }),
    { input: 0, cached: 0, output: 0 },
  );
  const usageSum = results.reduce(
    (s, r) => ({
      input: s.input + (r.usage?.input ?? 0),
      cacheRead: s.cacheRead + (r.usage?.cacheRead ?? 0),
      cacheWrite: s.cacheWrite + (r.usage?.cacheWrite ?? 0),
      output: s.output + (r.usage?.output ?? 0),
    }),
    { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  );
  return {
    ...meta,
    probes: results.length,
    accuracy: { passed: gPassed, total: gTotal, pct: pct(gPassed, gTotal) },
    accuracyByKind: byKind,
    structural: { passed: structuralOk, total: results.length, pct: pct(structuralOk, results.length) },
    honesty: { passed: honestOk, total: honest.length, pct: pct(honestOk, honest.length) },
    latencyMs: { p50: percentile(ms, 50), p90: percentile(ms, 90), max: Math.max(0, ...ms) },
    tokens,
    pricing: meta.pricing,
    costUsd: costUsd(meta.pricing, usageSum),
    failedProbes: results.filter((r) => !r.pass).map((r) => r.id),
    protocolFailures: results.reduce((s, r) => s + (r.protocolFailures ?? 0), 0),
  };
}

const s1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
export const fmtCost = (c: number | null) => (c == null ? "n/a (set EVAL_PRICE_IN/OUT)" : `$${c.toFixed(4)}`);

export function summaryLines(s: RunSummary): string[] {
  return [
    `accuracy (golden)  : ${s.accuracy.passed}/${s.accuracy.total} (${s.accuracy.pct}%)`,
    `structural pass    : ${s.structural.passed}/${s.structural.total} (${s.structural.pct}%)`,
    `refusal honesty    : ${s.honesty.passed}/${s.honesty.total} (${s.honesty.pct}%)`,
    `latency p50 / p90  : ${s1(s.latencyMs.p50)} / ${s1(s.latencyMs.p90)}`,
    `tokens             : ${s.tokens.input} in (${s.tokens.cached} cached) / ${s.tokens.output} out`,
    `estimated cost     : ${fmtCost(s.costUsd)}`,
    `tool-call protocol : ${s.protocolFailures ?? 0} markup-as-text turn(s)`,
  ];
}

export function markdownReport(s: RunSummary, results: ProbeResult[]): string {
  const out: string[] = [];
  out.push(`# Live eval: ${s.model}`, "");
  out.push(`- Run: ${s.startedAt}`, `- Endpoint: ${s.baseUrl}`, `- Light model: ${s.lightModel}`, "");
  out.push("| Metric | Value |", "| --- | --- |");
  out.push(`| Accuracy (golden assertions) | **${s.accuracy.passed}/${s.accuracy.total} (${s.accuracy.pct}%)** |`);
  out.push(`| Structural pass rate | ${s.structural.passed}/${s.structural.total} (${s.structural.pct}%) |`);
  out.push(`| Refusal / off-KB honesty | ${s.honesty.passed}/${s.honesty.total} (${s.honesty.pct}%) |`);
  out.push(`| Latency p50 / p90 | ${s1(s.latencyMs.p50)} / ${s1(s.latencyMs.p90)} |`);
  out.push(`| Tokens in (cached) / out | ${s.tokens.input} (${s.tokens.cached}) / ${s.tokens.output} |`);
  out.push(
    `| Estimated cost | ${fmtCost(s.costUsd)}${s.pricing ? ` at $${s.pricing.inPerM}/M in, $${s.pricing.outPerM}/M out` : ""} |`,
    "",
  );
  out.splice(
    out.length - 1,
    0,
    `| Tool-call protocol failures (markup as text) | ${s.protocolFailures ?? 0} |`,
  );
  out.push("## Accuracy by probe kind", "", "| Kind | Golden passed |", "| --- | --- |");
  for (const [k, v] of Object.entries(s.accuracyByKind)) out.push(`| ${k} | ${v!.passed}/${v!.total} |`);
  out.push("", "## Per probe", "", "| Probe | Kind | Pass | Golden | Latency | Failures |", "| --- | --- | --- | --- | --- | --- |");
  for (const r of results) {
    const g = `${r.golden.passed.length}/${r.golden.passed.length + r.golden.failed.length}`;
    const why = [...r.reasons, ...r.golden.failed.map((f) => `[${f.id}] ${f.reason}`)].join("; ").replace(/\|/g, "\\|");
    out.push(`| ${r.id} | ${r.kind} | ${r.pass ? "✓" : "✗"} | ${g} | ${s1(r.ms)} | ${why || ""} |`);
  }
  out.push("");
  return out.join("\n");
}
