"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MoreHorizontal, Share } from "lucide-react";
import { hasUnsavedWork, useStudio } from "@/lib/state/store";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { hasCustodyStory } from "@/lib/diagram/custody";
import { EDGE_KIND_STYLE, edgeLayers } from "@/lib/diagram/edgeStyle";
import { chipActive, MORE_CHIPS, PRIMARY_CHIPS, type ChipKey } from "@/lib/state/layerChips";
import { useIsMobile } from "@/lib/state/useIsMobile";
import { NorthMark, Wordmark } from "./FintechNorthMark";
import { ThemeToggle } from "./ThemeToggle";
import { SimplifiesPopover } from "./SimplifiesPopover";
import { FlowRating } from "./FlowRating";
import { ControlCluster } from "./ControlCluster";
import { StepsToggle } from "./StudioA11y";
import { toggleSteps } from "./useStepsPanel";
import { useDismiss } from "./useDismiss";
import { useDebugTools } from "./useDebugTools";

/** Line sample for a layer: the same colour, dash and weight the canvas
    draws (edgeStyle.ts), so the key always matches the real line. */
export function LayerSwatch({ layer }: { layer: ChipKey }) {
  if (layer === "timing" || layer === "ledger" || layer === "custody") {
    const text = layer === "timing" ? "T+1" : layer === "ledger" ? "Dr/Cr" : "sits";
    return (
      <span aria-hidden className="fs-tt">
        {text}
      </span>
    );
  }
  if (layer === "all") return null;
  const kind = layer === "message" ? "message" : layer === "settlement" ? "settlement" : layer === "exception" ? "exception" : "money";
  const look = EDGE_KIND_STYLE[kind];
  return (
    <svg width="16" height="6" aria-hidden className="shrink-0">
      <line
        x1="0"
        y1="3"
        x2="16"
        y2="3"
        style={{ stroke: look.color }}
        strokeWidth={Math.max(2, look.width ?? 2)}
        strokeLinecap={look.cap}
        strokeDasharray={look.dash ? look.dash.split(" ").map((n) => Number(n) * 0.6).join(" ") : undefined}
      />
    </svg>
  );
}

/**
 * The studio's top bar (look v2): white with a hairline in the light theme,
 * charcoal in dark. The full-colour constellation and the FLOW OF FUNDS |
 * FINTECH NORTH wordmark, the diagram title (click to rename), What this
 * simplifies, Steps, the sun/moon theme toggle, a red Share and the ⋯ menu.
 * No "Drawn by AI" pill here (2026-10-02, one hedge said once): the chat
 * footer, exports and share pages carry the AI disclosure, and the AI-inferred
 * caveat lives in What this simplifies. The layer filter lives in the floating canvas toolbar
 * (CanvasToolbar). First in the DOM so Tab reaches it before the canvas.
 */
export function WorkspaceToolbar() {
  const flow = useStudio((s) => s.flow);

  return (
    <>
      <header data-fof-chrome role="group" aria-label="Diagram tools" className="fs-top">
        <Link href="/" aria-label="Flow of Funds by Fintech North, home" className="fs-brand">
          <NorthMark size={28} />
          <span className="fs-wm-wide">
            <Wordmark />
          </span>
        </Link>
        <span aria-hidden className="fs-vsep d-only" />
        {flow ? <TitleField /> : <span className="fs-doc">New diagram</span>}
        {flow && <SimplifiesPopover chrome />}
        {/* "Is this right?" right after a diagram finishes (desktop). */}
        {flow && <FlowRating placement="bar" />}
        <div className="fs-grow" />
        <StepsToggle className="fs-tbtn d-only" />
        <ThemeToggle className="fs-theme fs-theme-bar d-only" />
        <button
          type="button"
          disabled={!flow}
          aria-label="Share this diagram"
          onClick={() => {
            const s = useStudio.getState();
            s.setPopover(s.popover === "export" ? null : "export");
          }}
          className="fs-share"
        >
          <Share size={15} strokeWidth={1.9} aria-hidden />
          <span className="d-only">Share</span>
        </button>
        <OverflowMenu />
      </header>
      <ControlCluster />
    </>
  );
}

/** Diagram title, click to rename. */
function TitleField() {
  const title = useStudio((s) => s.flow?.metadata.title ?? "");
  const setTitle = useStudio((s) => s.setTitle);
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <input
        autoFocus
        aria-label="Diagram title"
        defaultValue={title}
        onBlur={(e) => {
          setTitle(e.target.value);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            e.stopPropagation();
            setEditing(false);
          }
        }}
        className="fs-doc"
      />
    );
  }
  return (
    <button type="button" onClick={() => setEditing(true)} title="Click to rename" className="fs-doc">
      {title}
    </button>
  );
}

/** Layer filter (look v2): a segmented control (All, Money, Messages,
    Settlement) whose selected segments turn white. A click isolates a layer,
    shift-click adds one, All resets. Timing, the extra layers and the Key
    live in the ⋯ menu (2026-11-09: a lighter first view). No red here: red
    is kept for the North Star, Share and exceptions. */
export function LayerChips() {
  const layers = useStudio((s) => s.layers);
  const timing = useStudio((s) => s.timing);
  const detail = useStudio((s) => s.detail);
  const state = { layers, timing };
  // Brief labels (the phone's money-first default, or Brief in the ⋯ menu)
  // drop the message legs, so with every layer on the canvas shows money
  // steps only. Say so with the filter itself: Money reads as selected, and
  // All shows every step (it also leaves Brief), so the pressed chip always
  // matches what is drawn (2026-12-07, v1 path step 3).
  const briefAll = detail === "overview" && layers.every((l) => l === "all");
  const click = (key: ChipKey, e: { shiftKey: boolean }) => {
    const st = useStudio.getState();
    if (briefAll && key === "money" && !e.shiftKey) return;
    st.chipClick(key, e.shiftKey);
    // Any other choice is a request to see more than money: leave Brief too,
    // or Messages would light legs that Brief has dropped.
    if (briefAll) st.setDetail("standard");
  };
  const segs = PRIMARY_CHIPS.filter((c) => c.key !== "timing");
  return (
    <div role="group" aria-label="Layers. Click to show one, shift-click to add." className="fs-segctl">
      {segs.map((chip) => {
        const active = briefAll ? chip.key === "money" : chipActive(state, chip.key);
        return (
          <button
            key={chip.key}
            type="button"
            aria-pressed={active}
            title={`${chip.description}${chip.key !== "all" ? " Shift-click to add." : ""}`}
            onClick={(e) => click(chip.key, e)}
            data-chip={chip.key}
          >
            <LayerSwatch layer={chip.key} />
            {chip.label}
          </button>
        );
      })}
    </div>
  );
}

/** The extra layers this flow can show (Exceptions, and with ?debug=1
    Ledger and "Where it sits"), offered as switches in the ⋯ menu. */
function useExtraLayers() {
  const flow = useStudio((s) => s.flow);
  const tools = useDebugTools();
  // "Where it sits" only has something to say when the flow carries a custody
  // story (authored custody, or a money leg into an account); otherwise it would
  // dim everything and highlight nothing.
  const custody = hasCustodyStory(flow);
  // Default UI (owner, 2026-10-01): Ledger and "Where it sits" are usually
  // empty, so they show only with ?debug=1; Exceptions shows when the flow
  // has an exception leg.
  const exceptions = !!flow?.edges.some((e) => edgeLayers(e).includes("exception"));
  return MORE_CHIPS.filter((c) =>
    c.key === "custody" ? custody && tools : c.key === "ledger" ? tools : exceptions || tools,
  );
}

/** A custody layer can outlive the flow that justified it (an edit removed
    the account); drop it rather than leave a dimmed canvas. Mounted with the
    canvas toolbar, so it runs whether or not the menu is open. */
export function useDropStaleCustodyLayer() {
  const flow = useStudio((s) => s.flow);
  const layers = useStudio((s) => s.layers);
  const custody = hasCustodyStory(flow);
  useEffect(() => {
    if (flow && layers.includes("custody") && !custody) useStudio.getState().chipClick("custody", true);
  }, [flow, layers, custody]);
}

/** The ⋯ menu: everything that used to float over the canvas. */
/** "New diagram": clear the canvas AND the conversation. Asks first when that
    would lose work that isn't in My flows (see hasUnsavedWork). */
export function startNewDiagram(): void {
  const st = useStudio.getState();
  if (st.busy) return;
  if (
    hasUnsavedWork(st) &&
    !window.confirm(
      "Start a new diagram? This clears the canvas and the conversation. Your current diagram isn't saved in My flows.",
    )
  )
    return;
  st.clear();
}

function OverflowMenu() {
  const flow = useStudio((s) => s.flow);
  const busy = useStudio((s) => s.busy);
  const history = useStudio((s) => s.history.length);
  const detail = useStudio((s) => s.detail);
  const view = useStudio((s) => s.viewMode);
  const showLabels = useCanvasPrefs((s) => s.showLabels);
  const showZoom = useCanvasPrefs((s) => s.showZoom);
  const timing = useStudio((s) => s.timing);
  const layers = useStudio((s) => s.layers);
  const extraLayers = useExtraLayers();
  const isMobile = useIsMobile();
  const tools = useDebugTools();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, wrap, () => setOpen(false), button);
  const s = useStudio.getState;
  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const item =
    "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[var(--focus)]";
  const label = "px-2.5 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--mute)]";
  const seg = (on: boolean) =>
    `rounded-md px-2 py-1 text-[11.5px] font-medium ${on ? "bg-[var(--go-bg)] text-[var(--go-text)]" : "text-[var(--ink-2)] hover:bg-[var(--surface-2)]"}`;
  return (
    <div ref={wrap} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        aria-label="More options"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(!open)}
        className="fs-tbtn icon"
      >
        <MoreHorizontal size={18} aria-hidden />
      </button>
      {open && (
        <div role="group" aria-label="More options" className="fs-menu">
          <button type="button" className={item} disabled={busy} onClick={run(startNewDiagram)}>
            New diagram
            <span className="text-[11px] text-[var(--mute)]">Clears canvas and chat</span>
          </button>
          <div className="my-1 h-px bg-[var(--line)]" />
          {isMobile && (
            <>
              <button type="button" className={item} disabled={!flow} onClick={run(() => toggleSteps())}>Steps</button>
              <button type="button" className={item} disabled={!flow} onClick={run(() => useCanvasPrefs.getState().setNotesOpen(true))}>What this simplifies</button>
              <button type="button" className={item} disabled={!flow} onClick={run(() => useCanvasPrefs.getState().setLegend({ open: true, tab: "parties" }))}>Party key</button>
              <button type="button" className={item} disabled={!flow} onClick={run(() => useCanvasPrefs.getState().setLegend({ open: true, tab: "layers" }))}>Layers key</button>
            </>
          )}
          <button type="button" className={item} disabled={!flow} onClick={run(() => s().setPopover("export"))}>
            Export and save
            <span className="text-[11px] text-[var(--mute)]">Link, PNG, My flows</span>
          </button>
          <button type="button" className={item} onClick={run(() => s().setPopover("library"))}>My flows</button>
          <button type="button" className={item} onClick={run(() => useCanvasPrefs.getState().setFeedbackOpen(true))}>Feedback</button>
          <button type="button" className={item} onClick={run(() => s().setPopover("info"))}>Help and sources</button>
          {/* Who built it and why. Leaves the studio, so ask first when that
              would lose a diagram that isn't in My flows (as New diagram does). */}
          <a
            href="/about"
            className={item}
            onClick={(e) => {
              if (hasUnsavedWork(s()) && !window.confirm("Leave the studio? Your current diagram isn't saved in My flows.")) {
                e.preventDefault();
                return;
              }
              setOpen(false);
            }}
          >
            About Tarique &amp; Flow of Funds
          </a>
          <button type="button" className={item} onClick={run(() => useCanvasPrefs.getState().setShortcutsOpen(true))}>
            Keyboard shortcuts
            <kbd className="rounded border border-[var(--line)] px-1 font-mono text-[10.5px] text-[var(--mute)]">?</kbd>
          </button>
          {tools && (
            <button type="button" className={item} onClick={run(() => s().setPopover("developer"))}>
              Developer
              <span className="text-[11px] text-[var(--mute)]">Mermaid, JSON</span>
            </button>
          )}
          {/* On a phone the theme lives here; on a narrow top bar (tablet) CSS shows it too. */}
          {!isMobile && (
            <div className="fs-menu-theme">
              <div className="my-1 h-px bg-[var(--line)]" />
              <p className={label}>Theme</p>
              <ThemeToggle className="fs-theme mx-2 my-1" />
            </div>
          )}
          {isMobile && (
            <>
              <div className="my-1 h-px bg-[var(--line)]" />
              <p className={label}>Theme</p>
              <ThemeToggle className="fs-theme mx-2 my-1" />
            </>
          )}
          {flow && (
            <>
              <div className="my-1 h-px bg-[var(--line)]" />
              <p className={label}>Edit</p>
              <button type="button" className={item} disabled={busy} onClick={run(() => s().addParty())}>Add a party</button>
              <button type="button" className={item} disabled={!history || busy} onClick={run(() => s().undo())}>
                Undo last change
                <kbd className="rounded border border-[var(--line)] px-1 font-mono text-[10.5px] text-[var(--mute)]">Ctrl Z</kbd>
              </button>
              <button type="button" className={item} onClick={run(() => s().startWalk())}>Walk through the steps</button>
              <p className={label}>View</p>
              {!isMobile && (
                <button type="button" className={item} onClick={run(() => useCanvasPrefs.getState().setLegend({ open: true, tab: "layers" }))}>
                  Key
                  <span className="text-[11px] text-[var(--mute)]">Lines and parties</span>
                </button>
              )}
              <label className={`${item} cursor-pointer`}>
                Timing on the arrows
                <input type="checkbox" checked={timing} onChange={() => s().chipClick("timing", false)} />
              </label>
              {extraLayers.map((c) => (
                <label key={c.key} className={`${item} cursor-pointer`} title={c.description}>
                  {c.label}
                  <input type="checkbox" data-chip={c.key} checked={layers.includes(c.key)} onChange={() => s().chipClick(c.key, true)} />
                </label>
              ))}
              {!isMobile && (
                <label className={`${item} cursor-pointer`}>
                  Zoom controls
                  <input type="checkbox" checked={showZoom} onChange={(e) => useCanvasPrefs.getState().setShowZoom(e.target.checked)} />
                </label>
              )}
              {/* Alternative layouts are a ?debug=1 tool; still offered when a
                  saved flow or a chat turn left the canvas off the default. */}
              {(tools || view !== "map") && (
                <div className="flex flex-wrap gap-1 px-2 py-1" role="group" aria-label="Layout">
                  {([["map", "Free canvas"], ["lanes", "By party"], ["timeline", "By time"]] as const).map(([k, t]) => (
                    <button key={k} type="button" aria-pressed={view === k} className={seg(view === k)} onClick={() => s().setViewMode(k)}>{t}</button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-1 px-2 py-1" role="group" aria-label="Label detail (keys 1, 2, 3)">
                {([["overview", "Brief"], ["standard", "Standard"], ["full", "Technical"]] as const).map(([k, t]) => (
                  <button key={k} type="button" aria-pressed={detail === k} className={seg(detail === k)} onClick={() => s().setDetail(k)}>{t}</button>
                ))}
              </div>
              <label className={`${item} cursor-pointer`}>
                Show labels on every arrow
                <input type="checkbox" checked={showLabels} onChange={(e) => useCanvasPrefs.getState().setShowLabels(e.target.checked)} />
              </label>
            </>
          )}
        </div>
      )}
    </div>
  );
}
