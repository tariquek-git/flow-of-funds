"use client";

import { countryTag, partyRole, PARTY_ROLES } from "@/lib/diagram/roles";
import { RoleTile } from "./RoleTile";
import { NotesList, useFlowNotes } from "./NotePin";
import { MessageSquare, Pencil, X } from "lucide-react";
import type { FoFEdge, FoFNode, FlowOfFunds } from "@/lib/schema/flow";
import { elementProvenance } from "@/lib/export/exhibit";
import {
  internalProvenanceLabel,
  nodeLabelFor,
  provenanceLabel,
  provenanceNote,
  roleLabelFor,
  stepMoves,
  type StepMoves,
} from "@/lib/flows/steps";
import { useStudio } from "@/lib/state/store";
import { isMobileNow } from "@/lib/state/useIsMobile";
import { ProvenanceMarker } from "./ProvenanceMarker";
import { GlossaryChips } from "./GlossaryChips";

/**
 * What a click on a party or arrow opens first (beta 2026-09-24): a plain
 * explanation, not an edit form. The studio hint promises "click any party or
 * arrow to ask about it", so this view says what the element does, whether
 * money or only a message moves, and when, then offers "Ask about this" (which
 * pre-fills the chat) and puts editing behind an "Edit" button.
 */

/** One plain sentence per step kind: money vs message is the core lesson. */
export const MOVES_SENTENCE: Record<StepMoves, string> = {
  money: "Money moves on this step.",
  message: "This step is a message or instruction. No money moves here.",
  both: "This message also moves or holds money.",
  netted: "This fee is netted inside settlement. No separate payment moves.",
};

const NOT_SET = /^(not specified|unknown|n\/a|none)$/i;
const present = (v?: string | null): v is string => !!v && !!v.trim() && !NOT_SET.test(v.trim());

/** The chat question "Ask about this" drops into the composer. Exported for tests. */
export function askPrompt(flow: FlowOfFunds, target: { kind: "node" | "edge"; id: string }): string {
  if (target.kind === "node") {
    const label = nodeLabelFor(flow, target.id);
    return `What does ${label} do in this payment?`;
  }
  const e = flow.edges.find((x) => x.id === target.id);
  if (!e) return "";
  const from = nodeLabelFor(flow, e.source);
  const to = nodeLabelFor(flow, e.target);
  const step = e.ordinal != null ? `step ${e.ordinal}` : "this step";
  return `In ${step}, from ${from} to ${to}, what happens, and does money actually move?`;
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-[var(--mute)]">{term}</dt>
      <dd className="text-[var(--ink)]">{children}</dd>
    </>
  );
}

function PartyBody({ flow, node }: { flow: FlowOfFunds; node: FoFNode }) {
  const legs = flow.edges
    .filter((e) => e.source === node.id || e.target === node.id)
    .sort((a, b) => (a.ordinal ?? 999) - (b.ordinal ?? 999));
  // Regulators were only on the card at Technical labels; the inspector shows
  // them at every level, and only when the flow names them.
  const regulators = (node.regulators ?? []).filter(present);
  return (
    <>
      <p className="text-[11.5px] text-[var(--mute)]">
        {roleLabelFor(node)}
        {countryTag(node) && <> · {countryTag(node)}</>}
      </p>
      {regulators.length > 0 && (
        <p className="text-[11.5px] leading-snug text-[var(--ink)]">
          <span className="text-[var(--mute)]">Regulated by </span>
          {regulators.join(", ")}
        </p>
      )}
      <p className="text-[12.5px] leading-relaxed text-[var(--ink)]">
        {present(node.description)
          ? node.description
          : "We don't have a description for this party yet. Ask about it below."}
      </p>
      {legs.length > 0 && (
        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-[var(--mute)]">In this payment</p>
          <ul className="space-y-1 text-[11.5px] leading-snug text-[var(--ink)]">
            {legs.map((e) => {
              const out = e.source === node.id;
              const other = nodeLabelFor(flow, out ? e.target : e.source);
              const moves = stepMoves(e);
              const verb =
                moves === "message"
                  ? out ? "Sends a message to" : "Gets a message from"
                  : out ? "Sends money to" : "Gets money from";
              return (
                <li key={e.id} className="flex gap-1.5">
                  <span className="shrink-0 font-semibold text-[var(--mute)]">{e.ordinal ?? "•"}</span>
                  <span>
                    {verb} {other}
                    {present(e.timing) && <span className="text-[var(--mute)]"> · {e.timing}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

function StepBody({ flow, edge }: { flow: FlowOfFunds; edge: FoFEdge }) {
  const moves = stepMoves(edge);
  return (
    <>
      <p className="text-[12px] font-semibold leading-snug text-[var(--ink)]">
        {nodeLabelFor(flow, edge.source)} <span aria-hidden className="text-[var(--mute)]">→</span>
        <span className="sr-only"> to </span> {nodeLabelFor(flow, edge.target)}
      </p>
      {present(edge.description) && (
        <p className="text-[12.5px] leading-relaxed text-[var(--ink)]">{edge.description}</p>
      )}
      <p
        className={`rounded-md px-2 py-1.5 text-[11.5px] font-semibold leading-snug ${
          moves === "message" ? "bg-[var(--surface-2)] text-[var(--ink-2)]" : "bg-[var(--surface-2)] text-[var(--ink)]"
        }`}
      >
        {MOVES_SENTENCE[moves]}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11.5px] leading-snug">
        <Fact term="When">{present(edge.timing) ? edge.timing : "Not given for this step"}</Fact>
        {present(edge.rail) && <Fact term="How">{edge.rail}</Fact>}
      </dl>
    </>
  );
}

/** "Ask about this": put a question about the element in the prompt bar and
    open the conversation. Shared by the inspector and the selection toolbar. */
export function askAbout(target: { kind: "node" | "edge"; id: string }) {
  const st = useStudio.getState();
  if (!st.flow) return;
  st.setComposerPrefill(askPrompt(st.flow, target));
  // On a phone the chat is a sheet over this one: close the explanation so
  // the pre-filled question is what they see. On desktop keep the selection,
  // so the question goes out with this element as context.
  if (isMobileNow()) st.select(null);
  st.setChatOpen(true);
}

export function ElementExplainer({ node, edge, asSheet = false }: { node?: FoFNode | null; edge?: FoFEdge | null; asSheet?: boolean }) {
  const flow = useStudio((s) => s.flow);
  const debug = useStudio((s) => s.debug);
  const select = useStudio((s) => s.select);
  const busy = useStudio((s) => s.busy);
  const notes = useFlowNotes();
  if (!flow || (!node && !edge)) return null;
  const target = node ? { kind: "node" as const, id: node.id } : { kind: "edge" as const, id: edge!.id };
  const prov = elementProvenance(flow, target);
  const heading = node ? node.label : edge!.label || `Step ${edge!.ordinal ?? ""}`.trim();

  const ask = () => askAbout(target);
  const role = node ? partyRole(node) : null;
  const pinned = notes.filter((n) => n.target?.kind === target.kind && n.target.id === target.id);

  return (
    <>
      {!asSheet && (
        <header className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
          <div className="min-w-0">
            <span className="block text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--mute)]">
              {node ? `Party${role ? ` · ${PARTY_ROLES.find((r) => r.role === role)?.label ?? ""}` : ""}` : edge?.ordinal != null ? `Step ${edge.ordinal}` : "About this step"}
            </span>
            <span className="mt-1.5 flex items-center gap-2 text-[16px] font-semibold leading-tight text-[var(--ink)]">
              {role && <RoleTile role={role} size={28} />}
              {heading}
            </span>
          </div>
          <button
            type="button"
            onClick={() => select(null)}
            aria-label="Close"
            title="Close (Esc)"
            className="-mr-1 mt-0.5 shrink-0 rounded-md p-1 text-faint transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
          >
            <X size={13} />
          </button>
        </header>
      )}
      <div className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3">
        {asSheet && (
          <div>
            <span className="block text-[10px] font-bold uppercase tracking-wide text-[var(--mute)]">
              {node ? "About this party" : edge?.ordinal != null ? `Step ${edge.ordinal}` : "About this step"}
            </span>
            <span className="block text-[14px] font-semibold leading-tight text-[var(--ink)]">{heading}</span>
          </div>
        )}
        {node && <PartyBody flow={flow} node={node} />}
        {edge && <StepBody flow={flow} edge={edge} />}
        {pinned.length > 0 && (
          <div className="rounded-lg border border-[var(--warn-line)] bg-[var(--surface-2)] px-2.5 py-2">
            <NotesList notes={pinned} compact />
          </div>
        )}
        <GlossaryChips element={(node ?? edge)!} />
        {/* Provenance here only when it says something about THIS element:
            your edit or a curated example (the owner's ?debug=1 view keeps
            every tier). The AI caveat is said once, in the chat footer. */}
        {(debug || provenanceNote(prov)) && (
          <p className="flex items-center gap-1.5 text-[10.5px] text-[var(--mute)]">
            <span aria-hidden>
              <ProvenanceMarker provenance={prov} size={11} />
            </span>
            {debug ? internalProvenanceLabel(prov) : provenanceLabel(prov)}
          </p>
        )}
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={ask}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[var(--go-bg)] px-2 py-2 text-[12px] font-semibold text-[var(--go-text)] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <MessageSquare size={13} aria-hidden />
            Ask about this
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => useStudio.getState().setInspectMode("edit")}
            className="flex items-center justify-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-2 text-[12px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <Pencil size={12} aria-hidden />
            Edit
          </button>
        </div>
      </div>
    </>
  );
}
