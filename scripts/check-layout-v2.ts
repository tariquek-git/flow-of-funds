/**
 * Layout v1 vs v2 legibility report (spike). For every catalog flow, builds the
 * geometry each layout would draw with all legs, leg labels and the Timing
 * layer on, and counts:
 *   labelNode        a leg label / timing tag overlapping a party card
 *   labelLabel       two labels / tags overlapping each other
 *   edgeThroughNode  a leg passing through a card that is not its own end
 *   edgeCrossings    leg-over-leg crossings (informational)
 *
 * v1 = dagre positions + planLegRoutes + placeLabels (chips) + timing tag under
 * the chip (FofEdge). v2 = layoutFlowV2 (ELK). Card heights use the same
 * estimate for both so the comparison is fair.
 *
 * Run: pnpm exec tsx scripts/check-layout-v2.ts [--strict] [--svg <dir>]
 *   --strict  exit 1 if v2 has any label/node overlap or leg through a card
 *   --svg     write a quick SVG preview per flow and layout
 */
import fs from "node:fs";
import path from "node:path";
import { getSmoothStepPath, Position } from "@xyflow/react";
import { DIMS, layoutFlow, visibleEdges } from "../src/lib/diagram/layout";
import { candidateTs, detourPath, parallelOffset, placeLabels, planLegRoutes, type Box, type LabelSpec } from "../src/lib/diagram/routing";
import { compactLabelLines, fitScale, estimateMeasure, estimateNodeHeight, layoutFlowV2, PILL, V2_LABEL_LINES, V2_LABEL_MAX, type V2Result } from "../src/lib/diagram/layoutV2";
import { countOverlaps, type MPt, type MRect, type OverlapCounts, type Scene } from "../src/lib/diagram/overlap";
import { shortTiming } from "../src/lib/diagram/timingTags";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { FlowOfFundsSchema, type FlowOfFunds } from "../src/lib/schema/flow";

const args = process.argv.slice(2);
const strict = args.includes("--strict");
const svgDir = args.includes("--svg") ? args[args.indexOf("--svg") + 1] : null;
const only = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--svg");

/** Long AI-style stress flows (scripts/fixtures/layout-stress/*.json): a
    16-step Visa purchase with a chargeback, a SWIFT cover-method wire with 9
    parties, a payroll run with tax remittance. Validated against the schema. */
const STRESS_DIR = path.join(__dirname, "fixtures/layout-stress");
export const STRESS_FLOWS: Record<string, FlowOfFunds> = Object.fromEntries(
  fs
    .readdirSync(STRESS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const parsed = FlowOfFundsSchema.safeParse(JSON.parse(fs.readFileSync(path.join(STRESS_DIR, f), "utf8")));
      if (!parsed.success) throw new Error(`stress fixture ${f} does not match the flow schema: ${parsed.error.message}`);
      return [`stress:${f.replace(/\.json$/, "")}`, parsed.data];
    }),
);

/** Desktop canvas at 1440x900 (minus the top bar and prompt dock) and the
    phone canvas at 390x844 (minus chrome), in CSS px. */
const DESK_VP = { w: 1380, h: 640 };
const PHONE_VP = { w: 366, h: 640 };

function pathPoints(d: string): MPt[] {
  return [...d.matchAll(/(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
}
function sample(pts: MPt[], t: number): MPt {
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

/** v1 chip: "N  label" (shortLabel 24 chars), 20px tall. */
function v1ChipW(ordinal: number | undefined, label: string): number {
  const t = label.length > 24 ? `${label.slice(0, 23).trimEnd()}…` : label;
  return 2 + (ordinal != null ? 15 + 6 : 0) + estimateMeasure(t, "label") + 8 + 2;
}

function v1Scene(flow: FlowOfFunds): Scene {
  const { nodes, edges } = layoutFlow({ ...flow, swimlanes: [] }, "standard");
  const d = DIMS.standard;
  const rects: Record<string, MRect> = {};
  const boxes = new Map<string, Box>();
  for (const n of nodes) {
    if (n.type !== "fofNode") continue;
    const node = flow.nodes.find((x) => x.id === n.id)!;
    const h = estimateNodeHeight(node, "standard");
    rects[n.id] = { x: n.position.x, y: n.position.y, w: d.w, h };
    boxes.set(n.id, { left: n.position.x, right: n.position.x + d.w, top: n.position.y, bottom: n.position.y + h });
  }
  const legs = edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ordinal: (e.data as { ordinal?: number }).ordinal }));
  const routes = planLegRoutes(legs, boxes);
  const specs: Record<string, LabelSpec> = {};
  const sceneEdges: Scene["edges"] = [];
  for (const leg of legs) {
    const s = boxes.get(leg.source);
    const t = boxes.get(leg.target);
    if (!s || !t) continue;
    // React Flow handles sit mid-card on the right / left edges.
    const sx = s.right;
    const sy = (s.top + s.bottom) / 2;
    const tx = t.left;
    const ty = (t.top + t.bottom) / 2;
    const route = routes[leg.id];
    const off = parallelOffset(route);
    const p =
      route?.kind === "detour"
        ? detourPath(sx, sy, tx, ty, route)
        : getSmoothStepPath({ sourceX: sx, sourceY: sy + off, sourcePosition: Position.Right, targetX: tx, targetY: ty + off, targetPosition: Position.Left, borderRadius: 8 })[0];
    const pts = pathPoints(p);
    sceneEdges.push({ id: leg.id, source: leg.source, target: leg.target, points: pts });
    const e = flow.edges.find((x) => x.id === leg.id)!;
    specs[leg.id] = { order: leg.ordinal ?? 999, cands: candidateTs(0.5).map((tt) => sample(pts, tt)), w: v1ChipW(e.ordinal, e.label ?? e.type), h: 20, offPath: true };
  }
  const pos = placeLabels(specs, [...boxes.values()]);
  const labels: Scene["labels"] = [];
  for (const [id, c] of Object.entries(pos)) {
    const s = specs[id];
    labels.push({ id, kind: "chip", owner: id, rect: { x: c.x - s.w / 2, y: c.y - s.h / 2, w: s.w, h: s.h } });
    const tm = shortTiming(flow.edges.find((e) => e.id === id)?.timing);
    if (tm) {
      const w = estimateMeasure(tm, "mono") + 10;
      labels.push({ id: `${id}:timing`, kind: "timing", owner: id, rect: { x: c.x - w / 2, y: c.y + 14, w, h: 15 } });
    }
  }
  return { nodes: rects, labels, edges: sceneEdges };
}

function v2Scene(flow: FlowOfFunds, r: V2Result): Scene {
  const labels: Scene["labels"] = [];
  const edges: Scene["edges"] = [];
  for (const e of flow.edges) {
    const g = r.edges[e.id];
    if (!g) continue;
    edges.push({ id: e.id, source: e.source, target: e.target, points: g.points });
    if (g.label) labels.push({ id: e.id, kind: "pill", owner: e.id, rect: g.label });
  }
  return { nodes: r.nodes, labels, edges };
}

function svg(scene: Scene, title: string): string {
  const c = countOverlaps(scene);
  const all = [...Object.values(scene.nodes), ...scene.labels.map((l) => l.rect)];
  const minX = Math.min(...all.map((r) => r.x)) - 20;
  const minY = Math.min(...all.map((r) => r.y)) - 40;
  const w = c.width + 40;
  const h = c.height + 60;
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${w} ${h}" width="${w}" height="${h}" font-family="system-ui" font-size="11">`, `<rect x="${minX}" y="${minY}" width="${w}" height="${h}" fill="#f7f4ec"/>`, `<text x="${minX + 8}" y="${minY + 16}" font-size="13">${title} · labelNode ${c.labelNode} · labelLabel ${c.labelLabel} · edgeThroughNode ${c.edgeThroughNode}</text>`];
  for (const e of scene.edges) parts.push(`<polyline fill="none" stroke="#555" stroke-width="1.3" points="${e.points.map((p) => `${p.x},${p.y}`).join(" ")}"/>`);
  for (const [id, r] of Object.entries(scene.nodes)) parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="6" fill="#fff" stroke="#c8c0ac"/><text x="${r.x + 8}" y="${r.y + 18}">${id}</text>`);
  for (const l of scene.labels) parts.push(`<rect x="${l.rect.x}" y="${l.rect.y}" width="${l.rect.w}" height="${l.rect.h}" rx="9" fill="${l.kind === "timing" ? "#fbf3de" : "#ffffffe0"}" stroke="#b33"/><text x="${l.rect.x + 4}" y="${l.rect.y + 14}" font-size="10">${l.id}</text>`);
  parts.push("</svg>");
  return parts.join("\n");
}

(async () => {
  const dirs: Record<string, string> = {};
  const phone: Record<string, OverlapCounts> = {};
  const rows: Array<{ seed: string; v1: OverlapCounts; v2: OverlapCounts; v2t: OverlapCounts }> = [];
  const stress: Array<{ seed: string; legs: number; parties: number; w: number; h: number; zoom: number; pw: number; ph: number; pzoom: number }> = [];
  const timings: Array<{ seed: string; ms: number }> = [];
  const phoneSlots: string[] = [];
  let phoneSimpleBad = 0;
  await layoutFlowV2(FLOW_CATALOG["visa-four-party"], { shape: "grid" }); // ELK warm-up
  for (const [seed, flow] of Object.entries({ ...FLOW_CATALOG, ...STRESS_FLOWS })) {
    if (only.length && !only.includes(seed)) continue;
    const s1 = v1Scene(flow);
    // Cold layout time (no cache) with Timing on, the heaviest desktop case.
    const t0 = performance.now();
    await layoutFlowV2(flow, { shape: "grid", timing: true });
    timings.push({ seed, ms: performance.now() - t0 });
    // Desktop canvas (1440x900 minus top bar and prompt dock); phone is DOWN.
    const desk = { shape: (process.env.V2_SHAPE as "grid" | "row" | undefined) ?? ("grid" as const) };
    const r2 = await layoutFlowV2(flow, { ...desk, timing: false });
    const r2t = await layoutFlowV2(flow, { ...desk, timing: true });
    const r2p = await layoutFlowV2(flow, { shape: "stack", timing: true });
    dirs[seed] = `x${fitScale(r2t, DESK_VP).toFixed(2)}`;
    phone[seed] = countOverlaps(v2Scene(flow, r2p));
    // Phone, Simple detail: parties with no drawn leg (ghosted) sit below the
    // chain, never in a row beside it.
    const simpleLegs = visibleEdges(flow, "overview", null);
    const rs = await layoutFlowV2(flow, { shape: "stack", detail: "overview", edges: simpleLegs, timing: true });
    const onLeg = new Set(simpleLegs.flatMap((e) => [e.source, e.target]));
    const chain = flow.nodes.filter((n) => onLeg.has(n.id) || n.type === "endpoint").map((n) => rs.nodes[n.id]);
    const chainBottom = Math.max(...chain.map((r) => r.y + r.h));
    for (const n of flow.nodes) {
      if (onLeg.has(n.id) || n.type === "endpoint") continue;
      if (rs.nodes[n.id].y < chainBottom) phoneSlots.push(`${seed}:${n.id}`);
    }
    const sc = countOverlaps({ ...v2Scene({ ...flow, edges: simpleLegs }, rs) });
    phoneSimpleBad += sc.labelNode + sc.labelLabel + sc.edgeThroughNode + sc.edgeThroughLabel;
    if (seed.startsWith("stress:"))
      stress.push({
        seed,
        legs: flow.edges.length,
        parties: flow.nodes.length,
        w: Math.round(r2t.width),
        h: Math.round(r2t.height),
        zoom: fitScale(r2t, DESK_VP),
        pw: Math.round(r2p.width),
        ph: Math.round(r2p.height),
        pzoom: fitScale(r2p, PHONE_VP),
      });
    const s2 = v2Scene(flow, r2);
    const s2t = v2Scene(flow, r2t);
    rows.push({ seed, v1: countOverlaps(s1), v2: countOverlaps(s2), v2t: countOverlaps(s2t) });
    if (svgDir) {
      fs.mkdirSync(svgDir, { recursive: true });
      fs.writeFileSync(path.join(svgDir, `${seed}-v1.svg`), svg(s1, `${seed} v1`));
      fs.writeFileSync(path.join(svgDir, `${seed}-v2.svg`), svg(s2t, `${seed} v2 (timing)`));
    }
  }
  const f = (c: OverlapCounts) => `${c.labelNode}/${c.labelLabel}/${c.edgeThroughNode}/${c.edgeThroughLabel} x${c.edgeCrossings} ${c.width}x${c.height}`;
  console.log("counts = labelNode/labelLabel/edgeThroughNode/edgeThroughLabel xCrossings  extent");
  console.log(`${"seed".padEnd(30)} ${"v1 (chips+timing)".padEnd(30)} ${"v2".padEnd(30)} ${"v2 (timing in pill)".padEnd(36)} v2 phone (DOWN, timing)`);
  const tot = { v1: [0, 0, 0, 0], v2: [0, 0, 0, 0], v2t: [0, 0, 0, 0] };
  for (const r of rows) {
    console.log(`${r.seed.padEnd(30)} ${f(r.v1).padEnd(30)} ${f(r.v2).padEnd(30)} ${`${f(r.v2t)} ${dirs[r.seed]}`.padEnd(36)} ${f(phone[r.seed])}`);
    for (const k of ["v1", "v2", "v2t"] as const) {
      tot[k][0] += r[k].labelNode;
      tot[k][1] += r[k].labelLabel;
      tot[k][2] += r[k].edgeThroughNode;
      tot[k][3] += r[k].edgeThroughLabel;
    }
  }
  console.log(`TOTAL labelNode/labelLabel/edgeThroughNode/edgeThroughLabel  v1 ${tot.v1.join("/")}  v2 ${tot.v2.join("/")}  v2+timing ${tot.v2t.join("/")}`);
  void PILL;
  const ph = Object.values(phone).reduce((a, c) => [a[0] + c.labelNode, a[1] + c.labelLabel, a[2] + c.edgeThroughNode, a[3] + c.edgeThroughLabel], [0, 0, 0, 0]);
  console.log(`TOTAL v2 phone ${ph.join("/")}`);
  const bad = rows.filter((r) => phone[r.seed].labelNode || phone[r.seed].labelLabel || phone[r.seed].edgeThroughNode || phone[r.seed].edgeThroughLabel || r.v2t.edgeThroughLabel || r.v2t.labelNode || r.v2t.labelLabel || r.v2t.edgeThroughNode || r.v2.labelNode || r.v2.labelLabel || r.v2.edgeThroughNode);
  if (stress.length) {
    console.log("\nstress fixtures (v2, Timing on)  fit zoom = ELK extent into the canvas at 1440x900 / 390x844");
    for (const x of stress)
      console.log(
        `${x.seed.padEnd(38)} ${x.parties} parties ${x.legs} legs  desktop ${x.w}x${x.h} aspect ${(x.w / x.h).toFixed(2)} fit x${x.zoom.toFixed(2)}  phone ${x.pw}x${x.ph} fit x${x.pzoom.toFixed(2)}`,
      );
  }
  console.log(`\nphone Simple: ${phoneSlots.length} leg-less parties beside the chain${phoneSlots.length ? ` (${phoneSlots.join(", ")})` : ""}, ${phoneSimpleBad} overlaps`);
  const slow = [...timings].sort((a, b) => b.ms - a.ms);
  if (slow.length)
    console.log(`layout time (Node, uncached, after warm-up, grid + timing): max ${slow[0].ms.toFixed(0)} ms (${slow[0].seed}), median ${slow[Math.floor(slow.length / 2)].ms.toFixed(0)} ms`);

  // Leg text in the pill: <= 2 lines of <= 24 chars, a clean phrase rather
  // than an ellipsis wherever possible, and the owner's examples in full.
  let legs = 0;
  let ellipsised = 0;
  let tooLong = 0;
  for (const flow of [...Object.values(FLOW_CATALOG), ...Object.values(STRESS_FLOWS)])
    for (const e of flow.edges) {
      legs++;
      const ls = compactLabelLines(e.label ?? e.type);
      if (ls.length > V2_LABEL_LINES || ls.some((l) => l.length > V2_LABEL_MAX)) tooLong++;
      if (ls.join(" ").endsWith("…")) ellipsised++;
    }
  const must: Array<[string, string]> = [
    ["Issuer pays network", "Issuer pays network"],
    ["Merchant funded net of fees", "Merchant funded / net of fees"],
    ["Acquirer receives net", "Acquirer receives net"],
    ["RTGS finality (t4): debit payer PSP PI, credit payee PSP PI (central-bank money)", "RTGS finality: / debit payer PSP PI"],
    ["Credit payee · real credit, AFTER settlement finality", "Credit payee"],
    ["Pay network gas fee in the chain's native asset to validators", "Pay network gas fee in / the chain's native asset"],
  ];
  const wrong = must.filter(([l, want]) => compactLabelLines(l).join(" / ") !== want);
  console.log(`labels: ${legs} legs, ${ellipsised} ellipsised, ${tooLong} over ${V2_LABEL_LINES}x${V2_LABEL_MAX}; examples ${must.length - wrong.length}/${must.length} as expected`);
  for (const [l, want] of wrong) console.error(`  label "${l}" -> "${compactLabelLines(l).join(" / ")}", want "${want}"`);
  const labelBad = tooLong > 0 || wrong.length > 0 || ellipsised > Math.ceil(legs * 0.02);

  // Stablecoin sandwich (beta QA3 e4-usdc): the main money path reads left to
  // right (payer's bank, on-ramp's bank, on-ramp, chain, off-ramp, payout
  // bank, payee) instead of bouncing between rows and sides, and the chain
  // and the token issuer sit in the rails row below the ramps.
  let sandwichBad = false;
  const sw = STRESS_FLOWS["stress:usdc-sandwich"];
  if (sw && (!only.length || only.includes("stress:usdc-sandwich"))) {
    const r = await layoutFlowV2(sw, { shape: "grid", timing: true });
    const cx = (id: string) => r.nodes[id].x + r.nodes[id].w / 2;
    const chain = ["payerbank", "onrampbank", "onramp", "eth", "offramp", "mxbank", "supplier"];
    const back = chain.slice(1).filter((id, i) => cx(id) < cx(chain[i]) - 1);
    const railsBelow = ["eth", "circle"].every((id) => r.nodes[id].y > r.nodes.onramp.y && r.nodes[id].y > r.nodes.offramp.y);
    sandwichBad = back.length > 0 || !railsBelow;
    console.log(
      `usdc sandwich: money path ${sandwichBad ? "BOUNCES" : "reads left to right"}${back.length ? ` (steps back at ${back.join(", ")})` : ""}${railsBelow ? "" : ", chain/issuer not below the ramps"}`,
    );
  }
  if (strict && sandwichBad) {
    console.error("FAIL usdc sandwich layout");
    process.exit(1);
  }
  if (strict && (phoneSlots.length || phoneSimpleBad)) {
    console.error("FAIL phone Simple: leg-less parties beside the chain or overlaps");
    process.exit(1);
  }
  if (strict && (bad.length || labelBad)) {
    if (bad.length) console.error(`FAIL v2 overlaps in: ${bad.map((b) => b.seed).join(", ")}`);
    if (labelBad) console.error("FAIL v2 leg labels");
    process.exit(1);
  }
})();
