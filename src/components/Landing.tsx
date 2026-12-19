"use client";

import { canSend, ComposerHints } from "./ComposerHints";
import { useEffect, useMemo, useRef, useState } from "react";
import { Shuffle } from "lucide-react";
import Link from "next/link";
import { SiteHeader } from "./SiteChrome";
import { NorthMark } from "./FintechNorthMark";
import { MoneyConstellation } from "./MoneyConstellation";
import { LandingProof } from "./LandingProof";
import { FeedbackButton } from "./FeedbackButton";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";
import { usePrefillFlow } from "./usePrefillFlow";
import { useRegion } from "./useRegion";
import { useRotatingHint } from "./useRotatingHint";
import { LANDING_STARTERS, PROMPT_HINTS, hintsExcluding, pickStarters } from "@/lib/promptHints";
import { track } from "@/lib/analytics";
import { markLandingHandoff } from "@/lib/handoff";
import { AUTHOR_URL, BUILT_BY, COMMUNITY_URL, FOOTER_LINKS } from "@/lib/site";

/**
 * Public, ungated front door at `/`.
 *
 * Look v2 (2026-09-26): one centred column. The hero is the Fintech North
 * constellation read as a flow (payer, banks, network, payee, with the red
 * North Star where it settles) and ONE cobalt coin travelling the path
 * (MoneyConstellation, shared with the empty studio; parked under
 * prefers-reduced-motion). Then "Follow the money.", one
 * line of subcopy, a large prompt box with a dark Draw in studio button, and the
 * supporting note. No Region or Detail controls. The
 * textarea's placeholder rotates slowly through hints that show how to ask
 * (lib/promptHints.ts); hints are never submitted.
 *
 * Handoffs:
 *  - typed prompt  -> /studio?q=<text>          (landing_submit, source "input")
 *  - ?d=<text> prefill link -> /studio?q=<text> (landing_submit, source "prefill")
 *  - starter tapped         -> /studio?q=<text> (landing_submit, source "starter")
 *  - legacy /?q= and /#f= links (when `/` rendered the studio itself) are
 *    forwarded to the studio unchanged. Legacy /?seed= links never reach this
 *    page: the middleware redirects them (lib/flows/legacyLinks.ts).
 * The root layout's URL sanitizer has already lifted ?q/?d off the address bar
 * into window.__fofHandoff before this runs.
 */

const STUDIO_PATH = "/studio";

type Source = "input" | "prefill" | "starter";

function handoff(value: string, source: Source = "input") {
  const q = (value || "").trim();
  if (!q) return;
  // Content-free funnel event; the prompt itself is never sent.
  track("landing_submit", { source });
  // Same-origin proof for the studio's auto-run check (lib/handoff.ts).
  if (source !== "prefill") markLandingHandoff(q);
  window.location.href = new URL(`${STUDIO_PATH}?q=${encodeURIComponent(q)}`, window.location.origin).href;
}

/**
 * The prompt is in the server HTML, so it can be typed in before the page's
 * JavaScript has loaded (polish: a test typed and pressed Enter, and nothing
 * happened; hydration then emptied the box). Until hydration this tiny inline
 * script keeps the draft and turns Enter into a pending submit (Shift+Enter
 * still adds a line, as in the studio composer); the mount effect below
 * adopts the draft and sends it if Enter was pressed.
 *
 * The prompt box is the whole bordered form, but only its textarea took
 * focus: a click on the box's padding or tip row (the centre of the box on a
 * phone) left focus on the page, so typing went nowhere (QA, 2026-10-01). A
 * press anywhere in the box that isn't a control focuses the textarea; the
 * script covers it before hydration, the form's handlers after.
 */
const LANDING_EARLY_KEYS = `(function(){var q=document.getElementById("q");if(!q)return;q.addEventListener("input",function(){if(!window.__fofLandingReady)window.__fofLandingDraft=q.value});q.addEventListener("keydown",function(e){if(window.__fofLandingReady||e.key!=="Enter"||e.shiftKey||e.isComposing)return;e.preventDefault();window.__fofLandingDraft=q.value;window.__fofLandingEnter=true});var f=q.form;function off(e){return window.__fofLandingReady||!e.target||!e.target.closest||e.target.closest("textarea,button,a,input,select,label")}if(f){f.addEventListener("mousedown",function(e){if(!off(e))e.preventDefault()});f.addEventListener("click",function(e){if(!off(e))q.focus()})}})();`;

/** True when a press on the prompt box landed outside its controls. */
function onBoxChrome(e: React.MouseEvent<HTMLFormElement>): boolean {
  const t = e.target as Element | null;
  return !t?.closest?.("textarea, button, a, input, select, label");
}

export function Landing() {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const viewLogged = useRef(false);
  const reduce = usePrefersReducedMotion();
  const region = useRegion();
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  // The wide-screen autofocus below is ours, not the visitor's: skip it so the
  // hints still rotate on desktop until someone actually engages the box.
  const autoFocusing = useRef(false);
  // Starters: the server renders the stable default; after mount each visit
  // gets its own random three (one per group), so hydration always matches.
  const [starters, setStarters] = useState<readonly string[]>(LANDING_STARTERS);
  useEffect(() => {
    // Client-only randomness, deliberately after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStarters(pickStarters());
  }, []);
  // Rotate the placeholder only while the box is idle: not engaged, empty.
  // Never show a hint that repeats a starter button on screen.
  const hints = useMemo(() => hintsExcluding(PROMPT_HINTS, starters), [starters]);
  const hint = useRotatingHint(hints, focused || value.length > 0);

  // Legacy links: before this page existed, `/` rendered the studio, so
  // /?q= and /#f= links are out in the wild. Forward them. (/?seed= is
  // redirected server-side before this page renders.)
  useEffect(() => {
    const q = window.__fofHandoff?.q;
    if (q && q.trim()) {
      handoff(q, "prefill");
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const hash = window.location.hash;
    if (hash.startsWith("#f=")) {
      const qs = params.toString();
      window.location.replace(`${STUDIO_PATH}${qs ? `?${qs}` : ""}${hash}`);
    }
  }, []);

  // Hydrated: take over from LANDING_EARLY_KEYS. Keep what was typed early,
  // and send it if Enter was already pressed.
  useEffect(() => {
    window.__fofLandingReady = true;
    const draft = inputRef.current?.value || window.__fofLandingDraft || "";
    const enter = window.__fofLandingEnter === true;
    window.__fofLandingDraft = undefined;
    window.__fofLandingEnter = false;
    if (!draft) return;
    setValue(draft);
    if (enter && canSend(draft)) handoff(draft, "input");
  }, []);

  // Prefill link: ?d=<description> (e.g. from the WhatsApp bot) starts a flow.
  usePrefillFlow((description) => handoff(description, "prefill"));

  // Focus the prompt on wide screens only. On phones an unasked-for focus can
  // pull up the keyboard over the page. preventScroll so load never jumps.
  useEffect(() => {
    if (window.matchMedia("(min-width: 1024px)").matches) {
      autoFocusing.current = true;
      inputRef.current?.focus({ preventScroll: true });
      autoFocusing.current = false;
    }
  }, []);

  // Top-of-funnel denominator: fire landing_view once, after the region layer
  // resolves (coarse region enum only, never the city).
  useEffect(() => {
    if (viewLogged.current || !region.ready) return;
    viewLogged.current = true;
    let returning = false;
    try {
      returning = Boolean(localStorage.getItem("fof-visitor-v1"));
      if (!returning) localStorage.setItem("fof-visitor-v1", crypto.randomUUID());
    } catch {
      // Storage blocked (private mode): treat as a fresh anonymous view.
    }
    track("landing_view", { region: region.region, reduced_motion: reduce, returning });
  }, [region.ready, region.region, reduce]);

  const submit = () => {
    const text = inputRef.current?.value ?? value;
    // Hold the text instead of letting the studio refuse it as too long.
    if (!canSend(text)) return;
    handoff(text, "input");
  };

  // A starter is a sentence a visitor could have typed: put it in the box and
  // send it the same way, so the studio draws it live.
  const startWith = (text: string) => {
    setValue(text);
    handoff(text, "starter");
  };

  return (
    <div className="fof-landing">
      <a href="#q" className="fl-skip">
        Skip to the prompt
      </a>

      <SiteHeader />

      <main className="fl-main">
        <section className="fl-hero" aria-labelledby="fl-title">
          <MoneyConstellation className="fl-art" />
          <h1 id="fl-title" className="fl-title">
            How money moves.
          </h1>
          <p className="fl-lede">
            The message isn&rsquo;t the money. Describe a payment and see who actually pays whom, and when it settles.
          </p>
          {/* The byline: whose thinking this is, in his own voice. Quiet and
              small so it never competes with the prompt box below. */}
          <p className="fl-by">
            <a href={AUTHOR_URL} rel="me">
              {BUILT_BY}
            </a>
            .{" "}
            <span className="fl-by-why">
              I&rsquo;ve spent years drawing payments on whiteboards for banks, credit unions and
              fintechs. This is the whiteboard.
            </span>
            {/* Phones: the why would run to three lines, so it gives way to a link. */}
            <Link href="/about" className="fl-by-more">
              Why I built it
            </Link>
          </p>

          <form
            className="fl-prompt"
            noValidate
            // A press on the box outside its controls focuses the prompt (the
            // click does the focusing, so a phone tap still raises the keyboard;
            // mousedown is cancelled so a focused box doesn't blur first).
            onMouseDown={(e) => {
              if (onBoxChrome(e)) e.preventDefault();
            }}
            onClick={(e) => {
              if (onBoxChrome(e)) inputRef.current?.focus();
            }}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label htmlFor="q" className="fl-prompt-label">
              What payment would you like to understand?
            </label>
            <textarea
              ref={inputRef}
              id="q"
              name="q"
              rows={2}
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onFocus={() => {
                if (!autoFocusing.current) setFocused(true);
              }}
              onPointerDown={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              aria-describedby="fl-tip"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={hint}
            />
            <script dangerouslySetInnerHTML={{ __html: LANDING_EARLY_KEYS }} />
            <div className="fl-prompt-row">
              <p id="fl-tip" className="fl-tip">
                Name the countries, currencies or companies. You can edit it after.
              </p>
              <button type="submit" className="fl-go" disabled={!canSend(value)}>
                Draw in studio
                <span aria-hidden className="fl-kb">
                  ↵
                </span>
              </button>
            </div>
            <ComposerHints value={value} className="mt-2" />
          </form>

          <div id="fl-starters" className="fl-starters" role="group" aria-label="Or start with one of these" aria-live="polite">
            {starters.map((text) => (
              <button key={text} type="button" className="fl-starter" onClick={() => startWith(text)}>
                {text}
              </button>
            ))}
            {/* On the starters' row (wrapping beneath on a phone), so it is in
                view without scrolling. A control, not a footnote. */}
            <button type="button" className="fl-starters-more" aria-controls="fl-starters" onClick={() => setStarters((cur) => pickStarters(cur))}>
              <Shuffle aria-hidden size={15} strokeWidth={2} />
              Show other examples
            </button>
          </div>

          <p className="fl-fine">
            Typical flows, simplified. Drawn by AI, so check the details before you rely on them.
          </p>
        </section>
        <LandingProof />
      </main>

      <footer className="fl-footer">
        <p className="fl-footer-by">
          <NorthMark size={16} className="fl-footer-mark" />
          A <a href={COMMUNITY_URL}>Fintech North</a> project · © {new Date().getFullYear()}
        </p>
        <nav className="fl-footer-links" aria-label="Footer">
          <button type="button" onClick={() => useCanvasPrefs.getState().setFeedbackOpen(true)}>Give feedback</button>
          {FOOTER_LINKS.map((l) =>
            l.internal ? (
              <Link key={l.key} href={l.href}>
                {l.label}
              </Link>
            ) : (
              <a key={l.key} href={l.href} rel={l.key === "author" ? "me" : undefined}>
                {l.label}
              </a>
            ),
          )}
        </nav>
      </footer>
      <FeedbackButton />
    </div>
  );
}
