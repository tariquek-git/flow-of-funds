import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";

export const metadata: Metadata = {
  title: "Page not found · Flow of Funds",
  robots: { index: false, follow: false },
};

/** App-wide 404. Plain and useful: say what happened, then offer the three
 *  places a visitor most likely meant to go. Server component, shared chrome. */
export default function NotFound() {
  return (
    <div className="flex min-h-dvh w-full flex-col">
      <SiteHeader />
      <main className="mx-auto w-[min(680px,calc(100vw-40px))] flex-1 py-16">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--mute)]">
          404 · R03: no account / unable to locate account
        </p>
        <h1 className="mt-2 text-[28px] font-semibold tracking-tight text-[var(--ink)] sm:text-[32px]">Page not found</h1>
        <p className="mt-3 max-w-[56ch] text-[14px] leading-relaxed text-[var(--mute)]">
          This address does not match a page on Flow of Funds. It may have moved, or the link may
          be incomplete.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link
            href="/studio"
            className="rounded-lg bg-[var(--go-bg)] px-4 py-2 text-[13px] font-semibold text-[var(--go-text)] transition-colors hover:opacity-90"
          >
            Open the studio
          </Link>
          <Link
            href="/"
            className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-4 py-2 text-[13px] font-semibold text-[var(--ink)] transition-colors hover:bg-[var(--surface-2)]"
          >
            Home
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
