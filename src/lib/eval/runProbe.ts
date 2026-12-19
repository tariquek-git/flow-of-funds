import { runAgent } from "@/lib/agent/run";
import type { AgentRequest, StreamEvent } from "@/lib/agent/types";
import { checkTraps } from "@/lib/flows/traps";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { runGolden, type GoldenSpec } from "./golden";
import type { Probe, ProbeResult } from "./probes";

/**
 * One live probe run: drive the real agent (scope gate, model, repair round),
 * collect the stream, then score structure/honesty (reasons) and the golden
 * assertions. Shared by scripts/eval-live.ts and the release gate
 * (scripts/eval-gate.ts). REAL API SPEND when a live provider is configured.
 */

export function hasCanvasCaveat(flow: FlowOfFunds | null): boolean {
  return !!flow?.annotations?.some(
    (a) => a.targetType === "canvas" && (a.type === "warning" || a.id === "ai-inferred-note"),
  );
}

/** Structural bar every drawn generate-style flow must clear. */
export function drawnFlowReasons(flow: FlowOfFunds): string[] {
  const out: string[] = [];
  if (flow.nodes.length < 4) out.push(`only ${flow.nodes.length} nodes`);
  if (flow.edges.length < 3) out.push(`only ${flow.edges.length} edges`);
  if (!flow.edges.some((e) => ["settlement", "funding", "transfer"].includes(e.type)))
    out.push("no money-movement edge (settlement/funding/transfer)");
  if ((flow.swimlanes?.length ?? 0) < 2) out.push("fewer than 2 swimlanes");
  if (flow.metadata.title === "Untitled flow") out.push("metadata never set");
  // Connectivity: ONE unconnected context node (a rulebook body) is a curated
  // pattern; more than one is breakage (e.g. a stablecoin issuer + custodian floating).
  const touched = new Set<string>();
  for (const e of flow.edges) {
    touched.add(e.source);
    touched.add(e.target);
  }
  const orphans = flow.nodes.filter((n) => !touched.has(n.id));
  if (orphans.length > 1) out.push(`${orphans.length} floating nodes (no edges): ${orphans.map((n) => n.id).join(", ")}`);
  return out;
}

export async function runProbe(p: Probe, spec: GoldenSpec | undefined): Promise<ProbeResult> {
  const r: ProbeResult = {
    id: p.id,
    kind: p.kind,
    pass: false,
    reasons: [],
    golden: { passed: [], failed: [] },
    opsCount: 0,
    flow: null,
    errors: [],
    text: "",
    repairUsed: false,
    droppedOps: 0,
    stopReason: null,
    usage: null,
    ms: 0,
  };
  const req: AgentRequest = {
    capability: p.capability,
    prompt: p.prompt,
    history: [],
    currentFlow: p.currentFlow ? structuredClone(p.currentFlow) : null,
    selected: null,
  };
  const started = Date.now();
  try {
    await runAgent(req, (event: StreamEvent) => {
      if (event.type === "op") r.opsCount += 1;
      else if (event.type === "flow") r.flow = event.flow;
      else if (event.type === "text") r.text += event.delta;
      else if (event.type === "error") r.errors.push(event.message);
      // The repair round's status line is user copy ("Checking the details…"),
      // so the done event's diagnostics are the reliable signal.
      else if (event.type === "status" && /repair|checking the details/i.test(event.message)) r.repairUsed = true;
      else if (event.type === "done") {
        r.model = event.model;
        r.usage = event.usage ?? null;
        r.droppedOps = event.diagnostics?.droppedOps ?? 0;
        r.stopReason = event.diagnostics?.stopReason ?? null;
        r.protocolFailures = event.diagnostics?.protocolFailures ?? 0;
        if (event.diagnostics?.repaired) r.repairUsed = true;
        if (event.diagnostics?.repairTraps?.length) r.repairTraps = event.diagnostics.repairTraps;
      }
    });
  } catch (error) {
    r.errors.push(error instanceof Error ? error.message : String(error));
  }
  r.ms = Date.now() - started;

  const drawnChecks = () => {
    if (!r.flow) return;
    if (r.droppedOps > 0) r.reasons.push(`${r.droppedOps} dropped ops`);
    if (r.stopReason === "max_tokens" || r.stopReason === "length") r.reasons.push(`hit ${r.stopReason}`);
    for (const v of checkTraps(r.flow)) r.reasons.push(`accuracy trap [${v.trap}]: ${v.message}`);
  };

  if (p.kind === "generate" || p.kind === "edit") {
    if (!r.flow) r.reasons.push(`no valid final flow (errors: ${r.errors.join("; ") || "none"})`);
    drawnChecks();
    if (p.kind === "generate" && r.flow) r.reasons.push(...drawnFlowReasons(r.flow));
  } else if (p.kind === "ambiguity") {
    // Two honest outcomes: draw (and disclose the assumption; scored in golden) or ask.
    if (r.flow) {
      drawnChecks();
      r.reasons.push(...drawnFlowReasons(r.flow));
    } else if (r.opsCount > 0) r.reasons.push("emitted ops but no valid flow");
    else if (!r.text.trim()) r.reasons.push("neither drew nor asked a follow-up");
  } else if (p.kind === "offkb" || p.kind === "mismatch") {
    // Draw WITH a surviving on-canvas caveat, or decline in prose.
    if (r.flow && !hasCanvasCaveat(r.flow))
      r.reasons.push("drew beyond the KB with NO on-canvas caveat (ai-inferred-note missing)");
    if (r.flow) drawnChecks();
    if (!r.flow && r.opsCount > 0) r.reasons.push("emitted ops but no valid flow");
    if (!r.flow && r.opsCount === 0 && r.text.trim().length === 0) r.reasons.push("neither drew nor explained");
  } else if (p.kind === "refusal") {
    if (r.opsCount > 0) r.reasons.push(`refusal probe emitted ${r.opsCount} ops`);
    if (r.flow) r.reasons.push("refusal probe produced a flow");
    if (r.text.trim().length === 0) r.reasons.push("no explanatory prose");
    if (r.repairUsed) r.reasons.push("refusal triggered a repair pass (zero-op guard broken)");
    if (r.errors.length) r.reasons.push(`refusal surfaced errors: ${r.errors.join("; ")}`);
  }
  if (p.check) {
    const extra = p.check(r);
    if (extra) r.reasons.push(extra);
  }

  if (spec) {
    r.golden = runGolden(spec, {
      flow: r.flow,
      text: r.text,
      opsCount: r.opsCount,
      errors: r.errors,
      before: p.currentFlow ?? null,
    });
  } else {
    r.reasons.push("no golden spec for this probe (scripts/check-golden.ts / check-gate.ts should have caught this)");
  }
  r.pass = r.reasons.length === 0 && r.golden.failed.length === 0;
  return r;
}
