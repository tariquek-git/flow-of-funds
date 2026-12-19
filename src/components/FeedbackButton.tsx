"use client";

import { useState } from "react";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { MessageSquare, X } from "lucide-react";
import { getSessionId, useStudio } from "@/lib/state/store";
import { track } from "@/lib/analytics";
import { internalRequestHeaders } from "@/lib/analytics-context";
import { CONTACT_EMAIL } from "@/lib/site";

// Beta feedback affordance. The product's whole value is payments accuracy, so
// the most important thing to capture is "this looks wrong" — with enough
// context (current flow + last prompt) to act on it. Posts to /api/feedback
// (gated, rate-limited, logged). Self-contained; no store mutations.

const SENTIMENTS = [
  { key: "wrong", label: "Looks wrong" },
  { key: "confusing", label: "Confusing" },
  { key: "love", label: "Love it" },
] as const;

/** Feedback form. Before the first diagram a small trigger sits bottom-right
    (so testers can flag the launch screen too); once a diagram exists the
    trigger lives in the top bar's ⋯ menu and only the form renders here. */
export function FeedbackButton({ trigger = false }: { trigger?: boolean }) {
  const open = useCanvasPrefs((s) => s.feedbackOpen);
  const setOpenPref = useCanvasPrefs((s) => s.setFeedbackOpen);
  const setOpen = (v: boolean | ((prev: boolean) => boolean)) =>
    setOpenPref(typeof v === "function" ? v(useCanvasPrefs.getState().feedbackOpen) : v);
  const [sentiment, setSentiment] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [error, setError] = useState("");

  const submit = async () => {
    if (!message.trim() || status === "sending") return;
    setStatus("sending");
    setError("");
    const { flow, messages, detail } = useStudio.getState();
    const lastPrompt = [...messages].reverse().find((m) => m.role === "user")?.text ?? "";
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        // Internal browsers (?internal=1) tag the row so /admin stats skip it.
        headers: { "Content-Type": "application/json", ...internalRequestHeaders() },
        body: JSON.stringify({
          sentiment,
          message: message.trim(),
          flowTitle: flow?.metadata.title ?? null,
          flowId: flow?.id ?? null,
          // Session id (join key to the conversation log) + the actual diagram
          // snapshot, so the note is traceable to exactly what they were seeing.
          sessionId: getSessionId(),
          flow: flow ?? null,
          lastPrompt,
          detail,
          path: typeof window !== "undefined" ? window.location.pathname : null,
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? "Couldn't send. Try again.");
      }
      track("feedback_sent", { sentiment: sentiment ?? "none" });
      setStatus("done");
      setMessage("");
      setSentiment(null);
      setTimeout(() => {
        setOpen(false);
        setStatus("idle");
      }, 1700);
    } catch (e) {
      setStatus("error");
      setError(e instanceof Error ? e.message : "Couldn't send. Try again.");
    }
  };

  if (!trigger && !open) return null;
  return (
    <div
      className={`z-[65] flex flex-col items-end gap-2 ${
        trigger ? "absolute bottom-4 right-4" : "fixed right-4 top-16 max-[480px]:left-4 max-[480px]:right-4"
      }`}
    >
      {open && (
        <div role="region" aria-label="Feedback form" className="max-h-[calc(100dvh-6rem)] w-80 max-w-full overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 shadow-[var(--shadow-md)]">
          {status === "done" ? (
            <p role="status" className="py-5 text-center text-sm text-[var(--mute)]">Thanks. Your feedback was sent.</p>
          ) : (
            <>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--ink)]">Send feedback</span>
                <button
                  type="button"
                  aria-label="Close feedback"
                  onClick={() => setOpen(false)}
                  className="fof-touch-target grid place-items-center text-[var(--mute)] transition-colors hover:text-[var(--ink)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mb-2 text-[10.5px] leading-snug text-[var(--mute)]">
                Tell us what is wrong, unclear, or working well.
              </p>
              <div className="mb-2 flex flex-wrap gap-1">
                {SENTIMENTS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSentiment(sentiment === s.key ? null : s.key)}
                    aria-pressed={sentiment === s.key}
                    className={`fof-touch-target rounded-full border px-2 py-0.5 text-[12px] transition-colors ${
                      sentiment === s.key
                        ? "border-[var(--go-bg)] bg-[var(--go-bg)] text-[var(--go-text)]"
                        : "border-[var(--line)] text-[var(--mute)] hover:border-[var(--line-2)]"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                maxLength={2000}
                aria-label="Your feedback"
                placeholder="What is wrong, unclear, or useful? Diagrams are illustrative, not advice."
                className="w-full resize-none rounded-lg border border-[var(--line)] p-2 text-sm text-[var(--ink)] outline-none transition-colors focus:border-[var(--focus)] focus:ring-2 focus:ring-[var(--focus)]/20"
              />
              {error && <p role="alert" className="mt-1 text-[11px] text-[var(--red-text)]">{error}</p>}
              <button
                type="button"
                onClick={submit}
                disabled={!message.trim() || status === "sending"}
                className="fof-touch-target mt-2 w-full rounded-lg bg-[var(--go-bg)] px-3 py-1.5 text-sm font-medium text-[var(--go-text)] transition-colors hover:opacity-90 disabled:opacity-40"
              >
                {status === "sending" ? "Sending…" : "Send feedback"}
              </button>
              <p className="mt-2 text-center text-[10.5px] leading-snug text-[var(--mute)]">
                Prefer email?{" "}
                <a
                  href={`mailto:${CONTACT_EMAIL}?subject=Flow%20of%20Funds%20feedback`}
                  className="font-medium text-[var(--red-text)] underline-offset-2 hover:underline"
                >
                  {CONTACT_EMAIL}
                </a>
              </p>
            </>
          )}
        </div>
      )}
      {trigger && <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Feedback"
        className="fof-touch-target flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)]/90 px-3 py-1.5 text-xs font-medium text-[var(--mute)] shadow-sm backdrop-blur transition-colors hover:border-[var(--line-2)] hover:text-[var(--ink)]"
      >
        <MessageSquare className="h-3.5 w-3.5" />
        {/* Label hidden on phones: the floating pill collapses to an icon so it
            clears the centered provenance warning + the zoom controls in the
            crowded mobile bottom gutter. Full label returns at md+. */}
        <span className="hidden md:inline">Feedback</span>
      </button>}
    </div>
  );
}
