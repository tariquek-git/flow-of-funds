"use client";

import { useEffect, useRef } from "react";
import { Info } from "lucide-react";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { useStudio } from "@/lib/state/store";
import { FACTS_CHECKED_NOTE, ILLUSTRATIVE_NOTE_SHORT } from "@/lib/flows/framing";
import { track } from "@/lib/analytics";
import { aiDrawnNote, sourcesCheckedLine } from "@/lib/flows/notes";
import { NotesList, useFlowNotes } from "./NotePin";

/**
 * "What this simplifies": a small pill that opens the flow's numbered notes
 * (assumptions, rule notes, curated simplifications), at most three, the ones
 * closest to the user's question first (see flowNotes). The same numbers
 * appear as numbered pins on the parties and legs they concern. The closing
 * line carries the AI-inferred caveat, once, when the model wrote one, and
 * the official hosts a gated web search used ("Sources checked: ...").
 */
export function SimplifiesPopover({ compact = false, chrome = false }: { compact?: boolean; chrome?: boolean }) {
  const flow = useStudio((s) => s.flow);
  const open = useCanvasPrefs((s) => s.notesOpen);
  const setOpen = useCanvasPrefs((s) => s.setNotesOpen);
  const notes = useFlowNotes();
  const inferred = aiDrawnNote(flow);
  const checked = sourcesCheckedLine(flow);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, setOpen]);

  if (!flow) return null;
  return (
    <div ref={wrap} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="fof-simplifies"
        aria-label={chrome ? "What this simplifies" : undefined}
        onClick={() => {
          if (!open) track("what_this_simplifies_opened", { cards: notes.length, source: flow.metadata.source });
          setOpen(!open);
        }}
        className={
          chrome
            ? "fs-tbtn d-only"
            : "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--line)] bg-[var(--surface)]/80 px-2.5 text-[11.5px] font-medium text-[var(--ink-2)] hover:border-[var(--line-2)] hover:text-[var(--ink)] aria-expanded:bg-[var(--surface-2)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
        }
      >
        {chrome ? <Info size={16} strokeWidth={1.6} aria-hidden /> : <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[var(--ink-2)]" />}
        {chrome ? (
          <span className="fs-tlabel">{compact ? "Simplified" : "What this simplifies"}</span>
        ) : compact ? (
          "Simplified"
        ) : (
          "What this simplifies"
        )}
      </button>
      {open && (
        <div
          id="fof-simplifies"
          role="dialog"
          aria-label="What this simplifies"
          className="fs-surface absolute left-0 top-[calc(100%+8px)] z-[60] w-[min(340px,calc(100vw-2rem))] rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 text-[var(--ink)] shadow-[var(--shadow-md)] max-md:fixed max-md:left-4 max-md:right-4 max-md:top-14 max-md:w-auto"
        >
          <p className="mb-3 text-[13px] font-semibold text-[var(--ink)]">What this simplifies</p>
          <div className="max-h-[min(60vh,420px)] overflow-y-auto">
            {notes.length ? (
              <NotesList notes={notes} />
            ) : (
              <p className="text-[12px] leading-snug text-[var(--ink-2)]">We have no specific notes for this diagram.</p>
            )}
          </div>
          <p className="mt-3 border-t border-[var(--line)] pt-3 text-[11.5px] leading-snug text-[var(--mute)]">
            {inferred ? `${inferred} ` : ""}
            {checked ? `${checked} ` : ""}
            {notes.some((n) => n.target) ? "Numbered pins on the diagram show where each one applies. " : ""}
            {ILLUSTRATIVE_NOTE_SHORT} {FACTS_CHECKED_NOTE}
          </p>
        </div>
      )}
    </div>
  );
}
