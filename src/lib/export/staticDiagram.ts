import dagre from "@dagrejs/dagre";
import { storyOrderedEdges } from "@/lib/diagram/layout";
import { edgeKind, edgeStyle, type EdgeKind } from "@/lib/diagram/edgeStyle";
import { holdsText } from "@/lib/diagram/custody";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { estimateMeasure, layoutFlowV2 } from "@/lib/diagram/layoutV2";
import { partyRole, roleCaption, type PartyRole } from "@/lib/diagram/roles";

/**
 * A static, read-only drawing of a flow for the share page (/s/<id> and
 * /share/<hash>): parties as boxes, legs as arrows with their step number, in
 * the same colours and dashes as the studio canvas (edgeStyle).
 *
 * The share page used to show no diagram at all, only text, so a phone reader
 * saw a wall of words. This layout is computed once on the server (dagre, no
 * React Flow, no measuring) and rendered as a plain SVG that scales to its
 * container. "TB" (top to bottom) is the phone layout, "LR" the desktop one.
 * Pure, so it is unit tested in scripts/test.ts.
 */

export type StaticNode = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
  caption: string;
  role: PartyRole;
  /** The compact "HOLDS" line (who holds the money here), from authored custody only. */
  holds?: string;
};
export type StaticEdge = {
  id: string;
  d: string;
  color: string;
  dashed: boolean;
  /** SVG dash pattern (messages and netted fees differ). */
  dash?: string;
  /** Stroke width and line cap from edgeStyle (look v2). */
  width?: number;
  cap?: "round" | "butt";
  /** Message only: hollow step chip. */
  message: boolean;
  /** The drawn kind (money, settlement, message...): picks the $ / arrows / envelope cue on the step number. */
  kind: EdgeKind;
  ordinal?: number;
  chip: { x: number; y: number };
  /** Layout v2: the leg's label pill (box ELK reserved for it) with its
      text lines. When present the share page draws the pill, not the chip. */
  pill?: { x: number; y: number; w: number; h: number; lines: string[] };
  bidirectional: boolean;
};
export type StaticDiagram = { width: number; height: number; nodes: StaticNode[]; edges: StaticEdge[] };

const NODE_W = 168;
const NODE_H = 54;
const CHARS_PER_LINE = 22;
/** Layout v2 share card (look v2): a 26px role tile beside a 13px name. */
const V2_NODE_W = 200;
const V2_NODE_H = 60;
const V2_CHARS_PER_LINE = 19;
/** A card with a HOLDS line is this much taller (the divider and one 10px line). */
export const V2_HOLDS_EXTRA = 22;
/** Characters of the HOLDS line that fit the 200px card after the "HOLDS" key. */
const V2_HOLDS_CHARS = 30;

/** Wrap a label into at most two lines of ~22 characters, ellipsizing the rest. */
export function wrapLabel(label: string, perLine = CHARS_PER_LINE): string[] {
  const words = label.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= perLine || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  const out = lines.slice(0, 2).map((l) => (l.length > perLine ? `${l.slice(0, perLine - 1)}…` : l));
  if (lines.length > 2) out[1] = `${out[1].slice(0, perLine - 1).trimEnd()}…`;
  return out.length ? out : [""];
}

/** A party's role and its card caption, from the same functions the studio
    card uses (partyRole, roleCaption), so a share link names every party
    exactly as the studio does. The caption is cut to the card's width
    (small caps at 8.5px, about 7px a letter), as the studio card truncates it. */
export function roleAndCaption(n: FlowOfFunds["nodes"][number], maxChars = 20): { role: PartyRole; caption: string } {
  const role = partyRole(n);
  const caption = roleCaption(n, role);
  return { role, caption: caption.length > maxChars ? `${caption.slice(0, maxChars - 1).trimEnd()}…` : caption };
}

/** The point `t` (0..1) of the way along a polyline, by length. Keeps the step
    chip clear of the arrowhead at the end. */
function pointAlong(pts: { x: number; y: number }[], t: number): { x: number; y: number } {
  if (pts.length === 0) return { x: 0, y: 0 };
  const seg = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  let left = seg.reduce((a, b) => a + b, 0) * t;
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i] && seg[i] > 0) {
      const k = left / seg[i];
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, y: pts[i].y + (pts[i + 1].y - pts[i].y) * k };
    }
    left -= seg[i];
  }
  return pts[pts.length - 1];
}

export function staticDiagram(flow: FlowOfFunds, direction: "LR" | "TB" = "LR"): StaticDiagram {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: direction, ranksep: direction === "TB" ? 46 : 64, nodesep: direction === "TB" ? 22 : 30, edgesep: 14, marginx: 12, marginy: 12 });
  const ids = new Set(flow.nodes.map((n) => n.id));
  for (const n of flow.nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H });
  const legs = storyOrderedEdges(flow.edges).filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target);
  for (const e of legs) g.setEdge(e.source, e.target, {}, e.id);
  dagre.layout(g);

  const nodes: StaticNode[] = flow.nodes.map((n) => {
    const d = g.node(n.id);
    return {
      id: n.id,
      x: d.x - NODE_W / 2,
      y: d.y - NODE_H / 2,
      w: NODE_W,
      h: NODE_H,
      lines: wrapLabel(n.label),
      ...roleAndCaption(n, 16),
    };
  });

  const edges: StaticEdge[] = legs.map((e) => {
    const pts = (g.edge({ v: e.source, w: e.target, name: e.id })?.points ?? []) as { x: number; y: number }[];
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
    const mid = pointAlong(pts, 0.45);
    const look = edgeStyle(e);
    return {
      id: e.id,
      d,
      color: look.color,
      dashed: look.dashed,
      dash: look.dash,
      width: look.width,
      cap: look.cap,
      message: look.message,
      kind: edgeKind(e),
      ordinal: e.ordinal,
      chip: { x: mid.x, y: mid.y },
      bidirectional: e.direction === "bidirectional",
    };
  });

  const graph = g.graph();
  return { width: Math.ceil(graph.width ?? 0), height: Math.ceil(graph.height ?? 0), nodes, edges };
}

/**
 * Layout v2 version of the share-page drawing: the same ELK role grid the
 * studio canvas draws (lib/diagram/layoutV2), so a shared link matches what
 * its author saw. "grid" is desktop (payer side left, payee side right,
 * people / banks / rails / settlement top to bottom), "stack" is the phone
 * chain. Leg colours and dashes still come from edgeStyle(). Timing is off
 * (the Steps list under the drawing carries it). Runs on the server: ELK's
 * bundled build needs no worker, and text is measured by estimate.
 */
export async function staticDiagramV2(flow: FlowOfFunds, shape: "grid" | "stack" = "grid"): Promise<StaticDiagram> {
  const ids = new Set(flow.nodes.map((n) => n.id));
  const legs = storyOrderedEdges(flow.edges).filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target);
  const holds = (n: FlowOfFunds["nodes"][number]) => {
    const t = holdsText(n)?.shown;
    return t ? (t.length > V2_HOLDS_CHARS ? `${t.slice(0, V2_HOLDS_CHARS - 1).trimEnd()}…` : t) : undefined;
  };
  const sizes = Object.fromEntries(flow.nodes.map((n) => [n.id, { w: V2_NODE_W, h: V2_NODE_H + (holds(n) ? V2_HOLDS_EXTRA : 0) }]));
  const r = await layoutFlowV2(flow, { shape, edges: legs, timing: false, measure: estimateMeasure, sizes });
  const nodes: StaticNode[] = flow.nodes.map((n) => {
    const b = r.nodes[n.id] ?? { x: 0, y: 0, w: V2_NODE_W, h: V2_NODE_H };
    return {
      id: n.id,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      lines: wrapLabel(n.label, V2_CHARS_PER_LINE),
      ...roleAndCaption(n),
      ...(holds(n) ? { holds: holds(n) } : {}),
    };
  });
  const edges: StaticEdge[] = [];
  for (const e of legs) {
    const g = r.edges[e.id];
    if (!g || g.points.length < 2) continue;
    const look = edgeStyle(e);
    const mid = g.label ? { x: g.label.x + g.label.w / 2, y: g.label.y + g.label.h / 2 } : pointAlong(g.points, 0.45);
    edges.push({
      id: e.id,
      d: g.points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" "),
      color: look.color,
      dashed: look.dashed,
      dash: look.dash,
      width: look.width,
      cap: look.cap,
      message: look.message,
      kind: edgeKind(e),
      ordinal: e.ordinal,
      chip: mid,
      ...(g.label ? { pill: { ...g.label, lines: g.lines } } : {}),
      bidirectional: e.direction === "bidirectional",
    });
  }
  // A label pill can sit past the box ELK reports (a leg that loops around the
  // outside of the stack): grow the drawing to hold it, so the page never
  // clips a pill at the card edge (QA 2026-10-07, phone).
  let width = r.width;
  let height = r.height;
  for (const e of edges) {
    if (!e.pill) continue;
    width = Math.max(width, e.pill.x + e.pill.w + 6);
    height = Math.max(height, e.pill.y + e.pill.h + 6);
  }
  return { width: Math.ceil(width), height: Math.ceil(height), nodes, edges };
}
