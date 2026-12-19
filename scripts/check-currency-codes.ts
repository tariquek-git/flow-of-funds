/**
 * Currency and jurisdiction codes (2026-10-01 c). CHF/JPY/HKD/AED/KES/NGN and
 * CH/JP/HK/AE/KE/NG join the schema, and MX/MXN join the tool enums, so a
 * Swiss or Mexican leg carries its real code instead of EUR/USD. Codes only:
 * these countries have no KB doc. Hermetic, no AI spend.
 *
 * Run: tsx scripts/check-currency-codes.ts
 */
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { checkTraps } from "../src/lib/flows/traps";
import { placeFor } from "../src/lib/flows/place";
import { countryTag } from "../src/lib/diagram/roles";
import { FLOW_TOOLS } from "../src/lib/agent/tools";
import { CURRENCY_OPTIONS, CurrencySchema, JurisdictionSchema, type FlowOfFunds } from "../src/lib/schema/flow";
import { validateFlow } from "../src/lib/schema/validate";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

const CURRENCIES = ["MXN", "CHF", "JPY", "HKD", "AED", "KES", "NGN", "BRL", "BDT", "PKR", "EGP", "VND", "GTQ", "CNY"];
const JURISDICTIONS = ["MX", "CH", "JP", "HK", "AE", "KE", "NG"];

// Every enum the tools expose, by property name.
function toolEnums(prop: "currency" | "jurisdiction"): Set<string>[] {
  const out: Set<string>[] = [];
  const walk = (v: unknown, key = "") => {
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (key === prop && Array.isArray(o.enum)) out.push(new Set(o.enum as string[]));
    if (key === prop && o.items && typeof o.items === "object" && Array.isArray((o.items as { enum?: unknown }).enum)) {
      out.push(new Set((o.items as { enum: string[] }).enum));
    }
    for (const [k, child] of Object.entries(o)) walk(child, k);
  };
  for (const t of FLOW_TOOLS) walk(t.input_schema);
  return out;
}

// 2026-10-02 (gated web search): the currency is any ISO 4217 code, trimmed
// and upper-cased, so a searched country (Ghana, Indonesia) keeps its real
// currency instead of showing USD or losing the leg. CURRENCY_OPTIONS keeps
// the known codes for the editor dropdown and the tool's hint.
const schemaCur = new Set<string>(CURRENCY_OPTIONS);
const schemaJur = new Set<string>(JurisdictionSchema.options);
for (const c of CURRENCIES) check(`schema: currency ${c}`, schemaCur.has(c) && CurrencySchema.safeParse(c).success);
for (const c of ["GHS", "IDR", "PKR", " ghs "]) check(`schema: currency ${JSON.stringify(c)} is accepted and normalised`, CurrencySchema.safeParse(c).success && CurrencySchema.parse(c) === c.trim().toUpperCase());
for (const c of ["", "US", "USDX", "us dollars", "123"]) check(`schema: currency ${JSON.stringify(c)} is rejected`, !CurrencySchema.safeParse(c).success);
for (const j of JURISDICTIONS) check(`schema: jurisdiction ${j}`, schemaJur.has(j));

const curEnums = toolEnums("currency");
const jurEnums = toolEnums("jurisdiction");
check("tools: currency is no longer a closed enum (any ISO 4217 code)", curEnums.length === 0, String(curEnums.length));
// The tool's currency field is a pattern with every known code in its hint.
const curFields: { pattern?: string; description?: string }[] = [];
const walkCur = (v: unknown, key = "") => {
  if (!v || typeof v !== "object") return;
  const o = v as Record<string, unknown>;
  if (key === "currency" && typeof o.pattern === "string") curFields.push(o as { pattern: string; description?: string });
  if (key === "currencies" && o.items && typeof o.items === "object" && typeof (o.items as { pattern?: unknown }).pattern === "string") curFields.push(o.items as { pattern: string; description?: string });
  for (const [k, child] of Object.entries(o)) walkCur(child, k);
};
for (const t of FLOW_TOOLS) walkCur(t.input_schema);
check("tools: currency fields found (edge currency, metadata currencies)", curFields.length >= 2, String(curFields.length));
for (const f of curFields) check("tools: currency field is ^[A-Z]{3}$ with every known code in its hint", f.pattern === "^[A-Z]{3}$" && [...schemaCur].every((c) => (f.description ?? "").includes(c)), f.description ?? "");
// 2026-10-02 d: jurisdiction, like currency, is any valid code (pattern + hint).
check("tools: jurisdiction is no longer a closed enum (any ISO 3166-1 code)", jurEnums.length === 0, String(jurEnums.length));

// Place words map to the new codes (country-tag fix + foreign-bank trap).
const places: Array<[string, string]> = [
  ["UBS Zurich", "CH"],
  ["Swiss beneficiary bank", "CH"],
  ["MUFG Tokyo", "JP"],
  ["Hong Kong correspondent", "HK"],
  ["Emirates NBD Dubai", "AE"],
  ["Abu Dhabi payee bank", "AE"],
  ["Equity Bank Nairobi", "KE"],
  ["Lagos payee bank", "NG"],
  ["Mexican payout bank", "MX"],
];
for (const [label, want] of places) {
  check(`placeFor("${label}") = ${want}`, placeFor(label) === want, String(placeFor(label)));
  check(`countryTag("${label}") = ${want}`, countryTag({ label, jurisdiction: undefined }) === want);
}
check("placeFor: Vietnam is VN (any country has its code)", placeFor("Vietcombank Hanoi") === "VN", String(placeFor("Vietcombank Hanoi")));

// A flow can carry the new codes, and a leg labelled CHF but tagged EUR trips
// currency-mismatch (the bench saw CHF shown as EUR).
const base = (over: Partial<FlowOfFunds>): FlowOfFunds => ({
  ...structuredClone(FLOW_CATALOG[Object.keys(FLOW_CATALOG)[0]]),
  annotations: [],
  ...over,
});
const banks = [
  { id: "a", type: "institution" as const, label: "Payer bank", jurisdiction: "CH" as const },
  { id: "b", type: "institution" as const, label: "Payee bank", jurisdiction: "AE" as const },
];
const leg = (currency: string, label: string) =>
  ({ id: "1", source: "a", target: "b", type: "funding", rail: "Bank transfer", direction: "unidirectional", layers: ["money"], currency, label }) as FlowOfFunds["edges"][number];
const ok = base({ nodes: banks, edges: [leg("CHF", "CHF sent")] });
check("validate: CH/AE parties with a CHF leg", validateFlow(ok).ok);
for (const c of ["JPY", "HKD", "AED", "KES", "NGN", "MXN", "BDT", "PKR", "EGP", "VND", "GTQ", "CNY"]) {
  check(`validate: a ${c} leg`, validateFlow(base({ nodes: banks, edges: [leg(c, `${c} sent`)] })).ok);
}
check(
  "trap: a CHF-labelled leg tagged EUR is a currency mismatch",
  checkTraps(base({ nodes: banks, edges: [leg("EUR", "CHF sent")] })).some((v) => v.trap === "currency-mismatch"),
);
check(
  "trap: a CHF-labelled leg tagged CHF is fine",
  !checkTraps(ok).some((v) => v.trap === "currency-mismatch"),
);

if (failures) {
  console.error(`\n${failures} currency-code check(s) failed.`);
  process.exit(1);
}
console.log("\nAll currency-code checks passed.");
