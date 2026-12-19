import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Terms · Flow of Funds",
  description:
    "Terms of use for the Flow of Funds public preview: acceptable use, the informational nature of diagrams, ownership, and the absence of warranty.",
  robots: { index: false, follow: false },
};

// TODO(owner): legal sign-off needed before these are treated as binding terms.
// Operator name and governing law (Ontario) set by the owner on 2026-09-24;
// edit OPERATOR below if the legal name changes. Contact email is confirmed.
const OPERATOR = "Tarique Khan, operating Fintech North";
const LAST_UPDATED = "September 27, 2026"; // refresh on each material change

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="mt-9">
      <h2 className="text-[16px] font-semibold tracking-tight text-[var(--ink)]">{title}</h2>
      <div className="mt-2 space-y-3 text-[13.5px] leading-relaxed text-[var(--ink)]">{children}</div>
    </section>
  );
}

export default function TermsPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto w-[min(720px,calc(100vw-40px))] py-12">
      <header className="pb-6">
        <h1 className="text-[28px] font-semibold tracking-tight text-[var(--ink)] sm:text-[32px]">Terms of use</h1>
        <p className="mt-2 text-[13px] text-[var(--mute)]">
          The ground rules for using Flow of Funds. Last updated {LAST_UPDATED}.
        </p>
      </header>

      <p className="mt-2 border-t border-[var(--line)] pt-6 text-[13.5px] leading-relaxed text-[var(--ink)]">
        Flow of Funds is an independent project operated by {OPERATOR} (&ldquo;we&rdquo;), shared
        with the community as a public preview. By using it, you agree to these terms. If you do not agree, please do not use it.
      </p>

      <Section id="preview" title="A public preview">
        <p>
          This is an early preview shared openly with the community. It may change, break, or be
          taken offline at any time. Features, content, and availability are not guaranteed.
        </p>
        <p>
          To keep it available and affordable, AI generation has per-visitor rate limits and a
          daily budget for the whole service. When a limit or the budget is reached, generation
          pauses until it resets. We may also pause AI generation entirely. Saved flows, editing,
          exports, and share links keep working.
        </p>
      </Section>

      <Section id="informational" title="Diagrams are illustrative. Verify before relying on them">
        <p>
          The diagrams, labels, rails, timing, and explanations this tool produces are{" "}
          <strong>illustrative and informational only</strong>. They show how a payment typically
          works, simplified, and do not describe any specific institution&rsquo;s program. Drafts are
          AI-generated and may be incomplete, outdated, or wrong. They are <strong>not legal, compliance, regulatory, accounting, or financial
          advice</strong>, and they are not a substitute for the authoritative rules of any payment
          network, operator, or regulator.
        </p>
        <p>
          Always verify any output against primary sources, the relevant scheme rules, operator
          documentation, and applicable regulation, and your own qualified advisors before relying
          on it for a decision, a deliverable, or anything client-facing. You are responsible for how
          you use what the tool produces.
        </p>
      </Section>

      <Section id="acceptable-use" title="Acceptable use">
        <p>You agree not to:</p>
        <ul className="ml-5 list-disc space-y-1.5">
          <li>use the tool for anything unlawful, or to facilitate fraud or financial crime;</li>
          <li>
            submit confidential, personal, or sensitive information you are not authorized to share
            with a third-party AI provider;
          </li>
          <li>
            attempt to break, overload, scrape, reverse-engineer, or circumvent the rate limits
            or any access controls;
          </li>
          <li>
            call the AI endpoint from scripts or other apps, or use it as a general-purpose chatbot
            or free AI proxy for anything other than payment flows;
          </li>
          <li>submit hateful, harassing, or abusive content;</li>
          <li>
            present the tool&rsquo;s output as verified fact, professional advice, or an official
            position of any payment network or regulator;
          </li>
          <li>resell or redistribute the service.</li>
        </ul>
      </Section>

      <Section id="ownership" title="Ownership and your content">
        <p>
          The Flow of Funds application, its design, its underlying knowledge base, and its branding
          are owned by us and our licensors. Third-party marks (payment networks,
          operators, and regulators) shown for identification belong to their respective owners and
          do not imply endorsement.
        </p>
        <p>
          You keep whatever rights you have in the scenarios you describe and the diagrams you create
          with the tool. You are responsible for what you submit, and you confirm you are allowed to
          share it with us and with our AI providers. You let us store, read, and use it to run and
          improve the tool. There&rsquo;s no account, so keeping a copy (via export, a share link,
          or My Flows in your browser) is up to you. A share link is a short link to a copy of the
          diagram that we store for 90 days (if short links are unavailable, you get a longer link
          that carries the diagram inside it instead). Anyone with the link can read the diagram, so
          share only what you are comfortable making visible.
          As described in our{" "}
          <a
            href="/privacy"
            className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
          >
            privacy notice
          </a>
          , we also keep a server-side record of prompts, replies, and diagrams to review and
          improve the tool.
          That&rsquo;s not a saved-workspace or backup feature you can rely on to recover your work.
        </p>
      </Section>

      <Section id="no-warranty" title="No warranty; limitation of liability">
        <p>
          The preview is provided <strong>&ldquo;as is&rdquo; and &ldquo;as available,&rdquo;</strong>{" "}
          without warranties of any kind, express or implied, including accuracy, fitness for a
          particular purpose, or uninterrupted availability. To the fullest extent permitted by law,
          {OPERATOR} is not liable for any loss or damage arising from your use of, or reliance
          on, the tool or its output. Nothing in these terms limits rights you have under consumer
          protection laws that cannot be waived.
        </p>
      </Section>

      <Section id="law" title="Governing law">
        <p>
          These terms are governed by the laws of the Province of Ontario and the federal laws of
          Canada that apply there. Any dispute about them or the tool will be handled by the courts
          of Ontario, unless the law where you live gives you the right to bring it elsewhere.
        </p>
      </Section>

      <Section id="changes" title="Changes">
        <p>
          We may update these terms as the preview evolves; the &ldquo;last updated&rdquo; date above
          reflects the current version. Continued use after a change means you accept the updated
          terms.
        </p>
      </Section>

      <Section id="contact" title="Contact">
        <p>
          Questions about these terms? Email{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds%20terms`}
            className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
          >
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </Section>

      </main>
      <SiteFooter currentPage="terms" />
    </>
  );
}
