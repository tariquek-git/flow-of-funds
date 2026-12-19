"use client";

import { useMemo, useRef } from "react";
import { BookmarkPlus, Trash2, X } from "lucide-react";
import { layoutFlow } from "@/lib/diagram/layout";
import type { SavedFlow } from "@/lib/flows/myflows";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { useStudio } from "@/lib/state/store";
import { useDialogFocus } from "./useDialogFocus";

// Thumbnail boxes: graphite tones by party type, cobalt for the settlement
// side (treasury), matching the canvas.
const TYPE_COLORS: Record<string, string> = {
  endpoint: "var(--ink)",
  institution: "var(--ink-2)",
  intermediary: "var(--mute)",
  treasury: "var(--settle)",
};

type ThumbShapes = {
  lines: { x1: number; y1: number; x2: number; y2: number; color: string; dash: boolean }[];
  boxes: { x: number; y: number; color: string }[];
};
// Saved flows change between saves, so their cache key embeds savedAt.
const thumbCache = new Map<string, ThumbShapes>();

/** Tiny static preview rendered straight from the flow's own layout. */
function Thumb({ id, flow }: { id: string; flow: FlowOfFunds }) {
  const shapes = useMemo(() => {
    const cached = thumbCache.get(id);
    if (cached) return cached;
    const { nodes } = layoutFlow(flow, "standard");
    const parties = nodes.filter((n) => n.type === "fofNode");
    const pos = new Map(parties.map((n) => [n.id, n.position]));
    const xs = parties.map((n) => n.position.x);
    const ys = parties.map((n) => n.position.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const w = Math.max(...xs) - minX + 224;
    const h = Math.max(...ys) - minY + 96;
    const sx = (x: number) => ((x - minX) / w) * 204 + 8;
    const sy = (y: number) => ((y - minY) / (h || 1)) * 86 + 8;
    const computed: ThumbShapes = {
      lines: flow.edges
        .map((e) => {
          const s = pos.get(e.source);
          const t = pos.get(e.target);
          if (!s || !t) return null;
          const money = ["settlement", "funding", "transfer"].includes(e.type);
          return {
            x1: sx(s.x + 224),
            y1: sy(s.y + 48),
            x2: sx(t.x),
            y2: sy(t.y + 48),
            color: money ? "var(--settle)" : "var(--msg)",
            dash: ["notification", "reconciliation"].includes(e.type),
          };
        })
        .filter(Boolean) as { x1: number; y1: number; x2: number; y2: number; color: string; dash: boolean }[],
      boxes: parties.map((n) => ({
        x: sx(n.position.x),
        y: sy(n.position.y),
        color: TYPE_COLORS[(n.data as { type: string }).type] ?? "var(--mute)",
      })),
    };
    thumbCache.set(id, computed);
    return computed;
  }, [id, flow]);

  return (
    <svg viewBox="0 0 220 102" className="h-[92px] w-full rounded-md bg-[var(--surface-2)]">
      {shapes.lines.map((l, i) => (
        <line
          key={i}
          x1={l.x1}
          y1={l.y1}
          x2={l.x2}
          y2={l.y2}
          style={{ stroke: l.color }}
          strokeWidth="1.1"
          strokeDasharray={l.dash ? "3 2" : undefined}
          opacity="0.7"
        />
      ))}
      {shapes.boxes.map((b, i) => (
        <rect
          key={i}
          x={b.x}
          y={b.y}
          width="22"
          height="9"
          rx="2"
          style={{ fill: "var(--surface)", stroke: b.color }}
          strokeWidth="1.4"
        />
      ))}
    </svg>
  );
}

function jurisdictionLabel(flow: FlowOfFunds): string {
  return flow.metadata.jurisdiction.join("·");
}

function FlowCard({
  thumbId,
  flow,
  onLoad,
  onDelete,
  savedAt,
}: {
  /** Thumb cache key: includes savedAt so re-saves redraw. */
  thumbId: string;
  flow: FlowOfFunds;
  onLoad: () => void;
  onDelete: () => void;
  savedAt: string;
}) {
  const m = flow.metadata;
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={onLoad}
        className="flex w-full flex-col rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5 text-left shadow-sm transition-shadow hover:border-[var(--ink-2)] hover:shadow-md"
      >
        <Thumb id={thumbId} flow={flow} />
        <div className="mt-2 flex items-start justify-between gap-2">
          <span className="text-[12px] font-bold leading-tight text-[var(--ink)]">{m.title}</span>
          <span
            className="shrink-0 rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[9px] font-bold text-[var(--ink-2)]"
          >
            {jurisdictionLabel(flow)}
          </span>
        </div>
        {m.description && (
          <p className="mt-1 line-clamp-2 text-[10.5px] leading-snug text-[var(--mute)]">
            {m.description}
          </p>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {/* Rails as plain text: no third-party marks (PRODUCT.md). */}
          {m.primaryRails.slice(0, 2).map((r) => (
            <span
              key={r}
              className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--mute)]"
            >
              {r}
            </span>
          ))}
          <span className="text-[9px] font-medium text-[var(--mute)]">
            Saved {new Date(savedAt).toLocaleDateString("en-CA")}
          </span>
          <span className="ml-auto text-[10.5px] font-semibold text-[var(--red-text)] opacity-100 transition-opacity min-[721px]:opacity-0 min-[721px]:group-focus-within:opacity-100 min-[721px]:group-hover:opacity-100">
            Load flow →
          </span>
        </div>
      </button>
      <button
        onClick={onDelete}
        title={`Delete "${m.title}" from My flows`}
        aria-label={`Delete "${m.title}" from My flows`}
        className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-md border border-[var(--line)] bg-[var(--surface)] text-[var(--mute)] opacity-0 shadow-sm transition-opacity hover:text-[var(--red-text)] focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Trash2 size={12} />
      </button>
    </div>
  );
}

/**
 * My flows: the diagrams this visitor saved on this device (the bookmark icon
 * or ⌘S). User data, so it keeps working exactly as before. There is no
 * example library here any more (2026-10-02): the tool draws every flow.
 * Opened from the studio menu, an empty canvas or a ?library=1 link; the
 * popover id stays "library" so those links keep working.
 */
export function MyFlowsDialog() {
  const popover = useStudio((s) => s.popover);
  const setPopover = useStudio((s) => s.setPopover);
  const loadFlow = useStudio((s) => s.loadFlow);
  const deleteMyFlow = useStudio((s) => s.deleteMyFlow);
  const clearMyFlows = useStudio((s) => s.clearMyFlows);
  const myFlows = useStudio((s) => s.myFlows);
  const busy = useStudio((s) => s.busy);

  // Modal focus: move focus into the dialog while open, trap Tab, restore on
  // close (shared with the other aria-modal surfaces).
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, popover === "library");

  if (popover !== "library") return null;

  const loadSaved = (slot: SavedFlow) => {
    if (busy) return;
    setPopover(null);
    loadFlow(slot.flow, `Loaded **${slot.flow.metadata.title}** from My flows.`);
  };

  return (
    <div
      className="fixed inset-0 z-[55] flex items-center justify-center bg-[var(--scrim)] p-3 backdrop-blur-[2px] min-[721px]:p-6"
      onClick={() => setPopover(null)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-flows-title"
        aria-describedby="my-flows-description"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[calc(100dvh-24px)] w-full flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-md)] min-[721px]:max-h-[82vh] min-[721px]:w-[min(900px,95vw)]"
      >
        <header className="relative flex items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3 min-[721px]:px-5">
          <div className="min-w-0 pr-12">
            <h2 id="my-flows-title" className="text-[15px] font-bold tracking-tight text-[var(--ink)]">
              My flows
            </h2>
            <p id="my-flows-description" className="max-w-[58ch] text-[12px] leading-snug text-[var(--mute)] min-[721px]:text-[11px]">
              Diagrams you saved on this device.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close My flows"
            onClick={() => setPopover(null)}
            className="absolute right-3 top-3 grid min-h-11 min-w-11 shrink-0 place-items-center rounded-md text-[var(--mute)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50"
          >
            <X size={18} aria-hidden />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-4 py-4 min-[721px]:px-5">
          {myFlows.length > 0 ? (
            <>
              <div className="mb-2 flex items-start justify-between gap-2">
                <p className="flex items-start gap-2 rounded-lg border border-[var(--line)] border-l-2 border-l-[var(--red)] bg-[var(--surface)] px-3 py-2 text-[11px] leading-snug text-[var(--ink)]">
                  <BookmarkPlus size={14} className="mt-0.5 shrink-0" />
                  This device remembers your saved flows between visits. On a shared computer,
                  select Clear all when you finish. Export JSON or copy a link to keep a flow
                  anywhere else.
                </p>
                <button
                  onClick={() => {
                    if (
                      confirm(
                        `Clear all ${myFlows.length} saved flow${myFlows.length === 1 ? "" : "s"} from this device? This can't be undone.`,
                      )
                    )
                      clearMyFlows();
                  }}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--mute)] hover:text-[var(--red-text)]"
                >
                  Clear all
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 min-[721px]:grid-cols-2 lg:grid-cols-3">
                {myFlows.map((slot) => (
                  <FlowCard
                    key={slot.slotId}
                    thumbId={`${slot.slotId}:${slot.savedAt}`}
                    flow={slot.flow}
                    savedAt={slot.savedAt}
                    onLoad={() => loadSaved(slot)}
                    onDelete={() => {
                      if (confirm(`Delete "${slot.flow.metadata.title}" from My flows?`))
                        deleteMyFlow(slot.slotId);
                    }}
                  />
                ))}
              </div>
            </>
          ) : (
            <p className="flex items-center gap-2 rounded-xl border border-dashed border-[var(--line)] bg-[var(--surface)] px-3 py-3 text-[11px] leading-snug text-[var(--mute)]">
              <BookmarkPlus size={14} className="shrink-0" />
              Flows you save (bookmark icon top-right<span className="hidden sm:inline">, or ⌘S</span>) appear here. Named slots,
              remembered on this device between visits.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
