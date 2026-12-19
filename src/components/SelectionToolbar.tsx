"use client";

import type { RefObject } from "react";
import { useStudio } from "@/lib/state/store";
import { FloatingAt } from "./FloatingAt";
import { useIsMobile } from "@/lib/state/useIsMobile";
import { askAbout } from "./ElementExplainer";

/** Small floating toolbar over the selected party or leg: Explain, Ask, Edit.
    Desktop only (the phone uses the bottom sheet's own buttons). */
export function SelectionToolbar({
  target,
  anchor,
}: {
  target: { kind: "node" | "edge"; id: string };
  anchor: RefObject<HTMLElement | null>;
}) {
  const isMobile = useIsMobile();
  const mode = useStudio((s) => s.inspectMode);
  const busy = useStudio((s) => s.busy);
  // Stale-selection guard (beta 2 LOW): once the conversation takes over (Ask,
  // or a chat turn is running) the bar would hover over an element the user
  // has moved on from. The side panel still shows the selection.
  const chatOpen = useStudio((s) => s.chatOpen);
  if (isMobile || busy || chatOpen) return null;
  const btn = (on: boolean) =>
    `px-2.5 py-1 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-[var(--focus)] ${
      // Chrome tokens, not white: look v2 made the chrome white in the light
      // theme, which left white-on-white labels (an empty-looking pill).
      on ? "font-semibold text-[var(--chrome-text)]" : "text-[var(--chrome-text-2)] hover:text-[var(--chrome-text)]"
    }`;
  return (
    <FloatingAt anchor={anchor} gap={10}>
    <span
      role="toolbar"
      aria-label="Selection"
      data-selection-toolbar
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="pointer-events-auto inline-flex items-center divide-x divide-[var(--chrome-line-2)] whitespace-nowrap rounded-lg border border-[var(--chrome-line-2)] bg-[var(--chrome-1)] py-0.5 shadow-[var(--shadow-md)]"
    >
      <button type="button" className={btn(mode === "explain")} onClick={() => useStudio.getState().setInspectMode("explain")}>
        Explain
      </button>
      <button type="button" className={btn(false)} onClick={() => askAbout(target)}>
        Ask
      </button>
      <button type="button" disabled={busy} className={`${btn(mode === "edit")} disabled:opacity-40`} onClick={() => useStudio.getState().setInspectMode("edit")}>
        Edit
      </button>
    </span>
    </FloatingAt>
  );
}
