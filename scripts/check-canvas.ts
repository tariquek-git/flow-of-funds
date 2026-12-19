/**
 * Canvas legibility gate: leg routing lanes, step-dot placement and the export
 * step list. Pure (no DOM): paths are rebuilt with the same helpers the canvas
 * uses and sampled as polylines, so the whole catalog can be checked for
 * "a step dot never sits on a card, and never on another dot".
 *
 * Run: pnpm exec tsx scripts/check-canvas.ts   (also part of `pnpm test`)
 */
import assert from "node:assert/strict";
import { getSmoothStepPath, Position } from "@xyflow/react";
import { DIMS, edgeInFocus, layoutFlow, layoutFlowLanes, layoutFlowTimeline, layoutLegs, visibleEdges } from "../src/lib/diagram/layout";
import {
  candidateTs,
  crossings,
  detourPath,
  detourPoints,
  DETOUR_GAP,
  DETOUR_LANE_STEP,
  smoothStepPoints,
  parallelOffset,
  placeLabels,
  planLegRoutes,
  type Box,
  type LabelSpec,
} from "../src/lib/diagram/routing";
import { exhibitSteps } from "../src/lib/export/exhibit";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
  }
}

// ─── routing unit checks ────────────────────────────────────────────────────
{
  const boxes = new Map<string, Box>([
    ["a", { left: 0, right: 200, top: 0, bottom: 100 }],
    ["b", { left: 280, right: 480, top: 0, bottom: 100 }],
    ["c", { left: 560, right: 760, top: 0, bottom: 100 }],
    ["d", { left: 280, right: 480, top: 300, bottom: 400 }],
  ]);
  const r = planLegRoutes(
    [
      { id: "fwd", source: "a", target: "b", ordinal: 1 },
      { id: "fwd2", source: "a", target: "b", ordinal: 2 },
      { id: "back", source: "b", target: "a", ordinal: 3 },
      { id: "back2", source: "c", target: "a", ordinal: 4 },
      { id: "skip", source: "a", target: "c", ordinal: 5 },
      { id: "down", source: "a", target: "d", ordinal: 6 },
    ],
    boxes,
  );
  check("routing: forward neighbour stays direct", r.fwd.kind === "direct");
  check("routing: same-pair legs are split in parallel", r.fwd.kind === "direct" && r.fwd.of === 2 && parallelOffset(r.fwd) !== parallelOffset(r.fwd2));
  check("routing: backward leg on a shared row gets its own lane below", r.back.kind === "detour" && r.back.side === "below");
  check(
    "routing: overlapping backward legs never share a lane",
    r.back.kind === "detour" && r.back2.kind === "detour" && r.back.lane !== r.back2.lane,
  );
  check("routing: forward leg that would cut through a card detours above", r.skip.kind === "detour" && r.skip.side === "above");
  check("routing: leg to another row stays direct", r.down.kind === "direct");
  const d = r.back.kind === "detour" ? detourPath(280, 50, 200, 50, r.back) : "";
  const ys = [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]));
  check("routing: below-detour runs under both cards", Math.max(...ys) > 100, d);
}

// ─── placement unit checks ──────────────────────────────────────────────────
{
  const boxes: Box[] = [
    { left: 0, right: 200, top: 0, bottom: 100 },
    { left: 280, right: 480, top: 0, bottom: 100 },
  ];
  // Two legs across the same 80-unit gap, identical paths: dots must split.
  const line = (y: number) => candidateTs(0.5).map((t) => ({ x: 200 + 80 * t, y }));
  const pos = placeLabels(
    {
      one: { order: 1, cands: line(50), w: 30, h: 30 },
      two: { order: 2, cands: line(50), w: 30, h: 30 },
    },
    boxes,
  );
  check("placement: dots on a shared path do not overlap", Math.abs(pos.one.x - pos.two.x) >= 30 || Math.abs(pos.one.y - pos.two.y) >= 30, JSON.stringify(pos));
  // A 220-wide chip cannot fit in an 80 gap on its path; off-path it must clear the cards.
  const chip = placeLabels({ c: { order: 1, cands: line(50), w: 220, h: 24, offPath: true } }, boxes).c;
  const clear = boxes.every((b) => chip.y - 12 >= b.bottom || chip.y + 12 <= b.top || chip.x + 110 <= b.left || chip.x - 110 >= b.right);
  check("placement: a wide chip steps off its path rather than onto a card", clear, JSON.stringify(chip));
}

// ─── export step list ───────────────────────────────────────────────────────
{
  const flow = FLOW_CATALOG["interac-etransfer"];
  const rendered = [...flow.edges].reverse().map((e) => ({ id: e.id, dimmed: false }));
  const steps = exhibitSteps(flow, rendered);
  check("export: one step row per rendered leg", steps.length === flow.edges.length);
  const ords = steps.map((s) => s.ordinal ?? Infinity);
  check("export: steps listed in step order", ords.every((o, i) => i === 0 || o >= ords[i - 1]), ords.join(","));
  check("export: each row names who pays whom", steps.every((s) => s.detail.includes("→")));
}

// ─── catalog gate: no dot on a card, no dot on a dot ────────────────────────
function pathPoints(d: string): Array<{ x: number; y: number }> {
  return [...d.matchAll(/(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
}
function sample(pts: Array<{ x: number; y: number }>, t: number) {
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    seg.push(l);
    total += l;
  }
  let want = total * t;
  for (let i = 0; i < seg.length; i++) {
    if (want <= seg[i] || i === seg.length - 1) {
      const f = seg[i] ? Math.min(1, want / seg[i]) : 0;
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f };
    }
    want -= seg[i];
  }
  return pts[0];
}

const DOT = 30; // conservative: the 20px dot + 4px room FofEdge reports fits well inside this
const layouts = {
  map: (f: FlowOfFunds) => layoutFlow({ ...f, swimlanes: [] }, "standard"),
  lanes: (f: FlowOfFunds) => layoutFlowLanes(f, "standard"),
  timeline: (f: FlowOfFunds) => layoutFlowTimeline(f, "standard"),
};
let checkedFlows = 0;
let crossBefore = 0;
let crossAfter = 0;
for (const [seed, flow] of Object.entries(FLOW_CATALOG)) {
  for (const [view, layout] of Object.entries(layouts)) {
    const { nodes, edges } = layout(flow);
    const d = DIMS.standard;
    const boxes = new Map<string, Box>();
    for (const n of nodes) {
      if (n.type !== "fofNode") continue;
      boxes.set(n.id, { left: n.position.x, right: n.position.x + d.w, top: n.position.y, bottom: n.position.y + d.h });
    }
    const legs = edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ordinal: (e.data as { ordinal?: number }).ordinal }));
    const routes = planLegRoutes(legs, boxes);
    const specs: Record<string, LabelSpec> = {};
    for (const leg of legs) {
      const s = boxes.get(leg.source);
      const t = boxes.get(leg.target);
      if (!s || !t) continue;
      const sx = s.right;
      const sy = (s.top + s.bottom) / 2;
      const tx = t.left;
      const ty = (t.top + t.bottom) / 2;
      const route = routes[leg.id];
      const off = parallelOffset(route);
      const path =
        route?.kind === "detour"
          ? detourPath(sx, sy, tx, ty, route)
          : getSmoothStepPath({ sourceX: sx, sourceY: sy + off, sourcePosition: Position.Right, targetX: tx, targetY: ty + off, targetPosition: Position.Left, borderRadius: 8 })[0];
      const pts = pathPoints(path);
      const skip = new Set([leg.source, leg.target]);
      crossBefore += crossings(smoothStepPoints(sx, sy, tx, ty), boxes, skip);
      if (route?.kind === "detour") {
        const laneY =
          route.side === "below"
            ? Math.max(sy, ty) + route.clear + DETOUR_GAP + route.lane * DETOUR_LANE_STEP
            : Math.min(sy, ty) - route.clear - DETOUR_GAP - route.lane * DETOUR_LANE_STEP;
        crossAfter += crossings(detourPoints(sx, sy, tx, ty, laneY), boxes, skip);
      } else {
        crossAfter += crossings(smoothStepPoints(sx, sy, tx, ty), boxes, skip);
      }
      specs[leg.id] = { order: leg.ordinal ?? 999, cands: candidateTs(0.5).map((tt) => sample(pts, tt)), w: DOT, h: DOT };
    }
    const pos = placeLabels(specs, [...boxes.values()]);
    const ids = Object.keys(pos);
    for (const id of ids) {
      const p = pos[id];
      const onCard = [...boxes.entries()].find(
        ([, b]) => p.x + DOT / 2 > b.left && p.x - DOT / 2 < b.right && p.y + DOT / 2 > b.top && p.y - DOT / 2 < b.bottom,
      );
      check(`catalog ${seed}/${view}: dot ${id} clear of cards`, !onCard, onCard ? `on ${onCard[0]}` : "");
    }
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = pos[ids[i]];
        const b = pos[ids[j]];
        check(
          `catalog ${seed}/${view}: dots ${ids[i]} and ${ids[j]} do not overlap`,
          Math.abs(a.x - b.x) >= DOT || Math.abs(a.y - b.y) >= DOT,
        );
      }
    }
    checkedFlows++;
  }
}

assert.ok(checkedFlows > 0, "catalog gate ran");
check(
  "catalog: lane routing never draws more legs through cards than plain smooth-step",
  crossAfter <= crossBefore,
  `${crossAfter} vs ${crossBefore}`,
);
console.log(`Leg-through-card crossings across the catalog: ${crossBefore} before lanes, ${crossAfter} after.`);
// Stable positions (QA 2026-10-07): the phone Settlement lens re-laid one
// column into two because the card layout was fed only the lens's own legs.
// The layout input must be the same for every lens: the full detail-level legs.
{
  let withHiddenLegs = 0;
  for (const [seed, flow] of Object.entries(FLOW_CATALOG)) {
    for (const detail of ["overview", "standard", "full"] as const) {
      const legs = layoutLegs(flow, detail);
      check(`layout legs ${seed}/${detail}: same for every lens`, legs.length === visibleEdges(flow, detail, null).length);
    }
    // A lens that isolates only its own story would feed the layout fewer legs.
    const settlementOnly = flow.edges.filter((e) => edgeInFocus(e, "settlement", null));
    if (settlementOnly.length && settlementOnly.length < flow.edges.length) withHiddenLegs++;
    check(`layout legs ${seed}: full set under the Settlement lens`, layoutLegs(flow, "standard").length === flow.edges.length);
  }
  check("layout legs: the gate covers flows where a lens hides legs", withHiddenLegs > 0);
}
if (failures) {
  console.error(`${failures} canvas check(s) failed.`);
  process.exit(1);
}
console.log(`Canvas checks passed (${checkedFlows} catalog layouts).`);
