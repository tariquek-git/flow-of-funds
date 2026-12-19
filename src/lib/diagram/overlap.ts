/**
 * Diagram legibility metrics, shared by scripts/check-layout-v2.ts (pure
 * geometry for the whole catalog) and the Playwright QA pass (the same counts
 * from real DOM rectangles). All inputs are in one coordinate space.
 */
export type MRect = { x: number; y: number; w: number; h: number };
export type MPt = { x: number; y: number };

export type Scene = {
  nodes: Record<string, MRect>;
  /** Leg markers, chips, timing tags: anything text-like drawn over the canvas. */
  labels: Array<{ id: string; kind: string; rect: MRect; owner?: string }>;
  edges: Array<{ id: string; source: string; target: string; points: MPt[] }>;
};

export type OverlapCounts = {
  labelNode: number;
  labelLabel: number;
  edgeThroughNode: number;
  /** A leg drawn through another leg's label / timing tag. */
  edgeThroughLabel: number;
  edgeCrossings: number;
  width: number;
  height: number;
};

/** Overlap (px) tolerated before two boxes count as colliding. */
const TOL = 1;

function inter(a: MRect, b: MRect): boolean {
  return a.x + a.w - TOL > b.x && b.x + b.w - TOL > a.x && a.y + a.h - TOL > b.y && b.y + b.h - TOL > a.y;
}

function segHitsRect(p: MPt, q: MPt, r: MRect, inset = 3): boolean {
  const l = r.x + inset;
  const rt = r.x + r.w - inset;
  const t = r.y + inset;
  const b = r.y + r.h - inset;
  // Liang-Barsky clip.
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const clip = (pp: number, qq: number) => {
    if (pp === 0) return qq >= 0;
    const u = qq / pp;
    if (pp < 0) {
      if (u > t1) return false;
      if (u > t0) t0 = u;
    } else {
      if (u < t0) return false;
      if (u < t1) t1 = u;
    }
    return true;
  };
  return clip(-dx, p.x - l) && clip(dx, rt - p.x) && clip(-dy, p.y - t) && clip(dy, b - p.y) && t0 < t1;
}

function segsCross(a: MPt, b: MPt, c: MPt, d: MPt): boolean {
  const o = (p: MPt, q: MPt, r: MPt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

export function countOverlaps(s: Scene): OverlapCounts {
  const nodes = Object.entries(s.nodes);
  let labelNode = 0;
  for (const l of s.labels) for (const [, r] of nodes) if (inter(l.rect, r)) labelNode++;
  let labelLabel = 0;
  for (let i = 0; i < s.labels.length; i++)
    for (let j = i + 1; j < s.labels.length; j++) if (inter(s.labels[i].rect, s.labels[j].rect)) labelLabel++;
  let edgeThroughNode = 0;
  for (const e of s.edges) {
    for (const [id, r] of nodes) {
      if (id === e.source || id === e.target) continue;
      if (e.points.some((p, i) => i > 0 && segHitsRect(e.points[i - 1], p, r))) edgeThroughNode++;
    }
  }
  let edgeThroughLabel = 0;
  for (const e of s.edges) {
    for (const l of s.labels) {
      if (l.owner === e.id) continue;
      if (e.points.some((p, i) => i > 0 && segHitsRect(e.points[i - 1], p, l.rect, 1))) edgeThroughLabel++;
    }
  }
  let edgeCrossings = 0;
  for (let i = 0; i < s.edges.length; i++)
    for (let j = i + 1; j < s.edges.length; j++) {
      const a = s.edges[i].points;
      const b = s.edges[j].points;
      for (let m = 1; m < a.length; m++) for (let n = 1; n < b.length; n++) if (segsCross(a[m - 1], a[m], b[n - 1], b[n])) edgeCrossings++;
    }
  const all = [...nodes.map(([, r]) => r), ...s.labels.map((l) => l.rect)];
  const minX = Math.min(...all.map((r) => r.x));
  const maxX = Math.max(...all.map((r) => r.x + r.w));
  const minY = Math.min(...all.map((r) => r.y));
  const maxY = Math.max(...all.map((r) => r.y + r.h));
  return { labelNode, labelLabel, edgeThroughNode, edgeThroughLabel, edgeCrossings, width: Math.round(maxX - minX), height: Math.round(maxY - minY) };
}
