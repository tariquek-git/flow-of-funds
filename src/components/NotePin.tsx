"use client";

import { useMemo, useRef, useState } from "react";
import { FloatingAt, useLabelScale } from "./FloatingAt";
import { flowNotes, notePins, type FlowNote } from "@/lib/flows/notes";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { useStudio } from "@/lib/state/store";

/** The flow's numbered notes, memoised per flow. */
export function useFlowNotes(): FlowNote[] {
  const flow = useStudio((s) => s.flow);
  return useMemo(() => flowNotes(flow), [flow]);
}

/** Pins per element ("node:<id>" / "edge:<id>") for the canvas decoration. */
export function useNotePins(): Map<string, number[]> {
  const notes = useFlowNotes();
  return useMemo(() => notePins(notes), [notes]);
}

const pinClass =
  "grid h-[16px] min-w-[16px] place-items-center rounded-[4px] border border-[var(--ink-2)] bg-[var(--surface)] px-[3px] font-[family-name:var(--num)] tabular-nums text-[9.5px] font-normal tabular-nums leading-none text-[var(--ink)]";

/** A small numbered gold pin attached to a party or leg. Hover or focus shows
    the note; a tap or click keeps it open. Never a banner over the canvas. */
export function NotePin({ n, className = "", style }: { n: number; className?: string; style?: React.CSSProperties }) {
  const notes = useFlowNotes();
  const note = notes.find((x) => x.n === n);
  const openPin = useCanvasPrefs((s) => s.openPin);
  const [hover, setHover] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const k = useLabelScale();
  if (!note) return null;
  const open = hover || openPin === n;
  return (
    <span
      className={`pointer-events-auto z-20 ${className || "absolute"}`}
      style={style}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      data-note-pin={n}
    >
      <button
        ref={ref}
        type="button"
        style={k !== 1 ? { transform: `scale(${k})` } : undefined}
        aria-label={`Note ${n}: ${note.title}. ${note.text}`}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          const next = openPin === n ? null : n;
          useCanvasPrefs.getState().setOpenPin(next);
        }}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        className={`${pinClass} cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50`}
      >
        {n}
      </button>
      {open && (
        <FloatingAt anchor={ref} placement="below" gap={8}>
          <NoteCard note={note} total={notes.length} />
        </FloatingAt>
      )}
    </span>
  );
}

function NoteCard({ note, total }: { note: FlowNote; total: number }) {
  const flow = useStudio((s) => s.flow);
  const targetLabel =
    note.target?.kind === "node"
      ? flow?.nodes.find((x) => x.id === note.target!.id)?.label
      : note.target
        ? flow?.edges.find((x) => x.id === note.target!.id)?.label
        : undefined;
  return (
    <span
      role="tooltip"
      className="block w-[288px] cursor-default rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3.5 text-left shadow-[var(--shadow-md)]"
      onClick={(e) => e.stopPropagation()}
    >
      <span className="flex items-center justify-between gap-2 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[var(--mute)]">
        <span className="flex items-center gap-1.5">
          <span className={pinClass}>{note.n}</span>
          {note.title}
        </span>
        <span className="font-[family-name:var(--num)] tabular-nums normal-case tracking-normal">
          {note.n} of {total}
        </span>
      </span>
      <span className="mt-1.5 block text-[13px] font-normal normal-case leading-snug tracking-normal text-[var(--ink)]">
        {note.text}
      </span>
      <span className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2 text-[11.5px] font-medium">
        {note.target && targetLabel ? (
          <button
            type="button"
            className="rounded px-1 text-[var(--ink)] hover:bg-[var(--surface-2)]"
            onClick={() => {
              useCanvasPrefs.getState().setOpenPin(null);
              useStudio.getState().select(note.target);
            }}
          >
            Open {targetLabel}
          </button>
        ) : <span />}
        <button
          type="button"
          className="rounded px-1 text-[var(--ink)] hover:bg-[var(--surface-2)]"
          onClick={() => useCanvasPrefs.getState().setNotesOpen(true)}
        >
          All notes
        </button>
      </span>
    </span>
  );
}

/** The numbered list for the "What this simplifies" popover and the panels. */
export function NotesList({ notes, compact = false }: { notes: FlowNote[]; compact?: boolean }) {
  if (!notes.length) return null;
  return (
    <ol className={compact ? "space-y-2" : "space-y-3"}>
      {notes.map((note) => (
        <li key={note.id} className="flex gap-2.5">
          <span className={`${pinClass} mt-0.5 shrink-0`}>{note.n}</span>
          <span className="min-w-0 text-[12px] leading-snug text-[var(--ink)]">
            {note.title && <span className="font-semibold">{note.title}. </span>}
            {note.text}
          </span>
        </li>
      ))}
    </ol>
  );
}
