import Link from "next/link";
import { NorthMark, Wordmark } from "./FintechNorthMark";
import { ThemeToggle } from "./ThemeToggle";
import { COMMUNITY_URL, FOOTER_LINKS } from "@/lib/site";
import "./site-header.css";

/**
 * Shared site chrome for the standalone pages (about, privacy, terms, unlock). The
 * studio is full-bleed and carries its own in-canvas chrome, so these are NOT
 * used there — they exist to make the surrounding pages read as one cohesive
 * Fintech North family rather than a scatter of disconnected documents.
 *
 * Harmonized with fintechnorth.ca and the landing: the same Polaris constellation
 * mark, the same footer lockup (FINTECH NORTH · by Tarique Khan · ©, then the
 * cross-links), and the same maple-red accent — in the light, banker-grade
 * register the studio and legal pages share.
 *
 * Server components, apart from the small ThemeToggle island in the header.
 */

/**
 * The site header (look v2): the constellation and the FLOW OF FUNDS |
 * FINTECH NORTH wordmark, the nav and the sun/moon theme toggle, white in
 * light and charcoal in dark like the studio top bar. The front door and every
 * standalone page share it. The lockup links home; the nav opens the studio.
 * Styles live in ./site-header.css (not landing.css), so
 * inner pages get the header without the landing's page-level rules.
 */
export function SiteHeader() {
  return (
    <header className="fl-header">
      <div className="fl-header-in">
        <Link className="fl-lockup" href="/" aria-label="Flow of Funds, by Fintech North">
          <NorthMark size={28} className="fl-lockup-mark" />
          <Wordmark compact />
        </Link>
        <nav className="fl-nav" aria-label="Site">
          <a href="/studio" aria-label="Open the studio">
            <span className="fl-nav-studio-long">Open the studio</span>
            <span className="fl-nav-studio-short" aria-hidden="true">Studio</span>
          </a>
          <ThemeToggle className="fs-theme fl-theme" />
        </nav>
      </div>
    </header>
  );
}

/**
 * Shared footer, mirroring the fintechnorth.ca lockup: the constellation +
 * FINTECH NORTH, whose tool it is, and the copyright, then the site links:
 * About, Contact (mailto), Privacy and Terms (lib/site.ts FOOTER_LINKS, the
 * same set as the landing footer). `currentPage` drops the
 * self-link so a page never links to itself.
 */
export function SiteFooter({
  currentPage,
}: {
  currentPage?: "privacy" | "terms" | "about";
}) {
  // Phones: 44px tap targets (2026-10-02 QA measured 15 to 21px); the text
  // itself is unchanged.
  const linkClass =
    "underline-offset-2 hover:text-[var(--ink)] hover:underline max-md:inline-flex max-md:min-h-11 max-md:min-w-11 max-md:items-center max-md:justify-center";
  return (
    <footer className="mt-16 border-t border-[var(--line)]">
      <div className="mx-auto w-[min(960px,calc(100vw-40px))] py-7 text-center">
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-[12px] text-[var(--mute)]">
          <NorthMark size={16} />
          <span>A <a href={COMMUNITY_URL} className={linkClass}>Fintech North</a> project · © {new Date().getFullYear()}</span>
        </div>
        <nav
          aria-label="Footer"
          className="mt-2.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11.5px] text-[var(--mute)] max-md:mt-0 max-md:gap-y-0"
        >
          {FOOTER_LINKS.filter((l) => l.key !== currentPage).map((l) =>
            l.internal ? (
              <Link key={l.key} href={l.href} className={linkClass}>
                {l.label}
              </Link>
            ) : (
              <a key={l.key} href={l.href} rel={l.key === "author" ? "me" : undefined} className={linkClass}>
                {l.label}
              </a>
            ),
          )}
        </nav>
      </div>
    </footer>
  );
}
