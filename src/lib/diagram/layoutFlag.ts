"use client";

import { useSyncExternalStore } from "react";

/**
 * Layout flag. v2 (ELK role grid, lib/diagram/layoutV2) is the default
 * (LAYOUT_V2_DEFAULT). `?layout=v1` is the escape hatch for one release: it
 * switches back to the dagre map and is remembered in localStorage until
 * `?layout=v2`. Lanes and Timeline views always use their own v1 layouts.
 */
const KEY = "fof.layout";

import { LAYOUT_V2_DEFAULT } from "./layoutV2";
export { LAYOUT_V2_DEFAULT };

export function readLayoutFlag(): boolean {
  if (typeof window === "undefined") return LAYOUT_V2_DEFAULT;
  try {
    const q = new URLSearchParams(window.location.search).get("layout");
    if (q === "v2" || q === "v1") window.localStorage.setItem(KEY, q);
    const v = q === "v2" || q === "v1" ? q : window.localStorage.getItem(KEY);
    return v === "v2" || v === "v1" ? v === "v2" : LAYOUT_V2_DEFAULT;
  } catch {
    return LAYOUT_V2_DEFAULT;
  }
}

const noop = () => () => {};

/** The default on the server and during hydration, then the stored flag. */
export function useLayoutV2(): boolean {
  return useSyncExternalStore(noop, readLayoutFlag, () => LAYOUT_V2_DEFAULT);
}

/** The query a share link needs so its page draws what the author sees:
    empty when the studio is on the default layout, else "?layout=vN". */
export function layoutShareQuery(): string {
  const v2 = readLayoutFlag();
  return v2 === LAYOUT_V2_DEFAULT ? "" : `?layout=${v2 ? "v2" : "v1"}`;
}
