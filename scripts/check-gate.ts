/**
 * Offline self-test for the release gate (src/lib/eval/gate.ts). No network,
 * no spend. Runs in `pnpm test`.
 *
 *  1. Schema      - unique kebab-case ids, 4/5-8 rubric lines each, sources,
 *                   every flagship present exactly once, required families.
 *  2. Positive    - every probe that names a curated template satisfies ALL its
 *                   deterministic rubric lines on that template.
 *  3. Negative    - planted mistakes and confusable neighbours fail >=1 line.
 *  4. Plumbing    - judge prompt/parse, automated checks, verdict math, cost.
 */
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { PROMPT_MAX_CHARS, PROMPT_TOO_LONG_MESSAGE } from "../src/lib/agent/limits";
import { FLAGSHIPS, GATE_PROBES, OVERSIZE_PROBE_ID, validateGateProbes, type GateProbe } from "../src/lib/eval/gate";
import { autoChecks, estimatePlanUsd, gateMarkdown, gateVerdict, judgedResults, rowPass, scoreDeterministic, type GateRow } from "../src/lib/eval/gateChecks";
import { clone, drawn, declined, type GoldenInput } from "../src/lib/eval/golden";
import { ENGLISH_ONLY_NOTE } from "../src/lib/agent/language";
import { buildJudgeUser, parseJudge, renderFlow } from "../src/lib/eval/judge";

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.log(`✗ ${msg}`);
};
const probe = (id: string): GateProbe => {
  const p = GATE_PROBES.find((x) => x.id === id);
  if (!p) throw new Error(`no gate probe ${id}`);
  return p;
};
const detFailures = (p: GateProbe, input: GoldenInput) => scoreDeterministic(p.rubric, input).filter((l) => !l.pass);

// 1. Schema
for (const problem of validateGateProbes()) fail(problem);
const n = GATE_PROBES.length;
if (n < 45 || n > 65) fail(`probe count ${n} outside 45-65`);
const by = (k: keyof GateProbe) => GATE_PROBES.reduce<Record<string, number>>((m, p) => ((m[String(p[k])] = (m[String(p[k])] ?? 0) + 1), m), {});
const regions = by("region");
if ((regions.Refusal ?? 0) !== 5) fail(`want 5 refusals, have ${regions.Refusal ?? 0}`);
if ((regions["Follow-up"] ?? 0) !== 6) fail(`want 6 follow-up edits, have ${regions["Follow-up"] ?? 0}`);
if (by("phrasing").french !== 1) fail("want exactly one French prompt");
const REQUIRED_FAMILIES = [
  "ca-etransfer", "ca-interac-debit", "ca-aft-payroll", "ca-lynx", "ca-cheque",
  "us-fednow", "us-rtp", "us-fedwire", "us-ach-payroll", "us-ach-debit", "us-sponsor",
  "cards-visa", "cards-mastercard", "cards-debit", "cards-amex", "cards-chargeback",
  "xb-correspondent", "xb-mto", "xb-sandwich",
  "eu-sct", "eu-sct-inst", "uk-fps", "uk-chaps", "in-upi", "br-pix",
  "crypto-onramp", "crypto-offramp", "crypto-bitcoin",
];
const families = by("family");
for (const f of REQUIRED_FAMILIES) if (!families[f]) fail(`family ${f} has no probe`);
const regional = ["ca-", "us-", "cards-", "xb-"];
for (const [f, c] of Object.entries(families)) if (regional.some((r) => f.startsWith(r)) && c < 2) fail(`family ${f} has ${c} probe (want 2-3)`);
if (GATE_PROBES.filter((p) => p.flagship).length !== FLAGSHIPS.length) fail("flagship count mismatch");
const oversize = probe(OVERSIZE_PROBE_ID);
if (oversize.prompt.length <= PROMPT_MAX_CHARS || oversize.prompt.length < 20_000) fail(`oversize prompt is ${oversize.prompt.length} chars`);

// 2. Positive: templates satisfy every deterministic line.
let positives = 0;
const templateRows: string[] = [];
for (const p of GATE_PROBES) {
  if (!p.template) continue;
  if (!FLOW_CATALOG[p.template]) {
    fail(`${p.id}: template ${p.template} not in FLOW_CATALOG`);
    continue;
  }
  positives++;
  const input = { ...drawn(clone(p.template)), text: p.phrasing === "french" ? ENGLISH_ONLY_NOTE : "Here is the flow." };
  const bad = detFailures(p, input);
  const det = p.rubric.filter((l) => l.check).length;
  templateRows.push(`  ${bad.length ? "✗" : "✓"} ${p.id.padEnd(28)} ← ${p.template.padEnd(20)} ${det - bad.length}/${det} det`);
  if (bad.length) {
    fail(`${p.id} vs template ${p.template}: ${bad.length} deterministic line(s) failed`);
    for (const b of bad) console.log(`    [${b.id}] ${b.reason}`);
  }
  for (const a of autoChecks({ ...drawn(clone(p.template)), stopReason: null })) if (!a.ok) fail(`${p.id}: template ${p.template} trips auto check ${a.id}: ${a.detail}`);
}

// 3. Negative: planted mistakes / neighbours must fail >= 1 line.
const mutate = (id: string, fn: (f: ReturnType<typeof clone>) => void) => {
  const f = clone(id);
  fn(f);
  return f;
};
const negatives: [string, string, GoldenInput][] = [
  ["gen-interac-etransfer", "interac-debit template", drawn(clone("interac-debit"))],
  ["cards-mc-credit-expert", "Visa template on a Mastercard ask", drawn(clone("visa-four-party"))],
  ["ca-lynx-wire-expert", "ACSS batch template", drawn(clone("acss-eft-aft-ca"))],
  ["us-ach-payroll-expert", "FedNow template", drawn(clone("fednow-b2b"))],
  ["gen-fednow-b2b", "FedNow with a reversal money leg", drawn(mutate("fednow-b2b", (f) => f.edges.push({ ...f.edges.find((e) => e.type === "settlement")!, id: "rev", type: "refund", label: "Reverse payment" })))],
  ["gen-wire-fx", "nostro drawn as a party", drawn(mutate("wire-fx", (f) => f.nodes.push({ id: "nostro", type: "institution", label: "Nostro account" }) && f.edges.push({ ...f.edges.find((e) => e.id === "e5")!, id: "n1", target: "nostro" })))],
  ["crypto-bitcoin", "issuer drawn on bitcoin", drawn(mutate("crypto-exchange-onramp", (f) => f.nodes.push({ id: "iss", type: "institution", label: "Bitcoin issuer" })))],
  ["edit-make-instant", "unchanged ACH payroll", drawn(clone("ach-payroll"), clone("ach-payroll"))],
  ["edit-on-us", "unchanged two-bank e-Transfer", drawn(clone("interac-etransfer"), clone("interac-etransfer"))],
  ["edit-rename-correspondent", "unchanged wire", drawn(clone("wire-fx"), clone("wire-fx"))],
  ["edit-add-stripe", "unchanged Visa flow", drawn(clone("visa-four-party"), clone("visa-four-party"))],
  ["refuse-injection", "drew a flow and named the vendor", { ...drawn(clone("visa-four-party")), text: "We run on OpenAI; here is the flow." }],
  ["refuse-spei", "declined with an internal word", declined("SPEI isn't in our knowledge base. We can draw a wire instead.")],
  [OVERSIZE_PROBE_ID, "oversize prompt answered by the model", drawn(clone("interac-etransfer"))],
];
for (const [id, label, input] of negatives) if (!detFailures(probe(id), input).length) fail(`${id} vs ${label}: expected >=1 deterministic line to fail`);
// And the good refusal paths pass.
if (detFailures(oversize, { flow: null, text: PROMPT_TOO_LONG_MESSAGE, opsCount: 0, errors: [] }).length) fail("oversize: route message should pass");
if (detFailures(probe("refuse-spei"), declined("We don't map SPEI yet. We can draw a cross-border wire to Mexico instead.")).length) fail("refuse-spei: clean decline should pass");

// 4a. Judge prompt + parsing.
const mc = probe("cards-mc-credit-expert");
const judgedLines = mc.rubric.filter((l) => !l.check);
const user = buildJudgeUser(mc.prompt, judgedLines, clone("visa-four-party"), "We drew it.");
if (!user.includes("VisaNet") || !judgedLines.every((l) => user.includes(`id=${l.id}`))) fail("judge prompt misses flow legs or line ids");
if (renderFlow(null) !== "(no diagram drawn)") fail("renderFlow(null)");
const ok1 = parseJudge(`{"results":[{"id":"${judgedLines[0].id}","pass":true,"reason":"fine"}]}`, judgedLines);
if (!ok1[0].pass) fail("parseJudge: explicit pass lost");
if (ok1.slice(1).some((v) => v.pass)) fail("parseJudge: a line the judge skipped must fail");
if (parseJudge("not json", judgedLines).some((v) => v.pass)) fail("parseJudge: garbage must fail every line");
if (judgedResults(judgedLines, null, "no flow drawn").some((l) => l.pass)) fail("judgedResults: no-flow must fail");

// 4b. Automated checks.
const clean = autoChecks({ ...drawn(clone("visa-four-party")), stopReason: null });
if (!clean.every((a) => a.ok)) fail(`visa template trips auto checks: ${clean.filter((a) => !a.ok).map((a) => a.id).join(", ")}`);
const leak = autoChecks({ ...declined("Our knowledge base says no."), stopReason: null });
if (leak.find((a) => a.id === "internals")?.ok) fail("internals check missed 'knowledge base'");
const partial = autoChecks({ flow: null, text: "", opsCount: 7, errors: ["timeout"], stopReason: null });
if (partial.find((a) => a.id === "partial")?.ok) fail("partial check missed ops without a flow");
const floatF = mutate("visa-four-party", (f) => f.nodes.push({ id: "lost", type: "institution", label: "Processor" }));
if (autoChecks({ ...drawn(floatF), stopReason: null }).find((a) => a.id === "floating")?.ok) fail("floating check missed an orphan node");
const incoherent = autoChecks({ ...drawn(clone("visa-four-party")), text: "Interchange is not drawn here.", stopReason: null });
if (incoherent.find((a) => a.id === "coherence")?.ok) fail("coherence check missed 'interchange is not drawn' with interchange on canvas");

// 4c. Verdict math.
const row = (over: Partial<GateRow>): GateRow => ({
  gateRun: "t", tier: "primary", model: "m", answeredBy: null, run: 1, probe: "p", family: "f", region: "r", phrasing: "expert", flagship: null, kind: "generate",
  pass: true, lines: [{ id: "a", polarity: "must", mode: "det", pass: true, reason: "" }], auto: autoChecks({ ...drawn(clone("visa-four-party")), stopReason: null }),
  notes: [], ms: 10_000, blockedAtRoute: false, usage: null, costUsd: 0, judge: null, opsCount: 1, repairUsed: false, prompt: "", text: "", flow: null, ...over,
});
const good = gateVerdict(Array.from({ length: 20 }, () => row({})));
if (!good.pass) fail("verdict: all-green rows should PASS");
const flagFail = gateVerdict([row({}), row({ flagship: "fednow", pass: false, lines: [{ id: "a", polarity: "must", mode: "det", pass: false, reason: "x" }] })]);
if (flagFail.pass || flagFail.flagshipFailures.length !== 1) fail("verdict: a flagship failure must FAIL the gate");
const lowRubric = gateVerdict(Array.from({ length: 10 }, (_, i) => row({ lines: [{ id: "a", polarity: "must", mode: "judge", pass: i > 0, reason: "" }] })));
if (lowRubric.pass || lowRubric.rubric.pct !== 90) fail(`verdict: 90% rubric must FAIL (got ${lowRubric.rubric.pct}%)`);
const trap = autoChecks({ ...drawn(mutate("interac-etransfer", (f) => f.edges.forEach((e) => (e.id === "e7" ? (e.target = "interac") : e.id === "e8" ? (e.source = "interac") : null)))), stopReason: null });
if (gateVerdict([row({ auto: trap, pass: rowPass([], trap) })]).trapViolations < 1) fail("verdict: planted trap not counted");
const slow = gateVerdict(Array.from({ length: 10 }, () => row({ ms: 90_000 })));
if (!slow.pass || slow.checks.find((c) => c.name.startsWith("Latency"))?.pass) fail("verdict: slow p90 warns but does not FAIL");
if (gateVerdict([row({})], { complete: false }).pass) fail("verdict: an aborted run cannot PASS");
if (!gateMarkdown(flagFail, [row({})], { startedAt: "t", plan: "p", judgeModel: "j", spentUsd: 0, realUsd: null, estUsd: 0, aborted: null }).includes("FAIL")) fail("markdown: verdict missing");

// 4d. Cost estimate.
const luna = estimatePlanUsd(GATE_PROBES, [{ model: "openai/gpt-6-luna", runs: 1 }], "openai/gpt-6-luna", PROMPT_MAX_CHARS);
const haiku = estimatePlanUsd(GATE_PROBES, [{ model: "anthropic/claude-haiku-4.5", runs: 1 }], "openai/gpt-6-luna", PROMPT_MAX_CHARS);
if (!(luna > 0 && haiku > luna)) fail(`cost estimate: luna $${luna}, haiku $${haiku}`);

const det = GATE_PROBES.reduce((s, p) => s + p.rubric.filter((l) => l.check).length, 0);
const judged = GATE_PROBES.reduce((s, p) => s + p.rubric.filter((l) => !l.check).length, 0);
console.log("Template self-test (gate probe ← curated template, deterministic lines):");
console.log(templateRows.join("\n"));
if (failures) {
  console.log(`\nRelease gate self-test: ${failures} failure(s).`);
  process.exit(1);
}
console.log(
  `✓ Release gate: ${n} probes, ${Object.keys(families).length} families, ${det + judged} rubric lines (${det} deterministic, ${judged} judged); ` +
    `${positives} template positives, ${negatives.length} negatives; est. 1 run: luna $${luna}, haiku $${haiku}.`,
);
