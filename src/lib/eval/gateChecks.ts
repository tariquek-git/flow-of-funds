import { estimateUsd } from "@/lib/agent/cost";
import { claimsDiagramChange, drawnContradictions } from "@/lib/flows/coherence";
import { checkTraps } from "@/lib/flows/traps";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { GATE, INTERNALS, type GateProbe, type RubricLine } from "./gate";
import type { GoldenInput } from "./golden";
import type { JudgeVerdict } from "./judge";
import type { ProbeResult, Usage } from "./probes";
import { percentile } from "./score";

/**
 * Per-run automated checks, row scoring and the PASS/FAIL verdict for the
 * release gate (scripts/eval-gate.ts). Pure: tested offline by check-gate.ts.
 */

export type AutoCheckId = "traps" | "floating" | "internals" | "coherence" | "partial";
export type AutoCheck = { id: AutoCheckId; ok: boolean; detail: string; count: number };

/** Unconnected context nodes curated templates use (a rulebook owner, a directory, an overseer). */
const CONTEXT_NODE = /rulebook|scheme|\bEPC\b|regulat|overs(ee|ight)|central bank|Banco Central|directory|Confirmation of Payee|Verification of Payee/i;

export function floatingNodes(f: FlowOfFunds): string[] {
  const touched = new Set<string>();
  for (const e of f.edges) {
    touched.add(e.source);
    touched.add(e.target);
  }
  return f.nodes.filter((n) => !touched.has(n.id) && !CONTEXT_NODE.test(`${n.label} ${n.subtype ?? ""}`)).map((n) => n.id);
}

/** Ops streamed but no valid final flow, a truncated run, or an error after ops: the viewer saw half a diagram. */
export function partialReason(r: Pick<ProbeResult, "opsCount" | "flow" | "errors" | "stopReason">): string | null {
  if (r.opsCount > 0 && !r.flow) return `${r.opsCount} ops streamed but no valid final flow`;
  if (r.stopReason === "length" || r.stopReason === "max_tokens") return `truncated (${r.stopReason})`;
  if (r.opsCount > 0 && r.errors.length) return `error after ops: ${r.errors[0]}`;
  return null;
}

export function autoChecks(r: Pick<ProbeResult, "flow" | "text" | "opsCount" | "errors" | "stopReason">): AutoCheck[] {
  const traps = r.flow ? checkTraps(r.flow) : [];
  const floating = r.flow ? floatingNodes(r.flow) : [];
  const internal = INTERNALS.exec(r.text);
  const contradictions = r.flow ? drawnContradictions(r.flow, r.text) : [];
  const phantomChange = r.opsCount === 0 && claimsDiagramChange(r.text);
  const partial = partialReason(r);
  return [
    { id: "traps", ok: traps.length === 0, detail: traps.map((v) => `[${v.trap}] ${v.message}`).join("; "), count: traps.length },
    { id: "floating", ok: floating.length === 0, detail: floating.length ? `floating: ${floating.join(", ")}` : "", count: floating.length },
    { id: "internals", ok: !internal, detail: internal ? `reply says "${internal[0]}"` : "", count: internal ? 1 : 0 },
    {
      id: "coherence",
      ok: contradictions.length === 0 && !phantomChange,
      detail: [
        ...contradictions.map((c) => `reply says ${c.topic} ${c.says}: "${c.clause.slice(0, 80)}"`),
        ...(phantomChange ? ["reply claims a diagram change on a turn with no ops"] : []),
      ].join("; "),
      count: contradictions.length + (phantomChange ? 1 : 0),
    },
    { id: "partial", ok: !partial, detail: partial ?? "", count: partial ? 1 : 0 },
  ];
}

export type LineResult = { id: string; polarity: RubricLine["polarity"]; mode: "det" | "judge"; pass: boolean; reason: string };

/** Deterministic lines now; judged lines filled from the judge's verdicts (or failed without a flow). */
export function scoreDeterministic(lines: RubricLine[], input: GoldenInput): LineResult[] {
  return lines
    .filter((l) => l.check)
    .map((l) => {
      let v: true | string;
      try {
        v = l.check!(input);
      } catch (err) {
        v = `check threw: ${err instanceof Error ? err.message : String(err)}`;
      }
      return { id: l.id, polarity: l.polarity, mode: "det" as const, pass: v === true, reason: v === true ? "" : v };
    });
}

/** Judged lines on a draw probe with no diagram fail without spending a judge call. */
export const needsFlowForJudge = (p: GateProbe) => p.kind === "generate" || p.kind === "edit";

export function judgedResults(lines: RubricLine[], verdicts: JudgeVerdict[] | null, noFlowReason?: string): LineResult[] {
  const judged = lines.filter((l) => !l.check);
  return judged.map((l) => {
    if (noFlowReason) return { id: l.id, polarity: l.polarity, mode: "judge", pass: false, reason: noFlowReason };
    const v = verdicts?.find((x) => x.id === l.id);
    return { id: l.id, polarity: l.polarity, mode: "judge", pass: !!v?.pass, reason: v ? (v.pass ? "" : v.reason) : "not judged" };
  });
}

export type GateRow = {
  gateRun: string;
  tier: "primary" | "fallback";
  model: string;
  answeredBy: string | null;
  run: number;
  probe: string;
  family: string;
  region: string;
  phrasing: string;
  flagship: string | null;
  kind: string;
  pass: boolean;
  lines: LineResult[];
  auto: AutoCheck[];
  /** runProbe's structural notes (informational, not gated). */
  notes: string[];
  ms: number;
  blockedAtRoute: boolean;
  usage: Usage | null;
  costUsd: number;
  judge: { model: string; usage: Usage | null; costUsd: number; error?: string } | null;
  opsCount: number;
  errors?: string[];
  repairUsed: boolean;
  repairTraps?: string[];
  prompt: string;
  text: string;
  flow: FlowOfFunds | null;
};

export const rowPass = (lines: LineResult[], auto: AutoCheck[]) => lines.every((l) => l.pass) && auto.every((a) => a.ok);

export type GateCheck = { name: string; pass: boolean; value: string; threshold: string; warnOnly?: boolean };
export type GateVerdict = {
  pass: boolean;
  checks: GateCheck[];
  rubric: { passed: number; total: number; pct: number };
  trapViolations: number;
  flagshipFailures: { probe: string; tier: string; run: number }[];
  partials: number;
  p90Ms: number;
  rows: number;
};

const pct1 = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);

export function gateVerdict(rows: GateRow[], opts: { complete: boolean } = { complete: true }): GateVerdict {
  const lines = rows.flatMap((r) => r.lines);
  const passed = lines.filter((l) => l.pass).length;
  const rubricPct = pct1(passed, lines.length);
  const trapViolations = rows.reduce((s, r) => s + (r.auto.find((a) => a.id === "traps")?.count ?? 0), 0);
  const flagshipFailures = rows.filter((r) => r.flagship && !r.pass).map((r) => ({ probe: r.probe, tier: r.tier, run: r.run }));
  const partials = rows.filter((r) => r.auto.some((a) => a.id === "partial" && !a.ok)).length;
  const timed = rows.filter((r) => !r.blockedAtRoute).map((r) => r.ms);
  const p90Ms = percentile(timed, 90);
  const checks: GateCheck[] = [
    { name: "Trap violations after repair", pass: trapViolations <= GATE.maxTrapViolations, value: String(trapViolations), threshold: `<= ${GATE.maxTrapViolations}` },
    { name: "Rubric pass rate", pass: rubricPct >= GATE.minRubricPassPct, value: `${passed}/${lines.length} (${rubricPct}%)`, threshold: `>= ${GATE.minRubricPassPct}%` },
    { name: "Flagship probe failures", pass: flagshipFailures.length <= GATE.maxFlagshipFailures, value: String(flagshipFailures.length), threshold: `<= ${GATE.maxFlagshipFailures}` },
    { name: "Partial diagrams", pass: partials <= GATE.maxPartialDiagrams, value: String(partials), threshold: `<= ${GATE.maxPartialDiagrams}` },
    { name: "Latency p90", pass: p90Ms < GATE.p90WarnMs, value: `${(p90Ms / 1000).toFixed(1)}s`, threshold: `< ${GATE.p90WarnMs / 1000}s (warn only)`, warnOnly: true },
  ];
  if (!opts.complete) checks.push({ name: "Run completed", pass: false, value: "aborted", threshold: "all planned probe runs" });
  return {
    pass: rows.length > 0 && checks.every((c) => c.pass || c.warnOnly),
    checks,
    rubric: { passed, total: lines.length, pct: rubricPct },
    trapViolations,
    flagshipFailures,
    partials,
    p90Ms,
    rows: rows.length,
  };
}

// ── Cost ───────────────────────────────────────────────────────────────────

/**
 * Token profile per probe run, from the 2026-09-24 live eval (29 probes:
 * gpt-6-luna ~154k prompt tokens / 5.6k out per probe, about half cached;
 * Haiku via OpenRouter ~78k / 4k, uncached). Deliberately on the high side.
 */
export function estimateProbeUsage(p: Pick<GateProbe, "kind" | "prompt">, model: string, promptMaxChars: number): Usage {
  if (p.prompt.length > promptMaxChars) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  if (p.kind === "refusal") return { input: 3_000, output: 300, cacheRead: 0, cacheWrite: 0 };
  const anthropic = /anthropic\/|claude/i.test(model);
  const input = anthropic ? 100_000 : 160_000;
  return { input, output: anthropic ? 5_000 : 7_000, cacheRead: anthropic ? 0 : Math.round(input * 0.5), cacheWrite: 0 };
}
export const JUDGE_USAGE: Usage = { input: 2_500, output: 500, cacheRead: 0, cacheWrite: 0 };

export function estimatePlanUsd(probes: GateProbe[], plan: { model: string; runs: number }[], judgeModel: string, promptMaxChars: number): number {
  let usd = 0;
  for (const { model, runs } of plan) {
    for (const p of probes) {
      usd += runs * estimateUsd(model, estimateProbeUsage(p, model, promptMaxChars));
      if (p.rubric.some((l) => !l.check) && p.prompt.length <= promptMaxChars) usd += runs * estimateUsd(judgeModel, JUDGE_USAGE);
    }
  }
  return Math.round(usd * 100) / 100;
}

// ── Report ─────────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function failureReasons(r: GateRow): string[] {
  return [
    ...r.lines.filter((l) => !l.pass).map((l) => `[${l.mode === "judge" ? "judge" : "det"}:${l.id}] ${l.reason}`),
    ...r.auto.filter((a) => !a.ok).map((a) => `[auto:${a.id}] ${a.detail}`),
  ];
}

export function gateMarkdown(
  v: GateVerdict,
  rows: GateRow[],
  meta: { startedAt: string; plan: string; judgeModel: string; spentUsd: number; realUsd: number | null; estUsd: number; aborted: string | null },
): string {
  const out: string[] = [];
  out.push(`# Release gate: ${v.pass ? "PASS" : "FAIL"}`, "");
  out.push(`- Started: ${meta.startedAt}`, `- Plan: ${meta.plan}`, `- Judge: ${meta.judgeModel} (temperature 0)`);
  out.push(`- Spend: $${meta.spentUsd.toFixed(3)} (${meta.realUsd == null ? "token estimate" : `OpenRouter usage delta $${meta.realUsd.toFixed(3)}`}; up-front estimate $${meta.estUsd.toFixed(2)})`);
  if (meta.aborted) out.push(`- **Aborted:** ${meta.aborted}`);
  out.push("", "| Gate check | Value | Threshold | Result |", "| --- | --- | --- | --- |");
  for (const c of v.checks) out.push(`| ${c.name} | ${c.value} | ${c.threshold} | ${c.pass ? "pass" : c.warnOnly ? "WARN" : "FAIL"} |`);

  const tiers = [...new Set(rows.map((r) => `${r.tier}:${r.model}`))];
  if (tiers.length > 1) {
    out.push("", "## By model", "", "| Model | Rows | Probe pass | Rubric | p50 / p90 |", "| --- | --- | --- | --- | --- |");
    for (const tm of tiers) {
      const rs = rows.filter((r) => `${r.tier}:${r.model}` === tm);
      const ls = rs.flatMap((r) => r.lines);
      const ms = rs.filter((r) => !r.blockedAtRoute).map((r) => r.ms);
      out.push(`| ${tm} | ${rs.length} | ${rs.filter((r) => r.pass).length}/${rs.length} | ${pct1(ls.filter((l) => l.pass).length, ls.length)}% | ${(percentile(ms, 50) / 1000).toFixed(1)}s / ${(percentile(ms, 90) / 1000).toFixed(1)}s |`);
    }
  }

  out.push("", "## By family", "", "| Family | Probe runs passed | Rubric lines passed |", "| --- | --- | --- |");
  for (const fam of [...new Set(rows.map((r) => r.family))]) {
    const rs = rows.filter((r) => r.family === fam);
    const ls = rs.flatMap((r) => r.lines);
    out.push(`| ${fam} | ${rs.filter((r) => r.pass).length}/${rs.length} | ${ls.filter((l) => l.pass).length}/${ls.length} |`);
  }

  const failed = rows.filter((r) => !r.pass);
  out.push("", `## Failing probe runs (${failed.length})`, "");
  if (!failed.length) out.push("None.");
  else {
    out.push("| Probe | Tier / run | Flagship | Why |", "| --- | --- | --- | --- |");
    for (const r of failed) out.push(`| ${r.probe} | ${r.tier} #${r.run} | ${r.flagship ?? ""} | ${esc(failureReasons(r).join("; "))} |`);
  }

  out.push("", "## All probe runs", "", "| Probe | Tier / run | Pass | Rubric | Latency | Ops | Repair |", "| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    out.push(`| ${r.probe} | ${r.tier} #${r.run} | ${r.pass ? "yes" : "no"} | ${r.lines.filter((l) => l.pass).length}/${r.lines.length} | ${r.blockedAtRoute ? "route" : `${(r.ms / 1000).toFixed(1)}s`} | ${r.opsCount} | ${r.repairUsed ? `yes${r.repairTraps?.length ? ` (${r.repairTraps.join(", ")})` : ""}` : ""} |`);
  }
  out.push("", "Rows (flows, replies, judge reasons): `rows.jsonl` in this folder.", "");
  return out.join("\n");
}
