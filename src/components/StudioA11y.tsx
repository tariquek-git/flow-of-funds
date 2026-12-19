"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ListOrdered } from "lucide-react";
import { canvasSummary } from "@/lib/flows/steps";
import { useStudio } from "@/lib/state/store";
import { useIsMobile } from "@/lib/state/useIsMobile";
import {
  STEPS_LIST_ID,
  STEPS_TOGGLE_ID,
  openSteps,
  toggleSteps,
  useStepsPanelOpen,
} from "./useStepsPanel";

/**
 * Keyboard and screen-reader scaffolding for the studio. Kept in one new file so
 * the shared Studio layout and toolbar only gain a few one-line mounts.
 */

/** Alt+Shift+S: modifier-only so it never fires while typing a character (WCAG
    2.1.4). Matched on e.code because Alt rewrites e.key on macOS. */
export function isStepsShortcut(e: Pick<KeyboardEvent, "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "code">) {
  return e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === "KeyS";
}

/** First tab stop in the studio: jumps straight to the text version of the
    flow. Visually hidden until focused. It opens the Steps list (the desktop
    panel, or the phone's Steps sheet) and moves keyboard focus into the
    numbered list itself (#fof-steps-list), so the next Tab reaches the first
    step. Rendered only once there is a flow, which only exists with JS
    running, so the click handler always runs; the href names the same list
    (2026-10-02 QA: it used to point at the studio's <main>). */
export function SkipToSteps() {
  const flow = useStudio((s) => s.flow);
  if (!flow) return null;
  return (
    <a
      href={`#${STEPS_LIST_ID}`}
      onClick={(e) => {
        e.preventDefault();
        openSteps({ focus: "list" });
      }}
      className="fixed left-3 top-3 z-[70] -translate-y-24 rounded-lg bg-[var(--go-bg)] px-3 py-2 text-[13px] font-semibold text-[var(--go-text)] shadow-lg focus:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
    >
      Skip to steps list
    </a>
  );
}

/** Toolbar toggle for the text version. Desktop: the docked Steps panel.
    Phone: the existing Map/Steps reading mode (StepView). Also owns the
    Alt+Shift+S shortcut, since it is mounted whenever the toolbar is. */
export function StepsToggle({ className, kbd }: { className: string; kbd?: ReactNode }) {
  const flow = useStudio((s) => s.flow);
  const isMobile = useIsMobile();
  const mobileSteps = useStudio((s) => s.mobileView === "steps");
  const desktopOpen = useStepsPanelOpen();
  const pressed = isMobile ? mobileSteps : desktopOpen;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isStepsShortcut(e) || !useStudio.getState().flow) return;
      e.preventDefault();
      toggleSteps();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <button
      id={STEPS_TOGGLE_ID}
      type="button"
      className={className}
      disabled={!flow}
      aria-pressed={pressed}
      aria-label="Steps"
      aria-keyshortcuts="Alt+Shift+S"
      title="Steps: text version of the diagram (Alt+Shift+S)"
      onClick={toggleSteps}
    >
      <ListOrdered size={15} aria-hidden />
      <span className="fs-tlabel hidden sm:inline">Steps</span>
      <span className="sr-only sm:hidden">Steps</span>
      {kbd}
    </button>
  );
}

/** Gives the diagram an accessible name and a short spoken summary (parties +
    step count + where the text version is). Wraps the canvas without touching
    FlowCanvas itself. */
export function CanvasRegion({ children }: { children: ReactNode }) {
  const flow = useStudio((s) => s.flow);
  const detail = useStudio((s) => s.detail);
  // The wrapper is ALWAYS rendered (only its attributes change) so the canvas
  // never remounts when the first flow arrives mid-stream.
  return (
    <div
      role={flow ? "region" : undefined}
      aria-label={flow ? `Diagram: ${flow.metadata.title}` : undefined}
      aria-describedby={flow ? "fof-canvas-summary" : undefined}
      className="h-full w-full"
    >
      {flow && (
        <p id="fof-canvas-summary" className="sr-only">
          {canvasSummary(flow, detail)}
        </p>
      )}
      {children}
    </div>
  );
}

/** One polite live region for real status changes only: a finished generation
    or edit turn. Streaming progress already has its own status line; persistent
    chrome (badges, counts) is deliberately NOT live. */
export function StudioAnnouncer() {
  const busy = useStudio((s) => s.busy);
  const flow = useStudio((s) => s.flow);
  const [message, setMessage] = useState("");
  const wasBusy = useRef(busy);
  const flowAtStart = useRef(flow);

  useEffect(() => {
    if (busy && !wasBusy.current) flowAtStart.current = useStudio.getState().flow;
    if (!busy && wasBusy.current) {
      const f = useStudio.getState().flow;
      if (f && f !== flowAtStart.current) {
        const n = f.nodes.length;
        const m = f.edges.length;
        // Deferred a tick so the change is announced, not batched away.
        const t = setTimeout(
          () =>
            setMessage(
              `Diagram updated: ${f.metadata.title}. ${n} ${n === 1 ? "party" : "parties"}, ${m} ${m === 1 ? "step" : "steps"}.`,
            ),
          50,
        );
        wasBusy.current = busy;
        return () => clearTimeout(t);
      }
    }
    wasBusy.current = busy;
  }, [busy]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}
