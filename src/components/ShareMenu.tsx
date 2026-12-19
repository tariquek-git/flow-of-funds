"use client";

import { useEffect, useRef, useState } from "react";
import { track } from "@/lib/analytics";
import { encodeFlowToHash } from "@/lib/share";
import { shareIdForUrl, shareLinkMethod } from "@/lib/share-ref";
import { layoutShareQuery } from "@/lib/diagram/layoutFlag";
import { shareEmailDraft } from "@/lib/colophon";
import { useStudio } from "@/lib/state/store";
import type { FlowOfFunds } from "@/lib/schema/flow";

/**
 * "Copy link" as a Save & share menu row.
 *
 * Preferred link: a short /s/<id> (about 40 characters, fine on LinkedIn). The
 * flow is POSTed to /api/share, which validates it and stores it for 90 days.
 * If that is unavailable (no database, rate limit, offline) we fall back to the
 * old self-contained /share/<hash> link, so the button always yields a link that
 * opens this exact flow. Both routes server-render a per-flow preview and hand
 * off to the live studio.
 *
 * Confirmation: the row itself flips to "Link copied", a toast repeats it (the
 * popover can close or sit off-screen on a phone), and an always-mounted polite
 * live region announces it to screen readers.
 *
 * All window/navigator/clipboard access lives inside the click handler so the
 * component is SSR-safe.
 */

type ShareState = "idle" | "working" | "copied" | "error";

/** A clipboard write that never settles (an in-app browser can leave the
 *  permission pending; live QA 2026-10-02 saw "Making link…" and no toast)
 *  must not leave the row stuck: after `ms` it counts as not written. */
function settleWithin<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return Promise.race([p, new Promise<T>((resolve, reject) => setTimeout(() => {
    try {
      resolve(fallback());
    } catch (e) {
      reject(e);
    }
  }, ms))]);
}

/** Ask the server for a short link; null when it can't make one. */
async function shortShareUrl(flow: FlowOfFunds): Promise<string | null> {
  try {
    const res = await fetch("/api/share", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ flow }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { path?: unknown };
    return typeof data.path === "string" && /^\/s\/[A-Za-z0-9]{10}$/.test(data.path)
      ? `${window.location.origin}${data.path}`
      : null;
  } catch {
    return null;
  }
}

async function shareUrl(flow: FlowOfFunds): Promise<string> {
  const query = layoutShareQuery();
  const short = await shortShareUrl(flow);
  return short
    ? `${short}${query}`
    : `${window.location.origin}/share/${await encodeFlowToHash(flow)}${query}`;
}

export function EmailLinkMenuItem() {
  const flow = useStudio((s) => s.flow);
  const flashToast = useStudio((s) => s.flashExportToast);
  const [working, setWorking] = useState(false);

  const email = async () => {
    if (!flow || working) return;
    setWorking(true);
    try {
      const url = await shareUrl(flow);
      // The colophon (byline, why, contact, link back, provenance stamp) rides
      // in the body; lib/colophon builds it from the lib/site constants.
      const { subject, body } = shareEmailDraft(flow.metadata.title, url, flow.metadata.source);
      // Content-free share_id (lib/share-ref) so a view of this link can be
      // traced back to the email draft, as with flow_link_copied.
      const shareId = await shareIdForUrl(url).catch(() => null);
      track("flow_email_started", { method: shareLinkMethod(url), ...(shareId ? { share_id: shareId } : {}) });
      window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    } catch {
      flashToast("We couldn't make an email link for this diagram. Try Copy link instead.");
    } finally {
      setWorking(false);
    }
  };

  return (
    <button type="button" onClick={() => void email()} disabled={!flow || working}
      className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:opacity-40"
      title="Open your email app with a link to this diagram">
      {working ? "Making link…" : "Email link"}
    </button>
  );
}

export function CopyLinkMenuItem() {
  const flow = useStudio((s) => s.flow);
  const flashToast = useStudio((s) => s.flashExportToast);
  const [state, setState] = useState<ShareState>("idle");
  const [announce, setAnnounce] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Don't leave a stray revert timer running if we unmount mid-feedback.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const flash = (next: "copied" | "error", message: string) => {
    setState(next);
    setAnnounce(message);
    flashToast(message);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setState("idle");
      setAnnounce("");
    }, 2500);
  };

  const copy = async () => {
    if (!flow || state === "working") return;
    setState("working");
    const current = flow;
    // Build the link: short when the server can store it, else the long hash link.
    const urlPromise = shareUrl(current);
    // Safari drops the click's clipboard permission across an await, so start the
    // write NOW with a ClipboardItem backed by the pending link, where supported.
    const early =
      typeof ClipboardItem !== "undefined" && navigator.clipboard?.write
        ? navigator.clipboard
            .write([new ClipboardItem({ "text/plain": urlPromise.then((u) => new Blob([u], { type: "text/plain" })) })])
            .then(() => true, () => false)
        : Promise.resolve(false);

    let url = "";
    try {
      url = await urlPromise;
    } catch {
      flash("error", "We couldn't make a link for this diagram. Try again.");
      return;
    }
    try {
      if (!(await settleWithin(early, 2000, () => false))) {
        await settleWithin(navigator.clipboard.writeText(url), 2000, () => {
          throw new Error("clipboard write did not settle");
        });
      }
      // Content-free: records that a flow was shared, never the flow itself.
      flash("copied", "Link copied. Paste it anywhere to share this diagram.");
      // method short|long plus the derived share_id (lib/share-ref), so later
      // views and new diagrams can be traced back to this copy.
      void shareIdForUrl(url)
        .catch(() => null)
        .then((shareId) => track("flow_link_copied", { method: shareLinkMethod(url), ...(shareId ? { share_id: shareId } : {}) }));
    } catch {
      // Clipboard blocked (insecure context, permission, focus). Surface the
      // URL so the user can still copy it by hand, then show the failed state.
      try {
        window.prompt("Copy this link to share the exact flow:", url);
      } catch {
        // prompt() can be suppressed too, last resort is just the error label.
      }
      flash("error", "We couldn't copy automatically. Copy the link from the box instead.");
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={copy}
        disabled={!flow}
        aria-busy={state === "working"}
        title="Copy a short link to this exact diagram"
        className="w-full rounded-lg px-3 py-1.5 text-left text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        {state === "copied" ? (
          <span className="text-[var(--warn-text)]">Link copied ✓</span>
        ) : state === "error" ? (
          "Copy failed"
        ) : state === "working" ? (
          "Making link…"
        ) : (
          "Copy link"
        )}
      </button>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announce}
      </span>
    </>
  );
}
