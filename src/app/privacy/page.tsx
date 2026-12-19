import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy · Flow of Funds",
  description: "What we count, what we leave out, and how to turn counting off.",
  robots: { index: false, follow: false },
};

const LAST_UPDATED = "October 5, 2026";

const linkClass = "font-medium text-[var(--ink)] underline underline-offset-2 decoration-[var(--line-2)] hover:decoration-[var(--ink)]";

export default function PrivacyPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto w-[min(720px,calc(100vw-40px))] py-12">
        <header className="pb-6">
          <h1 className="text-[28px] font-semibold tracking-tight text-[var(--ink)] sm:text-[32px]">Privacy</h1>
          <p className="mt-2 text-[13px] text-[var(--mute)]">Last updated {LAST_UPDATED}.</p>
        </header>

        <div className="space-y-4 border-t border-[var(--line)] pt-6 text-[15px] leading-relaxed text-[var(--ink)]">
          <p>Flow of Funds is an independent Fintech North project. You don&apos;t need an account.</p>
          <p>
            We count a few things so we can make the tool better. We see which pages people open, what
            they click, and which features get used. We also see a rough idea of the device and the
            country.
          </p>
          <p>
            What you type is taken out of those counts. We don&apos;t collect names. We don&apos;t show
            ads, and we don&apos;t sell any of this.
          </p>
          <p>
            Don&apos;t want to be counted? If your browser sends Global Privacy Control or Do Not Track,
            we count nothing. To turn it off for this browser without that setting, open
            any page and put <code>?notrack=1</code> at the end of the address, like{" "}
            <code>/studio?notrack=1</code>. This browser remembers. Put <code>?notrack=0</code> there if you
            change your mind.
          </p>
          <p className="text-[13.5px] text-[var(--mute)]">
            For the curious: the counts come from Google Analytics and Vercel Analytics.
          </p>
          <p>
            Questions? Write to{" "}
            <a href={`mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds`} className={linkClass}>
              {CONTACT_EMAIL}
            </a>
            . The{" "}
            <a href="/terms" className={linkClass}>
              terms
            </a>{" "}
            are here too.
          </p>
        </div>
      </main>
      <SiteFooter currentPage="privacy" />
    </>
  );
}
