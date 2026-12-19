import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { EdgeLayer, FlowOfFunds, FoFEdge, FoFNode } from "@/lib/schema/flow";
import type { DetailLevel } from "@/lib/state/store";
// Circular-safe: custody.ts imports edgeLayers from here; both modules export
// only hoisted function declarations and neither calls the other at module
// evaluation time.
import { custodyIds, holdsValue } from "@/lib/diagram/custody";
import { EDGE_KIND_LEGEND, EDGE_KIND_STYLE, edgeLayers, edgeStyle } from "@/lib/diagram/edgeStyle";

const BAND_PAD_R = 28;

/** Node footprint per detail level — the dial changes density, not just text.
    Exported so the canvas can build node-box rects for chip collision-avoidance. */
// Party card footprint per label mode. Look v2 (2026-09-26): 17px names,
// a 40px icon tile and 14px padding, so the standard card is 248 x 76 (the
// mockup's 210-240px cards). Layout v2 sizes ELK's boxes from these.
export const DIMS: Record<DetailLevel, { w: number; h: number; ranksep: number; lanePad: number }> = {
  overview: { w: 196, h: 56, ranksep: 60, lanePad: 72 },
  standard: { w: 248, h: 76, ranksep: 80, lanePad: 96 },
  full: { w: 264, h: 126, ranksep: 80, lanePad: 100 },
};

export function isMessageEdge(type: string): boolean {
  return type === "notification" || type === "reconciliation";
}

/**
 * The legend bucket an edge type belongs to — the unit the on-canvas legend
 * filter isolates. One of five stable keys (auth, settlement, fee, refund,
 * message). `auth` is the fallback so an unrecognized type still resolves to a
 * real bucket (matching edgeColor's blue/grey split logic). Keep in lockstep
 * with edgeColor() and EDGE_LEGEND's `key`s.
 */
export function legendCategory(edgeType: string): string {
  if (edgeType === "settlement" || edgeType === "funding") return "settlement";
  if (edgeType === "fee" || edgeType === "interchange") return "fee";
  if (edgeType === "chargeback" || edgeType === "refund") return "refund";
  if (isMessageEdge(edgeType)) return "message";
  return "auth"; // authorization, clearing, transfer, and any fallback
}

// edgeLayers lives with the money-vs-message classification (edgeStyle.ts) so
// the layer chips, the drawing and the Steps list share one source of truth.
export { edgeLayers };

/** The story lenses (one per EdgeLayer) plus "custody", the "where it sits"
    lens: money legs touching a treasury node stay bright and other parties dim
    (see buildEdges + applyCustodyDim). Keep in lockstep with FlowLens in
    state/store.ts and the set_view lens enum in lib/agent/tools.ts. */
export type FlowLens = "all" | EdgeLayer | "custody";

/** The active layer set: one lens or several (the studio's layer chips, where
    shift-click adds a layer). Any set containing "all", or an empty set, means
    the whole flow. */
export type LensSet = FlowLens | readonly FlowLens[];

export function lensList(lens: LensSet): FlowLens[] {
  const list = typeof lens === "string" ? [lens] : [...lens];
  return !list.length || list.includes("all") ? ["all"] : [...new Set(list)];
}

/** True when the set focuses the whole flow. */
export function lensIsAll(lens: LensSet): boolean {
  return lensList(lens)[0] === "all";
}

/**
 * Is a leg in focus given the active lens (story layer) + legend category? Used
 * for focus+CONTEXT: focused legs render bright, the rest dim to faint context
 * (never removed) so the full flow always reads while one story is traced. The
 * lens (money/message/exception) and the legend category (auth/settlement/…)
 * compose — both must match — so "Money" + "Settlement" isolates the settlement
 * money legs. "all"/null match everything.
 */
export function edgeInFocus(
  edge: Pick<FoFEdge, "type" | "layers" | "label">,
  lens: FlowLens,
  category: string | null,
): boolean {
  // "custody" is the one lens this signature cannot answer alone: its focus set
  // (money legs touching a treasury node) needs the whole flow, so buildEdges
  // owns it (composing the treasury test with THIS function at lens "all" for
  // the category half). A context-free caller passing "custody" gets the
  // conservative no-match: legs de-emphasize, never disappear.
  const lensOk =
    lens === "all" ? true : lens === "custody" ? false : edgeLayers(edge).includes(lens);
  const catOk = !category || legendCategory(edge.type) === category;
  return lensOk && catOk;
}

/**
 * Layout: dagre computes the left-to-right sequence (x). When the flow declares
 * swimlanes, each node's y is fixed to its lane row so the diagram reads as a
 * proper flow-of-funds with parties banded by role. Lane background bands are
 * emitted as non-interactive nodes behind everything else. Falls back to pure
 * dagre when there are no lanes. Honors a node's saved position (drag).
 */
export function layoutFlow(
  flow: FlowOfFunds,
  detail: DetailLevel = "standard",
  edgeFilter: string | null = null,
  lens: LensSet = "all",
  direction: "LR" | "TB" = "LR",
): { nodes: Node[]; edges: Edge[] } {
  // Defensive: a persisted snapshot can smuggle an invalid detail level past
  // the type system; fall back to standard instead of destructuring undefined.
  const dims = DIMS[detail] ?? DIMS.standard;
  const { w: NODE_W, h: NODE_H, ranksep, lanePad } = dims;
  const LANE_H = NODE_H + lanePad;
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: direction, ranksep, nodesep: 52, marginx: 16, marginy: 16 });

  for (const n of flow.nodes) graph.setNode(n.id, { width: NODE_W, height: NODE_H });
  for (const e of flow.edges) graph.setEdge(e.source, e.target);
  dagre.layout(graph);

  const lanes = [...(flow.swimlanes ?? [])].sort((a, b) => a.order - b.order);
  const usedLanes = lanes.filter((l) => flow.nodes.some((n) => n.swimlaneId === l.id));
  const laneRow = new Map(usedLanes.map((l, i) => [l.id, i]));
  const useLanes = usedLanes.length >= 2;

  const nodes: Node[] = flow.nodes.map((n) => {
    const d = graph.node(n.id);
    let position: { x: number; y: number };
    if (n.position) {
      position = n.position;
    } else if (useLanes && n.swimlaneId && laneRow.has(n.swimlaneId)) {
      position = { x: d.x - NODE_W / 2, y: (laneRow.get(n.swimlaneId) ?? 0) * LANE_H };
    } else {
      position = { x: d.x - NODE_W / 2, y: d.y - NODE_H / 2 };
    }
    return { id: n.id, type: "fofNode", position, data: n };
  });

  // De-overlap nodes that share a lane and ended up too close horizontally.
  if (useLanes) {
    const savedIds = new Set(flow.nodes.filter((n) => n.position).map((n) => n.id));
    for (const lane of usedLanes) {
      const laneNodes = nodes
        .filter((nd) => (nd.data as FoFNode).swimlaneId === lane.id && !savedIds.has(nd.id))
        .sort((a, b) => a.position.x - b.position.x);
      let lastRight = -Infinity;
      for (const nd of laneNodes) {
        if (nd.position.x < lastRight + 36) nd.position.x = lastRight + 36;
        lastRight = nd.position.x + NODE_W;
      }
    }
  }

  // Lane background bands, sized to the diagram extent, rendered behind nodes.
  if (useLanes && nodes.length) {
    const minX = Math.min(...nodes.map((n) => n.position.x));
    const maxX = Math.max(...nodes.map((n) => n.position.x + NODE_W));
    const bandX = minX - 108;
    const bandW = maxX - bandX + BAND_PAD_R;
    const bands: Node[] = usedLanes.map((lane, i) => ({
      id: `__band-${lane.id}`,
      type: "laneBand",
      position: { x: bandX, y: i * LANE_H - (LANE_H - NODE_H) / 2 },
      // Explicit dimensions: React Flow treats the node as measured on
      // arrival. Without them (no Handles either), useNodesInitialized never
      // flips true and the auto-fit silently dies.
      width: bandW,
      height: LANE_H - 10,
      data: { label: lane.label, width: bandW, height: LANE_H - 10, index: i },
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -1,
    }));
    nodes.unshift(...bands);
  }

  const edges = buildEdges(flow, detail, edgeFilter, lens);
  return { nodes: applyCustodyDim(applyGhosting(nodes, edges, flow), lens), edges };
}

/**
 * The leg set, styled for the canvas, identical in BOTH views (dagre map and the
 * party-swimlane view): shared so the detail dial, the lens/legend dimming, the
 * provenance markers, and the glossary stay byte-for-byte consistent across the
 * two layouts. Extracted from layoutFlow so layoutFlowLanes reuses it verbatim
 * instead of forking a second, drift-prone copy.
 *
 * Focus+context. Which legs EXIST is the detail dial's job (overview thins out
 * message legs). A lens (story) or legend category never REMOVES a leg, it dims
 * the rest to faint context so the WHOLE flow always reads while one story is
 * traced. When a lens is focusing a story, show every leg so that story's path
 * stays complete regardless of detail, and let the dim carry the focus.
 * edgeFilter is intentionally passed as null to visibleEdges: it now dims, never
 * removes, so the candidate set is the full detail-appropriate flow.
 *
 * arrivalFocus (a glossary "See it move" deep link landing) borrows the same
 * dim: while set it overrides lens/legend focus so only the target element's
 * leg(s) render bright. Cleared by the store on the first interaction.
 */
export function buildEdges(
  flow: FlowOfFunds,
  detail: DetailLevel,
  edgeFilter: string | null,
  lens: LensSet,
  arrivalFocus: { kind: "node" | "edge"; id: string } | null = null,
): Edge[] {
  const lenses = lensList(lens);
  const all = lenses[0] === "all";
  const candidates = all ? visibleEdges(flow, detail, null) : flow.edges;
  // "Where it sits" (custody lens): a leg is focused when it MOVES VALUE (money
  // layer) AND touches a treasury node, where value actually rests between hops,
  // so the bright path is the money entering and leaving the accounts that hold
  // it. Composed with the legend-category focus exactly like the story lenses
  // (edgeInFocus at lens "all" applies just the category half here). Computed in
  // buildEdges rather than edgeInFocus because it needs the flow's treasury set;
  // everything else still dims to faint context, never removed.
  const custodyTreasury = lenses.includes("custody") ? new Set(custodyIds(flow)) : null;
  const stories = lenses.filter((l) => l !== "custody");
  return candidates.map((e) => {
    // Style follows whether money moves on the step, not the edge type
    // (beta round 2: auth / clearing / SWIFT instructions drew as money).
    const look = edgeStyle(e);
    const color = look.color;
    const isMessage = look.message;
    const focused = arrivalFocus
      ? arrivalFocus.kind === "edge"
        ? e.id === arrivalFocus.id
        : e.source === arrivalFocus.id || e.target === arrivalFocus.id
      : (custodyTreasury &&
          edgeLayers(e).includes("money") &&
          (custodyTreasury.has(e.source) || custodyTreasury.has(e.target)) &&
          edgeInFocus(e, "all", edgeFilter)) ||
        stories.some((l) => edgeInFocus(e, l, edgeFilter));
    // Thin, even strokes: weight does not carry meaning here (colour + dash +
    // the numbered dot do), so the money backbone is only slightly heavier.
    // Settlement carries its own weight (2px, edgeStyle.ts) so the cobalt
    // bank-to-bank legs read at a glance.
    const baseWidth = (look.width ?? (isMessage ? 1.5 : 2)) - (e.emphasis === "secondary" && !isMessage ? 0.5 : 0);
    // React Flow sizes markers in stroke-width units: keep every arrowhead
    // about 9px long whatever the line weight (look v2).
    const mk = Math.round((18 / baseWidth) * 10) / 10;
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      type: "fofEdge",
      data: focused ? e : { ...e, _dimmed: true },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: mk, height: mk },
      ...(e.direction === "bidirectional"
        ? { markerStart: { type: MarkerType.ArrowClosed, color, width: mk, height: mk } }
        : {}),
      style: {
        strokeWidth: focused ? baseWidth : 1,
        stroke: color,
        ...(look.dash ? { strokeDasharray: look.dash } : {}),
        ...(look.cap ? { strokeLinecap: look.cap } : {}),
        opacity: !focused ? 0.12 : e.emphasis === "muted" ? 0.55 : 1,
      },
    };
  });
}

/**
 * Earliest ordinal each node participates in (as source OR target) + one ROW per
 * party (the y-lane index), shared by BOTH auto-arranged views (lanes + timeline)
 * so their party ordering can never drift. Extracted because both layouts derived
 * this byte-for-byte; the column logic (columnFor) differs by design and stays in
 * each layout. Mirrors how buildEdges is shared (see the comment above).
 *
 * Row ORDER of parties: declared swimlanes win (parties inherit lane order, so
 * grouped roles stay banded); otherwise order by the party's earliest ordinal
 * (who acts first sits highest). Ties (and un-legged nodes) keep the flow's
 * declared node order, which is stable and deterministic.
 */
function partyRows(flow: FlowOfFunds): {
  firstOrdinal: Map<string, number>;
  partyRow: Map<string, number>;
  orderedParties: FoFNode[];
} {
  // Earliest ordinal each node participates in (as source OR target). Sort legs
  // by ordinal so "first edge that touches a party" is well defined; a leg with
  // no ordinal counts as its 1-based position in the sorted set.
  const firstOrdinal = new Map<string, number>();
  const noteOrdinal = (id: string, ord: number) => {
    const prev = firstOrdinal.get(id);
    if (prev === undefined || ord < prev) firstOrdinal.set(id, ord);
  };
  [...flow.edges]
    .sort((a, b) => (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER))
    .forEach((e, i) => {
      const ord = e.ordinal ?? i + 1;
      noteOrdinal(e.source, ord);
      noteOrdinal(e.target, ord);
    });

  const lanes = [...(flow.swimlanes ?? [])].sort((a, b) => a.order - b.order);
  const laneOrder = new Map(lanes.map((l, i) => [l.id, i]));
  const nodeIndex = new Map(flow.nodes.map((n, i) => [n.id, i]));
  const partyRank = (n: FoFNode): number => {
    const laneRank = n.swimlaneId !== undefined ? laneOrder.get(n.swimlaneId) : undefined;
    if (laneRank !== undefined) return laneRank;
    return firstOrdinal.get(n.id) ?? Number.MAX_SAFE_INTEGER;
  };
  const orderedParties = [...flow.nodes].sort((a, b) => {
    const ra = partyRank(a);
    const rb = partyRank(b);
    if (ra !== rb) return ra - rb;
    return (nodeIndex.get(a.id) ?? 0) - (nodeIndex.get(b.id) ?? 0);
  });
  // One ROW per party: its lane index is its position in the ordered list.
  const partyRow = new Map(orderedParties.map((n, i) => [n.id, i]));
  return { firstOrdinal, partyRow, orderedParties };
}

/**
 * Party-swimlane layout: the BEGINNER view. Where layoutFlow (dagre) optimizes
 * for a compact left-to-right graph, this lays each PARTY in its own horizontal
 * lane (a sequence-diagram / swimlane feel) so a first-timer reads who-does-what
 * and the handoffs in ORDER.
 *
 * Algorithm (first slice):
 *  - Lane ORDER of parties: when the flow declares swimlanes, parties inherit
 *    their swimlane's `order` (grouped lanes still read top-to-bottom by role).
 *    Otherwise a party's rank is the ordinal of the FIRST leg that touches it, so
 *    whoever acts first sits highest. One ROW per PARTY either way (via partyRows).
 *  - y = lane index * row height (even vertical spacing).
 *  - x = earliest ordinal a party participates in, spread evenly, so the sequence
 *    reads left-to-right in ordinal order and the node→node legs become visible
 *    handoffs between rows.
 *  - Node box sizes are the SAME DIMS the dagre path uses, so chips/labels fit.
 *  - Edges + dimming come from buildEdges (shared), so the detail dial, lenses,
 *    provenance markers, and glossary all work here exactly as in the map view.
 *  - Lane affordance: a per-party background band with the party label anchored
 *    left (reuses the laneBand node type).
 *
 * Auto-arranged: positions are ALWAYS computed (n.position is ignored here). Only
 * the Map view honors a saved drag; a swimlane/timeline cell stays authoritative.
 */
export function layoutFlowLanes(
  flow: FlowOfFunds,
  detail: DetailLevel = "standard",
  edgeFilter: string | null = null,
  lens: LensSet = "all",
): { nodes: Node[]; edges: Edge[] } {
  const dims = DIMS[detail] ?? DIMS.standard;
  const { w: NODE_W, h: NODE_H, lanePad } = dims;
  const LANE_H = NODE_H + lanePad;
  // Horizontal step between successive ordinal columns. A touch wider than the
  // node so a handoff arrow has room to read between two columns.
  const COL_W = NODE_W + 96;

  // Earliest ordinal each node participates in + one ROW per party, shared with
  // the timeline view (partyRows) so the two auto-arranged layouts can't drift.
  const { firstOrdinal, partyRow, orderedParties } = partyRows(flow);

  // Distinct ordinals → a dense column index, so x reads as a clean sequence even
  // when ordinals skip values (e.g. 1, 3, 8). A party with no leg falls into a
  // trailing column.
  const distinctOrds = [...new Set([...firstOrdinal.values()])].sort((a, b) => a - b);
  const ordColumn = new Map(distinctOrds.map((o, i) => [o, i]));
  const trailingCol = distinctOrds.length; // for un-legged parties

  const columnFor = (id: string): number => {
    const ord = firstOrdinal.get(id);
    if (ord === undefined) return trailingCol;
    return ordColumn.get(ord) ?? trailingCol;
  };

  // Auto-arranged view: positions are ALWAYS computed from the swimlane cell.
  // n.position (a Map-view drag) is deliberately IGNORED so a node dragged in the
  // Map can't escape its row/column here.
  const nodes: Node[] = flow.nodes.map((n) => {
    const row = partyRow.get(n.id) ?? 0;
    const position = { x: columnFor(n.id) * COL_W, y: row * LANE_H };
    return { id: n.id, type: "fofNode", position, data: n };
  });

  // Per-party lane bands behind the nodes: a subtle alternating background with
  // the party label anchored left. Reuses the laneBand node type. Sized to the
  // diagram extent so every column sits inside its row.
  if (nodes.length) {
    const minX = Math.min(...nodes.map((n) => n.position.x));
    const maxX = Math.max(...nodes.map((n) => n.position.x + NODE_W));
    const bandX = minX - 108;
    const bandW = maxX - bandX + BAND_PAD_R;
    const bands: Node[] = orderedParties.map((party, i) => ({
      id: `__band-${party.id}`,
      type: "laneBand",
      position: { x: bandX, y: i * LANE_H - (LANE_H - NODE_H) / 2 },
      // Explicit dimensions: React Flow treats the node as measured on arrival.
      // Without them (no Handles either), useNodesInitialized never flips true and
      // the auto-fit silently dies (same contract as the dagre lane bands).
      width: bandW,
      height: LANE_H - 10,
      data: { label: party.label, width: bandW, height: LANE_H - 10, index: i },
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -1,
    }));
    nodes.unshift(...bands);
  }

  const edges = buildEdges(flow, detail, edgeFilter, lens);
  return { nodes: applyCustodyDim(applyGhosting(nodes, edges, flow), lens), edges };
}

/**
 * Timeline layout: the THIRD visual representation. Where the map (dagre) reads
 * as a graph and lanes reads as who-does-what, the timeline reads as WHEN: each
 * leg's x is its `edge.timing` bucket (parseTimingBucket), so customer-facing,
 * "feels instant" legs cluster on the LEFT and the legs where money actually
 * SETTLES (T+1/T+2/days) sit on the RIGHT. That visual gap IS the #1 payments
 * truth this view exists to teach.
 *
 * Algorithm (first slice):
 *  - x: a node sits in the EARLIEST time bucket of any leg that touches it (as
 *    source OR target). A node with no leg falls into the instant column. The
 *    column index is the bucket `order` (0 instant … 4 days), so x reads as the
 *    settlement-time axis. (Earliest, not latest, so a party that has BOTH an
 *    instant message leg and a later settlement leg anchors at the moment it
 *    FIRST acts (the settlement leg still arrows rightward to its own column).
 *  - y: one ROW per party (reused from the lanes view): declared swimlane order
 *    when present, else the party's earliest ordinal, so parties stay readable
 *    and the cross-time legs become legible left-to-right handoffs.
 *  - Labeled TIME-BUCKET bands (Instant, Same day, T+1, T+2, Days) render as
 *    vertical columns behind the nodes with a heading anchored at the top, so the
 *    axis is self-explaining. Only buckets that actually contain a leg are drawn.
 *  - Edges + dimming come from buildEdges (shared), so the detail dial, lenses,
 *    provenance markers, and glossary all work here exactly as in the other views.
 *
 * Auto-arranged: positions are ALWAYS computed (n.position is ignored here). Only
 * the Map view honors a saved drag; a time-bucket cell stays authoritative.
 */
export function layoutFlowTimeline(
  flow: FlowOfFunds,
  detail: DetailLevel = "standard",
  edgeFilter: string | null = null,
  lens: LensSet = "all",
): { nodes: Node[]; edges: Edge[] } {
  const dims = DIMS[detail] ?? DIMS.standard;
  const { w: NODE_W, h: NODE_H, lanePad } = dims;
  const LANE_H = NODE_H + lanePad;
  // A wide column so two parties bucketed into the SAME time slot don't collide,
  // and so a cross-time arrow has room to read between columns.
  const COL_W = NODE_W + 140;

  // The earliest time bucket each node participates in (as source OR target).
  // A node with no leg defaults to the instant column (order 0). The MINIMUM
  // bucket anchors the party at the first moment it acts.
  const bucketForEdge = (e: FoFEdge) => parseTimingBucket(e.timing).order;
  const nodeBucket = new Map<string, number>();
  const noteBucket = (id: string, order: number) => {
    const prev = nodeBucket.get(id);
    if (prev === undefined || order < prev) nodeBucket.set(id, order);
  };
  for (const e of flow.edges) {
    const order = bucketForEdge(e);
    noteBucket(e.source, order);
    noteBucket(e.target, order);
  }
  const columnFor = (id: string): number => nodeBucket.get(id) ?? 0;

  // Row order of parties, shared with the lanes view (partyRows) so the two
  // auto-arranged layouts can't drift: declared swimlanes win (parties inherit
  // lane order); otherwise order by the party's earliest ordinal (who acts first
  // sits highest), ties by declared node order (stable).
  const { partyRow } = partyRows(flow);

  // Auto-arranged view: positions are ALWAYS computed from the time-bucket cell.
  // n.position (a Map-view drag) is deliberately IGNORED so a node dragged in the
  // Map can't escape its row/time-column here.
  const nodes: Node[] = flow.nodes.map((n) => {
    const row = partyRow.get(n.id) ?? 0;
    const position = { x: columnFor(n.id) * COL_W, y: row * LANE_H };
    return { id: n.id, type: "fofNode", position, data: n };
  });

  // De-overlap parties that landed in the SAME row AND same time column (two
  // parties can share both a settlement bucket and a swimlane); nudge them apart
  // horizontally within the column so neither hides behind the other.
  {
    const byCell = new Map<string, Node[]>();
    for (const nd of nodes) {
      const key = `${Math.round(nd.position.y)}:${Math.round(nd.position.x)}`;
      (byCell.get(key) ?? byCell.set(key, []).get(key)!).push(nd);
    }
    for (const group of byCell.values()) {
      group.forEach((nd, i) => {
        nd.position.x += i * (NODE_W + 24);
      });
    }
  }

  // Vertical TIME-BUCKET bands behind the nodes: one column per bucket that
  // actually contains a leg-anchored party, with the bucket label anchored at the
  // top so the axis (Instant → Same day → T+1 → T+2 → Days) reads left to right.
  // Reuses the timeBand node type (vertical sibling of laneBand).
  if (nodes.length) {
    // Columns that actually hold a party, taken from the bucket map (NOT the
    // post-nudge x, which the same-cell de-overlap can push past a COL_W
    // boundary). Positions are always auto-computed here, so the bucket is the
    // single source of truth for which columns are in use.
    const usedCols = [...new Set(flow.nodes.map((n) => columnFor(n.id)))]
      .filter((c) => c >= 0 && c < TIMING_BUCKETS.length)
      .sort((a, b) => a - b);
    const minY = Math.min(...nodes.map((n) => n.position.y));
    const maxY = Math.max(...nodes.map((n) => n.position.y + NODE_H));
    const bandY = minY - 56; // headroom for the top-anchored label
    const bandH = maxY - bandY + 24;
    const bandW = NODE_W + 48;
    const bands: Node[] = usedCols.map((col, i) => ({
      id: `__timeband-${col}`,
      type: "timeBand",
      position: { x: col * COL_W - 24, y: bandY },
      // Explicit dimensions: React Flow treats the node as measured on arrival.
      // Without them (no Handles either), useNodesInitialized never flips true and
      // the auto-fit silently dies (same contract as the lane bands).
      width: bandW,
      height: bandH,
      data: { label: TIMING_BUCKETS[col].label, width: bandW, height: bandH, index: i },
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -1,
    }));
    nodes.unshift(...bands);
  }

  const edges = buildEdges(flow, detail, edgeFilter, lens);
  return { nodes: applyCustodyDim(applyGhosting(nodes, edges, flow), lens), edges };
}

/**
 * The ORDERED time buckets a leg's `edge.timing` can fall into, LEFT to RIGHT on
 * the timeline axis. The whole point of the timeline view: a customer-facing leg
 * that "feels instant" (order 0) sits far LEFT of where the money actually
 * SETTLES (T+1/T+2/days, orders 2 to 4), so a beginner sees the gap between
 * experience and settlement at a glance. `order` is the column index; `label` is
 * the axis band heading. Keep the order monotonic (0 earliest, 4 latest). */
export const TIMING_BUCKETS: { order: number; label: string }[] = [
  { order: 0, label: "Instant" },
  { order: 1, label: "Same day" },
  { order: 2, label: "T+1" },
  { order: 3, label: "T+2" },
  { order: 4, label: "Days" },
];

/**
 * Bucket a free-text `edge.timing` value into one of the five ORDERED timeline
 * buckets (see TIMING_BUCKETS). The audited catalog uses many phrasings for the
 * same settlement reality ("Real-time", "instant", "Seconds", "T+1 net
 * settlement", "T+1-T+2 batch payout", "Per return code window", "≤30 calendar
 * days", …); this folds them onto the axis so the column reads as WHEN the money
 * really lands, not how the SME happened to word it.
 *
 * Robust to case and the known variants. A leg with NO timing, or an
 * unrecognized phrase, falls back to the INSTANT/message zone (order 0) so it
 * still has a home on the left (the customer-facing / message default) rather
 * than vanishing. Ordering of the checks matters: the LATEST signal wins (a
 * "T+1-T+2" string mentions T+1 but means T+2; a "≤N days" string means the
 * exception bucket even if it also says "instant, post-finality").
 *
 * Pure + exported so it is unit-testable on its own.
 */
export function parseTimingBucket(timing?: string): { order: number; label: string } {
  const bucket = (order: number) => TIMING_BUCKETS[order];
  if (!timing || !timing.trim()) return bucket(0); // no timing => instant/message zone
  const t = timing.toLowerCase();

  // 4 (days / exception bucket). The LATEST window: multi-day return/dispute
  // windows, post-finality reversals, and program-agreement payouts. Checked
  // FIRST so a "≤N calendar days" or "after finality" string can't be siphoned
  // off by an earlier (faster) keyword it also happens to contain.
  if (
    // PLURAL "days" only, a genuine multi-day window ("≤30 calendar days",
    // "1-2 business days", "Up to 30 days"). The SINGULAR "day" in "same day" /
    // "next business day" / "end-of-day" is a faster bucket and is handled below;
    // matching \bdays\b (not \bday\b) keeps them out of the exception column.
    /\bdays\b/.test(t) ||
    t.includes("return code window") ||
    t.includes("return window") ||
    t.includes("finality") || // "after finality", "instant, post-finality", "economically final after N confirmations"
    t.includes("confirmation") || // "after N confirmations", "final after N confirmations"
    t.includes("per program agreement") ||
    // A bare "payout schedule" (program payout, no explicit window) lands in the
    // exception column. A "payout schedule (T+2 …)" carries an explicit T+2 and is
    // handled by the T+2 block below, so it is excluded here (was previously
    // shadowed by this keyword and mis-bucketed).
    (t.includes("payout schedule") && !/t\+2/.test(t)) ||
    t.includes("due date") // bill/invoice due date (lands much later)
  ) {
    return bucket(4);
  }

  // 3 (T+2). The "T+1-T+2 / T+1–T+2" range is bucketed at its LATER edge so the
  // axis never understates settlement risk. (Both the ASCII hyphen and the
  // en-dash forms appear in the catalog.) A "Payout schedule (T+2 or batch)"
  // carries an explicit T+2 and is caught here by the /t\+2/ check.
  if (/t\+1\s*[-–]\s*t\+2/.test(t) || /t\+2/.test(t)) {
    return bucket(3);
  }

  // 1 (early): "Settlement date (T+1 or Same Day ACH)" reads as a same-day
  // window per the audited intent. Checked BEFORE the generic T+1 block so its
  // literal "t+1" substring doesn't pull it into the next-day bucket.
  if (t.includes("settlement date")) return bucket(1);

  // 2 (T+1 / next business day). Net cycles, end-of-day / overnight batches,
  // effective-date credits, and explicit T+1 settlement all land next-day.
  if (
    /t\+1/.test(t) ||
    t.includes("next business day") ||
    t.includes("next-day") ||
    t.includes("effective date") || // "Effective date (next-day or Same Day ACH)"
    t.includes("end-of-day batch") || // "T+0 end-of-day batch" => practically next-day
    /\bbatch\b/.test(t) || // bare "Batch", "T+0 batch submission"
    t.includes("deferred net") || // deferred net settlement is a later cycle
    t.includes("minutes to t+1")
  ) {
    return bucket(2);
  }

  // 1 (same day). Same-day net cycles and same-day ACH land later than instant
  // but before the next business day.
  if (t.includes("same day") || t.includes("same-day")) {
    return bucket(1);
  }

  // 0 (instant / real-time / message zone). Real-time(+gross), instant, seconds,
  // minutes, and the explicit T+0 exchange leg. This is also the FALLBACK below
  // for anything unrecognized (a message/customer-facing leg by default).
  // (Reached for "Real-time", "instant", "Seconds", "Minutes", "T+0 exchange",
  // "Real-time gross", "near-instant", etc., and for any unknown phrase.)
  return bucket(0);
}

/**
 * The legs that should render for a given detail level + legend filter. Shared by
 * the swimlane layout (above) and the mobile Step view so the two never disagree.
 * Overview drops message/recon legs (the dial's whole point); an isolated legend
 * category omits every leg outside it. An empty result is valid (no legs of that
 * type). Nodes are never touched — only which legs are shown.
 */
export function visibleEdges(
  flow: FlowOfFunds,
  detail: DetailLevel,
  edgeFilter: string | null,
): FoFEdge[] {
  let detailEdges: FoFEdge[];
  if (detail === "overview") {
    // Simple = the MONEY STORY: the value-moving legs the flow's own `layers`
    // tag (or edgeLayers' type fallback for an untagged AI leg) marks as money,
    // minus anything the author tagged `secondary` (fees, minor legs). This is
    // what makes Simple actually simple. It USED to drop only message/recon
    // legs, which for a P2P transfer deleted the recognizable notification loop
    // while KEEPING the switch fee and a reversal exception (backwards), and for
    // 8 of the 26 seeds dropped nothing at all. Guard: if a flow somehow has no
    // money leg, fall back to the old drop-messages set so the canvas is never
    // empty. Nodes left leg-less by this thinning are ghosted (dimmed, not
    // removed) in the layouts, so the money story reads without orphan boxes.
    const money = flow.edges.filter(
      (e) => edgeLayers(e).includes("money") && e.emphasis !== "secondary",
    );
    detailEdges = money.length ? money : flow.edges.filter((e) => !isMessageEdge(e.type));
  } else {
    detailEdges = flow.edges;
  }
  return edgeFilter
    ? detailEdges.filter((e) => legendCategory(e.type) === edgeFilter)
    : detailEdges;
}

/**
 * The legs the card layout is computed from. It depends on the detail dial only,
 * never on the lens or the legend filter, so switching layers fades or hides
 * cards but never moves one (DESIGN: "switching layers never moves a card").
 * The phone used to lay out only the lens's own legs, which re-flowed one
 * column into two on the Settlement lens (QA 2026-10-07).
 */
export function layoutLegs(flow: FlowOfFunds, detail: DetailLevel): FoFEdge[] {
  return visibleEdges(flow, detail, null);
}

/**
 * Dim (never remove) any party that HAS legs in the full flow but none in the
 * currently-rendered set — e.g. the Interac switch when Simple shows only the
 * money legs, which is itself the lesson ("Interac never touches the funds"). A
 * genuinely leg-less CONTEXT node (a regulator shown for oversight) has no legs
 * in the full flow either, so it is left untouched, not ghosted. When a lens is
 * active buildEdges keeps every leg (dimmed), so `rendered` is full and nothing
 * ghosts — ghosting only kicks in where the detail dial actually removed legs.
 */
function applyGhosting(nodes: Node[], edges: Edge[], flow: FlowOfFunds): Node[] {
  const hasLeg = new Set<string>();
  for (const e of flow.edges) {
    hasLeg.add(e.source);
    hasLeg.add(e.target);
  }
  const rendered = new Set<string>();
  for (const e of edges) {
    rendered.add(e.source);
    rendered.add(e.target);
  }
  return nodes.map((nd) => {
    if (nd.type !== "fofNode") return nd;
    const n = nd.data as FoFNode;
    // Never ghost an ENDPOINT — the human parties (sender, cardholder, merchant,
    // recipient) are the "who pays whom" the money story is ABOUT, so they stay
    // visible even when their initiating leg is an authorization (a message leg)
    // rather than a money leg. A card purchase is exactly this case: dropping the
    // cardholder from "a coffee, tapped" reads as "you don't matter." Ghost only
    // the infrastructure that truly falls out of the money path (the scheme
    // switch, a network node) — institutions/intermediaries/treasury.
    if (n.type === "endpoint") return nd;
    return hasLeg.has(nd.id) && !rendered.has(nd.id)
      ? { ...nd, data: { ...n, _ghosted: true } }
      : nd;
  });
}

/**
 * Off-lens fade (2026-10-02). On desktop a lens dims the legs outside it to
 * faint context, but the parties stayed at full strength, so in the default
 * Money + Settlement view a card network's switch and its settlement service,
 * whose legs are all messages, floated with no visible line. A party that HAS
 * legs, none of them lit under the active lens, now fades with its legs
 * (`_offLens`, same opacity as a ghost), which is itself the lesson: no money
 * moves through it. Endpoints never fade, and a leg-less context node (a
 * regulator) is left alone. Decoration only: positions never change, and
 * nodes that do not fade keep their object identity. Returns `nodes` itself
 * when nothing fades (no lens, or every party has a lit leg).
 */
export function fadeOffLensNodes(nodes: Node[], edges: Edge[], flow: FlowOfFunds): Node[] {
  const lit = new Set<string>();
  let anyDimmed = false;
  for (const e of edges) {
    if ((e.data as { _dimmed?: boolean } | undefined)?._dimmed) {
      anyDimmed = true;
      continue;
    }
    lit.add(e.source);
    lit.add(e.target);
  }
  if (!anyDimmed) return nodes;
  const hasLeg = new Set(flow.edges.flatMap((e) => [e.source, e.target]));
  let changed = false;
  const out = nodes.map((nd) => {
    if (nd.type !== "fofNode") return nd;
    const n = nd.data as FoFNode;
    if (n.type === "endpoint" || !hasLeg.has(nd.id) || lit.has(nd.id)) return nd;
    changed = true;
    return { ...nd, data: { ...nd.data, _offLens: true } };
  });
  return changed ? out : nodes;
}

/**
 * Hidden-steps cue (2026-10-02 QA: the default Money view showed 4 of 14
 * steps and nothing said the rest existed). Counts the legs the canvas draws
 * LIT for a lens, against every leg in the flow. "Lit" is the same test as
 * fadeOffLensNodes (no `_dimmed` mark from buildEdges), so the cue and the
 * faded parties always agree. Legs the detail dial drops count as hidden too.
 */
export function shownStepCounts(
  flow: FlowOfFunds,
  detail: DetailLevel,
  edgeFilter: string | null,
  lens: LensSet,
): { shown: number; total: number } {
  const shown = buildEdges(flow, detail, edgeFilter, lens).filter(
    (e) => !(e.data as { _dimmed?: boolean } | undefined)?._dimmed,
  ).length;
  return { shown, total: flow.edges.length };
}

/** Custody-lens node dim levels. CUSTODY_DIM matches the shipped out-of-focus
    edge opacity (buildEdges) so dimmed parties and dimmed legs read as one
    context layer; CUSTODY_DIM_ENDPOINT is the never-ghost-an-endpoint floor. */
export const CUSTODY_DIM = 0.12;
export const CUSTODY_DIM_ENDPOINT = 0.75;

/**
 * Vertical room (flow units) the "Where it sits" plate occupies BELOW a
 * treasury card while the custody lens is active. The plate is absolutely
 * positioned under the card (FofNode.tsx) so LAYOUT never changes with the
 * lens — this allowance exists only for the two consumers that reason about
 * rendered extent: the canvas chip-collision boxes (FlowCanvas nodeBoxes,
 * lens-active only) and the PNG export bounds (export/exhibit.ts), so a
 * bottom-row plate is neither overlapped by leg chips nor clipped out of the
 * exported exhibit. Overview collapses the plate to just the kind chip, hence
 * the smaller allowance. Slight over-allowance is fine (headroom, not
 * geometry); keep in step with the plate rows in FofNode.tsx. The plate holds
 * up its side of the contract by capping its own max-height at
 * min(lanePad - 6, this allowance) with hidden overflow (CustodyPlate), so
 * the rendered plate can never exceed what these consumers reserve nor bleed
 * into the next row's card.
 */
export const CUSTODY_PLATE_ALLOWANCE: Record<DetailLevel, number> = {
  overview: 36,
  standard: 108,
  full: 108,
};

/**
 * "Where it sits" node decoration for the custody lens. Parties where value
 * actually RESTS (holdsValue: treasury nodes, and any node whose authored
 * custody names an account, such as a sponsor bank's FBO) stay full strength; every other party
 * carries a `_custodyDim` opacity for the renderer to apply: infrastructure
 * drops to the faint-context dim, while ENDPOINTS hold at the 0.75 floor — the
 * never-ghost-an-endpoint rule: the humans the money story is about stay
 * readable under every lens. Decoration ONLY: positions are never touched, so
 * applying it can never re-run layout. Exported pure so the canvas can apply it
 * in a cheap memo DOWNSTREAM of its stable positions memo (positions depend
 * only on [flow, detail, viewMode]; the lens must never invalidate them —
 * see FlowCanvas.tsx). Any non-custody lens returns the array untouched, same
 * object identity, so memoized node views skip re-rendering.
 */
export function applyCustodyDim(nodes: Node[], lens: LensSet): Node[] {
  // Parties dim only when "Where it sits" is the ONLY layer showing; combined
  // with other layers the plates still appear but every party stays readable.
  const lenses = lensList(lens);
  if (lenses.length !== 1 || lenses[0] !== "custody") return nodes;
  return nodes.map((nd) => {
    if (nd.type !== "fofNode") return nd;
    const n = nd.data as FoFNode;
    if (holdsValue(n)) return nd;
    const dim = n.type === "endpoint" ? CUSTODY_DIM_ENDPOINT : CUSTODY_DIM;
    return { ...nd, data: { ...n, _custodyDim: dim } };
  });
}

// Legacy per-type colour. The canvas styles legs by what they carry
// (edgeStyle.ts), not by type; this maps a bare type onto the same tokens so
// any caller still gets a colour from the one palette.
export function edgeColor(type: string): string {
  if (type === "settlement" || type === "funding") return EDGE_KIND_STYLE.settlement.color;
  if (type === "authorization" || type === "clearing" || type === "transfer") return EDGE_KIND_STYLE.money.color;
  if (type === "chargeback" || type === "refund") return EDGE_KIND_STYLE.exception.color;
  if (type === "fee" || type === "interchange") return EDGE_KIND_STYLE.fee.color;
  return EDGE_KIND_STYLE.message.color;
}

/** The studio's always-on legend: one row per drawn kind (money, settlement,
    fees, netted fee, exceptions, messages). Keyed by edgeKind(), the same
    classification the canvas strokes use (lib/diagram/edgeStyle.ts). */
export const EDGE_LEGEND = EDGE_KIND_LEGEND;

export function storyOrderedEdges(edges: FoFEdge[]): FoFEdge[] {
  if (edges.length <= 1) return [...edges];
  const nodeIds = [...new Set(edges.flatMap((e) => [e.source, e.target]))];
  const indeg = new Map(nodeIds.map((n) => [n, 0]));
  const out = new Map<string, FoFEdge[]>();
  const edgeIndex = new Map(edges.map((e, i) => [e.id, i]));
  for (const e of edges) {
    indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    (out.get(e.source) ?? out.set(e.source, []).get(e.source)!).push(e);
  }
  const firstOrd = new Map<string, number>();
  edges.forEach((e, i) => {
    const ord = e.ordinal ?? i + 1;
    for (const id of [e.source, e.target]) {
      const prev = firstOrd.get(id);
      if (prev === undefined || ord < prev) firstOrd.set(id, ord);
    }
  });
  const rank = (id: string) => firstOrd.get(id) ?? Number.MAX_SAFE_INTEGER;
  const ready = nodeIds.filter((n) => (indeg.get(n) ?? 0) === 0);
  const ordered: FoFEdge[] = [];
  const emitted = new Set<string>();
  while (ready.length) {
    ready.sort((a, b) => rank(a) - rank(b));
    const n = ready.shift()!;
    const outs = [...(out.get(n) ?? [])].sort(
      (a, b) =>
        (a.ordinal ?? 0) - (b.ordinal ?? 0) ||
        (edgeIndex.get(a.id) ?? 0) - (edgeIndex.get(b.id) ?? 0),
    );
    for (const e of outs) {
      if (!emitted.has(e.id)) {
        emitted.add(e.id);
        ordered.push(e);
      }
      indeg.set(e.target, (indeg.get(e.target) ?? 1) - 1);
      if ((indeg.get(e.target) ?? 0) === 0) ready.push(e.target);
    }
  }
  const rest = edges
    .filter((e) => !emitted.has(e.id))
    .sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  return [...ordered, ...rest];
}
