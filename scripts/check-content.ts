/**
 * Content integrity — offline, no AI, no browser. Guards the glossary data the
 * studio uses for in-context definitions, and the old-example redirects:
 *   1. Glossary slugs are unique.
 *   2. Every glossary `related` cross-ref resolves to a real term.
 *   3. Every source has a publisher, a label, and an http(s) deep-link URL.
 *   4. Required glossary prose fields are non-empty.
 *   5. The old-example link prompts (src/lib/flows/legacyLinks.ts) cover every
 *      FLOW_CATALOG id, name no unknown id, are unique, and each is one short
 *      plain line with no em dash, so every old /examples/<id> or ?seed=<id>
 *      link redirects to a live draw rather than a bare studio.
 * Run from repo root: npx tsx scripts/check-content.ts
 */
import { GLOSSARY } from "../src/content/glossary";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { LEGACY_EXAMPLE_PROMPTS } from "../src/lib/flows/legacyLinks";
import type { SourceLink } from "../src/content/types";

let failures = 0;
const fail = (id: string, msg: string) => {
  failures++;
  console.error(`  ✗ ${id}: ${msg}`);
};

const termSlugs = new Set(GLOSSARY.map((t) => t.slug));
const seedIds = new Set(Object.keys(FLOW_CATALOG));

// 1. unique glossary slugs
const counts = new Map<string, number>();
for (const s of GLOSSARY.map((t) => t.slug))
  counts.set(s, (counts.get(s) ?? 0) + 1);
for (const [s, n] of counts) if (n > 1) fail(s, `slug used ${n} times`);

const isUrl = (u?: string) => !!u && /^https?:\/\//.test(u);
// Recycled-citation tracker: one URL carrying many different labels erodes the
// source-cited posture. Collected here across the glossary, warned on
// below (non-fatal).
const urlLabels = new Map<string, Set<string>>();
const checkSources = (id: string, sources?: SourceLink[]) => {
  for (const src of sources ?? []) {
    if (!src.publisher?.trim()) fail(id, `source missing publisher (${src.url ?? "?"})`);
    if (!src.label?.trim()) fail(id, `source missing label (${src.url ?? "?"})`);
    if (!isUrl(src.url)) {
      fail(id, `source url not http(s): "${src.url ?? ""}"`);
    } else {
      // A citation on a "we cite the rail" brand must deep-link to the actual
      // rule/spec page, not a bare corporate homepage. Reject path-less URLs.
      try {
        const path = new URL(src.url).pathname.replace(/\/+$/, "");
        if (!path) fail(id, `source url is a bare host (needs a deep link): "${src.url}"`);
      } catch {
        fail(id, `source url unparseable: "${src.url}"`);
      }
      if (src.label?.trim()) {
        const labels = urlLabels.get(src.url) ?? new Set<string>();
        labels.add(src.label.trim());
        urlLabels.set(src.url, labels);
      }
    }
  }
};

console.log("Glossary:");
for (const t of GLOSSARY) {
  const before = failures;
  if (!t.short?.trim()) fail(t.slug, "empty short");
  if (!t.plain?.trim()) fail(t.slug, "empty plain");
  if (!t.inAFlow?.trim()) fail(t.slug, "empty inAFlow");
  for (const r of t.related ?? []) if (!termSlugs.has(r)) fail(t.slug, `related → unknown term "${r}"`);
  checkSources(t.slug, t.sources);
  if (failures === before) console.log(`  ✓ ${t.slug}`);
}

const legacyPrompts = Object.entries(LEGACY_EXAMPLE_PROMPTS);
console.log("\nOld example link prompts:");
{
  const seenPrompt = new Map<string, string>();
  for (const [id, prompt] of legacyPrompts) {
    const before = failures;
    if (!seedIds.has(id)) fail(id, "legacy prompt → unknown FLOW_CATALOG id");
    if (!prompt.trim()) fail(id, "legacy prompt is empty");
    if (prompt.length > 110) fail(id, `legacy prompt is ${prompt.length} chars (keep it to one line, <=110)`);
    if (/\u2014/.test(prompt)) fail(id, "legacy prompt has an em dash");
    const dup = seenPrompt.get(prompt);
    if (dup) fail(id, `legacy prompt duplicates "${dup}" (the studio maps a prompt back to one id)`);
    seenPrompt.set(prompt, id);
    if (failures === before) console.log(`  ✓ ${id}`);
  }
  for (const id of seedIds) if (!Object.prototype.hasOwnProperty.call(LEGACY_EXAMPLE_PROMPTS, id)) fail(id, "catalog id has no legacy link prompt");
}

// Soft warnings (don't fail): a short list usually means an authoring drop.
if (GLOSSARY.length < 32) console.warn(`  ! glossary has ${GLOSSARY.length} terms (<32 expected)`);
// A single URL cited under more than 3 distinct labels is a recycled citation,
// one page carrying many different promises. Surfaced here, never fatal.
for (const [url, labels] of urlLabels) {
  if (labels.size > 3) {
    console.warn(
      `  ! url cited under ${labels.size} distinct labels: ${url}\n` +
        [...labels].map((l) => `      - "${l}"`).join("\n")
    );
  }
}

if (failures) {
  console.error(`\n${failures} content failure(s)`);
  process.exit(1);
}
console.log(
  `\nAll ${GLOSSARY.length} terms + ${legacyPrompts.length} old-example prompts pass integrity checks.`,
);
