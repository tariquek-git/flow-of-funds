"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { shownStepCounts } from "@/lib/diagram/layout";
import { stepMoves } from "@/lib/flows/steps";
import { useStudio } from "@/lib/state/store";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { LayerChips, useDropStaleCustodyLayer } from "./WorkspaceToolbar";
import { KeyPopover, PartiesKey } from "./Legend";

/**
 * The floating canvas toolbar, top-left over the canvas: the view filter (a
 * segmented All / Money / Messages / Settlement) and, under it, one line
 * saying what each view means. Everything else (Timing, extra layers, the
 * Key, zoom) is in the ⋯ menu (2026-11-09, owner: a lighter first view).
 * The Key popover and the PARTIES colour key open together from that menu.
 * Carries data-fof-toolbar so FlowCanvas's fit keeps the diagram clear of it.
 *
 * On a phone it is one full-width row that scrolls sideways; the right edge
 * fades while there is more to scroll (studio-chrome.css), so a cut-off chip
 * reads as "more this way" rather than as clipped (QA: "S" and a hidden
 * Timing on 390px).
 */
export function CanvasToolbar() {
  const flow = useStudio((s) => s.flow);
  const keyOpen = useCanvasPrefs((s) => s.legend.open);
  useDropStaleCustodyLayer();
  const ref = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 4);
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [flow]);

  // Announce when this row (toolbar plus the hidden-steps cue) mounts or
  // changes size, so FlowCanvas can redo a fit made before the cue existed
  // (it listens for fof:top-chrome).
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => window.dispatchEvent(new Event("fof:top-chrome")));
    ro.observe(el);
    return () => ro.disconnect();
  }, [flow]);

  // The idea the product is about, said for this diagram: which steps are
  // only messages and where the money starts (same wording as the phone's
  // Steps list). Falls back to the plain key when the flow opens on money.
  const moneyLine = useMemo(() => {
    if (!flow) return null;
    const legs = [...flow.edges].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
    const i = legs.findIndex((e) => stepMoves(e) !== "message");
    if (i <= 0) return null;
    const first = legs[i].ordinal ?? i + 1;
    return first > 1 ? `Steps 1 to ${first - 1} are messages. The money moves from step ${first}.` : null;
  }, [flow]);

  if (!flow) return null;
  return (
    <>
      {/* The toolbar and the hidden-steps cue share one row: the cue sits
          beside the toolbar on a wide canvas and wraps under it on a narrow
          one (studio-chrome.css .fs-tools-row). */}
      <div ref={rowRef} className="fs-tools-row">
        <div
          ref={ref}
          role="toolbar"
          aria-label="View"
          data-fof-toolbar
          data-fof-chrome
          className={`fs-float fs-tools ${atEnd ? "at-end" : ""}`}
        >
          <LayerChips />
        </div>
        <HiddenStepsCue />
        <p data-fof-cue data-fof-chrome className="fs-hint fof-dots">
          <span>{moneyLine ?? "Money = funds moving · Messages = instructions · Settlement = how banks square up"}</span>
          <button type="button" className="fof-dot" onClick={() => useStudio.getState().setPopover("info")}>
            How to read this
          </button>
        </p>
      </div>
      <KeyPopover />
      {keyOpen && <PartiesKey />}
    </>
  );
}

/**
 * "4 of 14 steps shown · Show all" (2026-10-02 QA): a layer view lights only
 * its own legs, and a newcomer could read the four lit steps as the whole
 * journey. A quiet note beside the layer filter says what the view leaves
 * out; "Show all" switches to All (and off Brief labels, which drop message
 * legs, so every step really shows). Hidden when nothing is hidden, while a
 * diagram is drawing, and during a walkthrough or a deep-link landing, which
 * own the dim. Counts share buildEdges' lit test with the faded parties
 * (fadeOffLensNodes), so the two always agree. FlowCanvas's fit keeps the
 * diagram clear of it (data-fof-cue).
 */
function HiddenStepsCue() {
  const flow = useStudio((s) => s.flow);
  const detail = useStudio((s) => s.detail);
  const edgeFilter = useStudio((s) => s.edgeFilter);
  const layers = useStudio((s) => s.layers);
  const busy = useStudio((s) => s.busy);
  const owned = useStudio((s) => s.walkStep !== null || s.arrivalFocus !== null);
  const counts = useMemo(
    () => (flow ? shownStepCounts(flow, detail, edgeFilter, layers) : null),
    [flow, detail, edgeFilter, layers],
  );
  if (!counts || busy || owned || counts.total === 0 || counts.shown >= counts.total) return null;
  return (
    <p data-fof-cue data-fof-chrome className="fs-float fs-cue">
      <span>
        {/* With every layer on, the only thing hiding steps is the brief dial
            (the phone's money-first default). Say that, so the cue does not
            contradict a pressed "All" chip. */}
        {detail === "overview" && layers.every((l) => l === "all")
          ? `Money steps only · ${counts.shown} of ${counts.total}`
          : `${counts.shown} of ${counts.total} steps shown`}
      </span>
      <span aria-hidden className="fs-cue-dot">
        ·
      </span>
      <button
        type="button"
        onClick={() => {
          const st = useStudio.getState();
          st.setLens("all");
          if (st.detail === "overview") st.setDetail("standard");
          // The cue unmounts with nothing left hidden: keep keyboard focus on
          // the layer filter, on the All segment that is now pressed.
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-fof-toolbar] [data-chip="all"]')?.focus());
        }}
      >
        Show all<span className="sr-only"> {counts.total} steps</span>
      </button>
    </p>
  );
}
