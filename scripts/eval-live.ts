/**
 * Live-generation eval: an ACCURACY benchmark. REAL API SPEND.
 *
 * Scores whichever provider/model is configured on the probe set in
 * src/lib/eval/probes.ts, so models can be chosen on correctness first, then
 * speed, then cost (see scripts/bench-models.ts to loop several OpenRouter ids):
 *   OPENAI_API_KEY=<openrouter key>                       pnpm eval:live
 *   OPENAI_API_KEY=... OPENAI_MODEL=openai/gpt-4.1-mini \
 *     EVAL_PRICE_IN=0.40 EVAL_PRICE_OUT=1.60             pnpm eval:live
 *   OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_API_KEY=... OPENAI_MODEL=gpt-4.1-mini pnpm eval:live
 *
 *      pnpm eval:live -- --only rtp     (substring-filter probes)
 *      pnpm eval:live -- --smoke        (cheap demo-readiness subset)
 *      pnpm eval:live -- --slug name    (output file name under eval-results/)
 *      pnpm eval:live -- --dry-run      (validate config + list probes; no network)
 *
 * Per probe it records two things:
 *   - structural / honesty reasons: schema validity, dropped ops, max_tokens,
 *     accuracy traps (src/lib/flows/traps.ts), refusal and caveat discipline
 *   - golden accuracy assertions (src/lib/eval/golden.ts): semantic checks
 *     derived from the reviewed templates, e.g. "UK FPS settles deferred net at
 *     the Bank of England", proven offline by scripts/check-golden.ts
 *
 * Output: eval-results/<slug>.jsonl (one row per probe), <slug>.md (summary),
 * <slug>.summary.json (machine-readable, read by bench-models.ts). The
 * eval-results/ directory is gitignored: rows carry real prompts and outputs.
 * Golden assertions automate the domain checklist; still replay a few flows in
 * the app before a launch decision.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeProvider } from "../src/lib/agent/run";
import { openaiBaseUrl, openaiHeavyModel, openaiLightModel } from "../src/lib/agent/models";
import { GOLDEN } from "../src/lib/eval/golden";
import { runProbe } from "../src/lib/eval/runProbe";
import { PROBES, SMOKE_PROBE_IDS, type ProbeResult } from "../src/lib/eval/probes";
import { markdownReport, pricingFromEnv, slugify, summarize, summaryLines } from "../src/lib/eval/score";

const RESULTS_DIR = "eval-results";

/** tsx doesn't load .env.local the way `next dev` does; read it ourselves. */
function loadEnvLocal() {
  if (!existsSync(".env.local")) return;
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^["']|["']$/g, "");
    if (value && !(m[1] in process.env)) process.env[m[1]] = value;
  }
}

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i > -1 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  // bench-models.ts sets the full per-model env and EVAL_NO_ENV_LOCAL=1 so a
  // local .env.local can't fill a gap with a different key, model or fallback.
  if (!process.env.EVAL_NO_ENV_LOCAL) loadEnvLocal();
  const dryRun = process.argv.includes("--dry-run");
  const provider = activeProvider();
  const model = openaiHeavyModel();
  const lightModel = openaiLightModel();
  const baseUrl = openaiBaseUrl();
  const slug = slugify(argValue("--slug") ?? process.env.EVAL_SLUG ?? model);
  const pricing = pricingFromEnv();

  const only = argValue("--only");
  const smoke = process.argv.includes("--smoke");
  let probes = smoke ? PROBES.filter((p) => SMOKE_PROBE_IDS.has(p.id)) : PROBES;
  if (only) probes = probes.filter((p) => p.id.includes(only));
  if (!probes.length) {
    console.error(only ? `No probes match --only ${only}` : "No probes selected");
    process.exit(1);
  }
  const goldenTotal = probes.reduce((s, p) => s + (GOLDEN[p.id]?.assertions.length ?? 0), 0);

  if (dryRun) {
    const problems: string[] = [];
    if (provider === "fixture") problems.push("no live provider configured (would only test the offline composer)");
    for (const p of probes) if (!GOLDEN[p.id]) problems.push(`probe ${p.id} has no golden spec`);
    const keyPresent = !!process.env.OPENAI_API_KEY;
    console.log(`[dry-run] provider: ${provider} · model: ${model} · light: ${lightModel} · endpoint: ${baseUrl}`);
    console.log(`[dry-run] API key present: ${keyPresent ? "yes" : "no"}`);
    console.log(
      `[dry-run] pricing: ${pricing ? `$${pricing.inPerM}/M in, $${pricing.outPerM}/M out` : "not set (EVAL_PRICE_IN / EVAL_PRICE_OUT)"}`,
    );
    console.log(`[dry-run] ${probes.length} probes, ${goldenTotal} golden assertions → ${join(RESULTS_DIR, slug)}.{jsonl,md,summary.json}`);
    for (const p of probes) console.log(`  - ${p.id} (${p.kind}, ${GOLDEN[p.id]?.assertions.length ?? 0} assertions)`);
    if (problems.length) {
      for (const x of problems) console.log(`[dry-run] ✗ ${x}`);
      process.exit(1);
    }
    console.log("[dry-run] ✓ config valid; no network calls made.");
    return;
  }

  if (provider === "fixture") {
    console.error(
      "No live provider configured; the eval would just test the offline composer.\n" +
        "Configure one in .env.local (or the environment) and re-run:\n" +
        "  OpenRouter (default): OPENAI_API_KEY=<openrouter key> [OPENAI_MODEL=<vendor/model>]\n" +
        "  OpenAI direct:        OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_API_KEY=... OPENAI_MODEL=gpt-4.1-mini\n" +
        `(This eval spends real tokens: ${probes.length} probes.)`,
    );
    process.exit(1);
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  const base = join(RESULTS_DIR, slug);
  const jsonl = `${base}.jsonl`;
  writeFileSync(jsonl, "");
  const startedAt = new Date().toISOString();
  console.log(`Provider: ${provider} · model: ${model} · light: ${lightModel} @ ${baseUrl}`);
  console.log(`Running ${probes.length} live probes (${goldenTotal} golden assertions) sequentially (real spend)…\n`);

  const results: ProbeResult[] = [];
  for (const p of probes) {
    process.stdout.write(`▸ ${p.id} (${p.kind}) … `);
    const r = await runProbe(p, GOLDEN[p.id]);
    results.push(r);
    appendFileSync(jsonl, JSON.stringify({ model, ...r, prompt: p.prompt }) + "\n");
    const u = r.usage;
    const gTot = r.golden.passed.length + r.golden.failed.length;
    console.log(
      `${r.pass ? "✓" : "✗"} ${(r.ms / 1000).toFixed(1)}s · golden ${r.golden.passed.length}/${gTot}` +
        (u ? ` · in ${u.input + u.cacheRead + u.cacheWrite} (${u.cacheRead} cached) / out ${u.output}` : "") +
        (r.repairUsed ? " · repaired" : "") +
        (r.pass ? "" : `\n    ↳ ${[...r.reasons, ...r.golden.failed.map((f) => `[${f.id}] ${f.reason}`)].join("; ")}`),
    );
  }

  const summary = summarize(results, { model, lightModel, baseUrl, slug, startedAt, pricing });
  writeFileSync(`${base}.summary.json`, JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(`${base}.md`, markdownReport(summary, results));

  console.log("\n── Summary ──────────────────────────────────────────────");
  for (const line of summaryLines(summary)) console.log(line);
  console.log(`results            : ${jsonl}, ${base}.md`);
  console.log(
    summary.failedProbes.length
      ? `\n✗ ${summary.failedProbes.length} probe(s) failed: ${summary.failedProbes.join(", ")}`
      : "\n✓ All probes passed.",
  );
  process.exit(summary.failedProbes.length ? 1 : 0);
}

void main();
