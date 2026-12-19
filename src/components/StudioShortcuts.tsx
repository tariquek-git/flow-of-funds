"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { useStudio, type StudioSelected } from "@/lib/state/store";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { toggleSteps } from "./useStepsPanel";
import { setChatDock } from "@/lib/state/chatDock";
import { useDialogFocus } from "./useDialogFocus";
import { isMacLike, noopSubscribe } from "@/lib/platform";

/** The studio's few shortcuts, shown by `?`. Kept deliberately short. */
export const SHORTCUTS: ReadonlyArray<{ keys: string[]; label: string }> = [
  { keys: ["/"], label: "Ask a question" },
  { keys: ["["], label: "Steps panel" },
  { keys: ["Ctrl", "J"], label: "Show or hide the assistant" },
  { keys: ["]"], label: "Inspector" },
  { keys: ["Ctrl", "\\"], label: "Focus mode" },
  { keys: ["Esc"], label: "Close, deselect, exit focus" },
  { keys: ["?"], label: "This sheet" },
];

function typingIn(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.tagName === "SELECT" || target.isContentEditable)
  );
}

export function focusComposer() {
  const prefs = useCanvasPrefs.getState();
  setChatDock({ collapsed: false });
  if (prefs.focusMode) prefs.setFocusMode(false);
  if (prefs.promptMin) prefs.setPromptMin(false);
  requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("fof-composer")?.focus()));
}

/** Global keys for the redesigned studio: / [ ] Ctrl+\ Esc ?. */
export function useStudioShortcuts() {
  const lastSelected = useRef<StudioSelected>(null);
  useEffect(() => {
    const unsub = useStudio.subscribe((s) => {
      if (s.selected) lastSelected.current = s.selected;
    });
    const onKey = (e: KeyboardEvent) => {
      const prefs = useCanvasPrefs.getState();
      const studio = useStudio.getState();
      // Ctrl/Cmd+\ toggles focus mode from anywhere, even while typing.
      if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
        e.preventDefault();
        if (studio.flow || prefs.focusMode) prefs.setFocusMode(!prefs.focusMode);
        return;
      }
      if (e.key === "Escape") {
        if (prefs.shortcutsOpen) {
          e.stopImmediatePropagation();
          prefs.setShortcutsOpen(false);
        } else if (prefs.focusMode) {
          e.stopImmediatePropagation();
          prefs.setFocusMode(false);
        } else if (prefs.openPin != null) {
          e.stopImmediatePropagation();
          prefs.setOpenPin(null);
        }
        return;
      }
      if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        prefs.setShortcutsOpen(!prefs.shortcutsOpen);
      } else if (e.key === "/") {
        if (!studio.flow && !studio.messages.length) return;
        e.preventDefault();
        focusComposer();
      } else if (e.key === "[") {
        if (!studio.flow) return;
        e.preventDefault();
        if (prefs.focusMode) prefs.setFocusMode(false);
        toggleSteps();
      } else if (e.key === "]") {
        if (!studio.flow) return;
        e.preventDefault();
        if (prefs.focusMode) prefs.setFocusMode(false);
        if (studio.selected) studio.select(null);
        else {
          const last = lastSelected.current;
          const exists =
            last &&
            (last.kind === "node"
              ? studio.flow.nodes.some((n) => n.id === last.id)
              : studio.flow.edges.some((x) => x.id === last.id));
          studio.select(exists ? last : { kind: "node", id: studio.flow.nodes[0].id });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      unsub();
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
}

/** Focus mode: all UI hidden but the canvas; this pill brings it back. */
export function ShowUiPill() {
  return (
    <button
      type="button"
      onClick={() => useCanvasPrefs.getState().setFocusMode(false)}
      className="absolute right-4 top-4 z-40 inline-flex items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--surface)]/95 px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] shadow-sm hover:border-[var(--line-2)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
    >
      Show UI
      <kbd className="rounded border border-[var(--line)] px-1 font-mono text-[10.5px] text-[var(--mute)]">Esc</kbd>
    </button>
  );
}

export function ShortcutsSheet() {
  const open = useCanvasPrefs((s) => s.shortcutsOpen);
  const ref = useRef<HTMLDivElement>(null);
  const mac = useSyncExternalStore(noopSubscribe, isMacLike, () => false);
  useDialogFocus(ref, open);
  if (!open) return null;
  const close = () => useCanvasPrefs.getState().setShortcutsOpen(false);
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-[var(--scrim)] p-4" onClick={close}>
      <div
        ref={ref}
        role="dialog"
        aria-modal
        aria-labelledby="fof-shortcuts-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[380px] rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 shadow-[var(--shadow-md)]"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 id="fof-shortcuts-title" className="text-[15px] font-semibold text-[var(--ink)]">
            Keyboard shortcuts
          </h2>
          <button type="button" onClick={close} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-md text-[var(--mute)] hover:bg-[var(--surface-2)]">
            <X size={16} aria-hidden />
          </button>
        </div>
        <dl className="divide-y divide-[var(--line)]">
          {SHORTCUTS.map((sc) => (
            <div key={sc.label} className="flex items-center justify-between py-2 text-[13px]">
              <dt className="text-[var(--ink)]">{sc.label}</dt>
              <dd className="flex gap-1">
                {sc.keys.map((k) => (
                  <kbd key={k} className="min-w-[22px] rounded border border-[var(--line)] bg-[var(--surface)] px-1.5 text-center font-mono text-[11.5px] text-[var(--ink-2)]">
                    {mac && k === "Ctrl" ? "⌘" : k}
                  </kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
