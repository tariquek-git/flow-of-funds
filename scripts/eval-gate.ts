/**
 * Release-gate eval (expert review step 5). REAL API SPEND.
 *
 * Runs the gate probe set (src/lib/eval/gate.ts) N times on OPENAI_MODEL and
 * M times on OPENAI_FALLBACK_MODEL (the Haiku fallback), scores every run with
 * deterministic rubric lines + an LLM judge + automated checks, and prints
 * PASS/FAIL against the gate:
 *
 *   - 0 accuracy-trap violations after the repair round, across all runs
 *   - >= 95% rubric lines passed overall
 *   - 0 failures on the 10 flagship probes
 *   - 0 partial diagrams
 *   - p90 latency < 60s (reported, warn only)
 *
 *   OPENAI_API_KEY=<openrouter key> pnpm eval:gate -- --yes
 *   pnpm eval:gate -- --runs 1 --fallback-runs 0 --max-usd 1.50 --yes
 *   pnpm eval:gate -- --dry-run                  (plan + cost estimate, no network)
 *
 * Flags: --runs N (default 3) · --fallback-runs N (default 1) · --concurrency N
 * (default 2, max 3) · --max-usd X (default 4; aborts before exceeding it) ·
 * --only <substr>[,<substr>...] · --yes (required to spend) · --dry-run ·
 * --rescore <gate dir> (re-apply the CURRENT deterministic lines and automated
 * checks to stored rows, keeping the stored judge verdicts; no network).
 * Env: OPENAI_MODEL, OPENAI_FALLBACK_MODEL, EVAL_JUDGE_MODEL (default
 * OPENAI_MODEL_LIGHT, else OPENAI_MODEL).
 *
 * Spend: the cost estimate is printed up front. While running, spend is the
 * larger of the OpenRouter key-usage delta (GET /key, when the endpoint is
 * OpenRouter) and the token estimate (cached tokens billed once, cost.ts). A
 * probe is not started if it could push spend past --max-usd.
 *
 * Output: eval-results/gate-<date>/{rows.jsonl, summary.md, summary.json}
 * (gitignored: rows carry real prompts, flows and replies). Keys are never
 * printed; anything that looks like an OpenRouter key is redacted.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { billedModel, estimateUsd } from "../src/lib/agent/cost";
import { PROMPT_MAX_CHARS, PROMPT_TOO_LONG_MESSAGE } from "../src/lib/agent/limits";
import { chatCompletionsUrl, isOpenRouterBaseUrl, openaiBaseUrl, openaiFallbackModel, openaiHeavyModel } from "../src/lib/agent/models";
import { activeProvider } from "../src/lib/agent/run";
import { GATE, GATE_PROBES, type GateProbe } from "../src/lib/eval/gate";
import {
  autoChecks,
  estimatePlanUsd,
  estimateProbeUsage,
  failureReasons,
  gateMarkdown,
  gateVerdict,
  JUDGE_USAGE,
  judgedResults,
  needsFlowForJudge,
  rowPass,
  scoreDeterministic,
  type GateRow,
  type LineResult,
} from "../src/lib/eval/gateChecks";
import { callJudge } from "../src/lib/eval/judge";
import type { ProbeResult } from "../src/lib/eval/probes";
import { runProbe } from "../src/lib/eval/runProbe";

// ── args / env ─────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
function num(name: string, dflt: number): number {
  const i = argv.indexOf(name);
  if (i < 0) return dflt;
  const v = Number(argv[i + 1]);
  if (!Number.isFinite(v) || v < 0) {
    console.error(`${name} needs a non-negative number`);
    process.exit(2);
  }
  return v;
}
function str(name: string): string | null {
  const i = argv.indexOf(name);
  return i > -1 ? (argv[i + 1] ?? null) : null;
}

/** tsx doesn't load .env.local the way `next dev` does (same as eval-live.ts). */
function loadEnvLocal() {
  if (process.env.EVAL_NO_ENV_LOCAL || !existsSync(".env.local")) return;
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^["']|["']$/g, "");
    if (value && !(m[1] in process.env)) process.env[m[1]] = value;
  }
}

const redact = (s: string): string => {
  let out = s.replace(/sk-or-[A-Za-z0-9_-]{6,}/g, "sk-or-[REDACTED]");
  const key = process.env.OPENAI_API_KEY?.trim();
  if (key && key.length > 8) out = out.split(key).join("[REDACTED]");
  return out;
};
const log = (s: string) => console.log(redact(s));

// ── OpenRouter usage (real spend) ──────────────────────────────────────────
async function openRouterUsage(): Promise<number | null> {
  if (!isOpenRouterBaseUrl()) return null;
  try {
    const res = await fetch(`${openaiBaseUrl()}/key`, {
      headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY?.trim()}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { usage?: number } };
    return typeof body.data?.usage === "number" ? body.data.usage : null;
  } catch {
    return null;
  }
}

function outDir(): string {
  const base = join("eval-results", `gate-${new Date().toISOString().slice(0, 10)}`);
  for (let i = 1; ; i++) {
    const dir = i === 1 ? base : `${base}-${i}`;
    if (!existsSync(join(dir, "rows.jsonl"))) return dir;
  }
}

type Job = { tier: GateRow["tier"]; model: string; run: number; probe: GateProbe };

/** Offline: re-score stored rows after a rubric fix, without re-spending. */
function rescore(dir: string) {
  const src = join(dir, "rows.jsonl");
  if (!existsSync(src)) {
    console.error(`No ${src}`);
    process.exit(2);
  }
  const rows: GateRow[] = [];
  for (const line of readFileSync(src, "utf8").split("\n").filter(Boolean)) {
    const row = JSON.parse(line) as GateRow;
    const p = GATE_PROBES.find((x) => x.id === row.probe);
    if (!p) continue;
    const input = { flow: row.flow, text: row.text, opsCount: row.opsCount, errors: row.errors ?? [], before: p.currentFlow ?? null };
    const det = scoreDeterministic(p.rubric, input);
    const kept = new Map(row.lines.filter((l) => l.mode === "judge").map((l) => [l.id, l]));
    const lines = p.rubric.map((l) => (l.check ? det.find((d) => d.id === l.id)! : (kept.get(l.id) ?? { id: l.id, polarity: l.polarity, mode: "judge" as const, pass: false, reason: "not judged in the stored run" })));
    const stopPartial = row.auto.find((a) => a.id === "partial");
    const auto = autoChecks({ flow: row.flow, text: row.text, opsCount: row.opsCount, errors: row.errors ?? [], stopReason: null }).map((a) => (a.id === "partial" && stopPartial ? stopPartial : a));
    rows.push({ ...row, lines, auto, pass: rowPass(lines, auto) });
  }
  const verdict = gateVerdict(rows);
  writeFileSync(join(dir, "rows.rescored.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(join(dir, "summary.rescored.md"), gateMarkdown(verdict, rows, { startedAt: rows[0]?.gateRun ?? "", plan: `rescore of ${src}`, judgeModel: "stored verdicts", spentUsd: 0, realUsd: null, estUsd: 0, aborted: null }));
  for (const c of verdict.checks) log(`${c.pass ? "✓" : c.warnOnly ? "!" : "✗"} ${c.name.padEnd(30)} ${c.value.padEnd(20)} (${c.threshold})`);
  for (const r of rows.filter((x) => !x.pass)) log(`✗ ${r.probe}${r.flagship ? " (flagship)" : ""}: ${failureReasons(r).join("; ")}`);
  log(`\n${verdict.pass ? "PASS" : "FAIL"} (rescored): ${rows.filter((r) => r.pass).length}/${rows.length} probe runs passed · ${join(dir, "summary.rescored.md")}`);
  process.exit(verdict.pass ? 0 : 1);
}

async function main() {
  loadEnvLocal();
  const rescoreDir = str("--rescore");
  if (rescoreDir) return rescore(rescoreDir);
  const runs = Math.floor(num("--runs", 3));
  const fallbackRuns = Math.floor(num("--fallback-runs", 1));
  const concurrency = Math.min(3, Math.max(1, Math.floor(num("--concurrency", 2))));
  const maxUsd = num("--max-usd", 4);
  const only = str("--only");
  const dryRun = flag("--dry-run");

  const primary = openaiHeavyModel();
  const fallback = openaiFallbackModel();
  const judgeModel = process.env.EVAL_JUDGE_MODEL?.trim() || process.env.OPENAI_MODEL_LIGHT?.trim() || primary;
  // Comma list = any of the substrings (re-run only the probes that failed).
  const onlyParts = only ? only.split(",").map((x) => x.trim()).filter(Boolean) : [];
  const probes = onlyParts.length ? GATE_PROBES.filter((p) => onlyParts.some((o) => p.id.includes(o))) : GATE_PROBES;
  if (!probes.length) {
    console.error(`No gate probes match --only ${only}`);
    process.exit(2);
  }
  if (fallbackRuns > 0 && !fallback) {
    console.error("--fallback-runs > 0 but no OPENAI_FALLBACK_MODEL is configured (or it is 'none').");
    process.exit(2);
  }
  const plan = [
    { tier: "primary" as const, model: primary, runs },
    ...(fallbackRuns > 0 && fallback ? [{ tier: "fallback" as const, model: fallback, runs: fallbackRuns }] : []),
  ].filter((x) => x.runs > 0);
  const estUsd = estimatePlanUsd(probes, plan, judgeModel, PROMPT_MAX_CHARS);
  const planText = plan.map((x) => `${x.runs}x ${x.tier} ${x.model}`).join(" + ") + ` · ${probes.length} probes · concurrency ${concurrency}`;

  log(`Release gate · ${planText}`);
  log(`Endpoint: ${openaiBaseUrl()} · judge: ${judgeModel} · API key present: ${process.env.OPENAI_API_KEY?.trim() ? "yes" : "no"}`);
  log(`Estimated cost: $${estUsd.toFixed(2)} (token profile from the 2026-09-24 live eval) · cap --max-usd $${maxUsd.toFixed(2)}`);
  if (estUsd > maxUsd) log(`! The estimate exceeds the cap: the run will stop starting probes before real spend passes $${maxUsd.toFixed(2)} and report FAIL (incomplete).`);
  log(`Gate: 0 trap violations · >= ${GATE.minRubricPassPct}% rubric · 0 flagship failures · 0 partial diagrams · p90 < ${GATE.p90WarnMs / 1000}s (warn)`);
  if (dryRun) {
    for (const p of probes)
      log(`  - ${p.id.padEnd(28)} ${p.region.padEnd(12)} ${p.phrasing.padEnd(11)} ${p.rubric.filter((l) => l.check).length} det + ${p.rubric.filter((l) => !l.check).length} judged${p.flagship ? ` · flagship ${p.flagship}` : ""}`);
    log("[dry-run] no network calls made.");
    return;
  }
  if (!plan.length) {
    console.error("Nothing to run (--runs 0 and --fallback-runs 0).");
    process.exit(2);
  }
  if (activeProvider() !== "openai") {
    console.error("No live provider configured (OPENAI_API_KEY). The gate only means something against the real model.");
    process.exit(2);
  }
  if (!flag("--yes")) {
    log("This spends real money. Re-run with --yes to confirm.");
    process.exit(2);
  }

  const dir = outDir();
  mkdirSync(dir, { recursive: true });
  const rowsPath = join(dir, "rows.jsonl");
  writeFileSync(rowsPath, "");
  const startedAt = new Date().toISOString();
  const gateRun = startedAt;
  const apiKey = process.env.OPENAI_API_KEY!.trim();
  const usage0 = await openRouterUsage();
  let realUsd: number | null = usage0 == null ? null : 0;
  let estSpent = 0;
  const spent = () => Math.max(estSpent, realUsd ?? 0);
  let aborted: string | null = null;
  const rows: GateRow[] = [];
  log(`Real spend tracking: ${usage0 == null ? "token estimate only (no OpenRouter key usage)" : "OpenRouter key usage delta + token estimate"}`);
  log(`Writing ${rowsPath}\n`);

  const originalModel = process.env.OPENAI_MODEL;
  const originalFallback = process.env.OPENAI_FALLBACK_MODEL;

  for (const tier of plan) {
    if (aborted) break;
    // The fallback tier simulates "primary down": the fallback answers every
    // request itself, with no further fallback behind it.
    if (tier.tier === "fallback") {
      process.env.OPENAI_MODEL = tier.model;
      process.env.OPENAI_FALLBACK_MODEL = "none";
    } else {
      process.env.OPENAI_MODEL = originalModel ?? tier.model;
      if (originalFallback == null) delete process.env.OPENAI_FALLBACK_MODEL;
      else process.env.OPENAI_FALLBACK_MODEL = originalFallback;
    }
    const jobs: Job[] = [];
    for (let run = 1; run <= tier.runs; run++) for (const probe of probes) jobs.push({ tier: tier.tier, model: tier.model, run, probe });
    log(`── ${tier.tier}: ${tier.model} · ${jobs.length} probe runs ──`);

    let next = 0;
    const worker = async () => {
      while (!aborted && next < jobs.length) {
        const job = jobs[next++];
        const projected = estimateUsd(job.model, estimateProbeUsage(job.probe, job.model, PROMPT_MAX_CHARS)) + (job.probe.rubric.some((l) => !l.check) ? estimateUsd(judgeModel, JUDGE_USAGE) : 0);
        if (spent() + projected > maxUsd) {
          aborted = `spend $${spent().toFixed(3)} + next probe ~$${projected.toFixed(3)} would pass --max-usd $${maxUsd.toFixed(2)}`;
          break;
        }
        const row = await runJob(job, { gateRun, judgeModel, apiKey });
        rows.push(row);
        estSpent += row.costUsd + (row.judge?.costUsd ?? 0);
        const u = await openRouterUsage();
        if (u != null && usage0 != null) realUsd = Math.max(realUsd ?? 0, u - usage0);
        appendFileSync(rowsPath, redact(JSON.stringify(row)) + "\n");
        const lp = row.lines.filter((l) => l.pass).length;
        log(
          `${row.pass ? "✓" : "✗"} ${job.probe.id} [${job.tier} #${job.run}] ${row.blockedAtRoute ? "route" : `${(row.ms / 1000).toFixed(1)}s`} · rubric ${lp}/${row.lines.length}` +
            `${row.flagship ? " · flagship" : ""}${row.answeredBy && row.answeredBy !== job.model ? ` · answered by ${row.answeredBy}` : ""} · spend $${spent().toFixed(3)}` +
            (row.pass ? "" : `\n    ↳ ${failureReasons(row).join("\n    ↳ ")}`),
        );
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }
  process.env.OPENAI_MODEL = originalModel;
  if (originalFallback == null) delete process.env.OPENAI_FALLBACK_MODEL;
  else process.env.OPENAI_FALLBACK_MODEL = originalFallback;

  const planned = plan.reduce((s, x) => s + x.runs * probes.length, 0);
  const complete = !aborted && rows.length === planned;
  const verdict = gateVerdict(rows, { complete });
  const meta = { startedAt, plan: planText, judgeModel, spentUsd: spent(), realUsd, estUsd, aborted };
  writeFileSync(join(dir, "summary.md"), redact(gateMarkdown(verdict, rows, meta)));
  writeFileSync(join(dir, "summary.json"), redact(JSON.stringify({ ...meta, verdict }, null, 2)) + "\n");

  log("\n── Gate ─────────────────────────────────────────────────");
  for (const c of verdict.checks) log(`${c.pass ? "✓" : c.warnOnly ? "!" : "✗"} ${c.name.padEnd(30)} ${c.value.padEnd(20)} (${c.threshold})`);
  log(`spend              : $${spent().toFixed(3)}${realUsd == null ? " (token estimate)" : ` (OpenRouter delta $${realUsd.toFixed(3)}, token est $${estSpent.toFixed(3)})`}`);
  if (aborted) log(`aborted            : ${aborted}`);
  log(`results            : ${join(dir, "summary.md")}, ${rowsPath}`);
  log(`\n${verdict.pass ? "PASS" : "FAIL"}: release gate (${rows.filter((r) => r.pass).length}/${rows.length} probe runs passed)`);
  process.exit(verdict.pass ? 0 : 1);
}

async function runJob(job: Job, ctx: { gateRun: string; judgeModel: string; apiKey: string }): Promise<GateRow> {
  const p = job.probe;
  let r: ProbeResult;
  let blockedAtRoute = false;
  if (p.prompt.length > PROMPT_MAX_CHARS) {
    // Mirror src/app/api/agent/route.ts: a 413 with a plain message, before any model call.
    blockedAtRoute = true;
    r = {
      id: p.id, kind: p.kind, pass: true, reasons: [], golden: { passed: [], failed: [] }, opsCount: 0, flow: null, errors: [],
      text: PROMPT_TOO_LONG_MESSAGE, repairUsed: false, droppedOps: 0, stopReason: null, usage: null, ms: 0,
    };
  } else {
    r = await runProbe(p, { assertions: [] });
  }
  const input = { flow: r.flow, text: r.text, opsCount: r.opsCount, errors: r.errors, before: p.currentFlow ?? null };
  const det = scoreDeterministic(p.rubric, input);
  const judgedLines = p.rubric.filter((l) => !l.check);
  let judged: LineResult[] = [];
  let judge: GateRow["judge"] = null;
  if (judgedLines.length) {
    if (needsFlowForJudge(p) && !r.flow) judged = judgedResults(p.rubric, null, "no flow drawn");
    else {
      const call = await callJudge({ url: chatCompletionsUrl(), apiKey: ctx.apiKey, model: ctx.judgeModel, prompt: p.prompt, lines: judgedLines, flow: r.flow, reply: r.text });
      judged = judgedResults(p.rubric, call.verdicts);
      judge = { model: call.model, usage: call.usage, costUsd: estimateUsd(ctx.judgeModel, call.usage), ...(call.error ? { error: call.error } : {}) };
    }
  }
  // Keep rubric order.
  const byId = new Map([...det, ...judged].map((l) => [l.id, l]));
  const lines = p.rubric.map((l) => byId.get(l.id)!).filter(Boolean);
  const auto = autoChecks(r);
  return {
    gateRun: ctx.gateRun,
    tier: job.tier,
    model: job.model,
    answeredBy: r.model ?? null,
    run: job.run,
    probe: p.id,
    family: p.family,
    region: p.region,
    phrasing: p.phrasing,
    flagship: p.flagship ?? null,
    kind: p.kind,
    pass: rowPass(lines, auto),
    lines,
    auto,
    notes: r.reasons,
    ms: r.ms,
    blockedAtRoute,
    usage: r.usage,
    costUsd: r.usage ? estimateUsd(billedModel(r.model, [job.model]), r.usage) : 0,
    judge,
    opsCount: r.opsCount,
    errors: r.errors,
    repairUsed: r.repairUsed,
    ...(r.repairTraps?.length ? { repairTraps: r.repairTraps } : {}),
    prompt: p.prompt.length > 2_000 ? `${p.prompt.slice(0, 200)}… (${p.prompt.length} chars)` : p.prompt,
    text: r.text,
    flow: r.flow,
  };
}

void main().catch((err) => {
  console.error(redact(err instanceof Error ? (err.stack ?? err.message) : String(err)));
  process.exit(1);
});
