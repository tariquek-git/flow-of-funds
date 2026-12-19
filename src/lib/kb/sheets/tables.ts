/**
 * Trap tables generated from rail sheets, in the same shapes as the hand-kept
 * tables in src/lib/flows/traps.ts. Only fields whose basis is "official"
 * generate an entry: an inferred fact never becomes a check.
 *
 * Pilot step 1: nothing reads these yet except the equivalence gate
 * (scripts/check-kb-sheets.ts). traps.ts swaps to them only after the owner
 * reviews (step 4).
 *
 *  - settlement.mode         -> NET_RAILS (net, bilateral) / GROSS_RAILS (gross)
 *  - irrevocable + direction push (a classification) -> INSTANT_PUSH
 *  - payee credited before finality + net -> INSTANT_ON_NET
 *  - currency.code           -> RAIL_CURRENCY
 *  - operator.notOperator    -> OPERATORS (overseer.clause appended)
 *  - messagesOnly            -> MESSAGING_ONLY
 */
import { isOfficial } from "./compile";
import type { RailSheet, Sheet } from "./types";

export type RailEntry = { rail: RegExp; name: string; from: string };
export type OperatorEntry = { system: string; operator: string; wrong: string; overseer?: string; from: string };

export type SheetTables = {
  NET_RAILS: RailEntry[];
  GROSS_RAILS: RailEntry[];
  /** null when no sheet qualifies (the hand tables are single patterns). */
  INSTANT_PUSH: RegExp | null;
  INSTANT_ON_NET: RegExp | null;
  RAIL_CURRENCY: Array<[RegExp, string]>;
  OPERATORS: OperatorEntry[];
  MESSAGING_ONLY: RegExp | null;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One literal name as a pattern, word-bounded where it starts or ends on a word character. */
export function namePattern(name: string): string {
  const e = escape(name);
  return `${/^\w/.test(name) ? "\\b" : ""}${e}${/\w$/.test(name) ? "\\b" : ""}`;
}

const anyOf = (names: readonly string[]) => names.map(namePattern).join("|");
const regex = (names: readonly string[]) => new RegExp(anyOf(names), "i");
const joined = (parts: string[]) => (parts.length ? new RegExp(parts.join("|"), "i") : null);

const netMode = (s: RailSheet) => isOfficial(s.settlement) && (s.settlement.value.mode === "net" || s.settlement.value.mode === "bilateral");

/** Generate the trap-table entries from the sheets' official fields. */
export function sheetTables(sheets: readonly Sheet[]): SheetTables {
  const rails = sheets.filter((s): s is RailSheet => s.kind === "rail");
  const out: SheetTables = { NET_RAILS: [], GROSS_RAILS: [], INSTANT_PUSH: null, INSTANT_ON_NET: null, RAIL_CURRENCY: [], OPERATORS: [], MESSAGING_ONLY: null };
  const push: string[] = [];
  const onNet: string[] = [];
  const messaging: string[] = [];

  for (const s of rails) {
    const name = s.name;
    if (netMode(s)) out.NET_RAILS.push({ rail: regex(s.aliases), name, from: s.id });
    if (isOfficial(s.settlement) && s.settlement.value.mode === "gross") out.GROSS_RAILS.push({ rail: regex(s.aliases), name, from: s.id });
    if (isOfficial(s.irrevocable) && s.irrevocable.value && s.direction === "push") push.push(anyOf(s.aliases));
    if (isOfficial(s.payeeCreditBeforeFinality) && s.payeeCreditBeforeFinality.value && netMode(s)) onNet.push(anyOf(s.aliases));
    if (isOfficial(s.currency) && s.currency.value.code) out.RAIL_CURRENCY.push([regex(s.aliases), s.currency.value.code]);
    if (isOfficial(s.operator) && s.operator.value.notOperator?.length) {
      const o = s.operator.value;
      out.OPERATORS.push({
        system: s.aliases.map(escape).join("|"),
        operator: o.rulebook ? `${o.name} (${o.rulebook} writes the rules only)` : o.name,
        wrong: o.notOperator!.map(escape).join("|"),
        ...(isOfficial(s.overseer) && s.overseer.value.clause ? { overseer: s.overseer.value.clause } : {}),
        from: s.id,
      });
    }
    if (isOfficial(s.messagesOnly)) messaging.push(...s.messagesOnly.value.map(namePattern));
  }
  out.INSTANT_PUSH = joined(push);
  out.INSTANT_ON_NET = joined(onNet);
  out.MESSAGING_ONLY = joined(messaging);
  return out;
}
