/**
 * KB freshness gate (2026-09-25). Fails when any doc's watch date has passed
 * and the doc was last verified before it, so someone must re-check the dated
 * fact (RTR launch, GENIUS Act effective date, Same Day ACH cap, ...) and bump
 * `verifiedOn`. WARN-only lines (never fail): docs unverified for more than
 * 90 days, and the next upcoming watch date. Also checks every rail doc carries Draw / Don't draw guidance,
 * a verifiedOn date and its sources. KB_TODAY=YYYY-MM-DD overrides the clock.
 */
import { KB_DOCS, type KbDoc } from "../src/lib/kb/knowledge";
import { freshnessShapeProblems, kbHealth, staleWatches, unverifiedDocs, UNVERIFIED_WARN_DAYS } from "../src/lib/kb/freshness";

let failed = 0;
const fail = (msg: string) => {
  failed++;
  console.log(`✗ ${msg}`);
};

const today = process.env.KB_TODAY ?? new Date().toISOString().slice(0, 10);

for (const p of freshnessShapeProblems(KB_DOCS)) fail(p);
for (const s of staleWatches(KB_DOCS, today)) {
  fail(`${s.docId}: watch date ${s.date} has passed (${s.what}); verifiedOn ${s.verifiedOn ?? "missing"}. Re-verify the doc and bump verifiedOn.`);
}

// Self-test: the rule must trip on a past watch and clear once re-verified.
const fixture = (verifiedOn: string): KbDoc => ({
  id: "fixture", title: "t", text: "t", tags: [], sources: [],
  verifiedOn, watch: [{ date: "2026-12-31", what: "launch" }],
});
if (staleWatches([fixture("2026-09-25")], "2027-01-01").length !== 1) fail("self-test: a passed watch date with an older verifiedOn did not trip");
if (staleWatches([fixture("2027-01-02")], "2027-01-01").length !== 0) fail("self-test: a re-verified doc still tripped");
if (staleWatches([fixture("2026-09-25")], "2026-12-30").length !== 0) fail("self-test: a future watch date tripped");

// Warn-only checks: the rule and the summary, then the live report.
if (unverifiedDocs([fixture("2026-01-01")], "2026-04-02").length !== 1) fail("self-test: a 91-day-old verifiedOn did not warn");
if (unverifiedDocs([fixture("2026-01-01")], "2026-04-01").length !== 0) fail("self-test: a 90-day-old verifiedOn warned");
{
  const h = kbHealth([fixture("2026-09-25")], "2026-10-01");
  if (h.docs !== 1 || h.overdueWatches.length !== 0 || h.nextWatch?.date !== "2026-12-31" || h.nextWatch.inDays !== 91) fail(`self-test: kbHealth summary wrong: ${JSON.stringify(h)}`);
}

const health = kbHealth(KB_DOCS, today);
const watches = health.watchDates;
if (health.unverified.length) {
  console.log(`⚠ WARN ${health.unverified.length} doc(s) not verified in over ${UNVERIFIED_WARN_DAYS} days (does not fail): ${health.unverified.map((u) => `${u.docId} (${u.verifiedOn}, ${u.ageDays}d)`).join(", ")}`);
}
console.log(health.nextWatch ? `ℹ Next watch date: ${health.nextWatch.date} in ${health.nextWatch.inDays}d (${health.nextWatch.docId}: ${health.nextWatch.what})` : "ℹ No upcoming watch dates.");
if (failed) {
  console.log(`\nKB freshness: ${failed} problem(s) (today ${today}).`);
  process.exit(1);
}
console.log(`✓ KB freshness: ${KB_DOCS.length} docs, ${watches} watch dates, none stale (today ${today}).`);
