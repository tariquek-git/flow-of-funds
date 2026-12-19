/**
 * Trust downgrade for UNTRUSTED shared/imported flows (security review M7).
 *
 * A share link is the whole flow, so anyone can hand-craft one with
 * `metadata.source: "seed"`, a regulatory_footnote on a node and a
 * `metadata.sourceUrl` pointing anywhere. The exhibit then renders a gold
 * "verified / curated" stamp with a "source" link to the attacker.
 *
 * Rule: a shared flow keeps its curated/verified signals ONLY when its
 * substance matches a curated catalog seed (same id, same parties, legs,
 * annotations and element source URLs). Anything else is treated as an edited
 * flow: `source: "seed"` becomes "user-edited", element-level `confidence`,
 * `provenance`, `sourceUrl` and `url` metadata are dropped, and elements that a
 * regulatory_footnote targets are marked `provenance: "user-edited"` so the
 * footnote reads as a note, not a verified citation.
 */
import { FLOW_CATALOG } from "@/lib/flows/catalog";
import type { FlowOfFunds } from "@/lib/schema/flow";

const TRUST_KEYS = ["confidence", "provenance", "sourceUrl", "url"] as const;

function metaUrl(meta: Record<string, unknown> | undefined): string {
  const v = meta?.sourceUrl ?? meta?.url;
  return typeof v === "string" ? v : "";
}

const txt = (v: unknown): unknown => (v === undefined ? null : v);
const list = (v: readonly string[] | undefined): string[] => [...(v ?? [])].sort();

/**
 * Content fingerprint that ignores layout/view state (positions, emphasis,
 * swimlane placement, the active lens, timestamps, `metadata.source`).
 * Everything a reader can SEE is in it: the title and description, the
 * narrative, tags, every party's and leg's text (labels, descriptions,
 * custody, regulators, timing, amounts, fees), lane labels, annotation text
 * and element source URLs. Any edit to any of those drops the curated badge.
 *
 * Suggested follow-ups are compared only when the flow carries them: short
 * links strip them before storing (lib/sharedFlows), so their absence is not
 * an edit, but an edited chip on a long link is.
 */
export function provenanceFingerprint(flow: FlowOfFunds, opts: { followups?: boolean } = {}): string {
  const m = flow.metadata;
  const withFollowups = opts.followups ?? flow.suggestedFollowups !== undefined;
  return JSON.stringify({
    id: flow.id,
    metadata: [
      m.title,
      txt(m.description),
      txt(m.narrative),
      list(m.tags),
      list(m.jurisdiction),
      list(m.primaryRails),
      list(m.currencies),
    ],
    nodes: [...flow.nodes]
      .map((n) => [
        n.id,
        n.type,
        txt(n.subtype),
        n.label,
        n.description ?? "",
        txt(n.jurisdiction),
        list(n.regulators),
        txt(n.license),
        n.custody
          ? [
              txt(n.custody.holder),
              txt(n.custody.beneficiary),
              txt(n.custody.kind),
              txt(n.custody.moneyKind),
              txt(n.custody.atRisk),
              txt(n.custody.finality),
              txt(n.custody.protection),
            ]
          : null,
        metaUrl(n.metadata),
      ])
      .map((row) => JSON.stringify(row))
      .sort(),
    edges: [...flow.edges]
      .map((e) => [
        e.id,
        e.source,
        e.target,
        e.type,
        e.rail,
        e.currency,
        e.label ?? "",
        txt(e.description),
        txt(e.timing),
        txt(e.messageStandard),
        e.amount ? [e.amount.value, e.amount.unit] : null,
        e.fee ? [e.fee.value, e.fee.type] : null,
        e.direction,
        txt(e.ordinal),
        metaUrl(e.metadata),
      ])
      .map((row) => JSON.stringify(row))
      .sort(),
    swimlanes: [...(flow.swimlanes ?? [])]
      .map((l) => JSON.stringify([l.id, l.label, txt(l.description), txt(l.jurisdiction)]))
      .sort(),
    annotations: [...(flow.annotations ?? [])]
      .map((a) => [a.id, a.type, a.targetType, a.targetId ?? "", a.text])
      .sort(),
    followups: withFollowups
      ? [...(flow.suggestedFollowups ?? [])]
          .map((f) => JSON.stringify([f.prompt, txt(f.label), txt(f.rationale)])) // ids are re-minted by the studio
          .sort()
      : null,
  });
}

let curated: Map<string, { full: string; bare: string }> | null = null;
function curatedFingerprints(): Map<string, { full: string; bare: string }> {
  if (!curated) {
    curated = new Map();
    for (const f of Object.values(FLOW_CATALOG)) {
      curated.set(f.id, {
        full: provenanceFingerprint(f, { followups: true }),
        bare: provenanceFingerprint(f, { followups: false }),
      });
    }
  }
  return curated;
}

export function matchesCuratedSeed(flow: FlowOfFunds): boolean {
  const fp = curatedFingerprints().get(flow.id);
  if (!fp) return false;
  return flow.suggestedFollowups !== undefined
    ? fp.full === provenanceFingerprint(flow, { followups: true })
    : fp.bare === provenanceFingerprint(flow, { followups: false });
}

function stripTrustMeta<T extends { id: string; metadata?: Record<string, unknown> }>(
  el: T,
  footnoted: Set<string>,
): T {
  const hadTrustMeta = TRUST_KEYS.some((k) => el.metadata && k in el.metadata);
  if (!hadTrustMeta && !footnoted.has(el.id)) return el; // untouched, same shape
  const meta = { ...(el.metadata ?? {}) };
  for (const k of TRUST_KEYS) delete meta[k];
  if (footnoted.has(el.id)) meta.provenance = "user-edited";
  const { metadata: _drop, ...rest } = el;
  return (Object.keys(meta).length ? { ...rest, metadata: meta } : rest) as T;
}

/** Apply the downgrade to a validated but untrusted flow. Pure. */
export function sanitizeSharedProvenance(flow: FlowOfFunds): FlowOfFunds {
  if (matchesCuratedSeed(flow)) return flow;
  const footNodes = new Set<string>();
  const footEdges = new Set<string>();
  for (const a of flow.annotations ?? []) {
    if (a.type !== "regulatory_footnote" || !a.targetId) continue;
    if (a.targetType === "node") footNodes.add(a.targetId);
    else if (a.targetType === "edge") footEdges.add(a.targetId);
  }
  return {
    ...flow,
    metadata: {
      ...flow.metadata,
      source: flow.metadata.source === "seed" ? "user-edited" : flow.metadata.source,
    },
    nodes: flow.nodes.map((n) => stripTrustMeta(n, footNodes)),
    edges: flow.edges.map((e) => stripTrustMeta(e, footEdges)),
  };
}
