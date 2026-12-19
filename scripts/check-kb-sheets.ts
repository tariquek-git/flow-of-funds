/**
 * KB fact-sheet pilot gates (2026-10-07, step 1 + the mechanical step 2).
 * Five KB docs are compiled from fact sheets (src/lib/kb/sheets). This checks:
 *
 *  1. Shape: every official field carries an https source on an official
 *     host (the gated-search allowlist plus SOURCE_REGISTRY hosts) and a
 *     verifiedOn date; every other field says why.
 *  2. Readers: the compiled docs keep their ids, titles, Draw / Don't draw,
 *     primary source, every citation, verifiedOn and watch dates, so
 *     coverage.ts, DOC_RULES, kbCoverageForRail, freshness and the QA crew's
 *     judgedDocs keep working.
 *  3. Budget: each pilot doc renders (formatKbBlock) within +10% of before
 *     (the pilot's kill criterion); before and after are reported.
 *  4. Equivalence: the trap tables generated from the sheets classify each
 *     pilot rail the same way as the hand-kept tables in traps.ts, except the
 *     listed, reasoned divergences (the owner reviews these before step 4).
 *
 *  --report prints the size table and the gap list as Markdown (PR body).
 */
import { KB_DOCS, formatKbBlock, kbCoverageForRail, selectKbDocs, SOURCE_REGISTRY } from "../src/lib/kb/knowledge";
import { PAYMENT_RAIL_COVERAGE } from "../src/lib/kb/coverage";
import { freshnessShapeProblems } from "../src/lib/kb/freshness";
import { PILOT_SHEETS, fromSheet, sheetFields, sheetGaps, sheetTables, type RailSheet, type Sheet } from "../src/lib/kb/sheets";
import { TRAP_TABLES, operatorCorrectionsWith, railCurrencyWith } from "../src/lib/flows/traps";
import { allowedSourceUrl } from "../src/lib/agent/webSearch";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) {
    failed++;
    console.log(`✗ ${name}${detail ? ` (${detail})` : ""}`);
  }
};
const REPORT = process.argv.includes("--report");
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// ── Before the pilot (origin/main 96e827d), measured with formatKbBlock([doc]) ──
type Legacy = { chars: number; primary: string; verifiedOn: string; watch: string[] };
const LEGACY: Record<string, Legacy> = {
  "interac-etransfer": {
    chars: 3550,
    primary: "https://www.interac.ca/en/consumers/products/interac-e-transfer/",
    verifiedOn: "2026-09-25",
    watch: ["2026-12-31", "2027-06-30"],
  },
  "ach-credit": {
    chars: 2700,
    primary: "https://www.nacha.org/rules",
    verifiedOn: "2026-09-30",
    watch: ["2027-09-17"],
  },
  "visa-four-party": {
    chars: 6040,
    primary: "https://usa.visa.com/dam/VCOM/download/about-visa/visa-rules-public.pdf",
    verifiedOn: "2026-09-29",
    watch: [],
  },
  "uk-faster-payments": {
    chars: 2835,
    primary: "https://www.wearepay.uk/what-we-do/payment-systems/faster-payment-system/",
    verifiedOn: "2026-09-29",
    watch: [],
  },
  "remittance-corridors": {
    chars: 3613,
    primary: "https://blogs.worldbank.org/en/peoplemove/in-2024--remittance-flows-to-low--and-middle-income-countries-ar",
    verifiedOn: "2026-10-02",
    watch: ["2027-07-01"],
  },
};
// Each pilot doc's citations as they were, plus the 2026-10-08 batch additions (url order), so a dropped citation fails.
const LEGACY_CITED: Record<string, string[]> = {
  "interac-etransfer": [
    SOURCE_REGISTRY.interacETransfer.url,
    SOURCE_REGISTRY.interacETransferFaq.url,
    SOURCE_REGISTRY.interacETransferPps.url,
    SOURCE_REGISTRY.paymentsCanada.url,
    // 2026-10-08 knowledge batch: reversal and limits, hours, oversight.
    SOURCE_REGISTRY.interacPersonalFaq.url,
    SOURCE_REGISTRY.interacETransferBusiness.url,
    SOURCE_REGISTRY.bocOversight.url,
  ],
  "ach-credit": [SOURCE_REGISTRY.nacha.url, SOURCE_REGISTRY.fedAch.url],
  "visa-four-party": [SOURCE_REGISTRY.visaRules.url, SOURCE_REGISTRY.cfpb.url],
  "uk-faster-payments": [
    SOURCE_REGISTRY.payUk.url,
    SOURCE_REGISTRY.payUkFpsIso20022.url,
    "https://www.wearepay.uk/wp-content/uploads/2026/02/Pay.UK-Faster-Payments-System-Principles-v-11-Jan-2026.pdf",
    "https://www.wearepay.uk/what-we-do/overlay-services/confirmation-of-payee/",
  ],
  "remittance-corridors": [
    SOURCE_REGISTRY.knomadBrief41.url,
    SOURCE_REGISTRY.bangladeshBankPaySystems.url,
    SOURCE_REGISTRY.rbiMtss.url,
    SOURCE_REGISTRY.banxicoRemesas.url,
    // 2026-10-08 knowledge batch: Philippines payout channels.
    SOURCE_REGISTRY.bspInstapayFaq.url,
    SOURCE_REGISTRY.bspPesonetFaq.url,
    SOURCE_REGISTRY.bspEmoneyIssuers.url,
  ],
};

const sheets: readonly Sheet[] = PILOT_SHEETS;

/**
 * Official hosts: the gated web search's allowlist plus every SOURCE_REGISTRY
 * host, plus regulators a pilot sheet already cites that the search allowlist
 * lacks (each a candidate to add there before step 3).
 */
const EXTRA_OFFICIAL_HOSTS = ["safe.gov.cn"]; // China's State Administration of Foreign Exchange (corridor CHINA row)
const REGISTRY_HOSTS = [...Object.values(SOURCE_REGISTRY).map((x) => new URL(x.url).hostname.replace(/^www\./, "")), ...EXTRA_OFFICIAL_HOSTS];
const officialHost = (url: string): boolean => {
  if (allowedSourceUrl(url)) return true;
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && REGISTRY_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
  } catch {
    return false;
  }
};
/** Supporting (`also`) URLs off the allowlist: kept as evidence, but the step-3 drafter cannot re-fetch them. */
const offAllowlist: string[] = [];
const docOf = (id: string) => KB_DOCS.filter((d) => d.id === id);

// ── 1. Shape ──────────────────────────────────────────────────────────────
for (const s of sheets) {
  const legacy = LEGACY[s.id];
  check(`${s.id}: is a pilot doc with a recorded baseline`, !!legacy);
  for (const [name, f] of sheetFields(s)) {
    if (!f) continue;
    const urls = [f.source, ...(f.also ?? [])].filter((u): u is string => !!u);
    if (f.basis === "official") {
      check(`${s.id}.${name}: official field has an https source`, !!f.source && /^https:\/\//.test(f.source));
      check(`${s.id}.${name}: official field has an ISO verifiedOn`, ISO.test(f.verifiedOn));
    } else {
      check(`${s.id}.${name}: ${f.basis} field says why`, !!f.why?.trim());
      check(`${s.id}.${name}: ${f.basis} field has no verifiedOn`, f.verifiedOn === undefined);
    }
    if (f.source) check(`${s.id}.${name}: source ${f.source} is on an official host`, officialHost(f.source));
    for (const u of urls) if (u !== f.source && !officialHost(u)) offAllowlist.push(`${s.id}.${name}: ${u}`);
  }
  check(`${s.id}: aliases are plain names (data only, no patterns)`, s.aliases.every((a) => !/[\\^$*+?()[\]{}|]/.test(a)));
}

// ── 2. Readers ────────────────────────────────────────────────────────────
for (const s of sheets) {
  const docs = docOf(s.id);
  check(`${s.id}: exactly one KB doc`, docs.length === 1, `${docs.length}`);
  const d = docs[0];
  if (!d) continue;
  const legacy = LEGACY[s.id];
  check(`${s.id}: KB_DOCS carries the compiled sheet`, JSON.stringify(d) === JSON.stringify(fromSheet(s)));
  check(`${s.id}: title, Draw and Don't draw carried over`, d.title === s.title && d.draw === s.draw && d.dontDraw === s.dontDraw);
  check(`${s.id}: text is the mechanism plus a Facts block`, d.text.startsWith(s.mechanism.value) && /\nFacts:\n/.test(d.text));
  check(`${s.id}: primary source unchanged (kbCoverageForRail cites it)`, d.sources[0]?.url === legacy.primary, d.sources[0]?.url);
  const cited = d.sources.map((x) => x.url);
  check(`${s.id}: every citation it had is still cited`, LEGACY_CITED[s.id].every((u) => cited.includes(u)) && cited.length === LEGACY_CITED[s.id].length, cited.join(" "));
  check(`${s.id}: verifiedOn unchanged (oldest official fact)`, d.verifiedOn === legacy.verifiedOn, d.verifiedOn);
  check(`${s.id}: watch dates unchanged`, JSON.stringify((d.watch ?? []).map((w) => w.date)) === JSON.stringify(legacy.watch));
  check(`${s.id}: verifiedSources are exactly the doc's earlier research URLs, each still backing an official field`, JSON.stringify(d.verifiedSources ?? []) === JSON.stringify(s.verifiedSources ?? []), JSON.stringify(d.verifiedSources));
  check(`${s.id}: freshness shape clean`, freshnessShapeProblems([d]).length === 0, freshnessShapeProblems([d]).join("; "));
  check(`${s.id}: still in a coverage row`, PAYMENT_RAIL_COVERAGE.some((r) => r.kbDocIds.includes(s.id)));
  check(`${s.id}: QA crew can judge it (Draw or Don't draw)`, !!(d.draw || d.dontDraw));
}
for (const [rail, id] of [["Interac e-Transfer", "interac-etransfer"], ["ACH", "ach-credit"], ["Visa", "visa-four-party"], ["Mastercard", "visa-four-party"], ["Faster Payments", "uk-faster-payments"]] as const) {
  const c = kbCoverageForRail(rail);
  check(`kbCoverageForRail(${rail}) still cites ${id} and its primary source`, c?.docId === id && c.source?.url === LEGACY[id].primary, JSON.stringify(c));
}
for (const [prompt, id] of [
  ["send $40 by e-Transfer to my landlord", "interac-etransfer"],
  ["ACH payroll to employees", "ach-credit"],
  ["A credit card purchase at a store in the US", "visa-four-party"],
  ["A UK Faster Payments transfer between two people", "uk-faster-payments"],
  ["send money from Canada to my mother in the Philippines", "remittance-corridors"],
] as const) {
  const sel = selectKbDocs({ prompt, viewerRegion: "Canada" });
  check(`DOC_RULES: ${JSON.stringify(prompt)} still loads ${id} (${sel.reason})`, sel.docs.some((d) => d.id === id));
}

// ── 3. Budget ─────────────────────────────────────────────────────────────
const sizes = sheets.map((s) => {
  const after = formatKbBlock(docOf(s.id)).length;
  const before = LEGACY[s.id].chars;
  const cap = Math.floor(before * 1.1);
  check(`budget: ${s.id} renders within +10% of before (${after} <= ${cap} chars; before ${before})`, after <= cap);
  return { id: s.id, before, after };
});

// ── 4. Equivalence with the hand-kept trap tables ──────────────────────────
const gen = sheetTables(sheets);
const hand = TRAP_TABLES;
const has = (re: RegExp | null, s: string) => !!re && re.test(s);
type Divergence = { id: string; table: string; probe: string; hand: string; generated: string };
const seen: Divergence[] = [];
const compare = (id: string, table: string, probe: string, h: unknown, g: unknown) => {
  const hs = JSON.stringify(h);
  const gs = JSON.stringify(g);
  if (hs !== gs) seen.push({ id, table, probe, hand: hs, generated: gs });
};
for (const s of sheets.filter((x): x is RailSheet => x.kind === "rail")) {
  const op = s.operator?.value;
  const nodeNames = [...s.aliases, ...(s.messagesOnly?.value ?? []), ...(op ? [op.name, ...(op.notOperator ?? [])] : [])];
  for (const a of s.aliases) {
    compare(s.id, "NET_RAILS", a, hand.NET_RAILS.some((r) => r.rail.test(a)), gen.NET_RAILS.some((r) => r.rail.test(a)));
    compare(s.id, "GROSS_RAILS", a, hand.GROSS_RAILS.some((r) => r.rail.test(a)), gen.GROSS_RAILS.some((r) => r.rail.test(a)));
    compare(s.id, "INSTANT_PUSH", a, hand.INSTANT_PUSH.test(a), has(gen.INSTANT_PUSH, a));
    compare(s.id, "INSTANT_ON_NET", a, hand.INSTANT_ON_NET.test(a), has(gen.INSTANT_ON_NET, a));
    compare(s.id, "RAIL_CURRENCY", a, railCurrencyWith(hand.RAIL_CURRENCY, a), railCurrencyWith(gen.RAIL_CURRENCY, a));
    // Operator claims: every body either table calls "not the operator", said to operate this rail.
    const wrongs = new Set<string>();
    for (const o of [...hand.OPERATORS, ...gen.OPERATORS]) if (new RegExp(`\\b(?:${o.system})\\b`, "i").test(a)) o.wrong.split("|").forEach((w) => wrongs.add(w.replace(/\\/g, "")));
    for (const w of wrongs) {
      const claim = `${w} operates ${a}`;
      compare(s.id, "OPERATORS", claim, operatorCorrectionsWith(hand.OPERATORS, claim), operatorCorrectionsWith(gen.OPERATORS, claim));
    }
  }
  for (const n of nodeNames) compare(s.id, "MESSAGING_ONLY", n, hand.MESSAGING_ONLY.test(n), has(gen.MESSAGING_ONLY, n));
}

/**
 * Known divergences, each a decision for the owner (pilot step 3) before the
 * generated tables replace the hand-kept ones (step 4). Anything not listed
 * here fails; a listed one that no longer diverges fails too, so the list
 * stays true.
 */
const EXPECTED: Array<Omit<Divergence, "hand" | "generated"> & { why: string }> = [
  { id: "interac-etransfer", table: "NET_RAILS", probe: "e-Transfer", why: "the hand pattern needs the word Interac; a bare e-Transfer leg is the same rail (the hand table is narrower)" },
  { id: "interac-etransfer", table: "INSTANT_ON_NET", probe: "e-Transfer", why: "the hand pattern needs Interac e-Transfer in full (the hand table is narrower)" },
  { id: "visa-four-party", table: "NET_RAILS", probe: "Visa", why: "the doc says card schemes settle net (official); the hand table leaves cards out of NET_RAILS" },
  { id: "visa-four-party", table: "NET_RAILS", probe: "Mastercard", why: "same field" },
  { id: "visa-four-party", table: "NET_RAILS", probe: "Card network", why: "same field" },
  { id: "uk-faster-payments", table: "INSTANT_ON_NET", probe: "FPS", why: "the hand pattern names Faster Payments only, not FPS (the hand table is narrower)" },
];
const key = (d: { id: string; table: string; probe: string }) => `${d.id} · ${d.table} · ${d.probe}`;
const expectedKeys = new Set(EXPECTED.map(key));
for (const d of seen) check(`equivalence: ${key(d)} hand ${d.hand} vs generated ${d.generated} is not a listed divergence`, expectedKeys.has(key(d)));
for (const e of EXPECTED) check(`equivalence: listed divergence ${key(e)} no longer diverges (drop it from the list)`, seen.some((d) => key(d) === key(e)));
/** The first owner batch: gap rows that need a decision (not "not applicable") plus the listed divergences. */
const ownerRows = sheets.reduce((n, s) => n + sheetGaps(s).filter((g) => g.status !== "not applicable").length, 0) + EXPECTED.length;
check(`owner batch: at most 40 rows (${ownerRows})`, ownerRows <= 40);
const agreeing = sheets.filter((s) => s.kind === "rail" && !seen.some((d) => d.id === s.id)).map((s) => s.id);

// ── Self-tests: a non-official field never generates an entry ───────────────
{
  const base = PILOT_SHEETS[0] as RailSheet;
  const inferred: RailSheet = {
    ...base,
    id: "fixture",
    aliases: ["Fixture Rail"],
    settlement: base.settlement && { ...base.settlement, basis: "inference", source: undefined, verifiedOn: undefined, why: "fixture" },
    currency: base.currency && { ...base.currency, basis: "owner-attested", source: undefined, verifiedOn: undefined, why: "fixture" },
    messagesOnly: { value: ["Fixture Switch"], basis: "inference", why: "fixture" },
    payeeCreditBeforeFinality: { value: true, basis: "official", source: "https://example.test/", verifiedOn: "2026-01-01" },
  };
  const t = sheetTables([inferred]);
  check("self-test: inferred settlement, currency and messagesOnly generate nothing", !t.NET_RAILS.length && !t.GROSS_RAILS.length && !t.RAIL_CURRENCY.length && t.MESSAGING_ONLY === null);
  check("self-test: payee-credit-before-finality without an official net mode is not INSTANT_ON_NET", t.INSTANT_ON_NET === null);
  check("self-test: an inferred fact renders as typical", /typically/.test(fromSheet(inferred).text));
  check("self-test: an inferred field is in the gap list", sheetGaps(inferred).some((g) => g.field === "settlement" && g.status === "inference"));
}

// ── Report ────────────────────────────────────────────────────────────────
if (REPORT) {
  const tok = (n: number) => Math.round(n / 4);
  console.log("\n| Doc | Before chars (~tokens) | After chars (~tokens) | Change | Cap (+10%) |\n|---|---|---|---|---|");
  for (const r of sizes) console.log(`| ${r.id} | ${r.before} (${tok(r.before)}) | ${r.after} (${tok(r.after)}) | ${r.after - r.before >= 0 ? "+" : ""}${r.after - r.before} chars | ${Math.floor(r.before * 1.1)} |`);
  console.log("\n| Rail | Field | Status | Why |\n|---|---|---|---|");
  for (const s of sheets) for (const g of sheetGaps(s)) console.log(`| ${g.id} | ${g.field} | ${g.status} | ${g.why} |`);
  if (offAllowlist.length) console.log(`\nSupporting URLs off the official-host allowlist (kept; not re-fetchable in step 3):\n${offAllowlist.map((x) => `- ${x}`).join("\n")}`);
  console.log("\n| Rail | Table | Probe | Hand | Generated | Why |\n|---|---|---|---|---|---|");
  for (const e of EXPECTED) {
    const d = seen.find((x) => key(x) === key(e));
    console.log(`| ${e.id} | ${e.table} | ${e.probe} | ${d?.hand ?? "?"} | ${d?.generated ?? "?"} | ${e.why} |`);
  }
}

if (failed) {
  console.log(`\nKB fact sheets: ${failed} problem(s).`);
  process.exit(1);
}
console.log(
  `✓ KB fact sheets: ${sheets.length} pilot docs compiled from sheets, each within +10% of before; trap tables agree for ${agreeing.length ? agreeing.join(", ") : "no rail"} and diverge only where listed (${EXPECTED.length} probes); owner batch ${ownerRows} rows.`,
);
