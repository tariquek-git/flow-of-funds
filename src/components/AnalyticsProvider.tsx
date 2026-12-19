"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

import { initAnalytics, capturePageview, trackOutbound } from "@/lib/analytics";
import { syncOptOutFromUrl } from "@/lib/analytics-optout";
import { isTrackingExcluded, logSourceNote, syncInternalFromUrl, syncLandingSrcFromUrl } from "@/lib/analytics-context";
import { outboundPlacement } from "@/lib/analytics-tags";

// Initializes Google Analytics once on the client and records a sanitized
// pageview on every route change. GA no-ops unless its env var is set.
// Localhost, *.vercel.app, automated browsers and ?notrack=1 send nothing.
export function AnalyticsProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  useEffect(() => {
    syncOptOutFromUrl();
    // ?internal=1 marks this browser's events is_internal=true (still sent on
    // production, but filterable). Synced before init so GA's config carries it.
    syncInternalFromUrl();
    // ?src=<slug> becomes landing_src and is removed from the address bar.
    syncLandingSrcFromUrl();
    logSourceNote();
    initAnalytics();
  }, []);

  useEffect(() => {
    if (!pathname || isTrackingExcluded()) return;
    capturePageview(window.location.href);
  }, [pathname]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.getAttribute("href");
      if (!href) return;
      trackOutbound(href, outboundPlacement(anchor));
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return <>{children}</>;
}
