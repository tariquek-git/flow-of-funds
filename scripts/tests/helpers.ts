// Fixtures and helpers shared by more than one unit-test module (moved verbatim from scripts/test.ts).

import { applyOps, emptyFlow } from "../../src/lib/schema/ops";
import type { FlowOp } from "../../src/lib/schema/ops";
import { buildEdges, parseTimingBucket } from "../../src/lib/diagram/layout";
import type { FoFEdge, FlowOfFunds } from "../../src/lib/schema/flow";
import { GENERAL_LINES, TOPIC_LINES } from "../../src/content/thinking-lines";


export const WAITING_LINES = [...GENERAL_LINES, ...Object.values(TOPIC_LINES).flat()];

// ---------------------------------------------------------------------------
// 2. schema/ops.ts — applyOp negative paths + add/remove round-trip
// ---------------------------------------------------------------------------

// A minimal, schema-valid base flow: one node so FlowOfFundsSchema.nodes.min(1)
// is satisfied even after we remove the node we add.
export function baseFlow() {
  const f = emptyFlow("test-flow");
  return applyOps(f, [
    {
      op: "add_node",
      id: "n-keep",
      type: "endpoint",
      label: "Cardholder",
    } as FlowOp,
  ]);
}

// ---------------------------------------------------------------------------
// 4. diagram/layout.ts — edgeLayers + edgeInFocus
// ---------------------------------------------------------------------------

// Helper: build a Pick<FoFEdge, "type" | "layers"> for edgeLayers/edgeInFocus.
export function leg(type: FoFEdge["type"], layers?: FoFEdge["layers"]) {
  return { type, layers } as Pick<FoFEdge, "type" | "layers">;
}

// ---------------------------------------------------------------------------
// 4b. diagram/layout.ts: parseTimingBucket + layoutFlowTimeline (the TIME view)
// ---------------------------------------------------------------------------

// parseTimingBucket: the real catalog timing variants bucket onto the ORDERED
// axis (0 instant, 1 same-day, 2 T+1/next-day, 3 T+2, 4 days/exception). Robust
// to case; unknown / empty falls back to the instant (order 0) zone.
export const bucketOrder = (t?: string) => parseTimingBucket(t).order;

// ---------------------------------------------------------------------------
// 4b4. The custody LENS wiring ("Where it sits" as a view). buildEdges: under
// lens "custody" a leg is focused iff it is MONEY-layer AND touches a treasury
// node, composed with the legend-category focus; everything else dims, never
// removed. applyCustodyDim: treasury full-strength, endpoints held at the
// never-ghost floor, other parties at the shipped faint-context dim —
// decoration only, positions untouched. Plus the set_view plumbing
// (buildViewEvent + tool enum) that lets the agent drive the lens.
// ---------------------------------------------------------------------------

// Helper: a flow with a treasury pool, money legs in/out of it, a money leg
// that bypasses it, and a message leg touching it.
export function custodyLensFlow(): FlowOfFunds {
  const f = validBaseFlow();
  f.nodes = [
    { id: "payer", type: "endpoint", label: "Payer" },
    { id: "psp", type: "intermediary", label: "PSP" },
    { id: "pool", type: "treasury", label: "FBO pool" },
    { id: "bank", type: "institution", label: "Bank" },
    { id: "payee", type: "endpoint", label: "Payee" },
  ];
  f.edges = [
    { id: "m1", source: "payer", target: "pool", type: "funding", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 1 },
    { id: "m2", source: "pool", target: "payee", type: "settlement", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 2 },
    { id: "m3", source: "payer", target: "bank", type: "transfer", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 3 },
    { id: "f1", source: "pool", target: "bank", type: "fee", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 4 },
    { id: "msg1", source: "pool", target: "payer", type: "notification", rail: "ACH", currency: "USD", direction: "unidirectional", ordinal: 5 },
  ];
  return f;
}

export const dimmed = (edges: ReturnType<typeof buildEdges>, id: string): boolean =>
  !!(edges.find((e) => e.id === id)?.data as { _dimmed?: boolean } | undefined)?._dimmed;

// ---------------------------------------------------------------------------
// 6. schema/flow.ts — validateFlow REJECTS malformed flows, ACCEPTS valid ones
// ---------------------------------------------------------------------------

// A minimal, fully-valid flow: full metadata, >=1 node, an edge between real
// nodes. This is the ACCEPT baseline; each reject case mutates one field.
export function validBaseFlow(): FlowOfFunds {
  return {
    schemaVersion: "1.0",
    id: "flow-1",
    metadata: {
      title: "Minimal valid flow",
      jurisdiction: ["CA"],
      primaryRails: ["Interac"],
      currencies: ["CAD"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      source: "seed",
    },
    nodes: [
      { id: "a", type: "endpoint", label: "Payer" },
      { id: "b", type: "institution", label: "Bank" },
    ],
    edges: [
      {
        id: "e1",
        source: "a",
        target: "b",
        type: "transfer",
        rail: "Interac",
        currency: "CAD",
        direction: "unidirectional",
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// The landing example asks are the loudest first-person operator prompts in the
// product: click one and it goes straight at the scope gate. They run well past
// the fast-path's 12-word cap, so isClearlyInScope is the wrong question for
// them; what must hold is that the VOCABULARY reads as payments, which is what
// keeps the light classifier from treating a wall of vendor names as off-topic.
// Copied verbatim from EXAMPLE_ASKS in src/components/CommandBar.tsx (not
// importable here: it's a JSX component module). The coupling check below fails
// loudly if that list drifts, so the copy can never go quietly stale.
// ---------------------------------------------------------------------------
export const EXAMPLE_ASKS_FIXTURE = [
  "Draw the flow of funds for a neobank debit program where we are the sponsor bank. Show the FBO at our bank, who owns the ledger of record, and where FDIC pass-through applies.",
  "Recurring ACH debit pull (WEB entry) for a subscription billing client, including the unauthorized-return path (R10) and the 60-day consumer return window.",
  "Draw the Reg E dispute flow on the debit program: who funds the provisional credit, how the chargeback moves, and how the loss flows back to the program manager.",
  "Show an RTP payment between two businesses and how the prefunded joint account at the Fed differs from FedNow settlement.",
  "This is my program: we run a prepaid card in Canada, our sponsor bank issues it, and our processor handles authorization and settlement. Draw our flow of funds with our parties on the boxes, and tell me what you had to assume.",
];

// ---------------------------------------------------------------------------
// share.ts — encode/decode round-trip + defensive decode (untrusted link input)
// ---------------------------------------------------------------------------

// Key-order-insensitive structural deep-equal (the schema validator re-emits
// keys in declaration order, so a string compare would mis-fire on equal data).
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao);
    const bk = Object.keys(bo);
    if (ak.length !== bk.length) return false;
    return ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Editing a curated flow (an older saved flow, share link or JSON import can
// still carry source "seed") demotes its provenance.
//
// The load-bearing invariant is the provenance demote. This audience takes the
// exported PNG into a risk or partner meeting; a template they renamed to their
// own vendors that still carries the audited "Grounded in operator & regulator
// sources" stamp is the single worst thing this product could hand them. The
// checks below pin BOTH ends of it: the flow-level flip, and the fact that the
// badge (CommandBar) and the exhibit footer (export/exhibit.ts) both read it
// from the same sourceProvenance() so they can never disagree.
// ---------------------------------------------------------------------------
export const PROGRAM_SEEDS = ["prepaid-sponsor-ca", "neobank-sponsor-us", "payfac-us"];
