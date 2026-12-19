/**
 * Compile a fact sheet into the KbDoc every reader already uses (prompt,
 * coverage.ts, DOC_RULES, kbCoverageForRail, freshness, the QA crew). Same id,
 * same title, same Draw / Don't draw; `text` becomes the mechanism plus a
 * compact "Facts:" block, one line per anatomy layer. `sources`,
 * `verifiedSources`, `verifiedOn` and `watch` are derived from the fields.
 */
import type { KbDoc, KbSource, KbWatch } from "../knowledge";
import { SOURCE_REGISTRY } from "../sources";
import type { ArrangementSheet, CorridorDestination, CorridorSheet, Field, RailSheet, Settlement, Sheet } from "./types";

type AnyField = Field<unknown>;

/** Every field of a sheet, in render order, with its name (for sources, dates and the gap list). */
export function sheetFields(sheet: Sheet): Array<[string, AnyField | undefined]> {
  switch (sheet.kind) {
    case "rail":
      return [
        ["mechanism", sheet.mechanism],
        ["currency", sheet.currency],
        ["hours", sheet.hours],
        ["limits", sheet.limits],
        ["operator", sheet.operator],
        ["overseer", sheet.overseer],
        ["messageStandard", sheet.messageStandard],
        ["messagesOnly", sheet.messagesOnly],
        ["access", sheet.access],
        ["settlement", sheet.settlement],
        ["payeeCreditBeforeFinality", sheet.payeeCreditBeforeFinality],
        ["irrevocable", sheet.irrevocable],
        ["liquidity", sheet.liquidity],
        ["exceptions", sheet.exceptions],
      ];
    case "corridor":
      return [
        ["mechanism", sheet.mechanism],
        ["originRail", sheet.originRail],
        ["intermediary", sheet.intermediary],
        ["fxAt", sheet.fxAt],
        ...sheet.destinations.map((d): [string, AnyField] => [`destinations.${d.value.country}`, d]),
        ["typicalTiming", sheet.typicalTiming],
      ];
    case "arrangement":
      return [
        ["mechanism", sheet.mechanism],
        ["issuerOfRecord", sheet.issuerOfRecord],
        ["whereCustomerFundsSit", sheet.whereCustomerFundsSit],
        ["protection", sheet.protection],
        ["settlementCounterparty", sheet.settlementCounterparty],
        ["ledgerOfRecord", sheet.ledgerOfRecord],
      ];
  }
}

/** True when the field exists and rests on an official source. */
export const isOfficial = <T>(f: Field<T> | undefined): f is Extract<Field<T>, { basis: "official" }> => f?.basis === "official";

/** A non-official fact reads as typical, never as a stated rule. */
const hedge = (f: AnyField, s: string) => (f.basis === "official" ? s : `typically ${s}`);

const MODE: Record<Settlement["mode"], string> = {
  gross: "gross settlement, payment by payment,",
  net: "deferred net settlement",
  bilateral: "deferred bilateral net settlement",
};

function settlementText(s: Settlement): string {
  const where = `${MODE[s.mode]} over ${s.venue}${s.via ? `, ${s.via}` : ""}`;
  return [[where, s.asset ? `in ${s.asset} money` : "", s.cadence].filter(Boolean).join(", "), s.note].filter(Boolean).join("; ");
}

type Part = { text: string; official: boolean; label?: string };

/**
 * "Label: a; b; c." or nothing when every part is empty. A non-official part
 * is hedged after its own label ("oversight: typically ..."); when no part of
 * the line is official the hedge is said once ("Corridor, typically: ...").
 */
function line(label: string, parts: Array<Part | undefined>): string | null {
  const kept = parts.filter((p): p is Part => !!p);
  if (!kept.length) return null;
  const allHedged = kept.every((p) => !p.official);
  const body = kept.map((p) => {
    const t = p.official || allHedged ? p.text : `typically ${p.text}`;
    return p.label ? `${p.label}: ${t}` : t;
  });
  return `${allHedged ? `${label}, typically` : label}: ${body.join("; ")}.`;
}

/** One field's fragment, with whether its basis is official. */
function part<T>(f: Field<T> | undefined, render: (v: T) => string, label?: string): Part | undefined {
  return f ? { text: render(f.value), official: f.basis === "official", label } : undefined;
}

function railFacts(s: RailSheet): string[] {
  return [
    line("Rail", [
      part(s.currency, (c) => c.text ?? c.code ?? ""),
      part(s.hours, (h) => h),
      part(s.limits, (l) => l),
    ]),
    line("Scheme", [
      part(s.operator, (o) => `${o.display ?? o.name}${o.rulebook ? `, rules: ${o.rulebook}` : ""}`, "operator"),
      part(s.overseer, (o) => o.text, "oversight"),
      part(s.messageStandard, (m) => m, "messages"),
      part(s.messagesOnly, (m) => `${m.join(" and ")} never ${m.length > 1 ? "touch" : "touches"} the funds`),
    ]),
    line("Settlement", [
      part(s.access, (a) => a),
      part(s.settlement, settlementText),
      part(s.payeeCreditBeforeFinality, (b) => (b ? "payee credited before interbank finality" : "payee credited at settlement")),
      part(s.irrevocable, (b) => s.irrevocable?.text ?? (b ? "no reversal money leg once the payee is credited; a return is a new payment" : "a reversal money leg is possible after the payee is credited")),
    ]),
    line("Liquidity", [part(s.liquidity, (l) => l)]),
    line("Exceptions", [part(s.exceptions, (e) => e)]),
  ].filter((l): l is string => !!l);
}

function destinationText(f: Field<CorridorDestination>): string {
  const d = f.value;
  const body = [hedge(f, d.payoutChannels), d.destinationCaps, d.rule, d.centralBank].filter(Boolean).join("; ");
  return `${d.country}: ${body}.`;
}

function corridorFacts(s: CorridorSheet): string[] {
  const out = [
    line("Corridor", [
      part(s.originRail, (o) => o, "from"),
      part(s.intermediary, (i) => `paid out by ${i}`),
      part(s.fxAt, (x) => `FX at ${x}`),
      part(s.typicalTiming, (t) => t, "timing"),
    ]),
  ];
  if (s.destinations.length) out.push(`Payout by country: ${s.destinations.map(destinationText).join(" ")}`);
  return out.filter((l): l is string => !!l);
}

function arrangementFacts(s: ArrangementSheet): string[] {
  return [
    line("Arrangement", [
      part(s.issuerOfRecord, (v) => v, "issuer of record"),
      part(s.whereCustomerFundsSit, (v) => v, "customer funds"),
      part(s.protection, (v) => v, "protection"),
      part(s.settlementCounterparty, (v) => v, "settles with"),
      part(s.ledgerOfRecord, (v) => v, "ledger of record"),
    ]),
  ].filter((l): l is string => !!l);
}

/** The "Facts:" block (empty string when the sheet has no facts beyond its mechanism). */
export function renderFacts(sheet: Sheet): string {
  const lines = sheet.kind === "rail" ? railFacts(sheet) : sheet.kind === "corridor" ? corridorFacts(sheet) : arrangementFacts(sheet);
  return lines.length ? `Facts:\n${lines.join("\n")}` : "";
}

const REGISTRY_BY_URL = new Map<string, KbSource>(Object.values(SOURCE_REGISTRY).map((s) => [s.url, s]));

/** Compile a sheet into its KbDoc (same id, title, tags, Draw and Don't draw). */
export function fromSheet(sheet: Sheet): KbDoc {
  const fields = sheetFields(sheet)
    .map(([, f]) => f)
    .filter((f): f is AnyField => !!f);

  const inline = new Map((sheet.inlineSources ?? []).map((s) => [s.url, s]));
  const sources: KbSource[] = [];
  const officialUrls = new Set<string>();
  const watch: KbWatch[] = [];
  let verifiedOn: string | undefined;
  for (const f of fields) {
    const urls = [f.source, ...(f.also ?? [])].filter((u): u is string => !!u);
    for (const u of urls) {
      const cited = REGISTRY_BY_URL.get(u) ?? inline.get(u);
      if (cited && !sources.includes(cited)) sources.push(cited);
      if (f.basis === "official") officialUrls.add(u);
    }
    if (f.basis === "official" && (!verifiedOn || f.verifiedOn < verifiedOn)) verifiedOn = f.verifiedOn;
    for (const w of f.watch ?? []) watch.push({ date: w.date, what: w.what });
  }

  // Only research URLs the doc already recorded, and only while an official field rests on them.
  const verifiedSources = (sheet.verifiedSources ?? []).filter((u) => officialUrls.has(u));
  const facts = renderFacts(sheet);
  return {
    id: sheet.id,
    title: sheet.title,
    text: facts ? `${sheet.mechanism.value}\n${facts}` : sheet.mechanism.value,
    tags: [...sheet.tags],
    sources,
    draw: sheet.draw,
    dontDraw: sheet.dontDraw,
    // The doc is only as fresh as its oldest official fact.
    ...(verifiedOn ? { verifiedOn } : {}),
    ...(verifiedSources.length ? { verifiedSources } : {}),
    ...(watch.length ? { watch } : {}),
  };
}

export type SheetGap = { id: string; field: string; status: "empty" | "inference" | "owner-attested" | "not applicable"; why: string };

/** Fields left empty or not resting on an official source: the owner-review table. */
export function sheetGaps(sheet: Sheet): SheetGap[] {
  const out: SheetGap[] = [];
  for (const [field, f] of sheetFields(sheet)) {
    const na = sheet.notApplicable?.[field];
    if (!f && na) out.push({ id: sheet.id, field, status: "not applicable", why: na });
    else if (!f) out.push({ id: sheet.id, field, status: "empty", why: sheet.gapNotes?.[field] ?? "the doc states nothing for this field" });
    else if (f.basis !== "official") out.push({ id: sheet.id, field, status: f.basis, why: f.why });
  }
  return out;
}
