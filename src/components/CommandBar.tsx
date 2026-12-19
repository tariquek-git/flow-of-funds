"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { useStudio } from "@/lib/state/store";
import { NorthMark, Wordmark } from "./FintechNorthMark";
import { ThemeToggle } from "./ThemeToggle";
import { MoneyConstellation } from "./MoneyConstellation";
import "./studio-flow-visual.css";
import { useRotatingHint } from "./useRotatingHint";
import { PROMPT_HINTS } from "@/lib/promptHints";
import { canSend, ComposerHints } from "./ComposerHints";

/**
 * The empty studio: the landing's constellation with its moving coin (the
 * same MoneyConstellation), then one prompt. The placeholder rotates
 * slowly through ways to ask (lib/promptHints.ts). A short hint explains
 * how to explore and change the finished diagram.
 */
export function LaunchHero() {
  const busy = useStudio((s) => s.busy);
  const send = useStudio((s) => s.send);
  const [input, setInput] = useState("");
  const [focused, setFocused] = useState(false);
  const hint = useRotatingHint(PROMPT_HINTS, focused || input.length > 0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // An unproven ?q= handoff (security review M1) never auto-runs. On an empty
  // studio this is the only visible composer, so the text lands HERE, focused
  // with the caret at the end: one click on "Draw flow" runs it. Consumed once
  // so it can't re-apply after edits. (ChatDock handles it once launched.)
  const composerPrefill = useStudio((s) => s.composerPrefill);
  const setComposerPrefill = useStudio((s) => s.setComposerPrefill);
  const caretPendingRef = useRef(false);
  useEffect(() => {
    if (composerPrefill == null) return;
    setComposerPrefill(null);
    caretPendingRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot external handoff
    setInput(composerPrefill);
  }, [composerPrefill, setComposerPrefill]);
  useEffect(() => {
    if (!caretPendingRef.current) return;
    caretPendingRef.current = false;
    const el = taRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [input]);
  const submit = () => {
    if (!canSend(input) || busy) return;
    void send(input.trim());
    setInput("");
  };
  return (
    <div className="fof-launch absolute inset-0 z-20 flex items-center justify-center overflow-y-auto px-5 pb-5 pt-14 sm:pb-8 sm:pt-16">
      <header className="fof-launch-header">
        <Link href="/" className="fof-launch-brand" aria-label="Flow of Funds home">
          <NorthMark size={28} /> <Wordmark />
        </Link>
        <ThemeToggle className="fs-theme fl-theme" />
      </header>
      <div className="w-full max-w-[660px]">
        <MoneyConstellation className="fof-launch-art" />
        <h1 className="text-balance text-center text-[clamp(28px,4vw,40px)] font-semibold tracking-tight text-[var(--ink)]">How money moves.</h1>
        <p className="mx-auto mb-7 mt-3 max-w-lg text-center text-sm leading-relaxed text-[var(--mute)]">The message isn&rsquo;t the money. Describe a payment and see who actually pays whom, and when it settles.</p>
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="rounded-[18px] border border-[var(--line-2)] bg-[var(--surface)] px-5 pb-3.5 pt-4 shadow-[var(--shadow-lg)] focus-within:border-[var(--ink-2)]">
          <label htmlFor="fof-composer" className="mb-3 block text-[13px] font-semibold text-[var(--ink)]">What payment would you like to understand?</label>
          <textarea ref={taRef} id="fof-composer" aria-describedby="fof-composer-tip" value={input} onChange={(e) => setInput(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} rows={2} placeholder={hint} className="w-full resize-none bg-transparent text-base leading-relaxed text-[var(--ink)] outline-none placeholder:text-faint" />
          <div className="flex items-center justify-between gap-3 max-[400px]:flex-col max-[400px]:items-stretch max-[400px]:gap-2"><span id="fof-composer-tip" className="text-xs text-[var(--mute)]">Name the countries, currencies or companies if you know them.</span><button type="submit" disabled={busy || !canSend(input)} className="shrink-0 rounded-[11px] bg-[var(--go-bg)] px-[18px] py-2.5 text-[14.5px] font-semibold text-[var(--go-text)] shadow-[0_4px_12px_rgba(10,10,15,0.25)] transition-colors hover:bg-[var(--go-bg-hover)] disabled:cursor-not-allowed disabled:opacity-80 disabled:shadow-none">Draw flow</button></div>
          <ComposerHints value={input} className="mt-2" />
        </form>
        <p className="mx-auto mt-4 max-w-md text-center text-xs leading-relaxed text-[var(--mute)] sm:mt-6">Once drawn, <span className="hidden sm:inline">click</span><span className="sm:hidden">tap</span> a party or arrow to explore it, or ask the assistant to change the flow.</p>
        <p className="mt-5 text-center text-xs leading-relaxed text-[var(--mute)] sm:mt-8">Typical flows, simplified. Drawn by AI, so check the details before you rely on them.</p>
      </div>
    </div>
  );
}

/**
 * Post-export nudge. After an exhibit lands in the user's Downloads, a small
 * card slides up bottom-right with a warm line and the contact email — the
 * moment someone has actually made something is the moment to ask where it's
 * going. Self-clears via the store timer; dismissible. Portaled to body (fixed,
 * above the canvas chrome) so it never depends on, or is clipped by, the
 * absolutely-positioned control cluster. The `.fof-hint-in` keyframe is
 * collapsed to an instant appearance under prefers-reduced-motion (globals.css).
 */
export function ExportToast() {
  const message = useStudio((s) => s.exportToast);
  const flashExportToast = useStudio((s) => s.flashExportToast);

  if (!message) return null;

  // Just the card — the shared bottom-center stack in Studio (CanvasBottomStack)
  // owns positioning, so this transient success toast rides ABOVE the persistent
  // provenance warning instead of the old body portal that landed on top of the
  // zoom controls (and under the mobile chat sheet).
  return (
    <div
      role="status"
      className="fof-hint-in pointer-events-auto flex max-w-[min(22rem,90vw)] items-start gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--surface)] py-2.5 pl-3.5 pr-2.5 shadow-[var(--shadow-md)]"
    >
      <Download size={14} aria-hidden className="mt-px shrink-0 text-[var(--mute)]" />
      <p className="text-[12px] font-medium leading-snug text-[var(--ink)]">
        {message}
      </p>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => flashExportToast("")}
        className="-mr-0.5 -mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-faint transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
      >
        <span aria-hidden className="text-[15px] leading-none">
          ×
        </span>
      </button>
    </div>
  );
}
