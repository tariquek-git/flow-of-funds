import type { FlowLens } from "./store";

/**
 * Layer chip logic for the studio top bar, pure so it is unit tested
 * (scripts/check-studio.ts). The chips map onto the existing layer model
 * (FlowLens: the edge `layers` tags plus the custody "Where it sits" lens);
 * Timing is a display overlay (time tags on the arrows), not a new layer.
 *
 *  - All: every layer, time tags on.
 *  - A plain click on a layer isolates it (time tags off).
 *  - Shift-click (and every toggle in the More menu) adds or removes a layer;
 *    removing the last one falls back to All.
 *  - Timing toggles the time tags and leaves the layers as they are.
 */
export type ChipKey = FlowLens | "timing";
export type ChipState = { layers: FlowLens[]; timing: boolean };

export const PRIMARY_CHIPS: ReadonlyArray<{ key: ChipKey; label: string; description: string }> = [
  { key: "all", label: "All", description: "The whole flow, with time tags." },
  { key: "money", label: "Money", description: "Debits, credits and transfers of value." },
  { key: "message", label: "Messages", description: "Instructions and confirmations. A message does not move money." },
  { key: "settlement", label: "Settlement", description: "Where the banks settle with each other." },
  { key: "timing", label: "Timing", description: "When each step happens, on the arrows." },
];

export const MORE_CHIPS: ReadonlyArray<{ key: FlowLens; label: string; description: string }> = [
  { key: "ledger", label: "Ledger", description: "Ledger entries the diagram describes. Missing entries are not inferred." },
  { key: "exception", label: "Exceptions", description: "Refunds, returns, chargebacks and other exception paths." },
  { key: "custody", label: "Where it sits", description: "Where the money actually sits between steps: settlement accounts and pending balances, when specified." },
];

export function normalizeLayers(list: readonly FlowLens[]): FlowLens[] {
  return !list.length || list.includes("all") ? ["all"] : [...new Set(list)];
}

export function chipClick(state: ChipState, key: ChipKey, add: boolean): ChipState {
  if (key === "all") return { layers: ["all"], timing: true };
  if (key === "timing") return { layers: state.layers, timing: !state.timing };
  if (!add) return { layers: [key], timing: false };
  const base = state.layers.includes("all") ? [] : state.layers;
  const next = base.includes(key) ? base.filter((l) => l !== key) : [...base, key];
  return { layers: normalizeLayers(next), timing: state.timing };
}

/** Is this chip pressed? "All" only when every layer shows. */
export function chipActive(state: ChipState, key: ChipKey): boolean {
  if (key === "timing") return state.timing;
  if (key === "all") return state.layers.includes("all");
  return state.layers.includes(key);
}
