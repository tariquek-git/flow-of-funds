"use client";

import { useEffect, useState } from "react";
import { HINT_INTERVAL_MS } from "@/lib/promptHints";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";

/**
 * Returns one hint from `hints`, advancing slowly while `paused` is false.
 * Callers pause it while the field is focused or has text, so the placeholder
 * never changes under someone who is reading or typing. Under
 * prefers-reduced-motion it stays on the first hint and never rotates.
 */
export function useRotatingHint(hints: readonly string[], paused: boolean): string {
  const reduce = usePrefersReducedMotion();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (paused || reduce || hints.length < 2) return;
    const id = window.setInterval(() => {
      // Skip a tick while the tab is hidden, so a return does not land mid-jump.
      if (document.visibilityState !== "visible") return;
      setIndex((i) => (i + 1) % hints.length);
    }, HINT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [paused, reduce, hints.length]);

  return hints[index % hints.length] ?? "";
}
