"use client";

import { useSyncExternalStore } from "react";
import { getChatDock, setChatDock } from "@/lib/state/chatDock";
import { useStudio } from "@/lib/state/store";
import { isMobileNow } from "@/lib/state/useIsMobile";

/**
 * Open/closed state for the desktop Steps panel (the text version of the flow).
 * A tiny external store rather than a field on the studio store: it is pure
 * view chrome, never persisted, and keeping it here avoids touching the shared
 * zustand store. On a phone the same toggle drives the existing mobileView
 * (StepView), so there is one control and one shortcut for both.
 */

export const STEPS_TOGGLE_ID = "fof-steps-toggle";
export const ELEMENT_EDITOR_ID = "fof-element-editor";
export const STEPS_HEADING_ID = "fof-steps-heading";
export const MOBILE_STEPS_HEADING_ID = "fof-mobile-steps-heading";
/** The numbered list itself (desktop panel or phone sheet; never both at
    once): the skip link's target, so keyboard focus lands in the list. */
export const STEPS_LIST_ID = "fof-steps-list";

let open = false;
/** Desktop: the Steps panel and the Assistant take turns beside the canvas
    (2026-10-02 QA: with both open the map was squeezed into a strip). Opening
    Steps collapses an open Assistant to its rail and remembers that it did,
    so closing Steps brings the Assistant back; opening the Assistant closes
    Steps (Studio.tsx). Phones are untouched: both are sheets there. */
let chatCollapsedBySteps = false;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function stepsPanelOpen(): boolean {
  return open;
}

export function useStepsPanelOpen(): boolean {
  return useSyncExternalStore(subscribe, stepsPanelOpen, () => false);
}

/** Move focus to a heading once it has rendered (next frame, twice to clear a
    React commit + layout). */
function focusSoon(id: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: false })),
  );
}

/** Show the text version and move focus to its heading so a screen reader
    announces it, or into the list itself for the skip link (`focus: "list"`).
    Works on both layouts. */
export function openSteps({ focus = "heading" }: { focus?: "heading" | "list" } = {}) {
  if (isMobileNow()) {
    useStudio.getState().setMobileView("steps");
    focusSoon(focus === "list" ? STEPS_LIST_ID : MOBILE_STEPS_HEADING_ID);
    return;
  }
  if (!open) {
    open = true;
    if (!getChatDock().collapsed) {
      chatCollapsedBySteps = true;
      setChatDock({ collapsed: true });
    }
    emit();
  }
  focusSoon(focus === "list" ? STEPS_LIST_ID : STEPS_HEADING_ID);
}

/** The Assistant was opened while Steps is open (desktop): Steps gives way,
    and the Assistant is no longer ours to restore. Focus stays where the
    Assistant put it (its composer). */
export function yieldStepsToChat() {
  chatCollapsedBySteps = false;
  if (isMobileNow() || !open) return;
  open = false;
  emit();
}

/** Hide the text version; focus returns to the toolbar toggle so keyboard users
    are never dropped on <body>. */
export function closeSteps({ restoreFocus = true }: { restoreFocus?: boolean } = {}) {
  if (isMobileNow()) {
    useStudio.getState().setMobileView("diagram");
  } else if (open) {
    open = false;
    // Give the width back to the Assistant if opening Steps took it.
    if (chatCollapsedBySteps && getChatDock().collapsed) setChatDock({ collapsed: false });
    chatCollapsedBySteps = false;
    emit();
  }
  if (restoreFocus) focusSoon(STEPS_TOGGLE_ID);
}

export function stepsVisible(): boolean {
  return isMobileNow() ? useStudio.getState().mobileView === "steps" : open;
}

export function toggleSteps() {
  if (stepsVisible()) closeSteps();
  else openSteps();
}
