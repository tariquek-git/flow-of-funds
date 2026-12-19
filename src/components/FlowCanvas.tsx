"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GenerationProgress, RoleGridSkeleton, ThinkingPill } from "./GenerationProgress";
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  getViewportForBounds,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type Viewport,
  useUpdateNodeInternals,
} from "@xyflow/react";
import { CUSTODY_PLATE_ALLOWANCE, DIMS, applyCustodyDim, buildEdges, edgeInFocus, edgeLayers, fadeOffLensNodes, lensIsAll, layoutFlow, layoutFlowLanes, layoutFlowTimeline, layoutLegs, visibleEdges } from "@/lib/diagram/layout";
import { custodyOf, holdsLine, holdsValue, showsCustodyPlate, treasuryLegSchedule, type TreasuryDwell } from "@/lib/diagram/custody";
import { planLegRoutes, type Box } from "@/lib/diagram/routing";
import { canvasMeasure, layoutFlowV2Cached, V2_PADDING, type V2Result } from "@/lib/diagram/layoutV2";
import { useLayoutV2 } from "@/lib/diagram/layoutFlag";
import "@/lib/diagram/elkWorkerClient";
import { FofEdgeV2View } from "./FofEdgeV2";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import type { FoFNode } from "@/lib/schema/flow";
import { elementProvenance, type ElementProvenance } from "@/lib/export/exhibit";
import { useEditorSide } from "@/lib/state/editorSide";
import { useLabelLayout } from "@/lib/state/labelLayout";
import { useStudio } from "@/lib/state/store";
import { isMobileNow, useIsMobile } from "@/lib/state/useIsMobile";
import { track } from "@/lib/analytics";
import { FofNodeView, LaneBandView, TimeBandView } from "./FofNode";
import { FofEdgeView } from "./FofEdge";
import { useStepsPanelOpen } from "./useStepsPanel";
import { LayoutGrid, Maximize2, Minus, Plus } from "lucide-react";
import { useNotePins } from "./NotePin";
import { cutoffFlags } from "@/lib/diagram/timingTags";
import { cardsMinZoom, fitToScreenMinZoom, keepCardsInBand, legibleMinZoom, zoomForCards } from "@/lib/diagram/legibility";
import { useChatDock } from "@/lib/state/chatDock";

const nodeTypes = { fofNode: FofNodeView, laneBand: LaneBandView, timeBand: TimeBandView };
const edgeTypes = { fofEdge: FofEdgeView, fofEdgeV2: FofEdgeV2View };

// Activation funnel: fire ONCE per page load the first time a flow actually
// renders on the canvas (the other half of landing_submit). Content-free.
let firstFlowTracked = false;

/** Plain reader words for the AI's fine colour focus (edgeFilter), keyed by the
    legendCategory() buckets in EDGE_LEGEND. The legend labels themselves
    ("Settlement / funding") are a key, not a phrase — the focus pill needs a
    phrase ("Focused: settlement legs"). */
const EDGE_FILTER_LABELS: Record<string, string> = {
  auth: "authorization legs",
  settlement: "settlement legs",
  fee: "fee legs",
  refund: "refund legs",
  message: "message legs",
};

/**
 * Layout v2: the measured-size key to lay out with. Only a COMPLETE
 * measurement (every card) counts, so the partial passes React Flow reports
 * while cards remount can't ping-pong the layout; tiny (<=2px) changes are
 * ignored. Returns `prev` when nothing meaningful changed.
 */
function completeSizes(measuredKey: string, nodeCount: number, prev: string): string {
  if (!measuredKey) return prev;
  const parts = measuredKey.split("\u0001").filter(Boolean).sort();
  if (parts.length < nodeCount) return prev;
  const next = parts.join("\u0001");
  if (next === prev) return prev;
  const old = new Map(
    prev.split("\u0001").filter(Boolean).map((p) => {
      const [id, w, h] = p.split("\u0000");
      return [id, [Number(w), Number(h)]] as const;
    }),
  );
  const changed = parts.some((p) => {
    const [id, w, h] = p.split("\u0000");
    const o = old.get(id);
    return !o || Math.abs(o[0] - Number(w)) > 2 || Math.abs(o[1] - Number(h)) > 2;
  });
  return changed ? next : prev;
}

const NO_MOVES: Record<string, { x: number; y: number }> = {};

/** Space the floating layer toolbar takes at the top of the pane, plus the
    14px gutter (studio-chrome.css .fs-tools: 14px down and about 46px tall on
    desktop, 8px and about 40px on a phone). Used only until it has mounted. */
const TOOLBAR_RESERVE = { desktop: 74, mobile: 62 } as const;

function CanvasInner() {
  const isMobile = useIsMobile();
  const editorSide = useEditorSide();
  const [narrowCanvas, setNarrowCanvas] = useState(false);
  const flow = useStudio((s) => s.flow);
  // Off layers dim to faint context on desktop and are hidden on a phone,
  // where there is no room for context.
  const hideOtherLayers = isMobile;
  const layers = useStudio((s) => s.layers);
  const selected = useStudio((s) => s.selected);
  const select = useStudio((s) => s.select);
  const setNodePosition = useStudio((s) => s.setNodePosition);
  const busy = useStudio((s) => s.busy);
  const detail = useStudio((s) => s.detail);
  const viewMode = useStudio((s) => s.viewMode);
  const edgeFilter = useStudio((s) => s.edgeFilter);
  const arrivalFocus = useStudio((s) => s.arrivalFocus);
  const walkStep = useStudio((s) => s.walkStep);
  const stepWalk = useStudio((s) => s.stepWalk);
  const endWalk = useStudio((s) => s.endWalk);
  const { getNodes, getNodesBounds, setViewport, getViewport, getInternalNode, zoomIn, zoomOut } = useReactFlow();
  // Measured card sizes, folded to a string so this only re-renders when a
  // card's rendered size actually changes (cards can render taller than the
  // DIMS footprint when a description wraps).
  const measuredKey = useStore((s) => {
    let k = "";
    for (const n of s.nodeLookup.values()) {
      if (n.type === "fofNode" && n.measured?.width && n.measured?.height) {
        k += `${n.id}\u0000${Math.round(n.measured.width)}\u0000${Math.round(n.measured.height)}\u0001`;
      }
    }
    return k;
  });

  // Layout v2 (default; ?layout=v1 opts out): ELK lays out cards, routes and
  // label boxes in one pass (lib/diagram/layoutV2). Map view only: Lanes and
  // Timeline keep their v1 layouts.
  const layoutV2 = useLayoutV2();
  const v2On = layoutV2 && viewMode === "map";
  const timingLayer = useStudio((s) => s.timing);
  const [v2res, setV2res] = useState<{ flow: unknown; r: V2Result } | null>(null);
  // Measured card sizes for the v2 layout. React Flow drops `measured` when
  // the node objects are replaced (which a relayout does), so the key blinks
  // empty between measurements: keep the last non-empty key and only relayout
  // when a card's size really changed.
  const [v2Sizes, setV2Sizes] = useState("");
  const nextSizes = v2On && flow ? completeSizes(measuredKey, flow.nodes.length, v2Sizes) : v2Sizes;
  if (nextSizes !== v2Sizes) setV2Sizes(nextSizes);
  useEffect(() => {
    if (!v2On || !flow) return;
    let live = true;
    const sizes: Record<string, { w: number; h: number }> = {};
    for (const part of v2Sizes.split("\u0001")) {
      if (!part) continue;
      const [id, w, h] = part.split("\u0000");
      sizes[id] = { w: Number(w), h: Number(h) };
    }
    // Lay out the legs the detail dial draws, whatever the lens: a lens only
    // fades (desktop) or hides (phone) cards and legs, it never reflows them
    // (DESIGN: switching layers never moves a card).
    const legs = layoutLegs(flow, detail);
    // User Timing mark (no analytics): lets QA read real layout cost.
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    layoutFlowV2Cached(flow, {
      edges: legs,
      detail,
      shape: isMobile || narrowCanvas ? "stack" : "grid",
      timing: timingLayer,
      measure: canvasMeasure(),
      sizes,
    })
      .then((r) => {
        try {
          performance.measure("fof:layout-v2", { start: t0 });
        } catch {
          // measure() with options is unsupported on very old browsers.
        }
        if (live) setV2res({ flow, r });
      })
      .catch((err) => console.error("layout v2 failed", err));
    return () => {
      live = false;
    };
  }, [v2On, flow, detail, isMobile, narrowCanvas, timingLayer, v2Sizes]);
  const v2 = v2On && v2res && v2res.flow === flow ? v2res.r : null;
  // After a relayout, ask React Flow to re-measure every card: a node object
  // replaced before its first measurement otherwise stays hidden.
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (!v2 || !flow) return;
    const raf = requestAnimationFrame(() => updateNodeInternals(flow.nodes.map((n) => n.id)));
    return () => cancelAnimationFrame(raf);
  }, [v2, flow, updateNodeInternals]);
  // v2 drags are SESSION-only: a dragged card stays where it was dropped until
  // "Tidy layout" (or a different flow), but is never written to the flow, so
  // undo, share links and exports keep the auto layout. Legs touching a moved
  // card fall back to the handle-following v1 leg so they stay attached.
  const [v2Moved, setV2Moved] = useState<{ flowId?: string; pos: Record<string, { x: number; y: number }> }>({ pos: {} });
  const moved = useMemo(
    () => (v2 && flow && v2Moved.flowId === flow.id ? v2Moved.pos : NO_MOVES),
    [v2, flow, v2Moved],
  );
  // v2 labels can sit outside the card bounds; the fit frames ELK's extent.
  const v2Extent = useRef<{ w: number; h: number } | null>(null);
  useEffect(() => {
    v2Extent.current = v2 ? { w: v2.width, h: v2.height } : null;
  }, [v2]);

  // Guided walkthrough: the ordinal-sorted, detail-visible legs (same list the
  // mobile StepView reads). The store holds only the index; this derives the
  // list, and the effect below ends the walk when the index steps off either
  // end (Back past 1 or Next past the last leg = "done").
  const walkLegs = useMemo(
    () =>
      flow
        ? [...visibleEdges(flow, detail, null)].sort(
            (a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999),
          )
        : [],
    [flow, detail],
  );
  const walking = walkStep !== null && walkLegs.length > 0;
  const walkSwipe = useRef<number | null>(null);
  const walkLeg = walking && walkStep >= 0 && walkStep < walkLegs.length ? walkLegs[walkStep] : null;
  useEffect(() => {
    if (walkStep !== null && (walkStep < 0 || walkStep >= walkLegs.length)) endWalk();
  }, [walkStep, walkLegs.length, endWalk]);
  // Keyboard while walking: arrows step, Esc ends. Registered only during a walk
  // so it can't shadow the studio's global key handling the rest of the time.
  useEffect(() => {
    if (!walking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") { e.preventDefault(); stepWalk(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); stepWalk(-1); }
      else if (e.key === "Escape") { e.preventDefault(); endWalk(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [walking, stepWalk, endWalk]);

  // "Where it sits" (custody) derivations — all pure reads of the flow, all
  // DOWNSTREAM of layout, so none of them can ever re-run it.
  // Per-treasury-node money-leg dwell windows (ordinal-covered only — hide,
  // never guess). Recomputed only when the flow itself changes.
  const custodySchedule = useMemo(
    () => (flow ? treasuryLegSchedule(flow) : new Map<string, TreasuryDwell>()),
    [flow],
  );
  // Walkthrough custody-held state, folded to a STRING KEY so stepping between
  // two legs that don't change which treasury nodes hold value re-renders
  // nothing. null = no walk (no ring stamps at all); "" = walk active, nothing
  // held (rings render hollow so a later release can fade, not unmount).
  // Held = the walk has reached the node's first money leg IN (value deposited)
  // and not yet its last money leg OUT (the releasing leg hollows the ring).
  const walkOrdinal = walkLeg?.ordinal;
  const heldKey = useMemo(() => {
    if (!walking) return null;
    const ids: string[] = [];
    if (typeof walkOrdinal === "number") {
      for (const [id, dw] of custodySchedule) {
        if (walkOrdinal >= dw.firstIn.ordinal && walkOrdinal < dw.lastOut.ordinal) ids.push(id);
      }
    }
    return ids.sort().join("|");
  }, [walking, walkOrdinal, custodySchedule]);
  // Walkthrough caption: the where-it-sits line for a spotlit leg that touches
  // a treasury node. Honesty rules: text claims come only from AUTHORED custody
  // (holder) and from the ordinal-covered schedule; a leg whose custody story
  // we can't state factually (exception legs, uncovered nodes) gets no line
  // rather than an invented one.
  const walkCustodyLine = useMemo(() => {
    if (!flow || !walkLeg) return null;
    const nodeById = (id: string) => flow.nodes.find((n) => n.id === id);
    const src = nodeById(walkLeg.source);
    const tgt = nodeById(walkLeg.target);
    const treasury = tgt && holdsValue(tgt) ? tgt : src && holdsValue(src) ? src : null;
    if (!treasury) return null;
    const layers = edgeLayers(walkLeg);
    if (layers.includes("money")) {
      if (tgt && holdsValue(tgt)) {
        const holder = custodyOf(tgt).authored?.holder?.trim();
        const dwell = custodySchedule.get(tgt.id);
        const rests =
          dwell && typeof walkLeg.ordinal === "number" && walkLeg.ordinal < dwell.lastOut.ordinal
            ? ` - it sits here until step ${dwell.lastOut.ordinal}${dwell.lastOut.timing ? ` (${dwell.lastOut.timing})` : ""}`
            : "";
        return `The money lands at ${tgt.label}${holder ? `, held by ${holder}` : ""}${rests}.`;
      }
      return `The money leaves ${src!.label} - it no longer sits there.`;
    }
    // Exception legs (refunds, chargebacks, reversals): where value rests
    // mid-reversal varies by rail and program — make no claim.
    if (layers.includes("exception")) return null;
    // Pure message/instruction leg: nothing moved. Only claim it STILL sits at
    // the treasury node when the schedule proves value is resting there now.
    const dwell = custodySchedule.get(treasury.id);
    const stillHere =
      dwell &&
      typeof walkLeg.ordinal === "number" &&
      walkLeg.ordinal > dwell.firstIn.ordinal &&
      walkLeg.ordinal < dwell.lastOut.ordinal;
    return stillHere
      ? `Instruction only - the money has not moved; it still sits at ${treasury.label}.`
      : "Instruction only - no money moves on this leg.";
  }, [flow, walkLeg, custodySchedule]);

  // Lens (story) + legend category drive focus+CONTEXT inside the layout: legs
  // outside the focus dim to faint context, never removed, so the whole flow
  // still reads while one story is traced. viewMode picks the spatial layout:
  // the dagre map (default) or the party-swimlane view (each party in its own
  // lane). Both share the SAME edge styling + dimming, so the detail dial,
  // lenses, provenance markers, and glossary work identically in either view.
  // Split positions from edges so a lens / legend toggle (which only dims legs)
  // never re-runs the dagre/lane/timeline LAYOUT. Node positions depend only on
  // [flow, detail, viewMode] (edgeFilter/lens never affect positions), so this
  // memo stays stable across dimming; only the cheap buildEdges memo below reruns
  // on a lens/filter change. nodeBoxes/bandBounds derive from these stable nodes,
  // so they (and the label-collision store) stop churning on every dim toggle.
  const nodes = useMemo(() => {
    if (!flow) return [];
    if (viewMode === "lanes") return layoutFlowLanes(flow, detail).nodes;
    if (viewMode === "timeline") return layoutFlowTimeline(flow, detail).nodes;
    const stories = layers.filter((l) => l !== "custody");
    const isolate = hideOtherLayers && !lensIsAll(layers) && stories.length > 0 && !arrivalFocus && walkStep === null;
    const layoutEdges = isolate ? flow.edges.filter((e) => stories.some((l) => edgeInFocus(e, l, edgeFilter))) : flow.edges;
    const activeIds = new Set(layoutEdges.flatMap((e) => [e.source, e.target]));
    const connectedIds = new Set(flow.edges.flatMap((e) => [e.source, e.target]));
    // Lay out the complete graph before hiding context. Switching layers must
    // not move parties or erase the human payer/payee from the explanation.
    const positioned = layoutFlow({ ...flow, swimlanes: [], nodes: flow.nodes.map((n) => ({ ...n, swimlaneId: undefined, ...(isMobile ? { position: undefined } : {}) })) }, detail, null, "all", isMobile || narrowCanvas ? "TB" : "LR").nodes;
    if (v2) {
      for (const n of positioned) {
        const r = v2.nodes[n.id];
        if (r && n.type === "fofNode") {
          n.position = { x: r.x, y: r.y };
          // A relayout hands React Flow new node objects; without the last
          // measurement it hides the card until a resize that never comes.
          const m = getInternalNode(n.id)?.measured;
          if (m?.width && m?.height) n.measured = { width: m.width, height: m.height };
        }
        if (moved[n.id]) n.position = moved[n.id];
      }
    }
    return isolate && layoutEdges.length
      ? positioned.filter((n) => activeIds.has(n.id) || !connectedIds.has(n.id) || (n.data as FoFNode).type === "endpoint")
      : positioned;
  }, [flow, detail, viewMode, hideOtherLayers, layers, edgeFilter, arrivalFocus, walkStep, isMobile, narrowCanvas, v2, moved, getInternalNode]);
  // "Where it sits" DECORATION — a cheap memo between the stable positions memo
  // above and baseRfNodes below (mirroring the _provenance decoration), so the
  // custody lens and the walkthrough ring stamp data WITHOUT ever invalidating
  // positions (lens is excluded from the positions memo by design). Stamps:
  // _custodyDim (applyCustodyDim: parties that hold value full-strength,
  // endpoints floored at 0.75, other parties faint context), _custodyLens +
  // _dwell on every party with a plate (showsCustodyPlate: treasury nodes and
  // any node with authored custody, such as a sponsor bank's FBO) while the
  // lens is active, and _custodyHeld on schedule-covered parties during a
  // walkthrough. Off-lens and off-walk this returns `nodes`
  // by identity, so memoized node views skip entirely.
  const decoratedNodes = useMemo(() => {
    const custodyActive = layers.includes("custody");
    const base = applyCustodyDim(nodes, layers);
    if (!custodyActive && heldKey === null) return base;
    const held = heldKey === null ? null : new Set(heldKey ? heldKey.split("|") : []);
    return base.map((nd) => {
      if (nd.type !== "fofNode") return nd;
      const n = nd.data as FoFNode;
      if (!showsCustodyPlate(n)) return nd;
      const dwell = custodySchedule.get(nd.id);
      const decor: Record<string, unknown> = {};
      if (custodyActive) {
        decor._custodyLens = true;
        if (dwell) decor._dwell = dwell;
      }
      if (held && dwell) decor._custodyHeld = held.has(nd.id);
      if (!Object.keys(decor).length) return nd;
      // While the lens is on, lift treasury nodes above their dimmed context
      // siblings (paint order only - zIndex is decoration, never layout) so a
      // later-in-DOM dimmed card can never paint over the custody plate.
      return custodyActive
        ? { ...nd, data: { ...nd.data, ...decor }, zIndex: 10 }
        : { ...nd, data: { ...nd.data, ...decor } };
    });
  }, [nodes, layers, custodySchedule, heldKey]);
  // arrivalFocus (glossary deep-link landing) rides the same dim as lens/legend.
  // An active walkthrough overrides it: the current leg is the sole spotlight
  // (identical dim mechanics — everything else drops to faint context).
  const walkLegId = walkLeg?.id ?? null;
  const focus = useMemo(
    () => (walkLegId ? ({ kind: "edge", id: walkLegId } as const) : arrivalFocus),
    [walkLegId, arrivalFocus],
  );
  const edges = useMemo(
    () => {
      const result = flow ? buildEdges(flow, detail, edgeFilter, layers, focus) : [];
      return hideOtherLayers && !lensIsAll(layers) && !focus ? result.filter((e) => !(e.data as { _dimmed?: boolean })?._dimmed) : result;
    },
    [flow, detail, edgeFilter, layers, focus, hideOtherLayers],
  );
  // Per-element provenance for the on-canvas markers (verified seal vs AI
  // question mark). Computed once per flow change into a single id→provenance map, so
  // each leaf marker reads a precomputed value instead of recomputing (or, worse,
  // querying the DOM) every render. Keyed by element id; node/edge id collisions
  // are not a concern because each map is scoped to its own element set.
  const nodeProvenance = useMemo(() => {
    const m = new Map<string, ElementProvenance>();
    if (flow) for (const n of flow.nodes) m.set(n.id, elementProvenance(flow, { kind: "node", id: n.id }));
    return m;
  }, [flow]);
  const edgeProvenance = useMemo(() => {
    const m = new Map<string, ElementProvenance>();
    if (flow) for (const e of flow.edges) m.set(e.id, elementProvenance(flow, { kind: "edge", id: e.id }));
    return m;
  }, [flow]);
  // Selection changes every click, but only the (de)selected elements actually
  // change — cloning EVERY node/edge with a fresh data object on each click
  // would defeat the memo() on FofNodeView/FofEdgeView and re-render the whole
  // canvas. So decorate in two steps: a selection-free base (stable across
  // clicks; only recomputes on layout/provenance changes), then a cheap second
  // memo that clones JUST the selected element. Every other element keeps its
  // object identity, so its memoized view skips the re-render.
  const pins = useNotePins();
  const focusMode = useCanvasPrefs((s) => s.focusMode);
  const showZoom = useCanvasPrefs((s) => s.showZoom);
  const timingOn = useStudio((s) => s.timing);
  const cutoffs = useMemo(() => cutoffFlags(flow), [flow]);
  const baseRfNodes = useMemo(
    () =>
      decoratedNodes.map((n) =>
        n.type === "fofNode"
          ? {
              ...n,
              selected: false,
              data: {
                ...n.data,
                _provenance: nodeProvenance.get(n.id),
                _notes: pins.get(`node:${n.id}`),
                _cutoff: timingOn ? cutoffs.get(n.id) : undefined,
                // v2 legs leave cards top and bottom, so the flag goes inside
                // the card (measured, so ELK reserves its room).
                _cutoffInline: v2On,
                // Who holds the money, on every lens (2026-10-06): inside the
                // card for the same reason, and lens-independent so switching
                // layers never moves a card.
                _holdsInline: v2On && !!holdsLine(n.data as FoFNode),
              },
            }
          : n,
      ),
    [decoratedNodes, nodeProvenance, pins, timingOn, cutoffs, v2On],
  );
  // Desktop lens: a party with no lit leg fades with its legs instead of
  // floating at full strength (fadeOffLensNodes). The phone already hides it,
  // and a walkthrough or deep-link focus, or the custody lens, owns its own dim.
  const litRfNodes = useMemo(
    () => (!flow || hideOtherLayers || focus || layers.includes("custody") ? baseRfNodes : fadeOffLensNodes(baseRfNodes, edges, flow)),
    [baseRfNodes, edges, flow, hideOtherLayers, focus, layers],
  );
  const rfNodes = useMemo(() => {
    if (selected?.kind !== "node") return litRfNodes;
    return litRfNodes.map((n) => (n.id === selected.id ? { ...n, selected: true } : n));
  }, [litRfNodes, selected]);
  const [dragPositions, setDragPositions] = useState<Record<string, { x: number; y: number }>>({});
  const displayNodes = useMemo(() => rfNodes.map((n) => dragPositions[n.id] ? { ...n, position: dragPositions[n.id] } : n), [rfNodes, dragPositions]);
  // Cards mid-drag (v2 hands their legs to the handle-following leg).
  const dragKey = Object.keys(dragPositions).sort().join("|");
  const dragIds = useMemo(() => new Set(dragKey ? dragKey.split("|") : []), [dragKey]);
  const [revealing, setRevealing] = useState(false);

  // Party-card rectangles (flow coords), keyed by node id: the obstacles for
  // leg routing (lib/diagram/routing) and for the global marker placement
  // (state/labelLayout). Measured sizes win over the DIMS footprint once React
  // Flow has measured the cards, so a card that renders taller than its layout
  // box still keeps dots off it.
  const nodeBoxMap = useMemo(() => {
    const d = DIMS[detail] ?? DIMS.standard;
    const measured = new Map<string, { w: number; h: number }>();
    for (const part of measuredKey.split("\u0001")) {
      if (!part) continue;
      const [id, w, h] = part.split("\u0000");
      measured.set(id, { w: Number(w), h: Number(h) });
    }
    // While the custody lens is active, a card with a plate grows it BELOW it
    // (FofNode CustodyPlate, absolutely positioned so layout never moves).
    // Extend just those boxes by the shared allowance so leg markers dodge the
    // plate too. ONLY while the lens is active.
    const plate =
      layers.includes("custody") ? (CUSTODY_PLATE_ALLOWANCE[detail] ?? CUSTODY_PLATE_ALLOWANCE.standard) : 0;
    const m = new Map<string, Box>();
    for (const n of nodes) {
      if (n.type !== "fofNode") continue;
      const size = measured.get(n.id);
      const w = size?.w ?? d.w;
      const h = size?.h ?? d.h;
      m.set(n.id, {
        top: n.position.y,
        bottom: n.position.y + h + (plate && showsCustodyPlate(n.data as FoFNode) ? plate : 0),
        left: n.position.x,
        right: n.position.x + w,
      });
    }
    return m;
  }, [nodes, detail, layers, measuredKey]);

  // Feed the card boxes to the global marker placement.
  useEffect(() => {
    useLabelLayout.getState().setBoxes([...nodeBoxMap.values()]);
  }, [nodeBoxMap]);

  // Lanes for legs that would otherwise cut through a card or share a row with
  // the forward legs (backward legs detour below, blocked forward legs above).
  const routes = useMemo(() => (v2 ? {} : planLegRoutes(edges, nodeBoxMap)), [edges, nodeBoxMap, v2]);
  const nodeLabel = useMemo(() => {
    const m = new Map<string, string>();
    if (flow) for (const n of flow.nodes) m.set(n.id, n.label);
    return m;
  }, [flow]);

  // Identity-preserving decoration — see the rfNodes comment above.
  const baseRfEdges = useMemo(
    () =>
      edges.map((e) => ({
        ...e,
        ...(v2 && v2.edges[e.id] && !moved[e.source] && !moved[e.target] && !dragIds.has(e.source) && !dragIds.has(e.target)
          ? { type: "fofEdgeV2" }
          : {}),
        selected: false,
        data: {
          ...e.data,
          _route: routes[e.id],
          _v2: v2?.edges[e.id],
          _from: nodeLabel.get(e.source),
          _to: nodeLabel.get(e.target),
          _provenance: edgeProvenance.get(e.id),
          _notes: pins.get(`edge:${e.id}`),
        },
      })),
    [edges, routes, nodeLabel, edgeProvenance, pins, v2, moved, dragIds],
  );
  const rfEdges = useMemo(() => {
    if (selected?.kind !== "edge") return baseRfEdges;
    return baseRfEdges.map((e) => (e.id === selected.id ? { ...e, selected: true } : e));
  }, [baseRfEdges, selected]);

  // Throttled refit with a trailing call (see git history for the full saga):
  // fit at most ~every 450ms while ops stream, once more when quiet, with a
  // DOM-verified settle loop at the end.
  const nodeCount = flow?.nodes.length ?? 0;
  // The working panel on a new diagram fades out as the first boxes land
  // (2026-11-09): full strength before any party, gone after the fourth.
  const drawingRun = useStudio((s) => !!s.thinking?.drawing);
  const arrived = useStudio((s) => s.thinking?.parties.length ?? 0);
  const panelOpacity = nodeCount === 0 ? 1 : drawingRun && arrived < 4 ? [1, 0.7, 0.45, 0.25][arrived] : 0;
  const edgeCount = flow?.edges.length ?? 0;
  useEffect(() => {
    if (nodeCount > 0 && !firstFlowTracked) {
      firstFlowTracked = true;
      track("first_flow_rendered");
    }
  }, [nodeCount]);
  const fitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFit = useRef(0);
  // Viewport before an automatic pan-to-selection, and the viewport that pan
  // produced, so closing the editor can return the reader to where they were.
  const prePan = useRef<Viewport | null>(null);
  const autoPan = useRef<Viewport | null>(null);
  // True when the last fit clamped to the legibility floor, so the flow is WIDER
  // than the pane on purpose. The settle loop's "did it land?" check reads this:
  // without it, "not every node is inside the pane" reads as a failed fit and the
  // loop re-fits up to 12 times over ~4s, which also stomps on the user's pan.
  const floorOverflow = useRef(false);
  // Render-side twin of floorOverflow: while the diagram is cropped at the
  // floor, the Fit to screen control stays visible and shows its text label.
  const [cropped, setCropped] = useState(false);
  // Left editor strip the floor fit was shifted past, so the settle check
  // expects the flow's start at the gutter BESIDE a left-docked editor.
  const floorLeftInset = useRef(0);
  // Which axes overflow at the floor: an overflowing axis is anchored at its
  // start (left gutter / top of the band), a fitting axis is centred.
  const floorAxes = useRef({ x: false, y: false });
  const wrapRef = useRef<HTMLDivElement>(null);
  // Retry timer for a fit asked for before the cards were measured.
  const measureRetry = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Top inset: the floating layer toolbar (CanvasToolbar, top-left over the
  // pane) plus a 14px gutter, so the top row never opens under it. Measured
  // when the toolbar is on screen; when a fit runs before it has mounted (a
  // first diagram arriving), its height is reserved anyway, since a fit that
  // ignores it puts the top row under the toolbar once it appears. Focus mode
  // has no toolbar, so only the gutter.
  const topInset = useCallback((): number => {
    const pane = wrapRef.current;
    if (!pane) return 16;
    const paneRect = pane.getBoundingClientRect();
    const bar = document.querySelector<HTMLElement>("[data-fof-toolbar]");
    const barRect = bar?.offsetHeight ? bar.getBoundingClientRect() : null;
    // The hidden-steps cue (CanvasToolbar) wraps under the toolbar on a
    // narrow canvas; keep the top row clear of it too.
    // So does the one-line view hint under it.
    const cueBottom = Math.max(
      -Infinity,
      ...[...document.querySelectorAll<HTMLElement>("[data-fof-cue]")].filter((c) => c.offsetHeight).map((c) => c.getBoundingClientRect().bottom),
    );
    const inset = barRect
      ? Math.max(barRect.bottom, cueBottom) - paneRect.top + 14
      : useCanvasPrefs.getState().focusMode || !useStudio.getState().flow
        ? 0
        : isMobileNow()
          ? TOOLBAR_RESERVE.mobile
          : TOOLBAR_RESERVE.desktop;
    return Math.max(16, Math.min(inset, paneRect.height * 0.6));
  }, []);

  // Bottom inset: whatever floats over the bottom of the pane. On a phone,
  // the chat sheet's peek (plus its chips); on desktop, the PARTIES strip and
  // the zoom bar (polish: the bottom row of a tall flow opened under them).
  // Keep the diagram above the tallest of them.
  const bottomInset = useCallback((): number => {
    const pane = wrapRef.current;
    if (!pane) return 55;
    const p = pane.getBoundingClientRect();
    let top = Infinity;
    const dock = document.querySelector<HTMLElement>("[data-fof-dock]");
    if (dock?.offsetHeight) top = dock.getBoundingClientRect().top;
    for (const el of document.querySelectorAll<HTMLElement>(".fs-parties, .react-flow__controls.fof-zoom")) {
      if (el.offsetHeight) top = Math.min(top, el.getBoundingClientRect().top);
    }
    if (top === Infinity) return 55;
    const inset = p.bottom - top + 12;
    return Math.max(24, Math.min(inset, p.height * 0.5));
  }, []);

  // The part of the pane the reader can actually see (pane px): below the
  // toolbar, above the bottom legend/badge strip, and beside the editor panel
  // when something is selected (desktop side panel, or the phone bottom sheet).
  const visibleRegion = useCallback(() => {
    const pane = wrapRef.current;
    const { width, height } = pane?.getBoundingClientRect() ?? { width: 0, height: 0 };
    const top = topInset();
    const left = 0;
    let right = width;
    let bottom = height - bottomInset();
    if (useStudio.getState().selected) {
      if (isMobileNow()) {
        // MobileSheet opens at up to 62vh from the bottom.
        bottom = Math.max(top + 90, height - window.innerHeight * 0.62 - 8);
      } else {
        // The inspector: a 340px panel on the right, plus breathing room.
        right = width - Math.min(356, width * 0.58);
      }
    }
    return { left, right, top, bottom: Math.max(top + 60, bottom) };
  }, [topInset, bottomInset]);

  // The flow-space rect to keep in view for the current selection: the card
  // for a party, the step dot plus its detail card for a leg.
  const selectionRect = useCallback((): { x: number; y: number; w: number; h: number } | null => {
    const sel = useStudio.getState().selected;
    if (!sel) return null;
    if (sel.kind === "node") {
      const n = getInternalNode(sel.id);
      if (!n) return null;
      const p = n.internals.positionAbsolute;
      return { x: p.x, y: p.y, w: n.measured.width ?? 224, h: n.measured.height ?? 96 };
    }
    const dot = useLabelLayout.getState().pos[sel.id];
    if (dot) return { x: dot.x - 130, y: dot.y - 90, w: 260, h: 106 };
    const e = useStudio.getState().flow?.edges.find((x) => x.id === sel.id);
    const a = e && getInternalNode(e.source);
    const b = e && getInternalNode(e.target);
    if (!a || !b) return null;
    const x1 = Math.min(a.internals.positionAbsolute.x, b.internals.positionAbsolute.x);
    const y1 = Math.min(a.internals.positionAbsolute.y, b.internals.positionAbsolute.y);
    const x2 = Math.max(a.internals.positionAbsolute.x + (a.measured.width ?? 0), b.internals.positionAbsolute.x + (b.measured.width ?? 0));
    const y2 = Math.max(a.internals.positionAbsolute.y + (a.measured.height ?? 0), b.internals.positionAbsolute.y + (b.measured.height ?? 0));
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }, [getInternalNode]);

  // Pan (never zoom) a viewport so the selection sits inside the visible
  // region. Returns the SAME object when it is already comfortably in view, so
  // callers can skip a no-op move.
  const revealSelection = useCallback(
    (vp: Viewport): Viewport => {
      const r = selectionRect();
      if (!r) return vp;
      const reg = visibleRegion();
      const M = 20;
      const sx = r.x * vp.zoom + vp.x;
      const sy = r.y * vp.zoom + vp.y;
      const sw = r.w * vp.zoom;
      const sh = r.h * vp.zoom;
      const inX = sx >= reg.left + M && sx + sw <= reg.right - M;
      const inY = sy >= reg.top + M && sy + sh <= reg.bottom - M;
      if (inX && inY) return vp;
      let x = vp.x;
      let y = vp.y;
      if (!inX) {
        const cx = (reg.left + reg.right) / 2;
        x = sw > reg.right - reg.left - 2 * M ? reg.left + M - r.x * vp.zoom : cx - (r.x + r.w / 2) * vp.zoom;
      }
      if (!inY) {
        const cy = (reg.top + reg.bottom) / 2;
        y = sh > reg.bottom - reg.top - 2 * M ? reg.top + M - r.y * vp.zoom : cy - (r.y + r.h / 2) * vp.zoom;
      }
      return { x, y, zoom: vp.zoom };
    },
    [selectionRect, visibleRegion],
  );

  // Manual fit: measure the pane in the DOM, compute the viewport from node
  // bounds, set it directly. React Flow's own fitView() goes through its
  // internal dimension store, which stays [0,0] when the canvas mounts
  // unsized (error #004) — its promise then hangs forever and every queued
  // fit is silently dropped. setViewport() bypasses all of that.
  // The fit always frames the WHOLE diagram at the size the pane allows; an
  // open editor no longer shrinks it into a side strip. Instead, when something
  // is selected, the fitted viewport is PANNED (same zoom) so the selected
  // party or leg sits beside the editor panel (revealSelection).
  // `overview` (the Fit to screen control) may go below the reading floor to
  // show more, down to fitToScreenMinZoom (party names stay readable); every
  // automatic fit keeps the reading floor.
  const doFitRef = useRef<((opts?: { overview?: boolean; attempt?: number }) => void) | null>(null);
  const doFit = useCallback((opts?: { overview?: boolean; attempt?: number }) => {
    const overview = opts?.overview === true;
    lastFit.current = Date.now();
    if (measureRetry.current) clearTimeout(measureRetry.current);
    const el = wrapRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    if (width < 40 || height < 40) return;
    const measured = getNodes();
    if (!measured.length) return;
    // Fit only once React Flow has measured the cards: a fit computed from
    // zero or stale sizes frames the wrong box (beta QA3: a new diagram sat in
    // the top-left quarter). Retry shortly; after a few tries fit anyway so a
    // card that never renders cannot block the fit.
    const attempt = opts?.attempt ?? 0;
    const unmeasured = measured.some((n) => {
      if (n.type === "laneBand" || n.type === "timeBand" || n.hidden) return false;
      const m = getInternalNode(n.id)?.measured;
      return !m?.width || !m?.height;
    });
    if (unmeasured && attempt < 8) {
      measureRetry.current = setTimeout(() => doFitRef.current?.({ ...opts, attempt: attempt + 1 }), 90);
      return;
    }
    // Read the live viewport class at fit time — the useIsMobile hook value can
    // lag a frame behind hydration, and the fit must NOT run with stale desktop
    // math (that left the diagram clipped on the sides). matchMedia can't be stale.
    const mobile = isMobileNow();
    const top = topInset();
    // No animation under reduced motion — and none in hidden tabs, where
    // rAF-driven transitions pause and an animated fit would never land.
    const instant =
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.visibilityState === "hidden";
    // Fit to the real party nodes, not the lane bands — the bands extend well
    // past the outermost nodes, which otherwise widens the bounds, makes WIDTH
    // bind, and floats the diagram with vertical slack.
    const content = measured.filter((n) => n.type !== "laneBand" && n.type !== "timeBand");
    const bounds = getNodesBounds(content.length ? content : measured);
    // The party cards' own horizontal span (flow units), before ELK's extent,
    // the margin and the legs widen the frame; the floor fit keeps THESE on
    // screen. Replaced below by the rendered card rects once they exist.
    let cardsX = { left: bounds.x, right: bounds.x + bounds.width };
    let cardsY = { left: bounds.y, right: bounds.y + bounds.height };
    if (v2Extent.current) {
      // ELK's extent, less its own padding (the margin below frames it).
      const ex = v2Extent.current;
      const x2 = Math.max(bounds.x + bounds.width, ex.w - V2_PADDING);
      const y2 = Math.max(bounds.y + bounds.height, ex.h - V2_PADDING);
      bounds.x = Math.min(bounds.x, V2_PADDING);
      bounds.y = Math.min(bounds.y, V2_PADDING);
      bounds.width = x2 - bounds.x;
      bounds.height = y2 - bounds.y;
    }
    // Margin around the diagram. The desktop canvas is its own column beside
    // the docked chat now (rebrand #125), so the fit FILLS it: a slim margin,
    // a 2% pad and up to 1.2x (it opened at ~87% with wide empty bands, the
    // ELK padding, a 28px margin and a 5% pad all stacked up). The phone keeps
    // its tighter frame so width binds.
    const M = mobile ? 12 : 16;
    bounds.x -= M;
    bounds.y -= M;
    bounds.width += M * 2;
    bounds.height += M * 2;
    const maxZoom = mobile ? 2 : 1.2;
    const fitMinZoom = mobile ? 0.04 : 0.06;
    // getNodesBounds reports the laid-out node BOXES, but a node renders WIDER
    // than its box (long labels, the subtype chip). Measure the REAL rendered
    // span from the DOM and convert back to flow units via the current
    // viewport; the settle loop re-runs this until the rects truly fit.
    const nodeEls = [...el.querySelectorAll<HTMLElement>(".react-flow__node")];
    const cur = getViewport();
    const paneRect = el.getBoundingClientRect();
    let rendered: { left: number; right: number; top: number; bottom: number } | null = null;
    // Top of the highest leg pill (flow units): a pill above the top row of
    // cards must clear the toolbar too when a tall flow is anchored at the top.
    let pillTop = Infinity;
    if (nodeEls.length && cur.zoom > 0) {
      const rs = nodeEls.map((n) => n.getBoundingClientRect());
      rendered = {
        left: (Math.min(...rs.map((r) => r.left)) - paneRect.left - cur.x) / cur.zoom,
        right: (Math.max(...rs.map((r) => r.right)) - paneRect.left - cur.x) / cur.zoom,
        top: (Math.min(...rs.map((r) => r.top)) - paneRect.top - cur.y) / cur.zoom,
        bottom: (Math.max(...rs.map((r) => r.bottom)) - paneRect.top - cur.y) / cur.zoom,
      };
      const cs = nodeEls
        .filter((n) => !/react-flow__node-(laneBand|timeBand)\b/.test(n.className))
        .map((n) => n.getBoundingClientRect());
      if (cs.length) {
        cardsX = {
          left: (Math.min(...cs.map((r) => r.left)) - paneRect.left - cur.x) / cur.zoom,
          right: (Math.max(...cs.map((r) => r.right)) - paneRect.left - cur.x) / cur.zoom,
        };
        // Top and bottom of the cards, as left/right for keepCardsInBand.
        cardsY = {
          left: (Math.min(...cs.map((r) => r.top)) - paneRect.top - cur.y) / cur.zoom,
          right: (Math.max(...cs.map((r) => r.bottom)) - paneRect.top - cur.y) / cur.zoom,
        };
      }
    }
    // Side-routed legs (detours) can run outside the cards' span, most of all
    // in the phone's vertical layout. Include the leg paths (getBBox is in flow
    // units already) so no leg runs off the edge of the screen.
    if (rendered) {
      for (const path of el.querySelectorAll<SVGPathElement>(".react-flow__edge-path")) {
        try {
          const b = path.getBBox();
          if (!b.width && !b.height) continue;
          rendered.left = Math.min(rendered.left, b.x - 10);
          rendered.right = Math.max(rendered.right, b.x + b.width + 10);
          rendered.top = Math.min(rendered.top, b.y);
          rendered.bottom = Math.max(rendered.bottom, b.y + b.height);
        } catch {
          // A detached path has no box; the node span still applies.
        }
      }
      // Leg label pills and chips can reach past the cards and the leg
      // lines too (beta QA3: on a phone the Interac e-Transfer "Register
      // transfer" chip started off the left edge), so frame them as well.
      for (const chip of el.querySelectorAll<HTMLElement>("[data-edge-id]")) {
        const r = chip.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        pillTop = Math.min(pillTop, (r.top - paneRect.top - cur.y) / cur.zoom);
        rendered.left = Math.min(rendered.left, (r.left - paneRect.left - cur.x) / cur.zoom);
        rendered.right = Math.max(rendered.right, (r.right - paneRect.left - cur.x) / cur.zoom);
        rendered.top = Math.min(rendered.top, (r.top - paneRect.top - cur.y) / cur.zoom);
        rendered.bottom = Math.max(rendered.bottom, (r.bottom - paneRect.top - cur.y) / cur.zoom);
      }
    }
    // Legibility floor (desktop). Fitting a whole swimlane flow to the pane is
    // only useful if the result can be READ: a 6-rank flow is ~1880 flow units
    // wide, which fit-to-width solves at ~0.47 zoom — rendering the 14px node
    // title at ~6.6px, and the worst seed in the catalog at 5px. Measured across
    // all 27 seeds, no detail level rescued it (Simple only reaches 7.4px,
    // because the dial hides EDGES, not nodes, so the layout width never
    // shrinks). So never open below a zoom that keeps the title legible; a flow
    // too wide to fit at that zoom overflows and is panned instead of being
    // shrunk past reading. The user can still zoom out to the full overview by
    // hand — the ReactFlow minZoom prop (0.15) is untouched, so that gesture is
    // preserved, it just stops being the default.
    //
    // Mobile is deliberately exempt: the phone opens on the Steps list now, its
    // Map view is an opt-in glance, and forcing this floor on a 390px pane would
    // show about a quarter of the flow. The mobile branch keeps binding to width.
    // Beta 2026-09-24 lowered a fixed 0.8 to 0.55 so the whole catalog fitted
    // at 1440px, but QA3 then read big flows at ~7px (a 0.55 zoom renders 11px
    // leg labels and card descriptions at 6px). The floor now comes from the
    // smallest reading text at the current label mode (lib/diagram/legibility):
    // it lands at 10px on screen. A flow that needs less to fit whole opens at
    // the floor and is panned; Fit to screen shows more, down to its own
    // floor (fitToScreenMinZoom).
    // QA round 4: the first view must show every party card, so when the
    // cards alone do not fit at the floor it drops just far enough that they
    // do (party names stay at 10px, see cardsMinZoom); only legs and pills
    // then run past the edge.
    const detailNow = useStudio.getState().detail;
    const LEGIBLE_MIN_ZOOM = legibleMinZoom(detailNow);
    let viewport: Viewport;
    if (mobile) {
      // Phone: bind to WIDTH so the full left-to-right flow fits and never clips
      // a swimlane (getViewportForBounds fits BOTH dims, so on a short mobile
      // pane HEIGHT binds and shoves the sides off).
      let bx = bounds.x;
      let by = bounds.y;
      let bw = bounds.width;
      let bh = bounds.height;
      if (rendered) {
        bx = rendered.left - M;
        by = rendered.top - M;
        bw = rendered.right - rendered.left + M * 2;
        bh = rendered.bottom - rendered.top + M * 2;
      }
      const pad = 0.03;
      const availableHeight = Math.max(140, height - top - bottomInset() - 12);
      const zoom = Math.max(fitMinZoom, Math.min(maxZoom, (width * (1 - pad)) / bw, availableHeight / bh));
      const contentH = bh * zoom;
      const x = (width - bw * zoom) / 2 - bx * zoom;
      const y = top + Math.max(0, (availableHeight - contentH) / 2) - by * zoom;
      viewport = { x, y, zoom };
      floorOverflow.current = false;
    } else {
      // Union the rendered span with the laid-out bounds so we never fit to
      // LESS than before (covers lane bands / not-yet-rendered nodes).
      if (rendered) {
        const minX = Math.min(bounds.x, rendered.left - M);
        const minY = Math.min(bounds.y, rendered.top - M);
        const maxX = Math.max(bounds.x + bounds.width, rendered.right + M);
        const maxY = Math.max(bounds.y + bounds.height, rendered.bottom + M);
        bounds.x = minX;
        bounds.y = minY;
        bounds.width = maxX - minX;
        bounds.height = maxY - minY;
      }
      // Fit the WHOLE diagram (an open editor no longer reserves a side strip;
      // revealSelection pans to the selected element instead) into the band
      // between the top chrome and the bottom inset, then apply the
      // legibility floor: never open below a readable zoom.
      const area = { left: 0, top, width, height: Math.max(100, height - top - bottomInset()) };
      const fit = getViewportForBounds(bounds, area.width, area.height, fitMinZoom, maxZoom, 0.02);
      viewport = { x: fit.x + area.left, y: fit.y + area.top, zoom: fit.zoom };
      // Fit to screen (`overview`) has its own, lower floor: it may shrink
      // past the reading floor to show more, but never below the zoom that
      // keeps party names readable (fitToScreenMinZoom, 60% at Standard).
      // Below that it opens on the start of the flow, like the automatic fit.
      const overviewFloor = fitToScreenMinZoom(detailNow);
      const floored = overview ? fit.zoom < overviewFloor : fit.zoom < LEGIBLE_MIN_ZOOM;
      floorOverflow.current = floored;
      floorLeftInset.current = 0;
      floorAxes.current = { x: false, y: false };
      if (floored) {
        // Raise to the floor. Per axis: a side that still fits is CENTRED in the band; a
        // side that overflows is anchored at its start, the left gutter (a
        // funds flow reads left to right, so the payer stays on screen) and the
        // top of the band (the layout puts the payer and payee on top). Before,
        // both axes were pinned top-left, so a tall flow in a short band (an
        // open conversation) sat in the top-left quarter (beta QA3, g2).
        const full = area;
        const zoom = overview
          ? overviewFloor
          : Math.max(
              fit.zoom,
              zoomForCards(
                LEGIBLE_MIN_ZOOM,
                cardsMinZoom(detailNow),
                { width: cardsX.right - cardsX.left, height: cardsY.right - cardsY.left },
                full,
                2 * M * LEGIBLE_MIN_ZOOM,
              ),
            );
        const contentW = bounds.width * zoom;
        const contentH = bounds.height * zoom;
        const fitsX = contentW <= full.width;
        const fitsY = contentH <= full.height;
        floorAxes.current = { x: !fitsX, y: !fitsY };
        let x = full.left + (fitsX ? (full.width - contentW) / 2 : M * zoom) - bounds.x * zoom;
        if (!fitsX) {
          // The frame's start is often a side-routed leg or its pill, not a
          // card: parking THAT at the gutter pushed every card right, into
          // the edge beside the docked chat (final review: an 8-party Visa
          // flow opened at 80% with the Acquirer and three more parties cut
          // off under the chat card, 300px of leg detour on the left). Slide
          // left just enough to bring the last card inside the pane (this
          // measures the canvas column only, so it is left of the chat card),
          // never past the first card at the gutter: when the cards alone are
          // wider than the pane at the floor, they overflow only on the right,
          // the side the reader pans toward, and Fit to screen shows more.
          // The gutter matches the one the frame's start gets (2 margins).
          x = keepCardsInBand(x, cardsX, zoom, full, 2 * M * zoom);
        }
        let y = full.top + (fitsY ? (full.height - contentH) / 2 : M * zoom) - bounds.y * zoom;
        if (!fitsY) {
          // Same rule down the page (polish: the bottom row of a 12-step
          // Interac flow opened under the PARTIES strip): the top of the
          // diagram stays at the gutter below the toolbar, and the view rises
          // only as far as it takes to bring the last card above the bottom
          // overlays. The band already excludes the toolbar and the overlays.
          y = keepCardsInBand(
            y,
            { left: Math.min(cardsY.left, pillTop), right: cardsY.right },
            zoom,
            { left: full.top, width: full.height },
            2 * M * zoom,
          );
        }
        // Fit to screen at its floor: centre on where the money starts (the
        // party that sends step 1) on each axis that overflows, never past the
        // diagram's own edges, and let the reader pan from there.
        const flowNow = useStudio.getState().flow;
        const first = flowNow?.edges.length
          ? [...flowNow.edges].sort((a, b) => (a.ordinal ?? Infinity) - (b.ordinal ?? Infinity))[0]
          : null;
        const start = overview && first ? getInternalNode(first.source) : null;
        if (start) {
          const pos = start.internals.positionAbsolute;
          const cx = pos.x + (start.measured.width ?? 0) / 2;
          const cy = pos.y + (start.measured.height ?? 0) / 2;
          const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
          if (!fitsX) {
            x = clamp(
              full.left + full.width / 2 - cx * zoom,
              full.left + full.width - (bounds.x + bounds.width) * zoom,
              full.left - bounds.x * zoom,
            );
          }
          if (!fitsY) {
            y = clamp(
              full.top + full.height / 2 - cy * zoom,
              full.top + full.height - (bounds.y + bounds.height) * zoom,
              full.top - bounds.y * zoom,
            );
          }
        }
        viewport = { x, y, zoom };
      }
    }
    setCropped(floorOverflow.current);
    viewport = revealSelection(viewport);
    autoPan.current = null;
    void setViewport(viewport, { duration: instant ? 0 : 180 });
  }, [getNodes, getNodesBounds, setViewport, getViewport, getInternalNode, topInset, bottomInset, revealSelection]);
  useEffect(() => {
    doFitRef.current = doFit;
    return () => {
      if (measureRetry.current) clearTimeout(measureRetry.current);
    };
  }, [doFit]);

  // One-shot sequence cascade: when a NEW flow loads (static loads only — never
  // mid-stream, never reduced motion), the numbered legs draw in 1→N once, then
  // the class is pulled. Armed in an effect, deferred a frame so it isn't a
  // synchronous setState-in-effect, and guarded per flow id so it fires once.
  const armedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!flow) return;
    const id = flow.id;
    if (armedFor.current === id) return;
    // No cascade while streaming or under reduced motion — mark done so it
    // won't arm later for this flow.
    if (busy || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      armedFor.current = id;
      return;
    }
    const maxOrd = Math.min(
      flow.edges.reduce((m, e) => Math.max(m, e.ordinal ?? 0), 0),
      12,
    );
    // Mark armed INSIDE the frame callback, not before: StrictMode runs
    // setup→cleanup→setup and the cleanup cancels the first frame, so guarding
    // before scheduling would let the second setup short-circuit and never arm.
    const raf = requestAnimationFrame(() => {
      armedFor.current = id;
      setRevealing(true);
    });
    const off = setTimeout(() => setRevealing(false), maxOrd * 90 + 420 + 230);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(off);
    };
  }, [flow, busy]);

  useEffect(() => {
    if (!nodeCount) return;
    void detail;
    void viewMode; // a layout toggle (map ↔ lanes) must re-run the settle fit
    // The DOM is the only honest readback of whether a fit landed: every
    // node rect inside the pane rect. A sub-40px pane means the container
    // hasn't been measured yet — not fitted by definition.
    const fitLanded = () => {
      const pane = wrapRef.current;
      if (!pane) return true;
      const p = pane.getBoundingClientRect();
      if (p.width < 40 || p.height < 40) return false;
      // Revealing a selection may pan part of the diagram out on purpose.
      if (useStudio.getState().selected) return true;
      const rects = [...pane.querySelectorAll(".react-flow__node")].map((n) =>
        n.getBoundingClientRect(),
      );
      if (!rects.length) return true;
      // The cards must clear the floating layer toolbar, not just the pane's
      // top edge: a fit computed on stale sizes could leave the top row under
      // the toolbar and still pass a pane-edge test, so it was never redone.
      // Lane and time bands run past the cards on purpose and are skipped.
      const cardTop = Math.min(
        ...[...pane.querySelectorAll(".react-flow__node")]
          .filter((n) => !/react-flow__node-(laneBand|timeBand)\b/.test(n.className))
          .map((n) => n.getBoundingClientRect().top),
      );
      const bandTop = p.top + topInset() - 14;
      if (Number.isFinite(cardTop) && cardTop < bandTop - 4) return false;
      // At the legibility floor the flow is wider than the pane BY DESIGN, so
      // horizontal containment is the wrong question — asking it would spin the
      // loop to its 12-attempt ceiling and repeatedly reset the viewport out
      // from under a user who is panning. What must hold there is that the fit
      // landed vertically and the flow's START is parked at the left gutter;
      // the tail is reached by panning.
      // Per axis: an overflowing side must have its start parked at the
      // gutter (left, or the top of the band); a side that fits must fit.
      if (floorOverflow.current) {
        const left = Math.min(...rects.map((r) => r.left));
        const top = Math.min(...rects.map((r) => r.top));
        // x: no card starts left of the pane, and either the first card is
        // parked at the gutter (the cards overflow right) or, when only legs
        // overflow, every card is inside (doFit slid them in off a leg detour).
        const xOk = floorAxes.current.x
          ? left >= p.left - 4 &&
            (left <= p.left + 96 + floorLeftInset.current || rects.every((r) => r.right <= p.right + 4))
          : rects.every((r) => r.left >= p.left - 4 && r.right <= p.right + 4);
        const yOk = floorAxes.current.y
          ? top >= p.top - 4 &&
            (top <= p.top + topInset() + 96 || rects.every((r) => r.bottom <= p.bottom + 4))
          : rects.every((r) => r.top >= p.top - 4 && r.bottom <= p.bottom + 4);
        return xOk && yOk;
      }
      return rects.every(
        (r) =>
          r.left >= p.left - 4 &&
          r.right <= p.right + 4 &&
          r.top >= p.top - 4 &&
          r.bottom <= p.bottom + 4,
      );
    };
    // Settle loop for quiet moments: fit, wait out the animation plus a
    // measurement beat, verify in the DOM, repeat until the diagram truly
    // sits inside the pane (cold restores and detail relayouts both produce
    // fits computed on stale bounds).
    const settleFit = (attempt = 0) => {
      doFit();
      fitTimer.current = setTimeout(() => {
        if (!fitLanded() && attempt < 12) settleFit(attempt + 1);
      }, 350);
    };
    // Throttle OR trail — never both, or every idle change double-fits and
    // the animation visibly restarts.
    if (!busy) {
      if (fitTimer.current) clearTimeout(fitTimer.current);
      fitTimer.current = setTimeout(() => settleFit(), 200);
    } else if (Date.now() - lastFit.current > 450) {
      doFit();
    } else {
      if (fitTimer.current) clearTimeout(fitTimer.current);
      fitTimer.current = setTimeout(() => doFit(), 160);
    }
    return () => {
      if (fitTimer.current) clearTimeout(fitTimer.current);
    };
  }, [nodeCount, edgeCount, detail, viewMode, layers, hideOtherLayers, isMobile, narrowCanvas, doFit, topInset, busy, v2]);


  // Refit when the canvas itself resizes (chat dock toggling, window resize).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      // A desktop sidebar can leave a phone-sized canvas. Stack unsaved nodes
      // vertically in that space while preserving manually positioned parties.
      setNarrowCanvas(el.getBoundingClientRect().width < 640);
      clearTimeout(t);
      t = setTimeout(() => {
        if (useStudio.getState().flow) doFit();
      }, 180);
    });
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [doFit]);

  // Refit when the chrome over the top of the canvas mounts or changes size:
  // the layer toolbar appearing (Steps -> View map on a phone) or the
  // hidden-steps cue appearing or wrapping under it. A fit made before they
  // existed reserved only the toolbar, so the top row opened under the cue
  // (2026-10-03 QA: shared flow -> Open in the studio -> View map at 320px).
  // CanvasToolbar announces its row's size (fof:top-chrome); topInset then
  // measures the cue. Only refits when a card actually sits under that
  // chrome, so a reader's own pan or a selection reveal is left alone.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onTopChrome = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const st = useStudio.getState();
        const pane = wrapRef.current;
        if (!pane || !st.flow || st.busy || st.selected) return;
        const chrome = [...document.querySelectorAll<HTMLElement>("[data-fof-toolbar], [data-fof-cue]")]
          .filter((c) => c.offsetHeight)
          .map((c) => c.getBoundingClientRect());
        const covered = [...pane.querySelectorAll<HTMLElement>(".react-flow__node")]
          .filter((n) => !/react-flow__node-(laneBand|timeBand)\b/.test(n.className))
          .map((n) => n.getBoundingClientRect())
          .some((r) => chrome.some((c) => r.left < c.right && c.left < r.right && r.top < c.bottom + 4 && c.top < r.bottom));
        if (covered) doFit();
      }, 120);
    };
    window.addEventListener("fof:top-chrome", onTopChrome);
    return () => {
      clearTimeout(t);
      window.removeEventListener("fof:top-chrome", onTopChrome);
    };
  }, [doFit]);

  // Refit when the chrome around the canvas changes: the chat panel is
  // collapsed to its rail, restored or moved to the other side, the prompt
  // bar is minimized or restored, or focus mode hides every piece of UI.
  // The column resize is usually caught by the ResizeObserver above too;
  // this refits once the 0.2s column transition has settled, so the fit
  // always measures the final canvas width (beta QA3: no refit on hiding
  // panels). The Key popover is transient and never refits.
  const promptMin = useCanvasPrefs((s) => s.promptMin);
  const chatDock = useChatDock();
  // Desktop chat collapsed to its rail: the canvas carries the narration pill.
  const chatRail = !isMobile && chatDock.collapsed;
  const chromeKey = `${promptMin}:${focusMode}:${chatDock.side}:${chatDock.collapsed}`;
  const chromeSeen = useRef(chromeKey);
  useEffect(() => {
    if (chromeSeen.current === chromeKey) return;
    chromeSeen.current = chromeKey;
    const t = setTimeout(() => {
      if (useStudio.getState().flow && !useStudio.getState().busy) doFit();
    }, 260);
    return () => clearTimeout(t);
  }, [chromeKey, doFit]);

  // Opening or closing the desktop Steps panel changes the canvas width. The
  // resize observer above usually catches it, but refit explicitly once the
  // panel has laid out so the view (and any selection reveal) always follows
  // the new width. The legibility floor still applies: a flow too wide for
  // the narrower pane keeps its start pinned, and the Fit to screen control
  // then shows its label so the whole-diagram view is one click away.
  const stepsOpen = useStepsPanelOpen();
  const stepsSeen = useRef(stepsOpen);
  useEffect(() => {
    if (stepsSeen.current === stepsOpen) return;
    stepsSeen.current = stepsOpen;
    const t = setTimeout(() => {
      if (useStudio.getState().flow && !useStudio.getState().busy) doFit();
    }, 220);
    return () => clearTimeout(t);
  }, [stepsOpen, doFit]);

  // Opening or closing the chat sidebar changes the pane width too. Refit once
  // the sidebar has laid out (beta 2026-09-24: the diagram kept its old frame
  // and the right-hand parties slid off screen when chat opened).
  const chatOpenNow = useStudio((s) => s.chatOpen);
  const chatSeen = useRef(chatOpenNow);
  useEffect(() => {
    if (chatSeen.current === chatOpenNow) return;
    chatSeen.current = chatOpenNow;
    // A toggle caused by inspecting (selecting closes the chat; Ask opens it)
    // must not refit: that re-zoomed the canvas on every click (beta 2 LOW).
    // A real pane resize is still caught by the ResizeObserver above.
    if (useStudio.getState().selected) return;
    const t = setTimeout(() => {
      if (useStudio.getState().flow && !useStudio.getState().busy) doFit();
    }, 240);
    return () => clearTimeout(t);
  }, [chatOpenNow, doFit]);

  // Opening the editor on a party or leg PANS to it (same zoom) so it sits
  // beside the panel, instead of re-fitting the whole diagram into a narrower
  // strip. Closing the editor pans back to where the reader was, unless they
  // moved the canvas themselves in between. Keyed by kind:id so re-renders of
  // the same selection never move the view.
  const selectionKey = selected ? `${selected.kind}:${selected.id}` : "";
  useEffect(() => {
    if (busy || !useStudio.getState().flow) return;
    const t = setTimeout(() => {
      const instant = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const cur = getViewport();
      if (!selectionKey) {
        const auto = autoPan.current;
        const before = prePan.current;
        autoPan.current = null;
        prePan.current = null;
        if (
          auto &&
          before &&
          Math.abs(cur.x - auto.x) < 1 &&
          Math.abs(cur.y - auto.y) < 1 &&
          Math.abs(cur.zoom - auto.zoom) < 0.001
        ) {
          void setViewport(before, { duration: instant ? 0 : 220 });
        }
        return;
      }
      const next = revealSelection(cur);
      if (next === cur) return;
      if (!prePan.current) prePan.current = cur;
      autoPan.current = next;
      void setViewport(next, { duration: instant ? 0 : 220 });
    }, 60);
    return () => clearTimeout(t);
  }, [selectionKey, editorSide, busy, getViewport, setViewport, revealSelection]);

  return (
    <div
      ref={wrapRef}
      className={`h-full w-full ${revealing ? "fof-reveal" : ""}`}
    >
      <ReactFlow
        nodes={displayNodes}
        nodesDraggable={!busy && !isMobile && viewMode === "map"}
        nodesConnectable={!busy}
        edgesReconnectable={!busy}
        deleteKeyCode={null}
        // One Tab stop per party: the inner labelled role=button in FofNodeView
        // is the stop (and pans itself into view on focus); React Flow's
        // wrapper would otherwise add a second, unlabelled-by-design stop.
        nodesFocusable={false}
        onNodesChange={(changes) => {
          const positions = changes.filter((c) => c.type === "position" && c.dragging);
          if (!positions.length) return;
          const updated = applyNodeChanges(positions, displayNodes);
          setDragPositions(Object.fromEntries(updated.filter((n) => positions.some((c) => "id" in c && c.id === n.id)).map((n) => [n.id, n.position])));
        }}
        onConnect={(c) => { if (c.source && c.target) useStudio.getState().connectParties(c.source, c.target); }}
        onReconnect={(edge, c) => { if (c.source && c.target && c.source !== c.target) useStudio.getState().editEdge(edge.id, { source: c.source, target: c.target }); }}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        minZoom={isMobile ? 0.05 : 0.15}
        // Board-ready exhibit: no third-party watermark on a client surface.
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => {
          if (n.type === "fofNode") select({ kind: "node", id: n.id });
        }}
        onEdgeClick={(_, e) => {
          // A dimmed leg (outside the active lens / legend focus) is context, not
          // a tap target — the chip already drops pointer-events, this closes the
          // edge-path click hole so the focused story stays the thing you select.
          if ((e.data as { _dimmed?: boolean } | undefined)?._dimmed) return;
          select({ kind: "edge", id: e.id });
        }}
        onPaneClick={() => {
          select(null);
          useCanvasPrefs.getState().setOpenPin(null);
        }}
        // Hovering a leg's LINE reveals its detail card, same as the dot.
        onEdgeMouseEnter={(_, e) => {
          if (!(e.data as { _dimmed?: boolean } | undefined)?._dimmed) useCanvasPrefs.getState().setHoveredEdge(e.id);
        }}
        onEdgeMouseLeave={() => useCanvasPrefs.getState().setHoveredEdge(null)}
        onNodeDragStop={(_, n) => {
          if (v2 && flow) {
            const id = flow.id;
            setV2Moved((prev) => ({ flowId: id, pos: { ...(prev.flowId === id ? prev.pos : {}), [n.id]: n.position } }));
          } else setNodePosition(n.id, n.position);
          setDragPositions({});
        }}
        style={{ background: "transparent" }}
      >
        {/* Graphite light: a fine dot grid. Charcoal dark: a faint line grid. */}
        {/* Look v2: a quiet dot grid in both themes (--grid flips). */}
        <Background variant={BackgroundVariant.Dots} color="var(--grid)" gap={20} size={2} />
        {flow && !focusMode && (showZoom || cropped) && (
          // Off by default (2026-11-09, a lighter first view): turned on from
          // the ⋯ menu, and always shown while the diagram is cropped so the
          // fit button is there when it is needed.
          // Our own fit button replaces React Flow's: it frames the whole
          // diagram down to fitToScreenMinZoom (readable party names), and
          // it is labelled. While the
          // flow is cropped at the floor the cluster stays visible (it is
          // otherwise hover-only on desktop) and the button shows its text.
          <Controls
            position="bottom-right"
            orientation="horizontal"
            showZoom={false}
            showInteractive={false}
            showFitView={false}
            aria-label="Zoom"
            className={`fof-zoom ${cropped ? "fof-controls-cropped" : ""}`}
          >
            <ControlButton onClick={() => void zoomOut({ duration: 160 })} title="Zoom out" aria-label="Zoom out">
              <Minus size={16} strokeWidth={1.6} aria-hidden />
            </ControlButton>
            <ZoomValue />
            <ControlButton onClick={() => void zoomIn({ duration: 160 })} title="Zoom in" aria-label="Zoom in">
              <Plus size={16} strokeWidth={1.6} aria-hidden />
            </ControlButton>
            <span aria-hidden className="fof-zoom-sep" />
            <ControlButton
              onClick={() => doFit({ overview: true })}
              title={
                cropped
                  ? "Fit to screen: as much of the diagram as stays readable; drag to see the rest"
                  : "Fit to screen: show the whole diagram"
              }
              aria-label="Fit to screen"
              className="fof-fit-button"
            >
              <Maximize2 size={16} strokeWidth={1.6} aria-hidden />
              {cropped && <span className="fof-fit-label">Fit to screen</span>}
            </ControlButton>
            {Object.keys(moved).length > 0 && (
              // Layout v2: moved cards snap back to the auto layout.
              <ControlButton
                onClick={() => {
                  setV2Moved({ pos: {} });
                  setTimeout(() => doFit({ overview: true }), 60);
                }}
                title="Tidy layout: put moved boxes back in the auto layout"
                aria-label="Tidy layout"
                className="fof-tidy-button"
                data-testid="tidy-layout"
              >
                <LayoutGrid size={16} strokeWidth={1.6} aria-hidden />
              </ControlButton>
            )}
          </Controls>
        )}
      </ReactFlow>

      {/* Guided walkthrough caption: the current leg's number, who-to-whom, and
          its plain-English description, with Back / Next / Done. The canvas
          behind it spotlights just this leg (buildEdges focus). Bottom-center so
          it never fights the legend (bottom-left) or the toolbar (top-right). */}
      {walkLeg && (
        <div className="absolute inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 mx-auto w-[min(30rem,calc(100%-1.5rem))] sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-16 sm:-translate-x-1/2">
          <div
            className="fof-hint-in rounded-xl border border-[var(--line)] bg-[var(--surface)]/97 px-4 py-3 shadow-lg"
            // Phones: swipe the card left for the next step, right to go back.
            onTouchStart={(e) => {
              walkSwipe.current = e.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(e) => {
              const start = walkSwipe.current;
              walkSwipe.current = null;
              const end = e.changedTouches[0]?.clientX;
              if (start == null || end == null) return;
              const dx = end - start;
              if (dx <= -40) stepWalk(1);
              else if (dx >= 40 && (walkStep ?? 0) > 0) stepWalk(-1);
            }}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--mute)]">
                Step {(walkStep ?? 0) + 1} of {walkLegs.length}
              </span>
              <button
                type="button"
                onClick={endWalk}
                aria-label="End walkthrough"
                className="min-h-8 min-w-8 rounded px-1 text-[18px] leading-none text-[var(--mute)] hover:text-[var(--ink)] sm:min-h-0 sm:min-w-0 sm:text-[13px]"
              >
                ×
              </button>
            </div>
            <p className="text-[13.5px] font-semibold leading-tight text-[var(--ink)]">
              {flow?.nodes.find((n) => n.id === walkLeg.source)?.label ?? walkLeg.source}
              <span className="mx-1 text-[var(--mute)]">→</span>
              {flow?.nodes.find((n) => n.id === walkLeg.target)?.label ?? walkLeg.target}
            </p>
            {walkLeg.label && (
              <p className="mt-0.5 text-[12px] font-medium text-[var(--mute)]">{walkLeg.label}</p>
            )}
            {walkLeg.description && (
              <p className="mt-1 text-[12.5px] leading-snug text-[var(--ink-2)]">{walkLeg.description}</p>
            )}
            {/* Where it sits: the custody read for a leg touching a treasury
                node — did value actually move, and where does it rest now?
                Factual per leg kind (see the walkCustodyLine memo). */}
            {walkCustodyLine && (
              <p className="mt-1 text-[12px] font-medium leading-snug text-[var(--red-text)]">
                {walkCustodyLine}
              </p>
            )}
            <div className="mt-2 flex items-center justify-between">
              <span className="text-[10.5px] text-[var(--mute)]">
                {walkLeg.rail}
                {walkLeg.timing ? ` · ${walkLeg.timing}` : ""}
              </span>
              <span className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => stepWalk(-1)}
                  disabled={(walkStep ?? 0) === 0}
                  className="min-h-10 rounded-md border border-[var(--line)] px-3.5 py-1 text-[13px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-0 sm:px-2.5 sm:text-[11.5px]"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => stepWalk(1)}
                  className="min-h-10 rounded-md bg-[var(--go-bg)] px-4 py-1 text-[13px] font-semibold text-[var(--go-text)] hover:bg-[var(--go-bg-hover)] sm:min-h-0 sm:px-2.5 sm:text-[11.5px]"
                >
                  {(walkStep ?? 0) === walkLegs.length - 1 ? "Done" : "Next"}
                </button>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Live generation, nothing on the canvas yet: a blank pane reads as
          broken on a screen share, so show the live phase. A generate turn can
          spend 60-90s thinking before the first leg lands, so the copy is
          live narration (lib/thinking/narration.ts, driven by the stream's own
          ops and status events) instead of a single static label that would
          read as a hung request. The first op
          flips nodeCount > 0 and this clears itself, handing off to the
          assembling diagram. The spinner + dots are neutralized under
          prefers-reduced-motion by the global rule in globals.css, leaving a
          calm static state. */}
      {busy && panelOpacity > 0 && (
        <div
          className="pointer-events-none absolute inset-0 z-10 grid place-items-center transition-opacity duration-500"
          style={{ opacity: panelOpacity }}
        >
          {/* Faint role-grid bands so a long silent stretch before the first
              party reads as a diagram on its way, not a blank page. */}
          {nodeCount === 0 && <RoleGridSkeleton />}
          {/* Narration only; the live region is ThinkingAnnouncer (Studio). */}
          <div className="relative">
            <GenerationProgress />
          </div>
        </div>
      )}
      {/* Parties are landing but the chat panel (which carries the full
          narration) is collapsed to its rail: keep a quiet pill on the canvas. */}
      {busy && panelOpacity === 0 && chatRail && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 z-10 flex justify-center px-4">
          <ThinkingPill />
        </div>
      )}

    </div>
  );
}

/** Live zoom readout for the zoom toolbar. */
function ZoomValue() {
  const zoom = useStore((st) => st.transform[2]);
  return <span className="fof-zoom-value" aria-live="off">{Math.round(zoom * 100)}%</span>;
}

export function FlowCanvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}

/**
 * Focus pill: the always-visible way out of a dim the viewer did not set with
 * the lens control (the AI's fine colour focus via edgeFilter, or a glossary
 * deep-link landing via arrivalFocus). The lens needs no pill: its own control
 * (legend Follow row / mobile segments) shows the active state. One click
 * clears exactly the active source; arrival wins over filter, matching the dim
 * priority in the canvas focus memo.
 *
 * Returns ONLY the pill; positioning is owned by the shared bottom-center
 * stack in Studio (CanvasBottomStack), so it rides ABOVE the persistent
 * ProvenanceBadge with an automatic gap instead of the old in-canvas bottom-4
 * placement that drew it underneath the badge (same slot, lower z) and let the
 * badge intercept clicks on the clear button. The stack also handles the
 * mobile lift clear of the summon-chat FAB.
 *
 * During an active walkthrough the pill renders nothing on every viewport: the
 * caption card carries its own labeled exits (the x, Done, and Esc), and the
 * card sits at bottom-16, exactly where a stacked pill above the badge would
 * land. Ending the walk reveals the pill again if a filter or arrival focus
 * is still dimming the canvas.
 */
export function FocusPill() {
  const flow = useStudio((s) => s.flow);
  const detail = useStudio((s) => s.detail);
  const walkStep = useStudio((s) => s.walkStep);
  const arrivalFocus = useStudio((s) => s.arrivalFocus);
  const edgeFilter = useStudio((s) => s.edgeFilter);
  const setArrivalFocus = useStudio((s) => s.setArrivalFocus);
  const setEdgeFilter = useStudio((s) => s.setEdgeFilter);

  // Same derivation as CanvasInner / StepView: a walk is active only while the
  // step index points at a real, detail-visible leg.
  const walkLegCount = useMemo(
    () => (flow ? visibleEdges(flow, detail, null).length : 0),
    [flow, detail],
  );
  const walking = walkStep !== null && walkStep >= 0 && walkStep < walkLegCount;

  const focusPill = useMemo(() => {
    if (arrivalFocus) {
      let label = "one element";
      if (flow) {
        if (arrivalFocus.kind === "node") {
          label = flow.nodes.find((n) => n.id === arrivalFocus.id)?.label ?? label;
        } else {
          const e = flow.edges.find((x) => x.id === arrivalFocus.id);
          label = e?.label || (e?.ordinal != null ? `leg ${e.ordinal}` : label);
        }
      }
      return { label, clear: () => setArrivalFocus(null) };
    }
    if (edgeFilter) {
      return {
        label: EDGE_FILTER_LABELS[edgeFilter] ?? `${edgeFilter} legs`,
        clear: () => setEdgeFilter(null),
      };
    }
    return null;
  }, [arrivalFocus, edgeFilter, flow, setArrivalFocus, setEdgeFilter]);

  if (!flow || !focusPill || walking) return null;

  return (
    <button
      type="button"
      onClick={focusPill.clear}
      aria-label={`Clear focus on ${focusPill.label} and show the whole flow`}
      title="Clear this focus and show the whole flow"
      className="fof-hint-in pointer-events-auto flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--line)] bg-[var(--surface)]/95 px-3 py-1.5 text-[11px] font-semibold text-[var(--ink)] shadow-sm transition-colors hover:border-[var(--ink-2)] hover:text-[var(--ink-2)]"
    >
      <span>Focused: {focusPill.label}</span>
      <span aria-hidden className="text-[var(--mute)]">
        ×
      </span>
    </button>
  );
}
