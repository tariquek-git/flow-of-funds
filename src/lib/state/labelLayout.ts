"use client";

import { create } from "zustand";
import { placeLabels, type Box, type LabelSpec, type Point } from "@/lib/diagram/routing";

/**
 * Global leg-marker placement (numbered dots, or full chips when labels are on).
 *
 * Every FofEdge reports a LabelSpec: candidate centre points sampled along its
 * own rendered path, its measured size (flow units, since markers live inside
 * the viewport transform) and its step order. The canvas reports the card boxes.
 * placeLabels (lib/diagram/routing) re-solves the WHOLE set on any change, so a
 * marker can never be left sitting on a card or on another marker because an
 * earlier pass stopped at the first collision. Solving is batched to one
 * microtask so a full diagram mount (N reports) costs one solve, not N.
 *
 * No render loop: a spec never depends on the position it is given back.
 */

type State = {
  specs: Record<string, LabelSpec>;
  boxes: Box[];
  pos: Record<string, Point>;
  reportLabel: (id: string, spec: LabelSpec) => void;
  removeLabel: (id: string) => void;
  setBoxes: (boxes: Box[]) => void;
};

const samePts = (a: Point[], b: Point[]) =>
  a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y);
const sameSpec = (a: LabelSpec | undefined, b: LabelSpec) =>
  !!a &&
  a.order === b.order &&
  a.w === b.w &&
  a.h === b.h &&
  !!a.offPath === !!b.offPath &&
  samePts(a.cands, b.cands);

let scheduled = false;

export const useLabelLayout = create<State>((set, get) => {
  const solve = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const { specs, boxes, pos: prev } = get();
      const next = placeLabels(specs, boxes);
      // Keep identity for unchanged points so untouched edges skip re-render.
      for (const id of Object.keys(next)) {
        const p = prev[id];
        if (p && p.x === next[id].x && p.y === next[id].y) next[id] = p;
      }
      set({ pos: next });
    });
  };
  return {
    specs: {},
    boxes: [],
    pos: {},
    reportLabel: (id, spec) => {
      if (sameSpec(get().specs[id], spec)) return;
      set({ specs: { ...get().specs, [id]: spec } });
      solve();
    },
    removeLabel: (id) => {
      if (!(id in get().specs)) return;
      const specs = { ...get().specs };
      delete specs[id];
      set({ specs });
      solve();
    },
    setBoxes: (boxes) => {
      set({ boxes });
      solve();
    },
  };
});
