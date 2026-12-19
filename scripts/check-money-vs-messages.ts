/**
 * Money vs messages (beta round 2, 2026-09-25). A step that only carries a
 * message (authorization, clearing records, SWIFT instructions, notifications,
 * settlement advices) must never be drawn, keyed or listed as money, and every
 * surface must agree: canvas stroke (buildEdges), on-canvas legend, Steps list,
 * share page drawing + legend, and the exported exhibit's steps + legend.
 *
 * Same zero-dependency ✓/✗ harness as scripts/test.ts. No AI spend.
 * Run: pnpm exec tsx scripts/check-money-vs-messages.ts (part of `pnpm test`).
 */
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { buildEdges } from "../src/lib/diagram/layout";
import { EDGE_KIND_LEGEND, EDGE_KIND_STYLE, edgeStyle } from "../src/lib/diagram/edgeStyle";
import { legendForEdges } from "../src/lib/export/legend";
import { staticDiagram, staticDiagramV2 } from "../src/lib/export/staticDiagram";
import { exhibitSteps } from "../src/lib/export/exhibit";
import { buildStepRows, MOVES_LABEL, stepMoves } from "../src/lib/flows/steps";
import type { FlowOfFunds, FoFEdge, FoFNode } from "../src/lib/schema/flow";
import fs from "node:fs";
import path from "node:path";
import { layoutFlowV2 } from "../src/lib/diagram/layoutV2";

let failures = 0;
let passes = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passes++;
    console.log(`✓ ${name}`);
  } else {
    failures++;
    console.error(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const GREY = EDGE_KIND_STYLE.message.color;

// 1. The beta round 2 cases, as the AI drew them (types and labels copied from
//    the beta captures; no layers tag, as in those runs).
const base = FLOW_CATALOG["interac-etransfer"];
const node = (id: string, label: string, type: FoFNode["type"] = "institution"): FoFNode =>
  ({ id, label, type }) as FoFNode;
const leg = (id: string, source: string, target: string, type: FoFEdge["type"], label: string, layers?: FoFEdge["layers"]): FoFEdge =>
  ({ id, source, target, type, label, rail: "Interac", currency: "CAD", direction: "unidirectional", ordinal: Number(id.slice(1)), ...(layers ? { layers } : {}) }) as FoFEdge;

const reportFlow: FlowOfFunds = {
  ...base,
  id: "beta2-cases",
  nodes: [
    node("cafe", "Café", "endpoint"),
    node("acq", "Merchant Acquirer"),
    node("interac", "Interac Network", "intermediary"),
    node("issuer", "Cardholder's Issuer"),
    node("acss", "Payments Canada ACSS settlement", "intermediary"),
    node("rbc", "RBC"),
    node("swift", "SWIFT", "intermediary"),
    node("corr", "USD Correspondent Bank"),
    node("vcb", "Vietcombank"),
    node("friend", "Friend's bank"),
  ],
  edges: [
    leg("e1", "cafe", "acq", "authorization", "Authorization request"),
    leg("e2", "acq", "interac", "authorization", "Authorization routed"),
    leg("e3", "interac", "issuer", "authorization", "Request to issuer"),
    leg("e4", "interac", "acss", "clearing", "Clearing and positions"),
    leg("e5", "rbc", "swift", "clearing", "Payment instruction"),
    leg("e6", "swift", "corr", "clearing", "Instruction delivered"),
    leg("e7", "swift", "vcb", "clearing", "Beneficiary instruction"),
    leg("e8", "interac", "friend", "clearing", "Net settlement advice"),
    // The same advice typed as settlement, and tagged by a model as message only.
    leg("e9", "acss", "friend", "settlement", "ACSS settlement advice", ["message", "settlement"]),
    leg("e10", "rbc", "swift", "transfer", "Transfer instruction"),
    leg("e11", "vcb", "friend", "notification", "Credit notification"),
  ],
};
const canvas = new Map(buildEdges(reportFlow, "standard", null, "all").map((e) => [e.id, e]));
const rows = new Map(buildStepRows(reportFlow, "standard").map((r) => [r.id, r]));
for (const e of reportFlow.edges) {
  const c = canvas.get(e.id);
  const r = rows.get(e.id);
  check(
    `beta2 case ${e.id} "${e.label}": message only, dashed grey on the canvas and in Steps`,
    stepMoves(e) === "message" &&
      !!c && c.style?.stroke === GREY && !!c.style?.strokeDasharray &&
      !!r && r.kind === "message" && r.dashed && r.color === GREY &&
      MOVES_LABEL[r.moves] === "Message only, no money moves",
    `${stepMoves(e)} / ${c?.style?.stroke} ${c?.style?.strokeDasharray} / ${r?.kind}`,
  );
}
const reportLegend = legendForEdges(reportFlow.edges);
check(
  "beta2 cases: the legend has only the message row, and it says no money moves",
  reportLegend.length === 1 && reportLegend[0].key === "message" && /no money moves/.test(reportLegend[0].label),
  reportLegend.map((r) => r.label).join(" | "),
);
check(
  "legend never says a message row moves money",
  !EDGE_KIND_LEGEND.some((r) => r.dashed && r.color === GREY && /money moves\)/.test(r.label)) &&
    !EDGE_KIND_LEGEND.some((r) => /authori[sz]ation|clearing/i.test(r.label)),
);

// 2. Money still reads as money: explicit money tags win over the label, and
//    netted interchange is a dashed fee, not a solid payment.
check(
  "a curated 'Initiate & hold funds' (message + money) stays solid",
  !edgeStyle({ type: "authorization", layers: ["message", "money"], label: "Initiate & hold funds" }).dashed,
);
check("settlement moves money in the settlement colour", edgeStyle({ type: "settlement", label: "Net settlement funding" }).kind === "settlement");
check(
  "netted interchange is a dashed fee, not money on its own",
  (() => {
    const s = edgeStyle({ type: "interchange", layers: ["money"], label: "Interchange" });
    return s.kind === "netted" && s.dashed && s.color === EDGE_KIND_STYLE.fee.color;
  })(),
);
check("a refund still returns money", stepMoves({ type: "refund", label: "Refund to cardholder" }) !== "message");

// 3. Every curated example: canvas, legend, Steps, share page and exhibit agree.
let agreeAll = true;
let miss = "";
for (const flow of Object.values(FLOW_CATALOG)) {
  const drawn = new Map(buildEdges(flow, "full", null, "all").map((e) => [e.id, e]));
  const stepRows = new Map(buildStepRows(flow, "full").map((r) => [r.id, r]));
  const legend = legendForEdges(flow.edges);
  const share = new Map(staticDiagram(flow, "LR").edges.map((e) => [e.id, e]));
  const exhibit = new Map(
    exhibitSteps(flow, flow.edges.map((e) => ({ id: e.id, dimmed: false }))).map((s) => [s.label, s]),
  );
  for (const e of flow.edges) {
    const look = edgeStyle(e);
    const c = drawn.get(e.id);
    const r = stepRows.get(e.id);
    const s = share.get(e.id);
    const x = exhibit.get(e.label || e.type);
    const isMessage = stepMoves(e) === "message";
    const problems = [
      // No message-only step renders as money, and no money step as a message.
      isMessage !== look.message && "moves vs style",
      isMessage && (look.color !== GREY || !look.dashed) && "message not dashed grey",
      c && (c.style?.stroke !== look.color || (c.style?.strokeDasharray ?? undefined) !== look.dash) && "canvas",
      r && (r.color !== look.color || r.kind !== look.kind || r.dashed !== look.dashed) && "steps",
      !legend.some((l) => l.key === look.kind && l.color === look.color && l.dash === look.dash) && "legend",
      s && (s.color !== look.color || s.dash !== look.dash || s.message !== look.message) && "share",
      x && (x.color !== look.color || x.message !== look.message) && "exhibit",
    ].filter(Boolean);
    if (problems.length) {
      agreeAll = false;
      miss = `${flow.id}:${e.id} (${e.type} "${e.label}") ${problems.join(", ")}`;
    }
  }
  if (legend.length !== new Set(legend.map((l) => `${l.color}|${l.dash}`)).size) {
    agreeAll = false;
    miss = `${flow.id}: two legend rows look the same`;
  }
}
check("curated examples: canvas, legend, Steps, share page and exhibit agree on every leg", agreeAll, miss);

let noAuthMoney = true;
let authMiss = "";
for (const flow of Object.values(FLOW_CATALOG)) {
  for (const e of flow.edges) {
    const tagged = e.layers?.includes("money");
    if ((e.type === "authorization" || e.type === "clearing") && !tagged && !edgeStyle(e).message) {
      noAuthMoney = false;
      authMiss = `${flow.id}:${e.id}`;
    }
  }
}
check("curated examples: untagged authorization / clearing legs are never drawn as money", noAuthMoney, authMiss);

// 4. Layout v2 (ELK role grid). The v2 leg (FofEdgeV2) draws with the SAME
//    buildEdges stroke + dash as v1 and takes its hollow/filled step dot from
//    edgeStyle(): no parallel styling logic. Every leg the canvas builds must
//    get v2 geometry (so none silently falls back to another look).
const v2Src = fs.readFileSync(path.join(__dirname, "../src/components/FofEdgeV2.tsx"), "utf8");
check(
  "v2 leg reads money vs message from edgeStyle.ts, not from the edge type",
  /edgeStyle\(data\)/.test(v2Src) && /message = look\.message/.test(v2Src) && !/isMessageEdge|data\.type ===/.test(v2Src),
);
check(
  "v2 leg keeps the buildEdges stroke and dash (props.style) on the line",
  /\.\.\.props\.style/.test(v2Src) && /props\.style\?\.stroke/.test(v2Src),
);
(async () => {
  let v2Agree = true;
  let v2Miss = "";
  for (const flow of [...Object.values(FLOW_CATALOG), reportFlow]) {
    for (const detail of ["standard", "full"] as const) {
      const built = buildEdges(flow, detail, null, "all");
      const r = await layoutFlowV2(flow, { detail, edges: flow.edges, timing: true });
      for (const c of built) {
        const e = flow.edges.find((x) => x.id === c.id)!;
        const look = edgeStyle(e);
        const g = r.edges[c.id];
        const problems = [
          !g && "no v2 geometry",
          g && g.points.length < 2 && "v2 route empty",
          (c.style?.stroke !== look.color || (c.style?.strokeDasharray ?? undefined) !== look.dash) && "v2 stroke",
          (stepMoves(e) === "message") !== look.message && "v2 dot",
        ].filter(Boolean);
        if (problems.length) {
          v2Agree = false;
          v2Miss = `${flow.id}:${e.id} (${e.type} "${e.label}") ${problems.join(", ")}`;
        }
      }
    }
  }
  check("layout v2: every leg drawn with the edgeStyle look, message legs dashed grey (catalog + beta2 cases)", v2Agree, v2Miss);

  let shareAgree = true;
  let shareMiss = "";
  for (const flow of [...Object.values(FLOW_CATALOG), reportFlow]) {
    const d = await staticDiagramV2(flow, "grid");
    for (const s of d.edges) {
      const e = flow.edges.find((x) => x.id === s.id)!;
      const look = edgeStyle(e);
      if (s.color !== look.color || s.dash !== look.dash || s.message !== look.message || s.message !== (stepMoves(e) === "message")) {
        shareAgree = false;
        shareMiss = `${flow.id}:${e.id} (${e.type} "${e.label}")`;
      }
    }
  }
  check("layout v2 share page: every leg in its edgeStyle colour + dash, message legs hollow", shareAgree, shareMiss);

  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures) process.exit(1);
})();
