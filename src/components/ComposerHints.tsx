"use client";

import { counterText, PROMPT_MAX_CHARS, SENSITIVE_WARNING, sensitiveKind } from "@/lib/composerGuard";

/**
 * Quiet line under a composer: a character counter near the limit, and a
 * gentle, non-blocking nudge when the text looks like it holds real account
 * details. Renders nothing for ordinary input. The live region announces the
 * warning and the over-limit state once, not every keystroke.
 */
export function ComposerHints({ value, className = "" }: { value: string; className?: string }) {
  const counter = counterText(value.length);
  const sensitive = sensitiveKind(value) !== null;
  if (!counter && !sensitive) return null;
  const over = value.length > PROMPT_MAX_CHARS;
  return (
    <div role="status" className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] leading-snug ${className}`}>
      {sensitive ? <span className="text-[var(--warn-text)]">{SENSITIVE_WARNING}</span> : <span />}
      {counter && <span className={over ? "font-semibold text-[var(--red-text)]" : "text-[var(--mute)]"}>{counter}</span>}
    </div>
  );
}

/** True when the composer may send this text. */
export const canSend = (value: string) => !!value.trim() && value.length <= PROMPT_MAX_CHARS;
