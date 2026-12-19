/**
 * Leg routing + label placement for the diagram canvas. Pure (no DOM, no React)
 * so both halves are unit-testable in scripts/check-canvas.ts.
 *
 * Two jobs:
 *  1. planLegRoutes: decide HOW each leg is drawn. Most legs are a plain
 *     smooth-step between the source's right handle and the target's left
 *     handle. Two cases used to draw straight through cards or on top of other
 *     legs, and get their own lane instead:
 *       - a BACKWARD leg (target sits left of the source on the same row) is
 *         routed in a lane BELOW both cards, so it never shares a row with the
 *         forward legs it answers;
 *       - a FORWARD leg whose straight run would cross another card on the same
 *         row detours in a lane ABOVE the row.
 *     Stacked detours get increasing lane indexes so they never coincide, and
 *     same-direction legs between the same pair (auth + settlement, say) get a
 *     small parallel offset so neither hides the other.
 *  2. placeLabels: a global, greedy, zoom-independent placement for the leg
 *     markers (numbered dots, or full chips when labels are on). Every marker
 *     offers candidate points sampled ALONG its own rendered path; markers are
 *     placed in step order, each taking the first candidate that clears every
 *     card and every marker already placed. Everything is in flow units (the
 *     markers live inside the viewport transform), so no zoom is assumed, and
 *     the whole set is re-solved whenever any marker, card or size changes.
 */

export type Box = { top: number; bottom: number; left: number; right: number };

export type LegRoute =
  | { kind: "direct"; parallel: number; of: number }
  | { kind: "detour"; side: "above" | "below"; lane: number; clear: number };

type LegRef = { id: string; source: string; target: string; ordinal?: number };

/** Vertical distance between the card edge and the first detour lane. */
export const DETOUR_GAP = 26;
/** Vertical spacing between stacked detour lanes. */
export const DETOUR_LANE_STEP = 16;
/** Parallel offset (flow units) between same-direction legs of one pair. */
export const PARALLEL_STEP = 9;

type Pt = { x: number; y: number };

/** How many cards (other than the leg's own ends) an orthogonal polyline cuts. */
export function crossings(pts: Pt[], boxes: Map<string, Box>, skip: Set<string>): number {
  let n = 0;
  for (const [id, b] of boxes) {
    if (skip.has(id)) continue;
    const l = b.left + 2;
    const r = b.right - 2;
    const t = b.top + 2;
    const btm = b.bottom - 2;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      const x1 = Math.min(p.x, q.x);
      const x2 = Math.max(p.x, q.x);
      const y1 = Math.min(p.y, q.y);
      const y2 = Math.max(p.y, q.y);
      if (x1 < r && x2 > l && y1 < btm && y2 > t) {
        n++;
        break;
      }
    }
  }
  return n;
}

/** The polyline a smooth-step (right handle → left handle) leg follows. */
export function smoothStepPoints(sx: number, sy: number, tx: number, ty: number): Pt[] {
  if (tx >= sx + 40) {
    const cx = (sx + tx) / 2;
    return [{ x: sx, y: sy }, { x: cx, y: sy }, { x: cx, y: ty }, { x: tx, y: ty }];
  }
  const cy = (sy + ty) / 2;
  return [
    { x: sx, y: sy },
    { x: sx + 20, y: sy },
    { x: sx + 20, y: cy },
    { x: tx - 20, y: cy },
    { x: tx - 20, y: ty },
    { x: tx, y: ty },
  ];
}

export function detourPoints(sx: number, sy: number, tx: number, ty: number, laneY: number): Pt[] {
  return [
    { x: sx, y: sy },
    { x: sx + 18, y: sy },
    { x: sx + 18, y: laneY },
    { x: tx - 18, y: laneY },
    { x: tx - 18, y: ty },
    { x: tx, y: ty },
  ];
}

export function planLegRoutes(legs: LegRef[], boxes: Map<string, Box>): Record<string, LegRoute> {
  const out: Record<string, LegRoute> = {};
  const detours: Array<{
    id: string;
    side: "above" | "below";
    lo: number;
    hi: number;
    base: number;
    clear: number;
    ord: number;
  }> = [];
  const direct: LegRef[] = [];

  for (const leg of legs) {
    const s = boxes.get(leg.source);
    const t = boxes.get(leg.target);
    if (!s || !t || leg.source === leg.target) {
      direct.push(leg);
      continue;
    }
    const clear = Math.max(s.bottom - s.top, t.bottom - t.top) / 2;
    const sx = s.right;
    const sy = (s.top + s.bottom) / 2;
    const tx = t.left;
    const ty = (t.top + t.bottom) / 2;
    const skip = new Set([leg.source, leg.target]);
    const lo = Math.min(sx, tx);
    const hi = Math.max(sx, tx);
    const below = Math.max(sy, ty) + clear + DETOUR_GAP;
    const above = Math.min(sy, ty) - clear - DETOUR_GAP;
    const backward = tx < sx + 12;
    // A backward leg on a shared row always gets its own lane: a smooth-step
    // there would run straight back along the forward legs' row.
    const sameRow = s.top < t.bottom && t.top < s.bottom;
    const cDirect = backward && sameRow ? Infinity : crossings(smoothStepPoints(sx, sy, tx, ty), boxes, skip);
    if (cDirect === 0) {
      direct.push(leg);
      continue;
    }
    const cBelow = crossings(detourPoints(sx, sy, tx, ty, below), boxes, skip);
    const cAbove = crossings(detourPoints(sx, sy, tx, ty, above), boxes, skip);
    if (cDirect <= Math.min(cBelow, cAbove)) {
      direct.push(leg);
      continue;
    }
    // Backward legs prefer the lane below, blocked forward legs the lane above,
    // so answers and hops read on opposite sides of a row.
    const side: "above" | "below" =
      cBelow === cAbove ? (backward ? "below" : "above") : cBelow < cAbove ? "below" : "above";
    detours.push({
      id: leg.id,
      side,
      lo,
      hi,
      // The y of this leg's lane 0 (detourPath computes the same value).
      base: side === "below" ? below : above,
      clear,
      ord: leg.ordinal ?? 999,
    });
  }

  // Lanes: shortest spans hug the cards, longer ones stack outside them. Two
  // detours share a lane only when their x-spans and base rows don't overlap.
  detours.sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.ord - b.ord || a.id.localeCompare(b.id));
  const assigned: Array<(typeof detours)[number] & { lane: number }> = [];
  for (const d of detours) {
    let lane = 0;
    const laneY = (base: number, side: "above" | "below", k: number) =>
      side === "below" ? base + k * DETOUR_LANE_STEP : base - k * DETOUR_LANE_STEP;
    // Two lanes clash when their x-spans overlap and their runs would sit
    // closer than one lane step, whichever cards they started from.
    const clash = (k: number) =>
      assigned.some(
        (o) =>
          o.lo - 24 < d.hi &&
          d.lo - 24 < o.hi &&
          Math.abs(laneY(o.base, o.side, o.lane) - laneY(d.base, d.side, k)) < DETOUR_LANE_STEP - 1,
      );
    while (clash(lane)) lane++;
    assigned.push({ ...d, lane });
    out[d.id] = { kind: "detour", side: d.side, lane, clear: d.clear };
  }

  const pairs = new Map<string, LegRef[]>();
  for (const leg of direct) {
    const k = `${leg.source}\u0000${leg.target}`;
    (pairs.get(k) ?? pairs.set(k, []).get(k)!).push(leg);
  }
  for (const group of pairs.values()) {
    group.sort((a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999) || a.id.localeCompare(b.id));
    group.forEach((leg, i) => {
      out[leg.id] = { kind: "direct", parallel: i, of: group.length };
    });
  }
  return out;
}

/** Offset (flow units) applied to both handle y's of a parallel leg. */
export function parallelOffset(route: LegRoute | undefined): number {
  if (!route || route.kind !== "direct" || route.of < 2) return 0;
  return (route.parallel - (route.of - 1) / 2) * PARALLEL_STEP;
}

/** Orthogonal polyline with rounded corners, as an SVG path string. */
export function roundedOrthogonal(points: Array<{ x: number; y: number }>, r = 8): string {
  if (points.length < 2) return "";
  let d = `M ${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p0 = points[i - 1];
    const p = points[i];
    const p1 = points[i + 1];
    const inLen = Math.hypot(p.x - p0.x, p.y - p0.y);
    const outLen = Math.hypot(p1.x - p.x, p1.y - p.y);
    const rr = Math.min(r, inLen / 2, outLen / 2);
    if (rr < 0.5) {
      d += ` L ${p.x},${p.y}`;
      continue;
    }
    const ax = p.x - ((p.x - p0.x) / inLen) * rr;
    const ay = p.y - ((p.y - p0.y) / inLen) * rr;
    const bx = p.x + ((p1.x - p.x) / outLen) * rr;
    const by = p.y + ((p1.y - p.y) / outLen) * rr;
    d += ` L ${ax},${ay} Q ${p.x},${p.y} ${bx},${by}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x},${last.y}`;
}

/**
 * The detour path for a leg in its own lane: out of the source's right handle,
 * down (or up) to the lane, across, and back into the target's left handle.
 * `clear` is half the taller card's height (handle y to card edge).
 */
export function detourPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  route: Extract<LegRoute, { kind: "detour" }>,
): string {
  const stub = 18 + route.lane * 6;
  const laneY =
    route.side === "below"
      ? Math.max(sy, ty) + route.clear + DETOUR_GAP + route.lane * DETOUR_LANE_STEP
      : Math.min(sy, ty) - route.clear - DETOUR_GAP - route.lane * DETOUR_LANE_STEP;
  return roundedOrthogonal(
    [
      { x: sx, y: sy },
      { x: sx + stub, y: sy },
      { x: sx + stub, y: laneY },
      { x: tx - stub, y: laneY },
      { x: tx - stub, y: ty },
      { x: tx, y: ty },
    ],
    10,
  );
}

// ─── label placement ────────────────────────────────────────────────────────

export type LabelSpec = {
  /** Placement priority: lower goes first (the leg's step number). */
  order: number;
  /** Candidate centre points in preference order, sampled along the leg path. */
  cands: Array<{ x: number; y: number }>;
  /** Rendered size in flow units. */
  w: number;
  h: number;
  /** Legacy flag, kept for spec equality checks. Every marker may step just
      off its line (above/below, nearest first) as a LAST resort, only when no
      point on the line itself is clear. */
  offPath?: boolean;
};

export type Point = { x: number; y: number };

/** Clearance kept between a marker and a card (flow units). */
const BOX_MARGIN = 6;
/** Clearance kept between two markers (flow units). */
const LABEL_GAP = 4;

function overlapArea(
  ax: number, ay: number, aw: number, ah: number,
  b: { left: number; right: number; top: number; bottom: number },
): number {
  const l = Math.max(ax - aw / 2, b.left);
  const r = Math.min(ax + aw / 2, b.right);
  const t = Math.max(ay - ah / 2, b.top);
  const btm = Math.min(ay + ah / 2, b.bottom);
  return r > l && btm > t ? (r - l) * (btm - t) : 0;
}

export function placeLabels(specs: Record<string, LabelSpec>, boxes: Box[]): Record<string, Point> {
  const ids = Object.keys(specs).sort(
    (a, b) => specs[a].order - specs[b].order || a.localeCompare(b),
  );
  const placed: Box[] = [];
  const out: Record<string, Point> = {};
  for (const id of ids) {
    const s = specs[id];
    if (!s.cands.length) continue;
    const variants: Point[] = [...s.cands];
    for (const k of [1, -1, 2, -2]) {
      for (const c of s.cands) variants.push({ x: c.x, y: c.y + k * (s.h / 2 + (s.offPath ? s.h / 2 : 6) + LABEL_GAP * 2) });
    }
    let best = variants[0];
    let bestScore = Infinity;
    for (const c of variants) {
      let score = 0;
      for (const b of boxes) {
        score +=
          4 *
          overlapArea(c.x, c.y, s.w, s.h, {
            left: b.left - BOX_MARGIN,
            right: b.right + BOX_MARGIN,
            top: b.top - BOX_MARGIN,
            bottom: b.bottom + BOX_MARGIN,
          });
      }
      for (const p of placed) score += overlapArea(c.x, c.y, s.w, s.h, p);
      if (score < bestScore) {
        bestScore = score;
        best = c;
        if (score === 0) break;
      }
    }
    out[id] = best;
    placed.push({
      left: best.x - s.w / 2 - LABEL_GAP,
      right: best.x + s.w / 2 + LABEL_GAP,
      top: best.y - s.h / 2 - LABEL_GAP,
      bottom: best.y + s.h / 2 + LABEL_GAP,
    });
  }
  return out;
}

/**
 * Path-parameter samples in preference order: the preferred t first, then the
 * rest of the path nearest-first. Ends are skipped (they sit on the handles).
 */
export function candidateTs(pref: number): number[] {
  const ts: number[] = [];
  for (let t = 0.08; t <= 0.921; t += 0.035) ts.push(Math.round(t * 1000) / 1000);
  ts.sort((a, b) => Math.abs(a - pref) - Math.abs(b - pref) || a - b);
  return [pref, ...ts.filter((t) => Math.abs(t - pref) > 0.001)];
}
