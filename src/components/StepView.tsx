"use client";

import { edgeInFocus, lensIsAll } from "@/lib/diagram/layout";
import { EDGE_KIND_STYLE, STEP_CUE_NAME, edgeStyle } from "@/lib/diagram/edgeStyle";
import { MOVES_LABEL, nodeLabelFor, orderedLegs, stepMoves } from "@/lib/flows/steps";
import { useStudio } from "@/lib/state/store";
import { StepCue } from "./edgeGlyph";
import { closeSteps, MOBILE_STEPS_HEADING_ID, STEPS_LIST_ID } from "./useStepsPanel";

/**
 * Mobile-native reading mode: the flow as a vertical, scrollable list of legs
 * (ordered by `ordinal`) instead of the wide spatial swimlane. No React Flow, no
 * dagre, no fit math — it reads top-to-bottom the way a phone wants, so the most
 * common "tapped a shared link on my phone" case is legible instantly. Tapping a
 * leg selects it (the ElementEditor opens as a bottom sheet), so editing still
 * works; the spatial canvas is one tap away via the Map/Steps toggle.
 *
 * Shares visibleEdges() with the swimlane layout for the detail dial. The lens
 * (story) and legend category are focus+context, matching the canvas: they NEVER
 * drop a leg here — every detail-appropriate leg is listed, and the ones outside
 * the active focus render visually de-emphasized rather than disappearing.
 */
export function StepView({ asSheet = false }: { asSheet?: boolean }) {
  const flow = useStudio((s) => s.flow);
  const detail = useStudio((s) => s.detail);
  const edgeFilter = useStudio((s) => s.edgeFilter);
  const layers = useStudio((s) => s.layers);
  const selected = useStudio((s) => s.selected);
  const select = useStudio((s) => s.select);
  const hideOtherLayers = useStudio((s) => s.hideOtherLayers);
  if (!flow) return null;

  const nodeLabel = (id: string) => nodeLabelFor(flow, id);
  // The Money / Messages / Settlement tabs must change the list (beta
  // 2026-09-24: every tab showed the same steps, dimmed or not, and the FX leg
  // was missing). Two causes, both fixed here:
  //  - the phone opens at the "overview" dial, which keeps only the primary
  //    money legs, so a Messages or Settlement tab had nothing of its own to
  //    show. When a layer tab is active, list from the standard set instead:
  //    the tab is the filter, not the dial.
  //  - out-of-layer legs were only dimmed. With "Hide other layers" on (the
  //    default) they now drop out of the list, with a count of what's hidden.
  // Shared with the desktop Steps panel via lib/flows/steps.
  const layerTab = !lensIsAll(layers);
  // A list has room for every leg, so it always reads from the standard set;
  // the layer chips are the filter, not the detail dial.
  const baseLegs = orderedLegs(flow, detail === "overview" ? "standard" : detail);
  // "custody" needs the whole flow to answer, so it reads as the money story here.
  const tabLenses = layers.map((l) => (l === "custody" ? "money" : l));
  const inFocus = (e: (typeof baseLegs)[number]) => tabLenses.some((l) => edgeInFocus(e, l, edgeFilter));
  const legs = layerTab && hideOtherLayers ? baseLegs.filter((e) => inFocus(e) || (selected?.kind === "edge" && selected.id === e.id)) : baseLegs;
  const hiddenCount = baseLegs.length - legs.length;
  // Where the money starts, by the diagram's own step numbers (they match the
  // map). Only worth saying when the list opens on message-only steps.
  const moneyFrom = (() => {
    const i = legs.findIndex((e) => stepMoves(e) !== "message");
    if (i <= 0) return null;
    return { first: legs[i].ordinal ?? i + 1 };
  })();

  return (
    <div className={asSheet ? "px-4 pb-4" : "absolute inset-0 overflow-y-auto bg-[var(--surface-2)] px-3 pb-28 pt-4"}>
      <div className="mx-auto max-w-md">
        <div className="mb-1 flex items-center justify-between gap-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--mute)]">
            {asSheet ? "Steps" : "Flow of Funds · Fintech North"}
          </p>
          {asSheet && (
            // The phone opens loaded diagrams here; the map is one tap away,
            // and Play walks the map one step at a time (the interactive way
            // to follow the money on a small screen).
            <span className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  closeSteps({ restoreFocus: false });
                  setTimeout(() => useStudio.getState().startWalk(), 300);
                }}
                className="fof-touch-target rounded-lg bg-[var(--go-bg)] px-3 text-[12.5px] font-semibold text-[var(--go-text)]"
              >
                <span aria-hidden>▶ </span>Play
              </button>
              <button
                type="button"
                onClick={() => closeSteps({ restoreFocus: false })}
                className="fof-touch-target rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-[12.5px] font-semibold text-[var(--ink)]"
              >
                View map
              </button>
            </span>
          )}
        </div>
        {/* h2: the studio's page-level h1 lives in Studio. Focus target for the
            Steps toggle / skip link so a screen reader announces the switch. */}
        <h2
          id={MOBILE_STEPS_HEADING_ID}
          tabIndex={-1}
          className="rounded-sm text-[18px] font-bold leading-tight text-[var(--ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
        >
          {flow.metadata.title}
        </h2>
        <p className="mb-4 mt-1 text-[12px] text-[var(--mute)]">
          {hiddenCount > 0 ? (
            // Numbers stay the diagram's own step numbers so they match the map,
            // so say plainly that this is a filtered subset.
            <>
              Showing {legs.length} of {baseLegs.length} steps in this layer · numbers match the map
            </>
          ) : (
            <>
              {legs.length} step{legs.length === 1 ? "" : "s"} · tap one to learn more
              {moneyFrom && (
                // Most flows open with instructions, so a phone reader scrolls
                // past several message-only cards before any money moves.
                // Say where the money starts so the list reads money-first.
                <span className="mt-1 block font-medium text-[var(--ink-2)]">
                  {moneyFrom.first > 1
                    ? `Steps 1 to ${moneyFrom.first - 1} are messages. The money moves from step ${moneyFrom.first}.`
                    : `The money moves from step ${moneyFrom.first}.`}
                </span>
              )}
            </>
          )}
        </p>
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => useStudio.getState().setLens("all")}
            className="fof-touch-target mb-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-[12.5px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-2)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          >
            Show all {baseLegs.length} steps
          </button>
        )}
        {legs.length === 0 ? (
          <p
            id={STEPS_LIST_ID}
            tabIndex={-1}
            className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-5 text-center text-[13px] text-[var(--mute)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            {hiddenCount > 0
              ? "No steps in this layer. Try another tab above."
              : detail === "overview"
                ? "Nothing to show with Labels set to Brief. Switch Labels to Standard in Diagram options."
                : "No legs in this flow yet."}
          </p>
        ) : (
          // The skip link's target on a phone: focus lands on the list.
          <ol
            id={STEPS_LIST_ID}
            tabIndex={-1}
            aria-label={`${legs.length} ${legs.length === 1 ? "step" : "steps"}`}
            className="space-y-2 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          >
            {legs.map((e) => {
              const look = edgeStyle(e);
              const color = look.color;
              const isSel = selected?.kind === "edge" && selected.id === e.id;
              // Focus+context: a leg outside the active lens / legend focus reads
              // as faint context (de-emphasized, not the primary tap target),
              // never dropped — matching the canvas. A selected leg stays bright.
              const focused = inFocus(e) || isSel;
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => select({ kind: "edge", id: e.id })}
                    aria-current={isSel ? "true" : undefined}
                    className={`flex w-full items-start gap-3 rounded-xl border bg-[var(--surface)] px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${
                      isSel ? "border-[var(--ink)] ring-1 ring-[var(--focus)]/30" : "border-[var(--line)]"
                    } ${focused ? "" : "opacity-40"}`}
                  >
                    {/* Charcoal numeral in a leg-coloured ring: white on the gold /
                        warm-grey leg colours fails WCAG AA contrast. */}
                    <span className="mt-0.5 inline-flex shrink-0 items-center gap-[4px]" data-step-badge={look.kind}>
                      {/* The number alone in its ring, the type cue after it,
                          smaller and muted ($ money, envelope message, arrows
                          settlement, % fee), the same glyph as the map pill.
                          Screen readers hear "Step 8, interchange". */}
                      <span
                        className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border-2 bg-[var(--surface)] px-1.5 text-[12px] font-bold tabular-nums text-[var(--ink)]"
                        style={{ borderColor: color, borderStyle: look.dashed ? "dashed" : "solid" }}
                      >
                        <span className="sr-only">Step </span>
                        {e.ordinal ?? "•"}
                        <span className="sr-only">, {e.type === "interchange" ? "interchange" : STEP_CUE_NAME[look.kind]}</span>
                      </span>
                      <span className="inline-flex text-[var(--mute)]">
                        <StepCue kind={look.kind} size={9} />
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] font-semibold leading-tight text-[var(--ink)]">
                        {nodeLabel(e.source)} <span aria-hidden className="text-[var(--mute)]">→</span>
                        <span className="sr-only"> to </span>{" "}
                        {nodeLabel(e.target)}
                      </span>
                      {!focused && <span className="sr-only">(outside the selected layer) </span>}
                      {e.label && (
                        <span className="mt-0.5 block text-[12px] font-medium leading-snug text-[var(--mute)]">
                          {e.label}
                        </span>
                      )}
                      {e.description && !asSheet && (
                        // The plain-English sentence for this numbered leg, so the
                        // list reads as a described walkthrough ("leg 2 settles the
                        // USD into the receiver's account"), not just labels. Tied
                        // to the ordinal badge above. Requested feedback, 2026-07-08.
                        <span className="mt-1 block text-[12px] leading-snug text-[var(--ink-2)]">
                          {e.description}
                        </span>
                      )}
                      {asSheet && e.description && (
                        <span className="mt-1 block text-[12px] font-medium text-[var(--ink-2)]">How this works →</span>
                      )}
                      <span className="fof-dots mt-1.5 flex flex-wrap items-center gap-y-1 text-[10.5px] text-[var(--mute)]">
                        <span
                          className="inline-flex items-center rounded-full px-1.5 py-0.5 font-semibold"
                          // Tinted chip with ink text: the raw leg colour as text
                          // fails AA on the tint for gold and warm grey.
                          style={{ backgroundColor: `color-mix(in srgb, ${color} 10%, transparent)`, color: "var(--ink)", boxShadow: `inset 0 0 0 1px ${color}` }}
                        >
                          {EDGE_KIND_STYLE[look.kind].short}
                        </span>
                        {stepMoves(e) !== "message" && <span>{MOVES_LABEL[stepMoves(e)]}</span>}
                        {e.rail && <span className="fof-dot">{e.rail}</span>}
                        {e.timing && <span className="fof-dot">{e.timing}</span>}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
