/**
 * Offline self-test for the golden accuracy assertions (src/lib/eval/golden.ts).
 * No network, no spend: proves the assertions against the reviewed ground truth
 * BEFORE they are used to score a paid model run.
 *
 *  1. Coverage   - every live-eval probe has a golden spec, and vice versa.
 *  2. Positive   - each curated template passes ALL assertions of its own probe;
 *                  each probe's hand-built pass fixtures do too.
 *  3. Negative   - each fail fixture, confusable neighbour template, and mutated
 *                  template (planted trap) fails AT LEAST ONE assertion, so an
 *                  assertion that passes everything cannot slip in.
 *  4. Citations  - every assertion cites a source.
 */
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { GOLDEN, GOLDEN_NEGATIVES, runGolden, templateInput, type GoldenInput, type GoldenSpec } from "../src/lib/eval/golden";
import { PROBES, type ProbeResult } from "../src/lib/eval/probes";
import { costUsd, markdownReport, percentile, pricingFromEnv, summarize } from "../src/lib/eval/score";

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.log(`✗ ${msg}`);
};

// 1. Coverage
const probeIds = new Set(PROBES.map((p) => p.id));
for (const id of probeIds) if (!GOLDEN[id]?.assertions.length) fail(`probe ${id} has no golden assertions`);
for (const id of Object.keys(GOLDEN)) if (!probeIds.has(id)) fail(`golden spec ${id} matches no probe`);

// 4. Citations + unique ids
for (const [id, spec] of Object.entries(GOLDEN)) {
  const seen = new Set<string>();
  for (const a of spec.assertions) {
    if (!a.source.trim()) fail(`${id}/${a.id} has no source citation`);
    if (seen.has(a.id)) fail(`${id} has duplicate assertion id ${a.id}`);
    seen.add(a.id);
  }
}

// 2. Positive
let positives = 0;
const mustPass = (probe: string, label: string, spec: GoldenSpec, input: GoldenInput) => {
  positives++;
  const r = runGolden(spec, input);
  if (r.failed.length) {
    fail(`${probe} vs ${label}: ${r.failed.length}/${spec.assertions.length} assertion(s) failed`);
    for (const f of r.failed) console.log(`    [${f.id}] ${f.reason}`);
  }
};
const templateRows: string[] = [];
for (const [id, spec] of Object.entries(GOLDEN)) {
  if (spec.template) {
    if (!FLOW_CATALOG[spec.template]) {
      fail(`${id}: template ${spec.template} not in FLOW_CATALOG`);
      continue;
    }
    const r = runGolden(spec, templateInput(spec.template));
    templateRows.push(`  ${r.failed.length ? "✗" : "✓"} ${id.padEnd(26)} ← ${spec.template.padEnd(28)} ${r.passed.length}/${spec.assertions.length}`);
    mustPass(id, `template ${spec.template}`, spec, templateInput(spec.template));
  }
  spec.fixtures?.pass.forEach((input, i) => mustPass(id, `pass fixture #${i + 1}`, spec, input));
  if (!spec.template && !spec.fixtures?.pass.length) fail(`${id}: no template or pass fixture to self-test against`);
}

// 3. Negative
let negatives = 0;
const mustFail = (probe: string, label: string, input: GoldenInput) => {
  negatives++;
  const spec = GOLDEN[probe];
  if (!spec) return fail(`negative for unknown probe ${probe}`);
  const r = runGolden(spec, input);
  if (!r.failed.length) fail(`${probe} vs ${label}: expected at least one assertion to fail, all ${r.passed.length} passed`);
};
for (const [id, spec] of Object.entries(GOLDEN)) spec.fixtures?.fail?.forEach((input, i) => mustFail(id, `fail fixture #${i + 1}`, input));
for (const n of GOLDEN_NEGATIVES) mustFail(n.probe, n.label, n.input());

// 5. Scoring math (no network): accuracy counts, percentiles, $/M cost.
{
  const mk = (id: string, kind: ProbeResult["kind"], passed: number, failed: number, ms: number, pass: boolean): ProbeResult => ({
    id, kind, pass, reasons: [], opsCount: 0, flow: null, errors: [], text: "", repairUsed: false, droppedOps: 0, stopReason: null, ms,
    golden: { passed: Array.from({ length: passed }, (_, i) => `p${i}`), failed: Array.from({ length: failed }, (_, i) => ({ id: `f${i}`, reason: "x" })) },
    usage: { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 500_000 },
  });
  const pricing = pricingFromEnv({ EVAL_PRICE_IN: "2", EVAL_PRICE_OUT: "8" });
  const s = summarize([mk("a", "generate", 3, 1, 1000, false), mk("b", "refusal", 4, 0, 3000, true)], {
    model: "m", lightModel: "m", baseUrl: "u", slug: "m", startedAt: "t", pricing,
  });
  if (s.accuracy.passed !== 7 || s.accuracy.total !== 8) fail(`scoring: accuracy ${s.accuracy.passed}/${s.accuracy.total} != 7/8`);
  if (s.honesty.passed !== 1 || s.honesty.total !== 1) fail("scoring: honesty count wrong");
  if (s.latencyMs.p50 !== 1000 || s.latencyMs.p90 !== 3000) fail(`scoring: p50/p90 ${s.latencyMs.p50}/${s.latencyMs.p90}`);
  if (Math.abs((s.costUsd ?? 0) - 2 * (2 + 4)) > 1e-9) fail(`scoring: cost ${s.costUsd} != 12`);
  if (percentile([5, 1, 3, 2, 4], 50) !== 3) fail("scoring: percentile");
  if (costUsd(null, { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }) !== null) fail("scoring: cost without pricing should be null");
  if (!markdownReport(s, []).includes("7/8")) fail("scoring: markdown missing accuracy");
}

const totalAssertions = Object.values(GOLDEN).reduce((s, g) => s + g.assertions.length, 0);
console.log("Template self-test (probe ← curated template, assertions passed):");
console.log(templateRows.join("\n"));
if (failures) {
  console.log(`\nGolden assertions: ${failures} failure(s).`);
  process.exit(1);
}
console.log(
  `✓ Golden assertions: ${totalAssertions} assertions over ${Object.keys(GOLDEN).length} probes; ` +
    `${positives} positive checks pass, ${negatives} negatives each fail ≥1 assertion.`,
);
