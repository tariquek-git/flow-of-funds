import { z } from "zod";
import {
  AnnotationSchema,
  cleanJurisdictionList,
  CurrencySchema,
  EdgeSchema,
  JurisdictionSchema,
  NodeSchema,
  SwimlaneSchema,
  type FlowOfFunds,
  SCHEMA_VERSION,
} from "./flow";

/**
 * The operation protocol — the heart of the AI-native design.
 *
 * Instead of asking the model for one monolithic JSON flow, the agent emits a
 * stream of small operations (as tool calls). The same vocabulary serves:
 *  - generation: build a flow from empty, op by op (the canvas renders live)
 *  - editing: surgical patches that preserve ids, positions, and layout
 *
 * Each op is validated independently; the assembled flow is validated against
 * FlowOfFundsSchema at the end of the stream.
 */

const NodePayload = NodeSchema.omit({ position: true, metadata: true });
const NodePatch = NodePayload.partial().omit({ id: true });
const EdgePayload = EdgeSchema.omit({ metadata: true });
const EdgePatch = EdgePayload.partial().omit({ id: true });

export const OpSchemas = {
  set_metadata: z.object({
    title: z.string().min(1),
    description: z.string().optional(),
    narrative: z.string().optional(),
    // An empty list (a jurisdiction-neutral flow such as a bitcoin transfer)
    // used to fail the whole op, dropping the title and narrative with it
    // (2026-09-25 gate, crypto-bitcoin). It now leaves the jurisdiction as is.
    // 2026-10-02 d: invalid codes are dropped first (cleanJurisdictionList).
    jurisdiction: z.preprocess((v) => {
      const list = cleanJurisdictionList(v);
      return Array.isArray(list) && list.length === 0 ? undefined : list;
    }, z.array(JurisdictionSchema).min(1).optional()),
    primaryRails: z.array(z.string()),
    currencies: z.array(CurrencySchema).min(1),
    tags: z.array(z.string()).optional(),
  }),
  add_swimlane: SwimlaneSchema.partial({ orientation: true }),
  add_node: NodePayload,
  update_node: z.object({ id: z.string().min(1), set: NodePatch }),
  remove_node: z.object({ id: z.string().min(1) }),
  add_edge: EdgePayload.partial({ direction: true }),
  update_edge: z.object({ id: z.string().min(1), set: EdgePatch }),
  remove_edge: z.object({ id: z.string().min(1) }),
  add_annotation: AnnotationSchema,
  remove_annotation: z.object({ id: z.string().min(1) }),
  suggest_followups: z.object({
    followups: z
      .array(z.object({ prompt: z.string().min(1), label: z.string().optional(), rationale: z.string().optional() }))
      .min(1)
      .max(4),
  }),
  // View and reset controls. They are not drawn onto the canvas (applyOp leaves
  // the flow alone). Parsers still have to recognise them: a tool the model can
  // call must not come back as unknown-op. Enums match view.ts and tools.ts.
  set_view: z.object({
    detail: z.enum(["overview", "standard", "full"]).optional(),
    lens: z.enum(["all", "money", "message", "exception", "custody", "settlement", "ledger"]).optional(),
    focus: z.enum(["all", "auth", "settlement", "fee", "refund", "message"]).optional(),
    viewMode: z.enum(["map", "lanes", "timeline"]).optional(),
  }),
  start_new_diagram: z.object({}),
} as const;

export type OpName = keyof typeof OpSchemas;
export const OP_NAMES = Object.keys(OpSchemas) as OpName[];

export type FlowOp = {
  [K in OpName]: { op: K } & z.infer<(typeof OpSchemas)[K]>;
}[OpName];

/** Parse a raw tool input into a validated FlowOp. Returns null on mismatch. */
export function parseOp(name: string, input: unknown): FlowOp | null {
  if (!OP_NAMES.includes(name as OpName)) return null;
  const result = OpSchemas[name as OpName].safeParse(input);
  if (!result.success) return null;
  return { op: name, ...result.data } as FlowOp;
}

/** Why an op failed to parse, content-free (tool name, field paths, zod codes):
 *  for the dropped-op log line, never for the user. */
export function opFailureReasons(name: string, input: unknown): string[] {
  if (!OP_NAMES.includes(name as OpName)) return [`unknown-op:${name.slice(0, 40)}`];
  if (input === null) return ["bad-json"];
  const result = OpSchemas[name as OpName].safeParse(input);
  if (result.success) return [];
  return result.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}:${i.code}`);
}

export function emptyFlow(id: string): FlowOfFunds {
  const stamp = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    metadata: {
      title: "Untitled flow",
      jurisdiction: ["CA"],
      primaryRails: [],
      currencies: ["CAD"],
      createdAt: stamp,
      updatedAt: stamp,
      source: "ai-generated",
    },
    nodes: [],
    edges: [],
    swimlanes: [],
    annotations: [],
    suggestedFollowups: [],
  };
}

/**
 * Pure reducer. Tolerant by design: adds are upserts, updates/removes on
 * missing ids are no-ops — a slightly disordered op stream should never
 * crash the canvas mid-render.
 */
export function applyOp(flow: FlowOfFunds, op: FlowOp): FlowOfFunds {
  const next: FlowOfFunds = {
    ...flow,
    metadata: { ...flow.metadata, updatedAt: new Date().toISOString() },
    nodes: [...flow.nodes],
    edges: [...flow.edges],
    swimlanes: [...(flow.swimlanes ?? [])],
    annotations: [...(flow.annotations ?? [])],
    suggestedFollowups: [...(flow.suggestedFollowups ?? [])],
  };

  switch (op.op) {
    case "set_metadata": {
      const { op: _op, jurisdiction, ...meta } = op;
      next.metadata = { ...next.metadata, ...meta, ...(jurisdiction ? { jurisdiction } : {}) };
      return next;
    }
    case "add_swimlane": {
      const { op: _op, ...lane } = op;
      const full = { orientation: "horizontal" as const, ...lane };
      const i = next.swimlanes!.findIndex((l) => l.id === lane.id);
      if (i >= 0) next.swimlanes![i] = full;
      else next.swimlanes!.push(full);
      return next;
    }
    case "add_node": {
      const { op: _op, ...node } = op;
      const i = next.nodes.findIndex((n) => n.id === node.id);
      if (i >= 0) next.nodes[i] = { ...next.nodes[i], ...node };
      else next.nodes.push(node);
      return next;
    }
    case "update_node": {
      const i = next.nodes.findIndex((n) => n.id === op.id);
      if (i >= 0) next.nodes[i] = { ...next.nodes[i], ...op.set };
      return next;
    }
    case "remove_node": {
      next.nodes = next.nodes.filter((n) => n.id !== op.id);
      next.edges = next.edges.filter((e) => e.source !== op.id && e.target !== op.id);
      next.annotations = next.annotations!.filter(
        (a) => !(a.targetType === "node" && a.targetId === op.id),
      );
      return next;
    }
    case "add_edge": {
      const { op: _op, ...edge } = op;
      const full = { direction: "unidirectional" as const, ...edge };
      const i = next.edges.findIndex((e) => e.id === edge.id);
      if (i >= 0) next.edges[i] = { ...next.edges[i], ...full };
      else next.edges.push(full);
      return next;
    }
    case "update_edge": {
      const i = next.edges.findIndex((e) => e.id === op.id);
      if (i >= 0) next.edges[i] = { ...next.edges[i], ...op.set };
      return next;
    }
    case "remove_edge": {
      next.edges = next.edges.filter((e) => e.id !== op.id);
      next.annotations = next.annotations!.filter(
        (a) => !(a.targetType === "edge" && a.targetId === op.id),
      );
      return next;
    }
    case "add_annotation": {
      const { op: _op, ...ann } = op;
      const i = next.annotations!.findIndex((a) => a.id === ann.id);
      if (i >= 0) next.annotations![i] = ann;
      else next.annotations!.push(ann);
      return next;
    }
    case "remove_annotation": {
      next.annotations = next.annotations!.filter((a) => a.id !== op.id);
      return next;
    }
    case "suggest_followups": {
      next.suggestedFollowups = op.followups.map((f, i) => ({
        id: `f${i + 1}`,
        prompt: f.prompt,
        // An overlong label is dropped, never the whole op: the chip then
        // shows a shortened prompt (chipText.ts).
        ...(f.label?.trim() && f.label.trim().length <= 40 ? { label: f.label.trim() } : {}),
        rationale: f.rationale,
      }));
      return next;
    }
    case "set_view":
    case "start_new_diagram":
      // View event and canvas reset are emitted by the studio, not by this reducer.
      return flow;
  }
}

export type ToolEffect = "applied" | "rejected" | "noop";

export type ToolAssessment = {
  effect: ToolEffect;
  /** Short reason for a rejection or a no-op. Absent when the call applied. */
  reason?: string;
  op?: FlowOp;
};

/** The string the model reads back for one tool call. */
export function formatToolOutcome(effect: ToolEffect, reason?: string): string {
  if (effect === "applied") return "applied";
  if (effect === "noop") return reason ? `no-op: ${reason}` : "no-op";
  return reason ? `rejected: ${reason}` : "rejected";
}

function missingParties(flow: FlowOfFunds, source?: string, target?: string): string | null {
  const ids = new Set(flow.nodes.map((n) => n.id));
  const missing: string[] = [];
  if (source && !ids.has(source)) missing.push(`source "${source}"`);
  if (target && !ids.has(target)) missing.push(`target "${target}"`);
  return missing.length ? `no party for ${missing.join(" or ")}` : null;
}

/**
 * What a tool call actually did, judged against the flow at call time.
 * Parse failures and legs that name a missing party are rejected.
 * Updates and removes of an unknown id are no-ops. The canvas reducer stays
 * tolerant; callers must not apply a call this function did not mark applied.
 */
export function assessToolCall(flow: FlowOfFunds, name: string, input: unknown): ToolAssessment {
  const op = parseOp(name, input);
  if (!op) {
    const reasons = opFailureReasons(name, input);
    return { effect: "rejected", reason: reasons.join("; ") || "invalid call" };
  }
  if (op.op === "set_view") {
    const set = [op.detail, op.lens, op.focus, op.viewMode].some((v) => v !== undefined);
    if (!set) return { effect: "noop", reason: "no view field set", op };
    return { effect: "applied", op };
  }
  if (op.op === "start_new_diagram") return { effect: "applied", op };
  if (op.op === "add_edge") {
    const reason = missingParties(flow, op.source, op.target);
    if (reason) return { effect: "rejected", reason, op };
  }
  if (op.op === "update_edge") {
    const named = missingParties(flow, op.set.source, op.set.target);
    const exists = flow.edges.some((e) => e.id === op.id);
    if (!exists && named) return { effect: "rejected", reason: named, op };
    if (!exists) return { effect: "noop", reason: `no leg with id "${op.id}"`, op };
    if (named) return { effect: "rejected", reason: named, op };
  }
  if ((op.op === "update_node" || op.op === "remove_node") && !flow.nodes.some((n) => n.id === op.id)) {
    return { effect: "noop", reason: `no party with id "${op.id}"`, op };
  }
  if (op.op === "remove_edge" && !flow.edges.some((e) => e.id === op.id)) {
    return { effect: "noop", reason: `no leg with id "${op.id}"`, op };
  }
  if (op.op === "remove_annotation" && !(flow.annotations ?? []).some((a) => a.id === op.id)) {
    return { effect: "noop", reason: `no note with id "${op.id}"`, op };
  }
  return { effect: "applied", op };
}

export function applyOps(flow: FlowOfFunds, ops: FlowOp[]): FlowOfFunds {
  return ops.reduce(applyOp, flow);
}
