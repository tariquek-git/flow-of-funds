"use client";

import { useEffect, useRef } from "react";
import { nanoid } from "nanoid";
import { create } from "zustand";
import { ThumbsDown, ThumbsUp, X } from "lucide-react";
import { getSessionId, useStudio } from "@/lib/state/store";
import { useIsMobile } from "@/lib/state/useIsMobile";
import { track } from "@/lib/analytics";
import { internalRequestHeaders } from "@/lib/analytics-context";
import { SENSITIVE_WARNING, sensitiveKind } from "@/lib/composerGuard";
import {
  FEEDBACK_COMMENT_MAX,
  FEEDBACK_EMAIL_MAX,
  cleanFeedbackEmail,
  feedbackBody,
  feedbackSubmittedProps,
  ratingCapability,
  ratingEligible,
  readAnswered,
  rememberAnswered,
  type FeedbackStage,
  type Rating,
} from "@/lib/feedbackPrompt";

/**
 * "Is this right?" One tap, right after a diagram finishes, beside its title
 * (desktop: in the top bar next to the title; phone: a row in the chat
 * sheet's header, under its title, or above the Steps list when that sheet is
 * open; never floating over the map, where it covered the first party). It replaces the thumbs that
 * sat under the last chat message, which nobody found.
 *
 *  - Thumbs up: records it, says thanks and offers "Share it".
 *  - Thumbs down: records it at once (the tap is the signal), then offers an
 *    optional one-line "What's wrong?" and an optional "Email me when it's
 *    fixed". A note sent after the tap shares its feedbackId, so /admin shows
 *    one entry.
 *  - Shown once per diagram (lib/feedbackPrompt ratingEligible); an answer or a
 *    dismiss hides it for good. Never on an unedited example.
 *
 * Every request is confirmed before we say thanks; a failed note keeps its
 * draft and is never retried automatically (each attempt uses a rate token).
 */

export type RatingPhase = "ask" | "down" | "thanks-up" | "thanks-down";

type RatingUi = {
  flowId: string | null;
  feedbackId: string;
  phase: RatingPhase;
  comment: string;
  email: string;
  pending: boolean;
  error: string;
  answered: string[];
};

/** Shared by every placement, so rotating a phone or opening the Steps sheet keeps the draft. */
const useRatingUi = create<RatingUi>(() => ({
  flowId: null,
  feedbackId: "",
  phase: "ask",
  comment: "",
  email: "",
  pending: false,
  error: "",
  answered: [],
}));

let answeredLoaded = false;
const shownFor = new Set<string>();
let hideTimer: ReturnType<typeof setTimeout> | null = null;

const ui = () => useRatingUi.getState();

function markAnswered(flowId: string) {
  useRatingUi.setState({ answered: rememberAnswered(flowId) });
}

async function post(rating: Rating, stage: FeedbackStage): Promise<boolean> {
  const { flow, messages, detail, lastDrawn } = useStudio.getState();
  const s = ui();
  if (!flow || s.pending) return false;
  useRatingUi.setState({ pending: true, error: "" });
  const lastPrompt = [...messages].reverse().find((m) => m.role === "user")?.text ?? "";
  const comment = stage === "detail" ? s.comment : "";
  const email = stage === "detail" ? s.email : "";
  try {
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...internalRequestHeaders() },
      body: JSON.stringify(
        feedbackBody({
          rating,
          stage,
          feedbackId: s.feedbackId,
          flow,
          capability: ratingCapability(flow.id, lastDrawn),
          lastPrompt,
          sessionId: getSessionId(),
          detail,
          path: typeof window !== "undefined" ? window.location.pathname : null,
          comment,
          email,
        }),
      ),
    });
    const result = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!res.ok || result?.ok !== true) {
      throw new Error(result?.error ?? "We couldn't send that. Your note is still here; try again.");
    }
    // Content-free: rating, booleans and the stage. Never the comment or email.
    track("feedback_submitted", feedbackSubmittedProps({ rating, stage, comment, email }));
    return true;
  } catch (e) {
    useRatingUi.setState({ error: e instanceof Error ? e.message : "We couldn't send that. Try again." });
    return false;
  } finally {
    useRatingUi.setState({ pending: false });
  }
}

function autoHide(ms: number) {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => useRatingUi.setState({ flowId: null }), ms);
}

async function rateUp() {
  const id = ui().flowId;
  if (!id || !(await post("up", "rating"))) return;
  markAnswered(id);
  useRatingUi.setState({ phase: "thanks-up" });
  autoHide(12_000);
}

async function rateDown() {
  const id = ui().flowId;
  if (!id) return;
  // Open the note right away; the tap itself is recorded in the background.
  useRatingUi.setState({ phase: "down" });
  if (await post("down", "rating")) markAnswered(id);
}

async function sendNote() {
  const s = ui();
  const id = s.flowId;
  if (!id || (!s.comment.trim() && !s.email.trim())) return;
  if (s.email.trim() && !cleanFeedbackEmail(s.email)) {
    useRatingUi.setState({ error: "That email doesn't look complete. Check it, or leave it empty." });
    return;
  }
  if (!(await post("down", "detail"))) return;
  markAnswered(id);
  useRatingUi.setState({ phase: "thanks-down" });
  autoHide(5_000);
}

function dismiss() {
  const s = ui();
  if (!s.flowId) return;
  if (s.phase === "ask" || s.phase === "down") {
    track("feedback_prompt_dismissed", { phase: s.phase === "down" ? "detail" : "ask" });
  }
  markAnswered(s.flowId);
  useRatingUi.setState({ flowId: null });
}

function shareIt() {
  const s = ui();
  if (s.flowId) markAnswered(s.flowId);
  useRatingUi.setState({ flowId: null });
  useStudio.getState().setPopover("export");
}

/** Where it renders. Each placement shows only on its own viewport. */
export type RatingPlacement = "bar" | "chat" | "sheet";

export function FlowRating({ placement }: { placement: RatingPlacement }) {
  const flow = useStudio((s) => s.flow);
  const busy = useStudio((s) => s.busy);
  const lastDrawn = useStudio((s) => s.lastDrawn);
  const isMobile = useIsMobile();
  const state = useRatingUi();

  useEffect(() => {
    if (answeredLoaded) return;
    answeredLoaded = true;
    useRatingUi.setState({ answered: readAnswered() });
  }, []);

  const eligible = ratingEligible({ flow, busy, lastDrawn, answered: state.answered });
  const flowId = flow?.id ?? null;
  // A newly eligible diagram starts a fresh prompt (and a fresh feedbackId).
  useEffect(() => {
    if (!eligible || !flowId || ui().flowId === flowId) return;
    if (hideTimer) clearTimeout(hideTimer);
    useRatingUi.setState({ flowId, feedbackId: nanoid(12), phase: "ask", comment: "", email: "", error: "", pending: false });
    if (!shownFor.has(flowId)) {
      shownFor.add(flowId);
      track("feedback_prompt_shown", { capability: ratingCapability(flowId, useStudio.getState().lastDrawn) });
    }
  }, [eligible, flowId]);

  const mine = placement === "bar" ? !isMobile : isMobile;
  // An answered diagram is no longer "eligible", but its thanks line and an
  // open note stay up until they finish.
  const open = eligible || state.phase !== "ask";
  if (!mine || !flowId || state.flowId !== flowId || busy || !open) return null;

  return (
    <FlowRatingView
      variant={placement}
      phase={state.phase}
      comment={state.comment}
      email={state.email}
      pending={state.pending}
      error={state.error}
      onUp={() => void rateUp()}
      onDown={() => void rateDown()}
      onDismiss={dismiss}
      onComment={(comment) => useRatingUi.setState({ comment, error: "" })}
      onEmail={(email) => useRatingUi.setState({ email, error: "" })}
      onSend={() => void sendNote()}
      onShare={shareIt}
    />
  );
}

/** The prompt itself, stateless, so it can be rendered and checked on its own. */
export function FlowRatingView(props: {
  variant: RatingPlacement;
  phase: RatingPhase;
  comment: string;
  email: string;
  pending: boolean;
  error: string;
  onUp: () => void;
  onDown: () => void;
  onDismiss: () => void;
  onComment: (v: string) => void;
  onEmail: (v: string) => void;
  onSend: () => void;
  onShare: () => void;
}) {
  const { variant, phase, comment, email, pending, error } = props;
  const commentRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (phase === "down") commentRef.current?.focus();
  }, [phase]);
  const sensitive = sensitiveKind(comment) !== null;
  const canSend = !!comment.trim() || !!email.trim();

  return (
    <div className="fs-rate-wrap" data-rating={variant} data-rating-phase={phase}>
      <div className="fs-rate" role="group" aria-label="Rate this diagram">
        {phase === "thanks-up" ? (
          <>
            <span role="status" className="fs-rate-q">
              Thanks.
            </span>
            <button type="button" className="fs-rate-link" onClick={props.onShare}>
              Share it
            </button>
          </>
        ) : phase === "thanks-down" ? (
          <span role="status" className="fs-rate-q">
            Thanks. We&rsquo;ll look into it{email.trim() ? " and email you when it’s fixed" : ""}.
          </span>
        ) : (
          <>
            <span className="fs-rate-q">Is this right?</span>
            <button
              type="button"
              className="fs-rate-btn"
              aria-label="Yes, it looks right"
              title="Yes, it looks right"
              onClick={props.onUp}
              disabled={pending || phase === "down"}
            >
              <ThumbsUp size={15} strokeWidth={1.9} aria-hidden />
            </button>
            <button
              type="button"
              className="fs-rate-btn"
              aria-label="No, something’s off"
              title="No, something’s off"
              aria-pressed={phase === "down"}
              onClick={props.onDown}
              disabled={pending || phase === "down"}
            >
              <ThumbsDown size={15} strokeWidth={1.9} aria-hidden />
            </button>
          </>
        )}
        <button type="button" className="fs-rate-x" aria-label="Dismiss" title="Dismiss" onClick={props.onDismiss}>
          <X size={14} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
      {phase === "down" ? (
        <form
          className="fs-rate-panel fs-surface"
          aria-label="What’s wrong with this diagram"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            props.onSend();
          }}
        >
          <label htmlFor={`fs-rate-comment-${variant}`} className="fs-rate-label">
            What&rsquo;s wrong? <span className="fs-rate-opt">Optional</span>
          </label>
          <input
            ref={commentRef}
            id={`fs-rate-comment-${variant}`}
            type="text"
            value={comment}
            maxLength={FEEDBACK_COMMENT_MAX}
            onChange={(e) => props.onComment(e.target.value)}
            placeholder="For example, step 3 should settle the next day"
            autoComplete="off"
            className="fs-rate-input"
          />
          {sensitive && (
            <p role="status" className="fs-rate-warn">
              {SENSITIVE_WARNING}
            </p>
          )}
          <label htmlFor={`fs-rate-email-${variant}`} className="fs-rate-label">
            Email me when it&rsquo;s fixed <span className="fs-rate-opt">Optional</span>
          </label>
          <input
            id={`fs-rate-email-${variant}`}
            type="email"
            inputMode="email"
            value={email}
            maxLength={FEEDBACK_EMAIL_MAX}
            onChange={(e) => props.onEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            className="fs-rate-input"
          />
          {error && (
            <p role="alert" className="fs-rate-err">
              {error}
            </p>
          )}
          <div className="fs-rate-actions">
            <button type="button" className="fs-rate-skip" onClick={props.onDismiss}>
              Skip
            </button>
            <button type="submit" className="fs-rate-send" disabled={!canSend || pending}>
              {pending ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      ) : (
        error && (
          <p role="alert" className="fs-rate-err fs-rate-err-solo">
            {error}
          </p>
        )
      )}
    </div>
  );
}
