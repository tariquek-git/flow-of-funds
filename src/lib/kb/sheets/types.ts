/**
 * KB fact sheets (pilot, 2026-10-07). A sheet is the structured form of one
 * KB doc: every fact sits in a named field with its provenance, and the doc
 * the model reads (`fromSheet`) and the trap tables (`sheetTables`) are both
 * compiled from it, so a fact lives in one place.
 *
 * Three shapes: a rail, a corridor (a remittance or other cross-border path)
 * and an arrangement (who holds what in a programme: EMI, FBO, card
 * programme). Sheets are TypeScript objects reviewed as a PR diff; there is
 * no editor and no per-field date unless the basis is official.
 *
 * Design: ~/inbox/research/2026-10-07/kb-fact-sheets/report.md.
 */
import type { KbSource, KbWatch } from "../knowledge";

/** Where a field's value comes from. Only "official" fields generate checks. */
export type Basis = "official" | "inference" | "owner-attested";

type FieldCommon<T> = {
  value: T;
  /** Further supporting URLs (a field can rest on more than one page). */
  also?: readonly string[];
  /** Dated parts of this fact to re-check. */
  watch?: readonly KbWatch[];
};

/**
 * One fact with its provenance. `source` is a URL already registered in the
 * KB (SOURCE_REGISTRY or the doc's verified research URLs). `verifiedOn`
 * exists only when the basis is official. A non-official field says `why`,
 * which feeds the owner-review gap list; it renders as "typically" and never
 * generates a trap.
 */
export type Field<T> =
  | (FieldCommon<T> & { basis: "official"; source: string; verifiedOn: string; why?: undefined })
  | (FieldCommon<T> & { basis: "inference" | "owner-attested"; source?: string; verifiedOn?: undefined; why: string });

/** Settlement model: the layer-3 core. */
export type Settlement = {
  /** Where positions settle ("Lynx", "the Bank of England's RTGS"). */
  venue: string;
  /** Extra routing detail rendered after the venue ("directly or through a settlement agent"). */
  via?: string;
  /** Central-bank money or commercial-bank money (absent when the doc does not say). */
  asset?: "central-bank" | "commercial-bank";
  /** gross: each payment settles on its own; net: multilateral deferred net; bilateral: deferred bilateral net. */
  mode: "gross" | "net" | "bilateral";
  cadence: string;
  /** A short clarifying note ("not ACSS", "not itself an RTGS"). */
  note?: string;
};

export type Operator = {
  /** The operator as the trap's correction names it ("Pay.UK", "FedACH or EPN"). */
  name: string;
  /** Fuller rendered form when the doc says more than the trap needs. */
  display?: string;
  /** Rulebook owner when it is not the operator ("Nacha"). */
  rulebook?: string;
  /** Bodies people wrongly call the operator. Feeds OPERATORS.wrong. */
  notOperator?: readonly string[];
};

export type Oversight = {
  /** The oversight line as the doc states it. */
  text: string;
  /** The clause the operator correction appends ("the Bank of England supervises it and provides settlement"). */
  clause?: string;
};

export type Currency = {
  /** ISO code when the rail moves exactly one currency. Absent for multi-currency rails (cards). */
  code?: string;
  /** Rendered text when it says more than the code ("USD in US"). */
  text?: string;
};

export type RailSheet = {
  kind: "rail";
  id: string;
  title: string;
  tags: readonly string[];
  /**
   * Rail strings a leg uses for this rail. DATA ONLY: they build the
   * generated trap-table patterns and the equivalence probes. Never a routing
   * cue (routing stays in knowledge.ts DOC_RULES).
   */
  aliases: readonly string[];
  /**
   * Push (payer's bank sends) or pull (payee side collects). A classification
   * like `aliases`, not a sourced fact; never rendered. With an official
   * `irrevocable`, decides INSTANT_PUSH.
   */
  direction?: "push" | "pull";
  /** Labels for cited URLs that are not in SOURCE_REGISTRY (the doc's inline sources). Only URLs a field cites render. */
  inlineSources?: readonly KbSource[];
  /** Short name trap messages use ("UK Faster Payments", "Card networks"); never a brand the user did not name. */
  name: string;
  /**
   * The doc's research URLs as they stood before the pilot. fromSheet promotes
   * into verifiedSources only these, and only when an official field cites them.
   */
  verifiedSources?: readonly string[];
  /** Why a field is empty, for the owner-review gap list (keyed by field name). */
  gapNotes?: Readonly<Record<string, string>>;
  /** Fields empty by design (they belong in another doc, or vary by case). Reported as "not applicable", outside the owner batch. */
  notApplicable?: Readonly<Record<string, string>>;
  /** 2–4 sentences on the one thing to draw; the escape hatch for nuance no field holds. */
  mechanism: Field<string>;
  // [1] rail
  currency?: Field<Currency>;
  limits?: Field<string>;
  hours?: Field<string>;
  // [2] scheme
  operator?: Field<Operator>;
  overseer?: Field<Oversight>;
  messageStandard?: Field<string>;
  /** Bodies on message legs only, never on the money path (node labels). */
  messagesOnly?: Field<readonly string[]>;
  // [3] access, settlement and finality
  access?: Field<string>;
  settlement?: Field<Settlement>;
  /** No reversal money leg once the payee is credited; a return is a new payment. */
  irrevocable?: Field<boolean> & {
    /** How the facts line words it when the generic "no reversal money leg; a return is a new payment" says more than the source does. */
    text?: string;
  };
  payeeCreditBeforeFinality?: Field<boolean>;
  // [4] liquidity
  liquidity?: Field<string>;
  // [6] exceptions
  exceptions?: Field<string>;
  /** Drawing choices only (rendered after the text, as today). */
  draw: string;
  dontDraw: string;
};

/** One destination of a corridor: where the payout lands. */
export type CorridorDestination = {
  /** Upper-case as rendered ("INDIA"). */
  country: string;
  /** Payout currency (data; the Draw guidance names it). */
  currency: string;
  /** The payout channels as the doc states them. */
  payoutChannels: string;
  /** Destination rails the payout legs use (data, for later currency checks). */
  rails: readonly string[];
  destinationCaps?: string;
  /** One notable rule. */
  rule?: string;
  centralBank: string;
};

export type CorridorSheet = {
  kind: "corridor";
  id: string;
  title: string;
  tags: readonly string[];
  aliases: readonly string[];
  inlineSources?: readonly KbSource[];
  /** Short name trap messages use ("UK Faster Payments", "Card networks"); never a brand the user did not name. */
  name: string;
  /**
   * The doc's research URLs as they stood before the pilot. fromSheet promotes
   * into verifiedSources only these, and only when an official field cites them.
   */
  verifiedSources?: readonly string[];
  /** Why a field is empty, for the owner-review gap list (keyed by field name). */
  gapNotes?: Readonly<Record<string, string>>;
  /** Fields empty by design (they belong in another doc, or vary by case). Reported as "not applicable", outside the owner batch. */
  notApplicable?: Readonly<Record<string, string>>;
  mechanism: Field<string>;
  /** The sender's rail into the transfer service. */
  originRail?: Field<string>;
  /** Who pays out in the destination. */
  intermediary?: Field<string>;
  /** Where the currency conversion happens. */
  fxAt?: Field<string>;
  /** One field per destination (this pilot corridor is a multi-destination table). */
  destinations: readonly Field<CorridorDestination>[];
  typicalTiming?: Field<string>;
  draw: string;
  dontDraw: string;
};

export type ArrangementSheet = {
  kind: "arrangement";
  id: string;
  title: string;
  tags: readonly string[];
  aliases: readonly string[];
  inlineSources?: readonly KbSource[];
  /** Short name trap messages use ("UK Faster Payments", "Card networks"); never a brand the user did not name. */
  name: string;
  /**
   * The doc's research URLs as they stood before the pilot. fromSheet promotes
   * into verifiedSources only these, and only when an official field cites them.
   */
  verifiedSources?: readonly string[];
  /** Why a field is empty, for the owner-review gap list (keyed by field name). */
  gapNotes?: Readonly<Record<string, string>>;
  /** Fields empty by design (they belong in another doc, or vary by case). Reported as "not applicable", outside the owner batch. */
  notApplicable?: Readonly<Record<string, string>>;
  mechanism: Field<string>;
  // [5] who holds what
  issuerOfRecord?: Field<string>;
  whereCustomerFundsSit?: Field<string>;
  protection?: Field<string>;
  settlementCounterparty?: Field<string>;
  ledgerOfRecord?: Field<string>;
  draw: string;
  dontDraw: string;
};

export type Sheet = RailSheet | CorridorSheet | ArrangementSheet;
