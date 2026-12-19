"use client";

import { memo, useRef, useState } from "react";
import { BaseEdge, EdgeLabelRenderer, type EdgeProps, useViewport } from "@xyflow/react";
import type { FoFEdge } from "@/lib/schema/flow";
import type { ElementProvenance } from "@/lib/export/exhibit";
import { dotFill, edgeStyle, onEdgeColor, stepCueText } from "@/lib/diagram/edgeStyle";
import { stepCapsuleWidth, type V2Edge } from "@/lib/diagram/layoutV2";
import { roundedOrthogonal } from "@/lib/diagram/routing";
import { useStudio } from "@/lib/state/store";
import { provenanceAria } from "./ProvenanceMarker";
import { StepCue } from "./edgeGlyph";
import { NotePin } from "./NotePin";
import { SelectionToolbar } from "./SelectionToolbar";

type EdgeData = FoFEdge & {
  _dimmed?: boolean;
  _v2?: V2Edge;
  _provenance?: ElementProvenance;
  _from?: string;
  _to?: string;
  _notes?: number[];
};

/**
 * Layout v2 leg (default map layout). The route and the label box both come
 * from ELK (lib/diagram/layoutV2), which reserved room for the label before
 * placing cards, so nothing here moves a label after the fact. The pill is
 * "step · short label" (1 or 2 lines of <= 24 chars, cut at a clause
 * boundary rather than an ellipsis) plus the timing text when the Timing
 * layer is on, in the SAME pill (no separate tag to collide). The full label,
 * route and timing are on hover / focus and in the inspector.
 */
export const FofEdgeV2View = memo(function FofEdgeV2View(props: EdgeProps) {
  const select = useStudio((s) => s.select);
  const { zoom } = useViewport();
  const data = props.data as unknown as EdgeData | undefined;
  const g = data?._v2;
  const dimmed = !!data?._dimmed && !props.selected;
  const markerRef = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState(false);
  if (!data || !g || g.points.length < 2) return null;

  const path = roundedOrthogonal(g.points, 8);
  // Colour, dash and message/money come from edgeStyle.ts, exactly as the v1
  // leg (FofEdge) reads them: buildEdges puts the stroke + dash on props.style,
  // and the step dot is hollow + dashed only when edgeStyle says "message".
  const look = edgeStyle(data);
  const stroke = (props.style?.stroke as string) ?? look.color;
  const message = look.message;
  const label = data.label ?? data.type;
  const route = data._from && data._to ? `${data._from} → ${data._to}` : "";
  const tooltip = `${data.ordinal ? `${stepCueText(data, data.ordinal)}: ` : ""}${label}${route ? `, ${route}` : ""} · ${data.type} · ${data.rail} · ${data.currency}${data.timing ? ` · ${data.timing}` : ""}`;
  const l = g.label;
  const cx = l ? l.x + l.w / 2 : g.points[0].x;
  const cy = l ? l.y + l.h / 2 : g.points[0].y;
  const showPop = hover && !dimmed && !props.selected;
  const lines = g.lines?.length ? g.lines : [g.text];
  const twoLine = lines.length > 1;
  // At overview zoom, the full pills compete with each other and with the
  // shape of the flow. Keep the numbered, clickable anchors visible; expose
  // the complete label and timing on hover/focus or after selection.
  const overview = zoom < 0.72 && !props.selected && !hover;
  const pillWidth = overview ? (data.ordinal != null ? stepCapsuleWidth(data.ordinal) + 2 : 32) : l?.w;
  const pillHeight = overview ? 26 : l?.h;
  const pillX = overview && l ? l.x + (l.w - pillWidth!) / 2 : l?.x;
  const pillY = overview && l ? l.y + (l.h - pillHeight!) / 2 : l?.y;

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        markerStart={props.markerStart}
        interactionWidth={16}
        style={{ ...props.style, ...(props.selected || showPop ? { strokeWidth: ((props.style?.strokeWidth as number) ?? 1.5) + 0.75 } : {}) }}
      />
      {/* Inactive paths remain as context; their labels must not compete with
          the selected layer. All layers (or selecting the step) restores them. */}
      {l && !dimmed && (
        <EdgeLabelRenderer>
          <button
            ref={markerRef}
            data-edge-id={props.id}
            data-v2-label={props.id}
            data-dimmed={dimmed ? "1" : undefined}
            onClick={(e) => {
              e.stopPropagation();
              if (!dimmed) select({ kind: "edge", id: props.id });
            }}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            onFocus={() => setHover(true)}
            onBlur={() => setHover(false)}
            aria-label={`About this step. ${tooltip}${data._provenance ? `. ${provenanceAria(data._provenance)}` : ""}`}
            title={overview ? `${stepCueText(data, data.ordinal)}. Select or focus to show label and timing.` : tooltip}
            aria-pressed={!!props.selected}
            tabIndex={dimmed ? -1 : undefined}
            className={`fof-pill pointer-events-auto absolute left-0 top-0 flex items-center justify-start gap-[7px] overflow-hidden whitespace-nowrap border bg-[var(--label-bg)] pl-[3px] pr-2.5 leading-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50 ${props.selected ? "ring-[1.5px]" : ""}`}
            style={{
              width: pillWidth,
              height: pillHeight,
              borderRadius: overview || !twoLine ? 9999 : 14,
              transform: `translate(${pillX}px, ${pillY}px)`,
              ...(overview ? { paddingLeft: 0, paddingRight: 0, gap: 0 } : {}),
              borderColor: props.selected ? stroke : "var(--label-line)",
              ...(dimmed ? { opacity: 0.2, pointerEvents: "none" as const } : {}),
              ...(props.selected ? ({ "--tw-ring-color": stroke } as React.CSSProperties) : {}),
            }}
          >
            {(data.ordinal != null || overview) && (
              <span className="inline-flex shrink-0 items-center gap-[4px]">
                {/* The step number in its own circle, nothing else inside it,
                    so it always reads as a step number (2026-11-09: a "%" cue
                    touching the digit read as "8% interchange"). */}
                <span
                  data-step-dot=""
                  className="inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-full px-[5px] text-[10.5px] font-semibold tabular-nums"
                  style={message ? { background: "var(--label-bg)", boxShadow: `inset 0 0 0 1.25px ${stroke}`, color: "var(--mute)" } : { background: dotFill(stroke), color: onEdgeColor(stroke) }}
                >
                  {data.ordinal ?? "•"}
                </span>
                {/* Type cue after the circle, smaller and muted ($ money,
                    envelope message, arrows settlement, % fee). Decorative: the
                    button's aria-label carries "Step 8, interchange". Kept at
                    overview zoom, where the shape is all a reader has to tell
                    the legs apart. */}
                {data.ordinal != null && (
                  <span className="inline-flex text-[var(--mute)]">
                    <StepCue kind={look.kind} size={8} />
                  </span>
                )}
              </span>
            )}
            {!overview && (
              <span className="text-[12.5px] font-medium text-[var(--ink-2)]">
                {twoLine
                  ? lines.map((ln, i) => (
                      <span key={i} className="block leading-[15px]">
                        {ln}
                      </span>
                    ))
                  : g.text}
              </span>
            )}
            {!overview && g.timing && (
              <span className="ml-[3px] border-l border-[var(--line)] pl-[8px] font-[family-name:var(--num)] tabular-nums text-[10px] text-[var(--mute)]">{g.timing}</span>
            )}
          </button>
          {showPop && (
            <div
              role="tooltip"
              className="fof-leg-pop pointer-events-none absolute left-0 top-0 z-[1000] w-max max-w-[260px] rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-left leading-tight shadow-[var(--shadow-md)]"
              style={{ transform: `translate(-50%, calc(-100% - 14px)) translate(${cx}px, ${cy}px)` }}
            >
              <span className="block text-[12px] font-semibold text-[var(--ink)]">
                {data.ordinal != null && <span className="tabular-nums">{data.ordinal}. </span>}
                {label}
              </span>
              {route && <span className="mt-0.5 block text-[10.5px] font-medium text-[var(--mute)]">{route}</span>}
              {(data.rail || data.timing) && (
                <span className="mt-0.5 block text-[10.5px] font-medium text-[var(--mute)]">{[data.rail, data.timing].filter(Boolean).join(" · ")}</span>
              )}
            </div>
          )}
          {props.selected && <SelectionToolbar target={{ kind: "edge", id: props.id }} anchor={markerRef} />}
          {data._notes?.map((n, i) => (
            <NotePin key={n} n={n} style={{ transform: `translate(${l.x + l.w - 6 + i * 19}px, ${l.y - 14}px)`, left: 0, top: 0 }} />
          ))}
        </EdgeLabelRenderer>
      )}
    </>
  );
});
