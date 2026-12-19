/**
 * Model benchmark runner: loops OpenRouter model ids through the live accuracy
 * eval (scripts/eval-live.ts) and ranks them correctness first, then p50
 * latency, then cost. REAL API SPEND unless --dry-run / --summarize-only.
 *
 *   OPENROUTER_API_KEY=... pnpm bench:models -- openai/gpt-4.1-mini@0.4:1.6 deepseek/deepseek-chat-v3.1
 *   BENCH_MODELS="openai/gpt-4.1-mini,anthropic/claude-sonnet-4.5" EVAL_PRICE_IN=3 EVAL_PRICE_OUT=15 pnpm bench:models
 *
 * Flags:
 *   --dry-run          validate config (ids, key presence, prices, probe wiring); no network
 *   --summarize-only   rebuild eval-results/SUMMARY.md from existing <slug>.summary.json files
 *   --smoke / --only X passed through to eval-live.ts
 *
 * Per model it sets, in the CHILD process env only:
 *   OPENAI_BASE_URL=https://openrouter.ai/api/v1  OPENAI_FALLBACK_MODEL=none
 *   OPENAI_API_KEY=$OPENROUTER_API_KEY  OPENAI_MODEL=<id>  OPENAI_MODEL_LIGHT=<id or BENCH_LIGHT_MODEL>
 *   OPENROUTER_PROVIDERS=$BENCH_OPENROUTER_PROVIDERS when set (the app otherwise
 *   allows only the openai + anthropic hosts, so other vendors need their slugs)
 *   EVAL_PRICE_IN / EVAL_PRICE_OUT from "<id>@in:out" or the shared env values ($ per M tokens)
 * The key is never printed: child output is scrubbed of it before it reaches the terminal.
 * Note (docs/nuances-and-edge-cases.md:76): the old "OpenRouter breaks Anthropic
 * prompt caching" claim is retired; caching was verified working at 64-81%.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slugify, type RunSummary } from "../src/lib/eval/score";

const RESULTS_DIR = "eval-results";
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
const MODEL_ID = /^[a-z0-9][\w.-]*\/[\w.:-]+$/i;

type ModelSpec = { id: string; priceIn?: number; priceOut?: number };

function parseModel(raw: string): ModelSpec | string {
  const [id, price] = raw.trim().split("@");
  if (!MODEL_ID.test(id)) return `"${raw}" is not an OpenRouter model id (vendor/model)`;
  if (!price) return { id };
  const [i, o] = price.split(":").map(Number);
  if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0) return `"${raw}": price must be @<in $/M>:<out $/M>`;
  return { id, priceIn: i, priceOut: o };
}

function passThroughArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--smoke") out.push("--smoke");
    if (argv[i] === "--only" && argv[i + 1]) out.push("--only", argv[++i]);
  }
  return out;
}

function positional(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--only") i++;
    else if (!argv[i].startsWith("--")) out.push(argv[i]);
  }
  return out;
}

function childEnv(m: ModelSpec, key: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Nothing from another provider or a fallback may leak into a benchmark run.
  for (const k of Object.keys(env)) {
    if (/^(OPENAI_|OPENROUTER_)/.test(k)) delete env[k];
  }
  delete env.OPENROUTER_API_KEY;
  delete env.VERCEL;
  const priceIn = m.priceIn ?? process.env.EVAL_PRICE_IN;
  const priceOut = m.priceOut ?? process.env.EVAL_PRICE_OUT;
  return {
    ...env,
    OPENAI_BASE_URL: OPENROUTER_BASE,
    // Benchmark the candidate alone: no OpenRouter model fallback.
    OPENAI_FALLBACK_MODEL: "none",
    // The app pins OpenRouter to first-party openai/anthropic hosts; a candidate
    // from another vendor needs its provider slug(s) here (comma list).
    ...(process.env.BENCH_OPENROUTER_PROVIDERS ? { OPENROUTER_PROVIDERS: process.env.BENCH_OPENROUTER_PROVIDERS } : {}),
    OPENAI_API_KEY: key,
    OPENAI_MODEL: m.id,
    OPENAI_MODEL_LIGHT: process.env.BENCH_LIGHT_MODEL || m.id,
    EVAL_SLUG: slugify(m.id),
    EVAL_NO_ENV_LOCAL: "1",
    ...(priceIn != null && priceIn !== "" ? { EVAL_PRICE_IN: String(priceIn) } : {}),
    ...(priceOut != null && priceOut !== "" ? { EVAL_PRICE_OUT: String(priceOut) } : {}),
  };
}

/** Run eval-live.ts for one model, scrubbing the key from anything it prints. */
function runEval(env: NodeJS.ProcessEnv, args: string[], secret: string): Promise<number> {
  const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
  return new Promise((resolve) => {
    const child = spawn(tsx, ["scripts/eval-live.ts", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    const scrub = (b: Buffer) => (secret ? b.toString().split(secret).join("[redacted]") : b.toString());
    child.stdout.on("data", (b: Buffer) => process.stdout.write(scrub(b)));
    child.stderr.on("data", (b: Buffer) => process.stderr.write(scrub(b)));
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}

function readSummary(slug: string): RunSummary | null {
  const p = join(RESULTS_DIR, `${slug}.summary.json`);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as RunSummary;
  } catch {
    return null;
  }
}

/** Correctness first, then p50 latency, then cost (unknown cost sorts last). */
function rank(rows: RunSummary[]): RunSummary[] {
  return [...rows].sort(
    (a, b) =>
      b.accuracy.pct - a.accuracy.pct ||
      a.latencyMs.p50 - b.latencyMs.p50 ||
      (a.costUsd ?? Number.POSITIVE_INFINITY) - (b.costUsd ?? Number.POSITIVE_INFINITY),
  );
}

function summaryMarkdown(rows: RunSummary[], missing: string[]): string {
  const s1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const out = [
    "# Model benchmark: Flow of Funds live accuracy eval",
    "",
    `Generated ${new Date().toISOString()}. Ranked by golden accuracy, then p50 latency, then estimated cost.`,
    "",
    "| # | Model | Accuracy | Structural | Honesty | p50 | p90 | Tokens in / out | Est. cost | Failed probes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  rank(rows).forEach((r, i) =>
    out.push(
      `| ${i + 1} | \`${r.model}\` | **${r.accuracy.pct}%** (${r.accuracy.passed}/${r.accuracy.total}) | ${r.structural.pct}% | ` +
        `${r.honesty.passed}/${r.honesty.total} | ${s1(r.latencyMs.p50)} | ${s1(r.latencyMs.p90)} | ` +
        `${r.tokens.input} / ${r.tokens.output} | ${r.costUsd == null ? "n/a" : `$${r.costUsd.toFixed(4)}`} | ${r.failedProbes.length} |`,
    ),
  );
  if (missing.length) out.push("", `Runs with no summary (errored before scoring): ${missing.map((m) => `\`${m}\``).join(", ")}`);
  out.push("", "Per-model detail: `eval-results/<model-slug>.md`; raw rows: `eval-results/<model-slug>.jsonl`.", "");
  return out.join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const summarizeOnly = argv.includes("--summarize-only");
  const rawModels = [
    ...positional(argv),
    ...(process.env.BENCH_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  ];
  const problems: string[] = [];
  const models: ModelSpec[] = [];
  for (const raw of rawModels) {
    const m = parseModel(raw);
    if (typeof m === "string") problems.push(m);
    else if (models.some((x) => x.id === m.id)) problems.push(`duplicate model id ${m.id}`);
    else models.push(m);
  }

  if (summarizeOnly) {
    const slugs = models.length
      ? models.map((m) => slugify(m.id))
      : existsSync(RESULTS_DIR)
        ? readdirSync(RESULTS_DIR).filter((f) => f.endsWith(".summary.json")).map((f) => f.replace(/\.summary\.json$/, ""))
        : [];
    const rows = slugs.map(readSummary).filter((r): r is RunSummary => !!r);
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(join(RESULTS_DIR, "SUMMARY.md"), summaryMarkdown(rows, slugs.filter((s) => !readSummary(s))));
    console.log(`Wrote ${join(RESULTS_DIR, "SUMMARY.md")} from ${rows.length} summaries.`);
    return;
  }

  if (!models.length) problems.push("no models given (pass OpenRouter ids as arguments or BENCH_MODELS=a,b)");
  const key = process.env.OPENROUTER_API_KEY?.trim() ?? "";
  if (!key) problems.push("OPENROUTER_API_KEY is not set");
  if (process.env.BENCH_LIGHT_MODEL && !MODEL_ID.test(process.env.BENCH_LIGHT_MODEL))
    problems.push(`BENCH_LIGHT_MODEL "${process.env.BENCH_LIGHT_MODEL}" is not an OpenRouter model id`);

  const passArgs = passThroughArgs(argv);
  console.log(`${dryRun ? "[dry-run] " : ""}Benchmark plan: ${models.length} model(s) via ${OPENROUTER_BASE}`);
  console.log(`  OPENROUTER_API_KEY: ${key ? "present (never printed)" : "MISSING"}`);
  for (const m of models) {
    const pin = m.priceIn ?? process.env.EVAL_PRICE_IN;
    const pout = m.priceOut ?? process.env.EVAL_PRICE_OUT;
    const priced = pin != null && pin !== "" && pout != null && pout !== "";
    console.log(
      `  - ${m.id} → eval-results/${slugify(m.id)}.md · light: ${process.env.BENCH_LIGHT_MODEL || m.id} · ` +
        (priced ? `$${pin}/M in, $${pout}/M out` : "price not set (cost will read n/a)"),
    );
  }
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`);
    process.exit(1);
  }

  if (dryRun) {
    // Validate the per-model env end to end through eval-live's own dry run (no network).
    let bad = 0;
    for (const m of models) {
      const code = await runEval(childEnv(m, key), ["--dry-run", ...passArgs], key);
      if (code !== 0) bad++;
    }
    if (bad) {
      console.error(`[dry-run] ✗ ${bad} model config(s) failed validation.`);
      process.exit(1);
    }
    console.log("[dry-run] ✓ all model configs valid; no network calls made.");
    return;
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  const rows: RunSummary[] = [];
  const missing: string[] = [];
  for (const m of models) {
    console.log(`\n════ ${m.id} ════`);
    await runEval(childEnv(m, key), passArgs, key); // non-zero just means some probe failed
    const s = readSummary(slugify(m.id));
    if (s) rows.push(s);
    else missing.push(m.id);
  }
  writeFileSync(join(RESULTS_DIR, "SUMMARY.md"), summaryMarkdown(rows, missing));
  console.log(`\n── Ranking (accuracy → p50 → cost) ──`);
  rank(rows).forEach((r, i) =>
    console.log(
      `${i + 1}. ${r.model}  accuracy ${r.accuracy.pct}%  p50 ${(r.latencyMs.p50 / 1000).toFixed(1)}s  ` +
        `cost ${r.costUsd == null ? "n/a" : `$${r.costUsd.toFixed(4)}`}`,
    ),
  );
  if (missing.length) console.log(`(no summary for: ${missing.join(", ")})`);
  console.log(`\nWrote ${join(RESULTS_DIR, "SUMMARY.md")}`);
}

void main();
