import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { DEFAULT_OG_IMAGE } from "../_og/brand";
import {
  AUTHOR_NAME,
  AUTHOR_URL,
  AUTHOR_LINKEDIN_URL,
  BUILT_BY,
  COMMUNITY_NAME,
  COMMUNITY_URL,
  CONTACT_EMAIL,
  CONTACT_HREF,
} from "@/lib/site";

/**
 * /about: one short section, why I built it and how it works (owner,
 * 2026-10-02: "consolidate ... into one; no need to over-complicate"), then
 * the colophon: Fintech North, the byline and the one contact. Tarique speaks
 * as "I" here (the product elsewhere speaks as "we"), in the Fintech North
 * voice: dry, plain, no hype, Canadian spelling, no em dashes. The "how it
 * works" lines must stay true to PRODUCT.md "Where answers come from".
 * Ungated (middleware PUBLIC) and indexable (sitemap.ts).
 */

const TITLE = "Tarique Khan · About Flow of Funds";
const DESCRIPTION =
  "Why Tarique Khan built Flow of Funds, and how it works: payments knowledge he curates, official sources when it doesn't know, and labelled best guesses otherwise.";
const SITE_URL = "https://flows.fintechnorth.ca";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  authors: [{ name: AUTHOR_NAME, url: AUTHOR_URL }],
  creator: AUTHOR_NAME,
  publisher: COMMUNITY_NAME,
  alternates: { canonical: `${SITE_URL}/about` },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    // This page connects the person and the project. A website card uses the
    // existing site-wide image consistently across public pages.
    type: "website",
    url: `${SITE_URL}/about`,
    siteName: "Flow of Funds, by Fintech North",
    locale: "en_CA",
    // Same site-wide default card as the landing (the dynamic /opengraph-image).
    images: [DEFAULT_OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: [DEFAULT_OG_IMAGE],
  },
  robots: { index: true, follow: true },
};

// Structured data connects the project to its author and his own profile.
// Plain JSON, no script execution.
const JSON_LD = {
  "@context": "https://schema.org",
  "@type": "AboutPage",
  url: `${SITE_URL}/about`,
  name: TITLE,
  inLanguage: "en-CA",
  mainEntity: {
    "@type": "WebApplication",
    name: "Flow of Funds",
    url: SITE_URL,
    applicationCategory: "EducationalApplication",
    author: { "@type": "Person", name: AUTHOR_NAME, url: AUTHOR_URL, sameAs: [AUTHOR_LINKEDIN_URL] },
    publisher: { "@type": "Organization", name: COMMUNITY_NAME, url: COMMUNITY_URL },
  },
};

const linkClass = "font-medium text-[var(--ink)] underline underline-offset-2 decoration-[var(--line-2)] hover:decoration-[var(--ink)]";

export default function AboutPage() {
  return (
    <div className="flex min-h-dvh w-full flex-col">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD).replace(/</g, "\\u003c") }}
      />
      <SiteHeader />
      <main className="mx-auto w-[min(680px,calc(100vw-32px))] flex-1 py-12">
        <header className="pb-6">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--mute)]">About</p>
          <h1 className="mt-2 text-[28px] font-semibold tracking-tight text-[var(--ink)] sm:text-[32px]">
            Flow of Funds
          </h1>
          <p className="mt-2 text-[14px] text-[var(--mute)]">
            <a href={AUTHOR_URL} rel="me" className={linkClass}>
              {BUILT_BY}
            </a>
            . A <a href={COMMUNITY_URL} className={linkClass}>{COMMUNITY_NAME}</a> project.
          </p>
        </header>

        <div className="border-t border-[var(--line)]" />

        <section id="why-and-how" aria-labelledby="why-and-how-h" className="mt-10">
          <h2 id="why-and-how-h" className="text-[16px] font-semibold tracking-tight text-[var(--ink)]">
            Why I built it, and how it works
          </h2>
          <div className="mt-2.5 space-y-3 text-[15px] font-light leading-relaxed text-[var(--ink)]">
            <p>
              A payment is two things: a message saying it was approved, and the money itself. Most
              people assume they travel together. They don&rsquo;t. The message runs between banks
              and networks in seconds; the money usually settles later, on a different path.
              I&rsquo;ve drawn that on whiteboards for years, so I built this: describe a payment in
              plain words and get a diagram you can edit, question and share.
            </p>
            <p>
              It works from payments knowledge I curate and review. When it doesn&rsquo;t know a
              country or rail, it checks official sources such as central banks and payment
              operators; otherwise it gives a best guess and labels it as one. If your request
              doesn&rsquo;t quite work the way you describe it, it tells you, shows how it would,
              and asks one question when your answer would change the diagram.
            </p>
            <p>
              I check it against a fixed set of 29 test payments and 120 accuracy checks. On
              average it gets about 97% of those checks right (117 of 120), and some answers still
              need correcting, so every diagram says what to verify.
            </p>
          </div>
        </section>

        <section aria-label="Contact" className="mt-10 border-t border-[var(--line)] pt-6 text-[14px] text-[var(--ink)]">
          <p>
            Want a diagram checked against your own setup, or a payments question talked through?
            Email is the best way to reach me:{" "}
            <a href={CONTACT_HREF} className={linkClass}>
              {CONTACT_EMAIL}
            </a>
            .
          </p>
          <nav aria-label="Tarique Khan links" className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
            <a href={AUTHOR_URL} rel="me" className={linkClass}>tariquekhan.ca</a>
            <a href={AUTHOR_LINKEDIN_URL} rel="me" className={linkClass}>LinkedIn</a>
            <a href={COMMUNITY_URL} className={linkClass}>Fintech North</a>
          </nav>
          <p className="mt-6 text-[13px] text-[var(--mute)]">
            Typical flows, simplified, drawn by AI, and not advice.{" "}
            <Link href="/privacy" className={linkClass}>Privacy</Link>
            {" and "}
            <Link href="/terms" className={linkClass}>Terms</Link>. Visa, Mastercard, Interac and
            other names and marks belong to their owners and are shown only to identify payment
            networks. Fintech North is not affiliated with or endorsed by them.
          </p>
        </section>
      </main>
      <SiteFooter currentPage="about" />
    </div>
  );
}
