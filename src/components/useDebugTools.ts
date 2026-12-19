import { useSyncExternalStore } from "react";
import { useStudio } from "@/lib/state/store";

/**
 * Rarely used studio tools stay out of the default UI (owner, 2026-10-01):
 * the Developer menu (Mermaid, JSON), the Ledger and "Where it sits" layers,
 * the alternative layouts (Free canvas, By party, By time) and "Make this
 * mine". They come back with `?debug=1` on the studio URL, for anyone; the
 * admin-only internals (model, tokens, provenance tiers) still need the
 * admin cookie (store `debug`).
 *
 * The flag is read once per tab and kept in sessionStorage, so it survives the
 * studio rewriting its own URL (seed and share hand-offs strip the query).
 */
const KEY = "fof-debug-tools-v1";
let cached: boolean | null = null;

export function debugToolsOn(): boolean {
  if (cached !== null) return cached;
  let on = false;
  try {
    on = new URLSearchParams(window.location.search).get("debug") === "1";
  } catch {
    return false;
  }
  try {
    if (on) sessionStorage.setItem(KEY, "1");
    else on = sessionStorage.getItem(KEY) === "1";
  } catch {
    // Storage blocked: the URL flag alone still works for this page view.
  }
  cached = on;
  return on;
}

const noSubscribe = () => () => {};

/** True when the hidden tools should show: `?debug=1` or the admin debug view. */
export function useDebugTools(): boolean {
  const url = useSyncExternalStore(noSubscribe, debugToolsOn, () => false);
  const admin = useStudio((s) => s.debug);
  return url || admin;
}
