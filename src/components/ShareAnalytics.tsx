"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { track } from "@/lib/analytics";
import { markLandingHandoff } from "@/lib/handoff";
import { shareRefFromHref, withShareRef } from "@/lib/share-ref";
import { ComposerHints, canSend } from "./ComposerHints";

/** share_id prop, only when there is one (events stay small and content-free). */
const shareProps = (shareId: string | null | undefined) => (shareId ? { share_id: shareId } : {});

/** Page-view and print events for a shared diagram page. */
export function SharedFlowView({ valid, shareId = null }: { valid: boolean; shareId?: string | null }) {
  useEffect(() => {
    track("shared_flow_viewed", { valid, ...shareProps(shareId) });
    const onPrint = () => track("print", { surface: "share_page", ...shareProps(shareId) });
    window.addEventListener("beforeprint", onPrint);
    return () => window.removeEventListener("beforeprint", onPrint);
  }, [valid, shareId]);
  return null;
}

/** "Request a clean copy" mailto on a share page: records the click, never the text. */
export function CleanCopyLink({ href, shareId = null, children }: { href: string; shareId?: string | null; children: ReactNode }) {
  return (
    <a
      href={href}
      onClick={() => track("clean_copy_requested", { surface: "share_page", ...shareProps(shareId) })}
      className="underline underline-offset-2"
    >
      {children}
    </a>
  );
}

/**
 * The share page's first call to action: open this exact diagram in the
 * studio. The share_id rides in the studio href as ?ref= (set by the route),
 * so the click and the studio visit that follows can be traced back to this
 * share. "Describe your own payment" (below) is the page's second action,
 * placed after the steps and the trust receipt (SharedFlowPage).
 */
export function OpenSharedFlowLink({ href }: { href: string }) {
  const shareId = shareRefFromHref(href);
  return (
    <Link
      href={href}
      onClick={() => {
        track("shared_flow_opened", shareProps(shareId));
        track("shared_flow_cta_clicked", { cta: "open_in_studio", ...shareProps(shareId) });
      }}
      className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg sm:w-auto bg-[var(--go-bg)] px-5 py-2.5 text-[14px] font-semibold text-[var(--go-text)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/40"
    >
      Open in the studio →
    </Link>
  );
}

/**
 * The share page's lead action on a phone: open this diagram straight into
 * the guided walkthrough (?walk=1), one step per card with the map lighting
 * each leg. A sideways-panning diagram is hard to follow at 390px; stepping
 * through it is how a phone reader follows the money.
 */
export function WalkSharedFlowLink({ href }: { href: string }) {
  const shareId = shareRefFromHref(href);
  const hashAt = href.indexOf("#");
  const base = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  const walkHref = `${base}${base.includes("?") ? "&" : "?"}walk=1${hash}`;
  return (
    <Link
      href={walkHref}
      onClick={() => {
        track("shared_flow_opened", shareProps(shareId));
        track("shared_flow_cta_clicked", { cta: "walk_through", ...shareProps(shareId) });
      }}
      className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--go-bg)] px-5 py-2.5 text-[15px] font-semibold text-[var(--go-text)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/40 sm:w-auto"
    >
      <span aria-hidden>▶</span> Walk through it, step by step
    </Link>
  );
}

/**
 * "Describe your own payment": the landing's prompt box, inline on a share
 * page, after the diagram's steps and trust receipt. Submitting hands the
 * text to the studio exactly as the landing does (same-origin handoff token,
 * lib/handoff), plus ?ref=<share_id>.
 */
export function DescribeYourOwn({ shareId }: { shareId: string | null }) {
  const [value, setValue] = useState("");
  const submit = () => {
    const q = value.trim();
    if (!canSend(q)) return;
    // Content-free: which action, never the text.
    track("shared_flow_cta_clicked", { cta: "describe_your_own", ...shareProps(shareId) });
    markLandingHandoff(q);
    window.location.href = withShareRef(`/studio?q=${encodeURIComponent(q)}`, shareId);
  };
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="mt-6 max-w-3xl rounded-xl border border-[var(--line)] bg-[var(--surface-2)]/50 p-4"
      data-share-cta="describe-your-own"
    >
      <label htmlFor="share-own-prompt" className="text-[14px] font-semibold text-[var(--ink)]">
        Describe your own payment
      </label>
      <p className="mt-0.5 text-[12.5px] text-[var(--mute)]">
        Name the countries, banks or apps involved, and we&rsquo;ll draw who is involved and where the money goes.
      </p>
      <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-start">
        <textarea
          id="share-own-prompt"
          rows={2}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          autoComplete="off"
          placeholder="For example, paying a supplier in Mexico from a Canadian bank account"
          className="min-h-[44px] min-w-0 flex-1 resize-none rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2.5 text-[14px] text-[var(--ink)] outline-none focus:border-[var(--focus)] focus:ring-2 focus:ring-[var(--focus)]/20"
        />
        <button
          type="submit"
          disabled={!canSend(value)}
          className="fof-touch-target shrink-0 rounded-lg bg-[var(--go-bg)] px-4 py-2.5 text-[14px] font-semibold text-[var(--go-text)] transition-colors hover:opacity-90 disabled:opacity-40"
        >
          Draw it
        </button>
      </div>
      <ComposerHints value={value} className="mt-1.5" />
    </form>
  );
}
