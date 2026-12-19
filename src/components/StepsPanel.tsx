"use client";

import { useEffect, useMemo, useRef } from "react";
import { X } from "lucide-react";
import { ILLUSTRATIVE_NOTE } from "@/lib/flows/framing";
import { NotesList, useFlowNotes } from "./NotePin";
import {
  MOVES_LABEL,
  buildPartyRows,
  provenanceNote,
  buildStepRows,
  type PartyRow,
  type StepRow,
} from "@/lib/flows/steps";
import { useStudio } from "@/lib/state/store";
import { useIsMobile } from "@/lib/state/useIsMobile";
import { STEP_CUE_NAME } from "@/lib/diagram/edgeStyle";
import { ProvenanceMarker } from "./ProvenanceMarker";
import { StepCue } from "./edgeGlyph";
import { ELEMENT_EDITOR_ID, STEPS_HEADING_ID, STEPS_LIST_ID, closeSteps, useStepsPanelOpen } from "./useStepsPanel";

const DETAIL_NAME = { overview: "Brief", standard: "Standard", full: "Technical" } as const;

/**
 * Desktop "Steps" panel: the flow as an ordered, screen-reader-friendly text
 * list, docked beside the canvas. It is the desktop twin of the mobile
 * StepView and reads from the same helpers (lib/flows/steps), so it lists
 * exactly the legs the canvas draws at the current detail level and re-renders
 * on every edit (it subscribes to the live flow).
 *
 * Opened from the toolbar "Steps" toggle, the skip link, or Alt+Shift+S; Escape
 * (with focus inside) or the close button hides it and returns focus to the
 * toggle. Each row's Edit button opens the element editor and moves focus into
 * it; closing the editor brings focus back to the row.
 */
export function StepsPanel() {
  const open = useStepsPanelOpen();
  const isMobile = useIsMobile();
  const flow = useStudio((s) => s.flow);
  if (!open || isMobile || !flow) return null;
  return <StepsPanelBody />;
}

function StepsPanelBody() {
  const flow = useStudio((s) => s.flow)!;
  const detail = useStudio((s) => s.detail);
  const selected = useStudio((s) => s.selected);
  const busy = useStudio((s) => s.busy);
  const steps = useMemo(() => buildStepRows(flow, detail), [flow, detail]);
  const parties = useMemo(() => buildPartyRows(flow), [flow]);
  const notes = useFlowNotes();
  const hidden = flow.edges.length - steps.length;
  const lastTrigger = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the selected element's row in view when it is picked on the canvas.
  // Instant scroll (no smooth behaviour) so reduced-motion users get no motion.
  const selKey = selected ? `${selected.kind}-${selected.id}` : "";
  useEffect(() => {
    if (!selKey) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-row="${CSS.escape(selKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selKey]);

  // Editor closed while focus was inside it: focus falls to <body> when the
  // editor unmounts. Bring it back to the Edit button that opened it.
  useEffect(() => {
    if (selected) return;
    const t = lastTrigger.current;
    if (!t) return;
    const active = document.activeElement;
    if (!active || active === document.body) t.focus();
    lastTrigger.current = null;
  }, [selected]);

  const edit = (target: { kind: "node" | "edge"; id: string }, trigger: HTMLElement) => {
    lastTrigger.current = trigger;
    useStudio.getState().select(target);
    useStudio.getState().setInspectMode("edit");
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const editor = document.getElementById(ELEMENT_EDITOR_ID);
        const field = editor?.querySelector<HTMLElement>(
          "input:not([disabled]), textarea:not([disabled]), select:not([disabled])",
        );
        (field ?? editor)?.focus();
      }),
    );
  };

  return (
    <aside
      aria-labelledby={STEPS_HEADING_ID}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        closeSteps();
      }}
      className="relative z-20 flex h-full w-[20rem] shrink-0 flex-col border-r border-[var(--line)] bg-[var(--surface)]"
    >
      <header className="flex items-start justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
        <div className="min-w-0">
          <h2
            id={STEPS_HEADING_ID}
            tabIndex={-1}
            className="rounded-sm text-[14px] font-bold leading-tight text-[var(--ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            Steps
            <span className="sr-only">: text version of the diagram</span>
          </h2>
          <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--mute)]">
            The diagram as a numbered list. Updates as you edit.
          </p>
        </div>
        <button
          type="button"
          onClick={() => closeSteps()}
          aria-label="Close steps list"
          title="Close steps list (Esc)"
          className="-mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-md text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          <X size={15} aria-hidden />
        </button>
      </header>

      <div ref={listRef} className="flex-1 overflow-y-auto px-4 pb-24 pt-3">
        <h3 className="text-[15px] font-bold leading-tight text-[var(--ink)]">{flow.metadata.title}</h3>
        <p className="mt-1 text-[12px] leading-snug text-[var(--ink-2)]">{ILLUSTRATIVE_NOTE}</p>

        {notes.length > 0 && (
          <section aria-labelledby="fof-steps-simplifies" className="mt-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5">
            <h4 id="fof-steps-simplifies" className="mb-2 text-[12px] font-semibold text-[var(--ink)]">
              What this simplifies
            </h4>
            <NotesList notes={notes} compact />
          </section>
        )}

        <section aria-labelledby="fof-steps-list-heading" className="mt-4">
          <h3 id="fof-steps-list-heading" className="text-[13px] font-bold text-[var(--ink)]">
            {steps.length} {steps.length === 1 ? "step" : "steps"}
            {busy && <span className="ml-1 font-normal text-[var(--mute)]">(updating)</span>}
          </h3>
          {hidden > 0 && (
            <p className="mt-1 text-[12px] leading-snug text-[var(--mute)]">
              {hidden} more {hidden === 1 ? "step is" : "steps are"} hidden with Labels set to {DETAIL_NAME[detail]}.{" "}
              <button
                type="button"
                onClick={() => useStudio.getState().setDetail("standard")}
                className="rounded-sm font-semibold text-[var(--red-text)] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                Switch Labels to Standard
              </button>
            </p>
          )}
          {steps.length === 0 ? (
            <p
              id={STEPS_LIST_ID}
              tabIndex={-1}
              className="mt-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-4 text-[12.5px] text-[var(--mute)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              No steps with Labels set to {DETAIL_NAME[detail]} yet.
            </p>
          ) : (
            // The skip link's target: focus lands on the list, the next Tab
            // on the first step's Edit button.
            <ol
              id={STEPS_LIST_ID}
              tabIndex={-1}
              aria-labelledby="fof-steps-list-heading"
              className="mt-2 space-y-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
            >
              {steps.map((row) => (
                <StepItem
                  key={row.id}
                  row={row}
                  selected={selected?.kind === "edge" && selected.id === row.id}
                  onEdit={(el) => edit({ kind: "edge", id: row.id }, el)}
                />
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="fof-steps-parties-heading" className="mt-5">
          <h3 id="fof-steps-parties-heading" className="text-[13px] font-bold text-[var(--ink)]">
            {parties.length} {parties.length === 1 ? "party" : "parties"}
          </h3>
          <ul className="mt-2 space-y-1.5">
            {parties.map((p) => (
              <PartyItem
                key={p.id}
                party={p}
                selected={selected?.kind === "node" && selected.id === p.id}
                onEdit={(el) => edit({ kind: "node", id: p.id }, el)}
              />
            ))}
          </ul>
        </section>
      </div>
    </aside>
  );
}

const editButton =
  "shrink-0 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]";

function StepItem({
  row,
  selected,
  onEdit,
}: {
  row: StepRow;
  selected: boolean;
  onEdit: (el: HTMLElement) => void;
}) {
  const color = row.color;
  return (
    <li
      data-row={`edge-${row.id}`}
      aria-current={selected ? "true" : undefined}
      className={`rounded-lg border bg-[var(--surface)] px-3 py-2.5 ${selected ? "border-[var(--ink)] ring-1 ring-[var(--focus)]/30" : "border-[var(--line)]"}`}
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          // Charcoal numeral on white inside a leg-coloured ring: white text on
          // the gold / warm-grey leg colours fails WCAG AA (2.7:1 / 3.7:1).
          // The type cue (the same glyph as the map pill) sits before the
          // number; the words ("Money step 2") are the sr-only line below.
          className="mt-0.5 inline-flex shrink-0 items-center gap-[4px]"
          data-step-badge={row.kind}
        >
          {/* The number alone in its ring (the same number as the map pill),
              the type cue after it, smaller and muted, so "%" never touches
              a digit. */}
          <span
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border-2 bg-[var(--surface)] px-1.5 text-[12px] font-bold tabular-nums text-[var(--ink)]"
            style={{ borderColor: color, borderStyle: row.dashed ? "dashed" : "solid" }}
          >
            {row.number}
          </span>
          <span className="inline-flex text-[var(--mute)]">
            <StepCue kind={row.kind} size={9} />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          {/* Clicking the step highlights its arrow on the diagram (the
              same selection a click on the arrow makes). */}
          <button
            type="button"
            onClick={() => useStudio.getState().select({ kind: "edge", id: row.id })}
            aria-pressed={selected}
            className="block w-full rounded-sm text-left text-[13px] font-semibold leading-tight text-[var(--ink)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <span className="sr-only">Show on the diagram: Step {row.number}, {row.type === "interchange" ? "interchange" : STEP_CUE_NAME[row.kind]}: </span>
            {row.from} <span aria-hidden className="text-[var(--mute)]">→</span>
            <span className="sr-only"> to </span> {row.to}
          </button>
          {row.label && <p className="mt-0.5 text-[12px] font-medium leading-snug text-[var(--ink-2)]">{row.label}</p>}
          {row.description && <p className="mt-1 text-[12px] leading-snug text-[var(--ink-2)]">{row.description}</p>}
          <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11.5px] leading-snug">
            <dt className="text-[var(--mute)]">Moves</dt>
            <dd className={`font-semibold ${row.moves === "message" ? "text-[var(--ink-2)]" : "text-[var(--ink)]"}`}>
              {MOVES_LABEL[row.moves]}
            </dd>
            {row.rail && (
              <>
                <dt className="text-[var(--mute)]">Rail</dt>
                <dd className="text-[var(--ink)]">{row.rail}</dd>
              </>
            )}
            {row.timing && (
              <>
                <dt className="text-[var(--mute)]">Timing</dt>
                <dd className="text-[var(--ink)]">{row.timing}</dd>
              </>
            )}
            {/* Only an edited or curated step says where it came from; the
                AI caveat is said once, in the chat footer and the notes. */}
            {provenanceNote(row.provenance) && (
              <>
                <dt className="text-[var(--mute)]">Source</dt>
                <dd className="flex items-center gap-1 text-[var(--ink)]">
                  <span aria-hidden>
                    <ProvenanceMarker provenance={row.provenance} size={11} />
                  </span>
                  {row.provenanceLabel}
                </dd>
              </>
            )}
          </dl>
        </div>
        <button
          type="button"
          onClick={(e) => onEdit(e.currentTarget)}
          aria-label={`Edit step ${row.number}: ${row.from} to ${row.to}`}
          className={editButton}
        >
          Edit
        </button>
      </div>
    </li>
  );
}

function PartyItem({
  party,
  selected,
  onEdit,
}: {
  party: PartyRow;
  selected: boolean;
  onEdit: (el: HTMLElement) => void;
}) {
  return (
    <li
      data-row={`node-${party.id}`}
      aria-current={selected ? "true" : undefined}
      className={`flex items-start gap-2 rounded-lg border bg-[var(--surface)] px-3 py-2 ${selected ? "border-[var(--ink)] ring-1 ring-[var(--focus)]/30" : "border-[var(--line)]"}`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-semibold leading-tight text-[var(--ink)]">{party.label}</p>
        <p className="fof-dots mt-0.5 flex flex-wrap items-center text-[11.5px] text-[var(--mute)]">
          <span>{party.role}</span>
          {party.jurisdiction && <span className="fof-dot">{party.jurisdiction}</span>}
          {provenanceNote(party.provenance) && (
            <>
              <span className="fof-dot inline-flex items-center gap-1">
                <span aria-hidden>
                  <ProvenanceMarker provenance={party.provenance} size={11} />
                </span>
                {party.provenanceLabel}
              </span>
            </>
          )}
        </p>
      </div>
      <button
        type="button"
        onClick={(e) => onEdit(e.currentTarget)}
        aria-label={`Edit party: ${party.label}`}
        className={editButton}
      >
        Edit
      </button>
    </li>
  );
}
