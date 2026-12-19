"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useStore } from "@xyflow/react";

/**
 * Screen-size chrome anchored to something on the canvas (the selection
 * toolbar, a note card). Portalled to <body> and positioned from the anchor's
 * live rect, so it never shrinks with the zoom and never sits under edge
 * labels. Follows pans and zooms while mounted.
 */
export function FloatingAt({
  anchor,
  placement = "above",
  gap = 8,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  placement?: "above" | "below";
  gap?: number;
  children: React.ReactNode;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      const el = anchor.current;
      const r = el?.getBoundingClientRect();
      // Hide rather than freeze at the last spot when the anchor is gone,
      // collapsed (hidden layer) or panned outside the canvas pane: the chrome
      // must never float over empty canvas pointing at nothing.
      const pane = el?.closest(".react-flow")?.getBoundingClientRect();
      const visible =
        !!r &&
        (r.width > 0 || r.height > 0) &&
        (!pane || (r.right > pane.left && r.left < pane.right && r.bottom > pane.top && r.top < pane.bottom));
      if (!visible) {
        if (last !== "hidden") {
          last = "hidden";
          setPos(null);
        }
      } else if (el && r) {
        const w = box.current?.offsetWidth ?? 0;
        const cx = r.left + r.width / 2;
        const x = Math.round(Math.max(8 + w / 2, Math.min(window.innerWidth - 8 - w / 2, cx)));
        const y = Math.round(placement === "above" ? r.top - gap : r.bottom + gap);
        const key = `${x},${y}`;
        if (key !== last) {
          last = key;
          setPos({ x, y });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [anchor, placement, gap]);
  if (!pos || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={box}
      className="fixed z-[46]"
      style={{
        left: pos.x,
        top: pos.y,
        transform: placement === "above" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** Counter-scale for small canvas labels (pins, time tags) so they stay
    readable when the diagram is zoomed out to fit. Never shrinks them. */
export function useLabelScale(): number {
  const zoom = useStore((s) => s.transform[2]);
  return Math.min(1.7, Math.max(1, 1 / (zoom || 1)));
}
