import { z } from "zod";
import { COUNTRY_CODES, isCountryCode, normalizeCountryCode } from "./countries";

/**
 * FoF Studio data contract (schemaVersion 1.0).
 *
 * Permissive on labels (free-form strings), strict on structure. This Zod schema
 * is the single source of truth: it infers the TypeScript types used across the
 * app AND validates every agent response at runtime.
 */

export const SCHEMA_VERSION = "1.0" as const;

export const LensSchema = z.enum([
  "executive",
  "compliance",
  "engineering",
  "commercial",
  "regulatory",
]);
export type Lens = z.infer<typeof LensSchema>;
// (LensSchema survives only so existing seeds/share links carrying the old
// persona-lens fields still validate; nothing renders or solicits them.)

// Going global region-by-region (see src/lib/kb/knowledge.ts). KB-backed
// regions ship with sourced docs + verified seeds. A small number of destination
// codes may be schema-allowed for caveated cross-border diagrams (e.g. MX/MXN)
// without treating their local rails as KB-backed.
// 2026-10-02 c: ID (Indonesia). With no code for Indonesia, a QRIS payment in
// Jakarta came back with every party tagged IN (India), the nearest-looking
// code in the list; agent/flowFixes.ts fixDomesticCountry now also repairs a
// domestic flow whose tags contradict its rails and currency.
// 2026-10-02 d: any ISO 3166-1 alpha-2 code (schema/countries.ts), not a
// closed enum. Adding ID fixed Indonesia, then a Ghana payout came back NG
// (Nigeria): with any short list the model picks the nearest-looking code for
// a missing country. Mirrors CurrencySchema: trimmed, upper-cased ("uk" is
// GB), validated against the full static list. `options` (every code, sorted)
// keeps the editor's dropdown working.
export const JurisdictionSchema = Object.assign(
  z.preprocess(
    (v) => (typeof v === "string" ? normalizeCountryCode(v) : v),
    z.string().refine((c) => isCountryCode(c), "ISO 3166-1 alpha-2 country code"),
  ),
  { options: COUNTRY_CODES },
);
/** A party's or lane's tag: an invalid code ("XX", "Ghana") is dropped, never
 *  fails the whole node, so the party still draws (repair, not rejection). */
const OptionalJurisdictionSchema = z.preprocess((v) => (isCountryCode(v) ? normalizeCountryCode(v) : undefined), JurisdictionSchema.optional());
/** A flow's list: invalid codes are dropped, duplicates collapse. */
export const cleanJurisdictionList = (v: unknown): unknown =>
  Array.isArray(v) ? [...new Set(v.filter(isCountryCode).map(normalizeCountryCode))] : v;
// 2026-10-01: PHP/AUD/ZAR (KB-backed countries) plus SGD/NZD so corridor legs can
// carry their real currency (SG/NZ remain caveated cross-border ends, no KB doc).
// 2026-10-01 b: CHF/JPY/HKD/AED/KES/NGN and CH/JP/HK/AE/KE/NG so corridor legs
// and foreign parties carry their real codes (CHF was shown as EUR). Codes
// only: these countries have no KB doc, so their local rails stay caveated.
// 2026-10-02: BDT/PKR/EGP/VND/GTQ/CNY, the remittance-corridor destinations
// (a Bangladesh payout leg was tagged EUR). Currency codes only: these
// countries' jurisdictions stay outside the supported list (place.ts).
// 2026-10-02 b: any ISO 4217 code (trimmed, upper-cased). The gated web search
// lets the model draw a country with no KB doc, so its real currency must be
// representable; a closed enum showed CHF as EUR and dropped legs in GHS or
// IDR. CURRENCY_OPTIONS keeps the known codes for the editor's dropdown.
export const CURRENCY_OPTIONS = ["CAD", "USD", "EUR", "GBP", "INR", "BRL", "MXN", "PHP", "AUD", "ZAR", "SGD", "NZD", "CHF", "JPY", "HKD", "AED", "KES", "NGN", "BDT", "PKR", "EGP", "VND", "GTQ", "CNY"] as const;
export const CurrencySchema = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
  z.string().regex(/^[A-Z]{3}$/, "ISO 4217 currency code"),
);

/**
 * Custody — where value RESTS at a party between hops ("Where it sits"): whose
 * money it is while it sits there, who legally holds it, and who bears the loss
 * until finality. All fields optional so every existing seed and persisted flow
 * keeps validating unchanged; free-form strings except the two enums.
 *
 * Authorship invariant (see docs/nuances-and-edge-cases.md): deposit-insurance /
 * protection copy (FDIC / CDIC …) renders ONLY from an explicitly authored
 * `protection` value. The keyword heuristic (custodyOf in lib/diagram/custody.ts)
 * may infer `kind` for a chip, NEVER holder/atRisk/protection. A node without
 * authored custody degrades to "custody: not specified", never an invented claim.
 *
 * First-class field by design, NOT metadata: ops.ts strips `metadata` from node
 * and edge payloads, so agent-authored custody parked there would silently vanish.
 */
export const CustodyKindSchema = z.enum([
  "fbo-custodial",
  "bank-owned",
  "central-bank",
  "prefunded",
  "reserve-collateral",
  "nostro",
  "omnibus",
  "wallet",
]);
export type CustodyKind = z.infer<typeof CustodyKindSchema>;

/** What KIND of money rests at the party — a claim on a commercial bank vs
    central-bank money vs an e-money balance vs an on-chain asset. */
export const MoneyKindSchema = z.enum(["commercial", "central-bank", "e-money", "on-chain"]);
export type MoneyKind = z.infer<typeof MoneyKindSchema>;

export const CustodySchema = z.object({
  /** Who legally holds the account/value here, verbatim (e.g. "Sponsor bank"). */
  holder: z.string().optional(),
  /** Whose money it is while it sits here (e.g. "Sub-merchants, pooled"). */
  beneficiary: z.string().optional(),
  kind: CustodyKindSchema.optional(),
  moneyKind: MoneyKindSchema.optional(),
  /** Who bears the loss until finality, verbatim (e.g. "Acquirer until T+2"). */
  atRisk: z.string().optional(),
  /** When value at this party becomes final, verbatim (e.g. "On MNSB settlement"). */
  finality: z.string().optional(),
  /** THE ONLY source for deposit-insurance / protection text (e.g. "CDIC-insured
      up to $100k per depositor"). Never derived, never keyword-inferred. */
  protection: z.string().optional(),
});
export type Custody = z.infer<typeof CustodySchema>;

export const NodeSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["endpoint", "institution", "intermediary", "treasury"]),
  subtype: z.string().optional(),
  label: z.string().min(1),
  description: z.string().optional(),
  jurisdiction: OptionalJurisdictionSchema,
  regulators: z.array(z.string()).optional(),
  license: z.string().optional(),
  custody: CustodySchema.optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  swimlaneId: z.string().optional(),
  emphasis: z.enum(["primary", "secondary", "muted"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type FoFNode = z.infer<typeof NodeSchema>;

export const EdgeTypeSchema = z.enum([
  "authorization",
  "clearing",
  "settlement",
  "funding",
  "refund",
  "chargeback",
  "interchange",
  "fee",
  "reconciliation",
  "transfer",
  "notification",
]);
export type EdgeType = z.infer<typeof EdgeTypeSchema>;

/**
 * A leg's STORY layer — orthogonal to its fine-grained `type`. `type` drives the
 * colour (authorization vs settlement vs fee …); `layers` drives which complete
 * narrative the leg belongs to, so a view can trace the WHOLE money path even
 * though that path is spread across several edge types (a debit is `funding`, an
 * interbank leg is `settlement`, a credit is `funding` — all one money story). An
 * edge may belong to MORE THAN ONE layer (a credit instruction is a message that
 * also moves the money story forward).
 *   money     — value actually moving or committed: debit, credit, settlement, fees
 *   message   — instructions, notifications, confirmations, clearing
 *   exception — the unhappy path: refunds, chargebacks, reversals, returns
 * Optional: when absent, the renderer derives a coarse fallback from `type`
 * (see edgeLayers() in lib/diagram/layout.ts). Seeds + the generator SHOULD tag
 * it explicitly, because the money story is cross-type and the fallback can't
 * recover a money-committing leg that happens to be typed `authorization`.
 */
export const EdgeLayerSchema = z.enum(["money", "message", "exception", "settlement", "ledger"]);
export type EdgeLayer = z.infer<typeof EdgeLayerSchema>;

export const EdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  type: EdgeTypeSchema,
  layers: z.array(EdgeLayerSchema).optional(),
  rail: z.string(),
  currency: CurrencySchema,
  timing: z.string().optional(),
  messageStandard: z.string().optional(),
  amount: z
    .object({ value: z.number(), unit: z.enum(["fixed", "percent", "variable"]) })
    .optional(),
  fee: z.object({ value: z.number(), type: z.string() }).optional(),
  direction: z.enum(["unidirectional", "bidirectional"]),
  label: z.string().optional(),
  description: z.string().optional(),
  ordinal: z.number().optional(),
  emphasis: z.enum(["primary", "secondary", "muted"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type FoFEdge = z.infer<typeof EdgeSchema>;

export const SwimlaneSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  jurisdiction: OptionalJurisdictionSchema,
  orientation: z.enum(["horizontal", "vertical"]),
  order: z.number(),
});
export type Swimlane = z.infer<typeof SwimlaneSchema>;

export const AnnotationSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    "callout",
    "note",
    "warning",
    "fee_breakdown",
    "regulatory_footnote",
    "assumption",
  ]),
  targetType: z.enum(["node", "edge", "canvas"]),
  targetId: z.string().optional(),
  text: z.string().min(1),
  surfacedByLens: z.array(LensSchema).optional(),
});
export type Annotation = z.infer<typeof AnnotationSchema>;

export const FollowUpSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  /** Short chip text (a plain question, at most 32 characters). The prompt is
      what is sent; the label is what the chip shows. Optional. */
  label: z.string().max(40).optional(),
  rationale: z.string().optional(),
});
export type FollowUp = z.infer<typeof FollowUpSchema>;

export const MetadataSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  narrative: z.string().optional(),
  activeLens: LensSchema.optional(),
  jurisdiction: z.preprocess(cleanJurisdictionList, z.array(JurisdictionSchema).min(1)),
  primaryRails: z.array(z.string()),
  currencies: z.array(CurrencySchema).min(1),
  tags: z.array(z.string()).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  source: z.enum(["seed", "ai-generated", "user-edited"]),
});
export type FoFMetadata = z.infer<typeof MetadataSchema>;

export const FlowOfFundsSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    id: z.string().min(1),
    metadata: MetadataSchema,
    nodes: z.array(NodeSchema).min(1),
    edges: z.array(EdgeSchema),
    swimlanes: z.array(SwimlaneSchema).optional(),
    annotations: z.array(AnnotationSchema).optional(),
    suggestedFollowups: z.array(FollowUpSchema).optional(),
  })
  .superRefine((flow, ctx) => {
    // Structural integrity beyond shape: edges must connect real nodes,
    // and node ids must be unique. Labels stay free-form (permissive).
    const nodeIds = new Set<string>();
    flow.nodes.forEach((n, i) => {
      if (nodeIds.has(n.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate node id "${n.id}"`,
          path: ["nodes", i, "id"],
        });
      }
      nodeIds.add(n.id);
    });
    flow.edges.forEach((e, i) => {
      if (!nodeIds.has(e.source)) {
        ctx.addIssue({
          code: "custom",
          message: `Edge "${e.id}" references unknown source node "${e.source}"`,
          path: ["edges", i, "source"],
        });
      }
      if (!nodeIds.has(e.target)) {
        ctx.addIssue({
          code: "custom",
          message: `Edge "${e.id}" references unknown target node "${e.target}"`,
          path: ["edges", i, "target"],
        });
      }
    });
    // Anti-empty-graph floor: a multi-party flow must have at least one money-
    // movement leg. ~18% of generated diagrams were shipping with parties but
    // ZERO edges (logged "success") because shape validation allows an empty edge
    // array. Require >=1 edge once there are 2+ nodes — the providers route this
    // through one repair round, then an honest "too sparse, re-run" instead of
    // emitting a node-only render. Deliberately edge-count-only and lenient:
    // legitimate context/oversight nodes (a scheme rulebook body, a regulator)
    // may be intentionally edge-less, so we do NOT require every node to connect.
    if (flow.nodes.length >= 2 && flow.edges.length === 0) {
      ctx.addIssue({
        code: "custom",
        message:
          "Flow has 2+ parties but no money-movement legs (0 edges) — emit the money/message legs that connect them, or remove any party that has no role in the flow.",
        path: ["edges"],
      });
    }
    // Note: swimlaneId is intentionally NOT required to match a declared
    // swimlane. A node may carry a lane hint (e.g. "network") even when the
    // flow declares no lanes; the renderer treats unknown lanes as un-laned.
    // We keep the structurally critical checks (edge endpoints, unique ids).
  });

export type FlowOfFunds = z.infer<typeof FlowOfFundsSchema>;

/**
 * Size bounds for a CLIENT-SUPPLIED flow at the API boundary (security review
 * H3). Deliberately separate from FlowOfFundsSchema, which also validates the
 * model's own output and must stay permissive there. Measured against the
 * curated catalog (2026-09-24): max 10 nodes, 16 edges, 6 annotations, 4 lanes,
 * edge label 134, node description 601, annotation text 1,082, narrative 3,710,
 * whole flow 19.8 KB. Every limit below leaves several-fold headroom so seeds,
 * user edits and generated flows keep passing; it exists to stop a padded
 * payload from buying a very expensive model call.
 */
export const FLOW_REQUEST_LIMITS = {
  nodes: 150,
  edges: 300,
  swimlanes: 40,
  annotations: 100,
  followups: 20,
  shortList: 40,
  id: 120,
  label: 200,
  shortText: 500,
  description: 2_000,
  annotationText: 4_000,
  narrative: 12_000,
} as const;

const L = FLOW_REQUEST_LIMITS;
const str = (n: number) => z.string().max(n);
const optStr = (n: number) => z.string().max(n).optional();

const BoundedCustody = z.looseObject({
  holder: optStr(L.shortText),
  beneficiary: optStr(L.shortText),
  atRisk: optStr(L.shortText),
  finality: optStr(L.shortText),
  protection: optStr(L.shortText),
});
const BoundedNode = z.looseObject({
  id: str(L.id),
  subtype: optStr(L.label),
  label: str(L.label),
  description: optStr(L.description),
  regulators: z.array(str(L.label)).max(L.shortList).optional(),
  license: optStr(L.shortText),
  custody: BoundedCustody.optional(),
  swimlaneId: optStr(L.id),
});
const BoundedEdge = z.looseObject({
  id: str(L.id),
  source: str(L.id),
  target: str(L.id),
  rail: str(L.label),
  timing: optStr(L.shortText),
  messageStandard: optStr(L.label),
  label: optStr(L.label),
  description: optStr(L.description),
  fee: z.looseObject({ type: str(L.label) }).optional(),
});
const BoundedLane = z.looseObject({
  id: str(L.id),
  label: str(L.label),
  description: optStr(L.description),
});
const BoundedAnnotation = z.looseObject({
  id: str(L.id),
  targetId: optStr(L.id),
  text: str(L.annotationText),
});
const BoundedFollowUp = z.looseObject({
  id: str(L.id),
  prompt: str(L.shortText),
  label: optStr(L.label),
  rationale: optStr(L.shortText),
});
export const FlowRequestBoundsSchema = z.looseObject({
  id: str(L.id),
  metadata: z.looseObject({
    title: str(L.label),
    description: optStr(L.description),
    narrative: optStr(L.narrative),
    primaryRails: z.array(str(L.label)).max(L.shortList),
    tags: z.array(str(L.label)).max(L.shortList).optional(),
  }),
  nodes: z.array(BoundedNode).max(L.nodes),
  edges: z.array(BoundedEdge).max(L.edges),
  swimlanes: z.array(BoundedLane).max(L.swimlanes).optional(),
  annotations: z.array(BoundedAnnotation).max(L.annotations).optional(),
  suggestedFollowups: z.array(BoundedFollowUp).max(L.followups).optional(),
});
