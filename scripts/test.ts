/**
 * Unit tests for the security- and logic-critical paths that the offline `eval`
 * doesn't already cover. Same zero-dependency, tsx-assertion harness as
 * scripts/eval.ts: each check asserts a fact, logs ✓/✗, and the process exits
 * non-zero if anything failed, so CI fails loudly. No AI spend, no secrets.
 *
 * Run: pnpm test
 *
 * The checks live in scripts/tests/, grouped by subject; this file runs them
 * in order and prints one tally. Add a new check to the module whose subject
 * it belongs to, not to a new file named after a QA round.
 */

import { tally } from "./tests/harness";
import { run as run0 } from "./tests/core";
import { run as run1 } from "./tests/layout-custody";
import { run as run2 } from "./tests/provenance-kb-links";
import { run as run3 } from "./tests/schema-agent-scope";
import { run as run4 } from "./tests/share-spend-provider";
import { run as run5 } from "./tests/exhibit-remittance";
import { run as run6 } from "./tests/studio-export";

async function main() {
  await run0(); // gate, schema ops, cost
  await run1(); // layout, timeline, overview and custody lenses, audited catalog
  await run2(); // export provenance, KB coverage, legacy links, glossary matching
  await run3(); // flow schema, turnstile, canvas floor, agent budgets, kill switch, scope, capability routing
  await run4(); // share links, spend wiring, op-vocabulary drift, prose repair, provider errors
  await run5(); // curated-flow edits, exhibit assumptions, fixture copy, decline gate, remittance corridors
  await run6(); // annotation text, studio UI fixes, sharing and export
  tally();
}

main().catch((err) => {
  console.error("Test harness crashed:", err);
  process.exit(1);
});
