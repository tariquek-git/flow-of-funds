"use client";

import { create } from "zustand";

/**
 * Canvas-only view preferences, kept out of the main studio store so they never
 * touch flow data, undo history or the persisted session.
 *
 *  - showLabels: on (the desktop default) each leg shows its step number and
 *    a short label (up to 24 characters; the full text on hover and in the
 *    inspector). Off shows only the numbered dot.
 *    Remembered per browser (a reading preference, like the legend state).
 *  - hoveredEdge: the leg whose line is under the pointer, so hovering the LINE
 *    (not just the dot) reveals its details too.
 */

const KEY = "fof-show-labels-v1";

/** Short leg labels are on by default on desktop (the step number plus a
    few words reads far better than a bare number); a phone keeps the numbered
    dots. An explicit choice in the menu is remembered either way. */
function readShowLabels(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const stored = localStorage.getItem(KEY);
    if (stored === "1" || stored === "0") return stored === "1";
    return !window.matchMedia("(max-width: 480px)").matches;
  } catch {
    return false;
  }
}

type State = {
  showLabels: boolean;
  hoveredEdge: string | null;
  setShowLabels: (on: boolean) => void;
  setHoveredEdge: (id: string | null) => void;
  /** "What this simplifies" popover (numbered notes) open. */
  notesOpen: boolean;
  setNotesOpen: (open: boolean) => void;
  /** The note pin whose card is open (tap or keyboard), or null. */
  openPin: number | null;
  setOpenPin: (n: number | null) => void;
  /** The Key (Layers / Party key): open, and which tab. */
  legend: { open: boolean; tab: "layers" | "parties" };
  setLegend: (patch: Partial<{ open: boolean; tab: "layers" | "parties" }>) => void;
  feedbackOpen: boolean;
  setFeedbackOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  /** Focus mode (Ctrl/Cmd+\): every piece of UI hidden but the canvas. */
  focusMode: boolean;
  setFocusMode: (on: boolean) => void;
  /** Zoom bar (bottom-right). Off by default for a lighter first view; it
      still shows while the diagram is cropped at the legibility floor, and
      scroll or pinch zooms either way. Turned on from the ⋯ menu. */
  showZoom: boolean;
  setShowZoom: (on: boolean) => void;
  /** Desktop prompt bar minimized to a pill. */
  promptMin: boolean;
  setPromptMin: (min: boolean) => void;
};

export const useCanvasPrefs = create<State>((set) => ({
  showLabels: readShowLabels(),
  hoveredEdge: null,
  setShowLabels: (on) => {
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      // best-effort: the toggle still works for this page view
    }
    set({ showLabels: on });
  },
  setHoveredEdge: (id) => set({ hoveredEdge: id }),
  notesOpen: false,
  setNotesOpen: (notesOpen) => set({ notesOpen, openPin: null }),
  openPin: null,
  setOpenPin: (openPin) => set({ openPin }),
  // The Key popover (desktop) / sheet (phone) opens on demand from the
  // canvas toolbar's Key button; it no longer sits open over the canvas.
  legend: { open: false, tab: "layers" },
  setLegend: (patch) => set((st) => ({ legend: { ...st.legend, ...patch } })),
  feedbackOpen: false,
  setFeedbackOpen: (feedbackOpen) => set({ feedbackOpen }),
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  focusMode: false,
  setFocusMode: (focusMode) => set({ focusMode }),
  showZoom: false,
  setShowZoom: (showZoom) => set({ showZoom }),
  promptMin: false,
  setPromptMin: (promptMin) => set({ promptMin }),
}));
