"use client";

import { useEffect, useState } from "react";

/**
 * A tiny, zero-dependency "where are you?" layer for the landing's analytics.
 * We read the browser's IANA time zone (Intl.DateTimeFormat): no IP lookup, no
 * network call, no permission prompt, nothing stored. It maps to a coarse
 * region enum that rides on the content-free `landing_view` event, so /admin
 * can see roughly where visitors come from. Nothing on the page changes by
 * region; the city is never read or sent.
 *
 * SSR-safe: the server (and the first client paint) report DEFAULT, then an
 * effect swaps in the detected region after mount, with `ready` flipping true
 * so the view event waits for the real value.
 */

export type Region = "CA" | "US" | "BR" | "IN" | "UK" | "EU" | "AU" | "DEFAULT";

// Prefix match on the IANA zone. Order matters: Canada before the America/*
// catch-all, London before the Europe/* catch-all.
function detectRegion(tz: string): Region {
  const z = tz || "";
  if (
    /^America\/(Toronto|Montreal|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Moncton|Glace_Bay|Iqaluit|Whitehorse|Dawson|Yellowknife|Goose_Bay|Blanc-Sablon|Cambridge_Bay|Rankin_Inlet|Resolute|Creston|Fort_Nelson|Swift_Current)/.test(
      z,
    )
  )
    return "CA";
  if (/^America\/(Sao_Paulo|Bahia|Fortaleza|Recife|Manaus|Belem|Cuiaba|Campo_Grande|Porto_Velho|Rio_Branco|Maceio|Araguaina|Santarem|Boa_Vista|Eirunepe|Noronha)/.test(z))
    return "BR";
  if (/^Asia\/(Kolkata|Calcutta)/.test(z)) return "IN";
  if (/^Europe\/London/.test(z)) return "UK";
  if (/^Europe\//.test(z)) return "EU";
  if (/^(Australia\/|Pacific\/(Auckland|Chatham))/.test(z)) return "AU";
  if (/^America\//.test(z)) return "US";
  return "DEFAULT";
}

export type RegionInfo = {
  region: Region;
  /** True once the client has detected the real region (post-mount). */
  ready: boolean;
};

export function useRegion(): RegionInfo {
  const [region, setRegion] = useState<Region>("DEFAULT");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Deferred so the state updates land in a timer callback, not synchronously
    // in the effect body (keeps the cascading-render lint happy). setTimeout,
    // not requestAnimationFrame, so it still fires when the tab loads in the
    // background. The time zone never changes, so this runs exactly once.
    const id = setTimeout(() => {
      try {
        setRegion(detectRegion(Intl.DateTimeFormat().resolvedOptions().timeZone || ""));
      } catch {
        /* Intl unavailable: stay on DEFAULT. */
      }
      setReady(true);
    }, 0);
    return () => clearTimeout(id);
  }, []);

  return { region, ready };
}
