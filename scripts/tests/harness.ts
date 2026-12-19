// Shared ✓/✗ harness for the unit-test modules in this folder. scripts/test.ts runs them in order
// and prints the tally. Same behaviour as the original single-file harness.

let failures = 0;
let passes = 0;

export function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passes++;
    console.log(`✓ ${name}`);
  } else {
    failures++;
    console.error(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Print the tally and exit non-zero if anything failed. */
export function tally(): void {
  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures) {
    console.error(`${failures} test(s) FAILED`);
    process.exit(1);
  }
  console.log("All unit tests passed.");
}
