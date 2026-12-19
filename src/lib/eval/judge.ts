import type { FlowOfFunds } from "@/lib/schema/flow";
import type { RubricLine } from "./gate";

/**
 * LLM judge for the rubric lines a graph assertion cannot decide (gate.ts
 * lines without `check`). Short, fixed prompt; temperature 0; JSON out; one
 * call per probe run covering all of its judged lines. The judge sees ONLY the
 * drawn flow (compact text) and the reply, never the probe's expected answer
 * beyond the rubric line itself.
 *
 * Pure helpers here (prompt building, parsing) are tested offline by
 * scripts/check-gate.ts; the network call lives in callJudge.
 */

export type JudgeVerdict = { id: string; pass: boolean; reason: string };
export type JudgeUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

export const JUDGE_SYSTEM = [
  "You grade a payments flow-of-funds answer against rubric lines.",
  "Use ONLY the DIAGRAM and REPLY given. Do not use outside assumptions about what was intended.",
  "A 'must' line passes only if the diagram or reply clearly does it.",
  "A 'must-not' line passes unless the diagram or reply does the forbidden thing.",
  "A line phrased with 'if' passes when its condition does not arise.",
  'Answer with JSON only: {"results":[{"id":"<line id>","pass":true|false,"reason":"<one short sentence>"}]} with one entry per line, in order.',
].join("\n");

const cut = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : (s ?? ""));

/** Compact, deterministic text rendering of a flow for the judge. */
export function renderFlow(f: FlowOfFunds | null): string {
  if (!f) return "(no diagram drawn)";
  const out: string[] = [`TITLE: ${f.metadata.title}`];
  if (f.metadata.description) out.push(`SUMMARY: ${cut(f.metadata.description, 300)}`);
  out.push("PARTIES:");
  for (const n of f.nodes) out.push(`- ${n.id} [${n.type}] ${n.label}${n.subtype ? ` (${n.subtype})` : ""}${n.description ? `: ${cut(n.description, 140)}` : ""}`);
  out.push("LEGS (source -> target | type | layers | rail | label | timing | currency):");
  for (const e of f.edges)
    out.push(
      `- ${e.source} -> ${e.target} | ${e.type} | ${(e.layers ?? []).join("+") || "-"} | ${e.rail} | ${e.label ?? ""} | ${e.timing ?? ""} | ${e.currency ?? ""}${e.description ? ` | ${cut(e.description, 120)}` : ""}`,
    );
  const notes = f.annotations ?? [];
  if (notes.length) {
    out.push("NOTES:");
    for (const a of notes) out.push(`- [${a.type} on ${a.targetType}] ${cut(a.text, 240)}`);
  }
  return out.join("\n");
}

export function buildJudgeUser(prompt: string, lines: RubricLine[], flow: FlowOfFunds | null, reply: string): string {
  return [
    `USER ASKED: ${cut(prompt, 600)}`,
    "",
    "DIAGRAM:",
    renderFlow(flow),
    "",
    `REPLY: ${cut(reply.trim(), 3000) || "(empty)"}`,
    "",
    "RUBRIC LINES:",
    ...lines.map((l) => `- id=${l.id} (${l.polarity}): ${l.text}`),
  ].join("\n");
}

/** Parse the judge's JSON; any line it skipped or garbled is a FAIL (never a silent pass). */
export function parseJudge(raw: string, lines: RubricLine[]): JudgeVerdict[] {
  let parsed: unknown = null;
  const m = /\{[\s\S]*\}/.exec(raw);
  try {
    parsed = m ? JSON.parse(m[0]) : null;
  } catch {
    parsed = null;
  }
  const results = (parsed as { results?: unknown })?.results;
  const byId = new Map<string, { pass: boolean; reason: string }>();
  if (Array.isArray(results)) {
    for (const r of results as { id?: unknown; pass?: unknown; reason?: unknown }[]) {
      if (typeof r?.id === "string" && typeof r.pass === "boolean") byId.set(r.id, { pass: r.pass, reason: typeof r.reason === "string" ? cut(r.reason, 200) : "" });
    }
  }
  return lines.map((l) => {
    const v = byId.get(l.id);
    return v ? { id: l.id, ...v } : { id: l.id, pass: false, reason: "judge gave no verdict for this line" };
  });
}

export type JudgeCall = { verdicts: JudgeVerdict[]; usage: JudgeUsage; model: string; error?: string };

/** One judge call (OpenAI-compatible chat completions, e.g. OpenRouter). */
export async function callJudge(opts: {
  url: string;
  apiKey: string;
  model: string;
  prompt: string;
  lines: RubricLine[];
  flow: FlowOfFunds | null;
  reply: string;
  timeoutMs?: number;
}): Promise<JudgeCall> {
  const usage: JudgeUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const failAll = (error: string): JudgeCall => ({
    verdicts: opts.lines.map((l) => ({ id: l.id, pass: false, reason: `judge error: ${error}` })),
    usage,
    model: opts.model,
    error,
  });
  try {
    const res = await fetch(opts.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}`, "X-Title": "fof-eval-gate-judge" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
      body: JSON.stringify({
        model: opts.model,
        temperature: 0,
        max_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: JUDGE_SYSTEM },
          { role: "user", content: buildJudgeUser(opts.prompt, opts.lines, opts.flow, opts.reply) },
        ],
      }),
    });
    if (!res.ok) return failAll(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      model?: string;
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    usage.input = body.usage?.prompt_tokens ?? 0;
    usage.output = body.usage?.completion_tokens ?? 0;
    usage.cacheRead = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const content = body.choices?.[0]?.message?.content ?? "";
    return { verdicts: parseJudge(content, opts.lines), usage, model: body.model ?? opts.model };
  } catch (err) {
    return failAll(err instanceof Error ? err.name : "request failed");
  }
}
