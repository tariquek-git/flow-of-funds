"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Position,
  type EdgeProps,
} from "@xyflow/react";
import type { FoFEdge } from "@/lib/schema/flow";
import type { ElementProvenance } from "@/lib/export/exhibit";
import { dotFill, edgeStyle, onEdgeColor, stepCueText } from "@/lib/diagram/edgeStyle";
import { candidateTs, detourPath, parallelOffset, type LegRoute } from "@/lib/diagram/routing";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { useLabelLayout } from "@/lib/state/labelLayout";
import { useStudio } from "@/lib/state/store";
import { ProvenanceMarker, provenanceAria } from "./ProvenanceMarker";
import { StepCue, edgeGlyphFor } from "./edgeGlyph";
import { NotePin } from "./NotePin";
import { SelectionToolbar } from "./SelectionToolbar";
import { useLabelScale } from "./FloatingAt";
import { shortTiming } from "@/lib/diagram/timingTags";

/**
 * Custom leg edge with progressive disclosure:
 *  - At a glance each leg carries a small numbered DOT (its step). Filled for a
 *    solid (value / instruction) leg, hollow for a message leg, matching the
 *    dashed line. Provenance is in its accessible name and on the hover card.
 *  - Hover (dot OR line), keyboard focus, or selection expands a card with the
 *    full label, rail and timing (plus message standard at Technical detail).
 *  - "Show labels" (canvas prefs) swaps every dot for the full text chip.
 * Marker positions come from the global placement pass (state/labelLayout):
 * each leg offers candidate points along its own path and the solver keeps
 * every marker off the cards and off each other.
 * Backward legs and legs that would cut through a card get their own lane
 * (lib/diagram/routing); same-pair legs get a small parallel offset.
 */

// Preferred spot along the path, indexed by step number, so neighbouring legs
// start from different points before the solver has to intervene.
const T_SPREAD = [0.5, 0.36, 0.64, 0.44, 0.56, 0.3, 0.7];

/** Leg label on the canvas: at most 24 characters, the full text on hover
    (the chip's title) and in the inspector. */
export function shortLabel(label: string, max = 24): string {
  const t = label.trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

type EdgeData = FoFEdge & {
  _dimmed?: boolean;
  _route?: LegRoute;
  _provenance?: ElementProvenance;
  _from?: string;
  _to?: string;
  _notes?: number[];
};

export const FofEdgeView = memo(function FofEdgeView(props: EdgeProps) {
  const select = useStudio((s) => s.select);
  const detail = useStudio((s) => s.detail);
  const showLabels = useCanvasPrefs((s) => s.showLabels);
  const timingOn = useStudio((s) => s.timing);
  const labelScale = useLabelScale();
  const lineHovered = useCanvasPrefs((s) => s.hoveredEdge === props.id);
  const data = props.data as unknown as EdgeData | undefined;
  // Focus+context: a dimmed leg (outside the active lens / legend focus) fades to
  // faint context and stops intercepting clicks. A selected leg stays bright.
  const dimmed = !!data?._dimmed && !props.selected;
  const route = data?._route;

  const pOff = parallelOffset(route);
  const sy = props.sourceY + pOff;
  const ty = props.targetY + pOff;
  const [smoothPath, midX, midY] = getSmoothStepPath({
    sourceX: props.sourceX,
    sourceY: sy,
    sourcePosition: props.sourcePosition ?? Position.Right,
    targetX: props.targetX,
    targetY: ty,
    targetPosition: props.targetPosition ?? Position.Left,
    borderRadius: 8,
  });
  const path =
    route?.kind === "detour"
      ? detourPath(props.sourceX, props.sourceY, props.targetX, props.targetY, route)
      : smoothPath;

  const ordinal = data?.ordinal ?? 0;
  const label = data ? (data.label ?? data.type) : "";

  // Candidate marker centres sampled along the rendered path (flow units).
  const [cands, setCands] = useState<Array<{ x: number; y: number }>>([]);
  useLayoutEffect(() => {
    const el = document.querySelector<SVGPathElement>(
      `.react-flow__edge[data-id="${props.id}"] path.react-flow__edge-path`,
    );
    if (!el) return;
    try {
      const total = el.getTotalLength();
      const group = el.closest<SVGGElement>(".react-flow__edge");
      if (group) {
        group.style.setProperty("--leg-len", String(Math.ceil(total)));
        group.style.setProperty("--leg-delay", `${Math.min(ordinal, 12) * 90}ms`);
      }
      const dy = Math.abs(ty - sy);
      const dx = Math.abs(props.targetX - props.sourceX);
      const pref =
        route?.kind === "detour" || dy > dx * 1.5 ? 0.5 : T_SPREAD[ordinal % T_SPREAD.length];
      const next = candidateTs(pref).map((t) => {
        const p = el.getPointAtLength(total * t);
        return { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
      });
      setCands((prev) =>
        prev.length === next.length && prev.every((p, i) => p.x === next[i].x && p.y === next[i].y)
          ? prev
          : next,
      );
    } catch {
      // getTotalLength can throw on a detached path; keep the last candidates.
    }
  }, [path, props.id, ordinal, route, sy, ty, props.sourceX, props.targetX]);

  const markerRef = useRef<HTMLButtonElement>(null);
  const placed = useLabelLayout((s) => s.pos[props.id]);
  const x = placed?.x ?? cands[0]?.x ?? midX;
  const y = placed?.y ?? cands[0]?.y ?? midY;

  // Report this marker to the global placement pass whenever its path or its
  // rendered size changes (dot vs chip, detail subline). Size is read unscaled
  // (offsetWidth), which is flow units inside the viewport transform.
  useEffect(() => {
    const el = markerRef.current;
    if (!label || !el || !el.offsetWidth || !cands.length) {
      useLabelLayout.getState().removeLabel(props.id);
      return;
    }
    useLabelLayout.getState().reportLabel(props.id, {
      order: ordinal || 999,
      cands,
      w: el.offsetWidth + (showLabels ? 0 : 4), // dots: a little breathing room
      h: el.offsetHeight + (showLabels ? 0 : 4),
      offPath: showLabels,
    });
  }, [props.id, label, cands, ordinal, showLabels, detail]);
  useEffect(() => () => useLabelLayout.getState().removeLabel(props.id), [props.id]);

  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const expanded = !showLabels && !dimmed && !props.selected && (hover || focused || lineHovered);

  const stroke = (props.style?.stroke as string) ?? "var(--msg)";
  // Same classification as the stroke (buildEdges): hollow dot = message only.
  const message = data ? edgeStyle(data).message : false;
  const Glyph = data ? edgeGlyphFor(data) : null;
  const provenance = data?._provenance;
  const chipDelay = { ["--leg-delay" as string]: `${Math.min(ordinal, 12) * 90}ms` } as React.CSSProperties;

  const rail = data ? [data.rail, data.timing].filter(Boolean).join(" · ") : "";
  const subline =
    data && detail === "full"
      ? [data.rail, data.timing, data.messageStandard].filter(Boolean).join(" · ")
      : rail;
  const route_ = data?._from && data?._to ? `${data._from} → ${data._to}` : "";
  const tooltip = data
    ? `${data.ordinal ? `${stepCueText(data, data.ordinal)}: ` : ""}${label}${route_ ? `, ${route_}` : ""} · ${data.type} · ${data.rail} · ${data.currency}${data.timing ? ` · ${data.timing}` : ""}${data.messageStandard ? ` · ${data.messageStandard}` : ""}`
    : "";
  const aria = `${tooltip ? `About this step. ${tooltip}` : `About step ${props.id}`}${
    provenance ? `. ${provenanceAria(provenance)}` : ""
  }`;

  const onSelect = (e: React.MouseEvent) => {
    e.stopPropagation();
    // A dimmed leg is context, not a target: pointer-events already blocks the
    // mouse, this blocks Enter/Space on a keyboard-focused marker.
    if (dimmed) return;
    select({ kind: "edge", id: props.id });
  };

  const common = {
    ref: markerRef,
    "data-edge-id": props.id,
    "data-dimmed": dimmed ? "1" : undefined,
    onClick: onSelect,
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    "aria-label": aria,
    "aria-pressed": !!props.selected,
    tabIndex: dimmed ? -1 : undefined,
  };
  const dimStyle = dimmed ? { opacity: 0.2, pointerEvents: "none" as const } : {};

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        markerStart={props.markerStart}
        interactionWidth={16}
        style={{
          ...props.style,
          ...(props.selected || expanded
            ? { strokeWidth: ((props.style?.strokeWidth as number) ?? 1.5) + 0.75 }
            : {}),
        }}
      />
      {/* Keep inactive paths for context without the faded label clutter. */}
      {label && !dimmed && (
        <EdgeLabelRenderer>
          {showLabels ? (
            <button
              {...common}
              title={provenance ? `${tooltip}. ${provenanceAria(provenance)}` : tooltip}
              className={`fof-leg-chip pointer-events-auto absolute flex items-center gap-1.5 rounded-full border bg-[var(--surface)]/95 py-0.5 pl-0.5 pr-2 text-left leading-tight cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50 ${
                props.selected ? "ring-[1.5px]" : ""
              }`}
              style={{
                transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
                borderColor: props.selected ? stroke : "var(--label-line)",
                ...chipDelay,
                ...dimStyle,
                ...(props.selected ? ({ "--tw-ring-color": stroke } as React.CSSProperties) : {}),
              }}
            >
              {data?.ordinal != null && (
                <span className="inline-flex shrink-0 items-center gap-[3px]">
                  {/* Number alone in its circle, type cue after it, muted, so
                      a "%" cue never reads as part of the number. */}
                  <span
                    className="inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-[3px] text-[9.5px] font-semibold tabular-nums"
                    style={
                      message
                        ? { border: `1px dashed ${stroke}`, color: "var(--ink-2)" }
                        : { background: dotFill(stroke), color: onEdgeColor(stroke) }
                    }
                  >
                    {data.ordinal}
                  </span>
                  <span className="inline-flex text-[var(--mute)]">
                    <StepCue kind={edgeStyle(data).kind} size={7} />
                  </span>
                </span>
              )}
              <span className="min-w-0">
                <span className="block whitespace-nowrap text-[11px] font-medium text-[var(--ink)]">{shortLabel(label)}</span>
                {detail === "full" && subline && (
                  <span className="block truncate text-[9.5px] font-medium text-[var(--mute)]">{subline}</span>
                )}
              </span>
            </button>
          ) : (
            <>
              <button
                {...common}
                aria-describedby={expanded ? `leg-pop-${props.id}` : undefined}
                className={`fof-leg-dot pointer-events-auto absolute grid h-[20px] min-w-[20px] cursor-pointer place-items-center rounded-full border px-[3px] text-[10.5px] font-semibold tabular-nums leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50 focus-visible:ring-offset-1 ${
                  props.selected ? "ring-[1.5px] ring-offset-1" : ""
                }`}
                style={{
                  transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
                  borderColor: message ? stroke : dotFill(stroke),
                  // Filled = a solid leg (value or instruction), hollow = a
                  // message leg: the dot repeats the line's solid/dashed code.
                  background: message ? "var(--label-bg)" : dotFill(stroke),
                  color: message ? "var(--ink-2)" : onEdgeColor(stroke),
                  ...(message ? { borderStyle: "dashed" } : {}),
                  ...chipDelay,
                  ...dimStyle,
                  ...(props.selected ? ({ "--tw-ring-color": stroke } as React.CSSProperties) : {}),
                }}
              >
                {data?.ordinal != null ? (
                  data.ordinal
                ) : Glyph ? (
                  <Glyph size={12} strokeWidth={2.4} aria-hidden />
                ) : null}
              </button>
              {expanded && (
                <div
                  id={`leg-pop-${props.id}`}
                  role="tooltip"
                  className="fof-leg-pop pointer-events-none absolute z-[1000] w-max max-w-[260px] rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-left leading-tight shadow-[var(--shadow-md)]"
                  style={{
                    transform: `translate(-50%, calc(-100% - 14px)) translate(${x}px, ${y}px)`,
                  }}
                >
                  <span className="flex items-center gap-1.5">
                    {Glyph && <Glyph size={13} strokeWidth={2.2} aria-hidden className="shrink-0 text-[var(--ink-2)]" />}
                    <span className="text-[12px] font-semibold text-[var(--ink)]">
                      {data?.ordinal != null && <span className="tabular-nums">{data.ordinal}. </span>}
                      {label}
                    </span>
                    {provenance && (
                      <ProvenanceMarker
                        provenance={provenance}
                        size={11}
                        withConfidence={detail === "full"}
                        className="shrink-0"
                      />
                    )}
                  </span>
                  {route_ && <span className="mt-0.5 block text-[10.5px] font-medium text-[var(--mute)]">{route_}</span>}
                  {subline && <span className="mt-0.5 block text-[10.5px] font-medium text-[var(--mute)]">{subline}</span>}
                </div>
              )}
            </>
          )}
          {props.selected && <SelectionToolbar target={{ kind: "edge", id: props.id }} anchor={markerRef} />}
          {/* Timing layer: the leg's own timing text, shortened, under its
              marker. Full text on hover. Hidden for dimmed legs. */}
          {timingOn && !dimmed && shortTiming(data?.timing) && (
            <span
              data-timing-tag={props.id}
              title={data?.timing}
              className="pointer-events-auto absolute whitespace-nowrap rounded-[3px] border border-[var(--line)] bg-[var(--surface)] px-1 py-px font-[family-name:var(--num)] tabular-nums text-[9.5px] leading-[13px] text-[var(--ink-2)] [[data-exporting]_&]:hidden"
              style={{ transform: `translate(${x}px, ${y + (showLabels ? 14 : 13) * labelScale}px) translate(-50%, 0) scale(${labelScale})`, transformOrigin: "top center", left: 0, top: 0 }}
            >
              {shortTiming(data?.timing)}
            </span>
          )}
          {data?._notes?.map((n, i) => (
            <NotePin
              key={n}
              n={n}
              style={{ transform: `translate(${x + (12 + i * 19) * labelScale}px, ${y - 22 * labelScale}px)`, left: 0, top: 0 }}
            />
          ))}
        </EdgeLabelRenderer>
      )}
    </>
  );
});
