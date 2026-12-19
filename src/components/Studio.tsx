"use client";

import { consumeHandoffToken, handoffAction } from "@/lib/handoff";
import "@xyflow/react/dist/style.css";
import { useEffect, useRef, useState } from "react";
import Script from "next/script";
import { track } from "@/lib/analytics";
import { mountTurnstile, turnstileClientEnabled, unmountTurnstile } from "@/lib/turnstile-client";
import { startSessionPersistence } from "@/lib/state/persist";
import { decodeHashToFlow } from "@/lib/share";
import { consumeShareRefFromUrl, currentShareRef, rememberShareRef, shareIdFor } from "@/lib/share-ref";
import { legacyExampleIdForPrompt } from "@/lib/flows/legacyLinks";
import { useStudio } from "@/lib/state/store";
import { isMobileNow, useIsMobile } from "@/lib/state/useIsMobile";
import { ChatDock } from "./ChatDock";
import { Colophon } from "./Colophon";
import { colophon } from "@/lib/colophon";
import { ExportToast, LaunchHero } from "./CommandBar";
import { WorkspaceToolbar } from "./WorkspaceToolbar";
import { ElementEditor } from "./ElementEditor";
import { FeedbackButton } from "./FeedbackButton";
import { FlowRating } from "./FlowRating";
import { FlowCanvas, FocusPill } from "./FlowCanvas";
import { StepView } from "./StepView";
import { StepsPanel } from "./StepsPanel";
import { CanvasRegion, SkipToSteps, StudioAnnouncer } from "./StudioA11y";
import { ThinkingAnnouncer } from "./GenerationProgress";
import { closeSteps, stepsPanelOpen, yieldStepsToChat } from "./useStepsPanel";
import { MyFlowsDialog } from "./MyFlowsDialog";
import { MobileSheet } from "./MobileSheet";
import { Legend } from "./Legend";
import { CanvasToolbar } from "./CanvasToolbar";
import { setChatDock, toggleChatCollapsed, useChatDock } from "@/lib/state/chatDock";
import "./studio-chrome.css";
import { ShortcutsSheet, ShowUiPill, useStudioShortcuts } from "./StudioShortcuts";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";

export function Studio() {
  const flow = useStudio((s) => s.flow);
  const messages = useStudio((s) => s.messages);
  const busy = useStudio((s) => s.busy);
  const selected = useStudio((s) => s.selected);
  const presentedFlow = useRef(false);
  const focusMode = useCanvasPrefs((s) => s.focusMode);
  const walking = useStudio((s) => s.walkStep !== null);
  const legendOpen = useCanvasPrefs((s) => s.legend.open);
  const dock = useChatDock();
  useStudioShortcuts();

  // Give a completed first diagram the workspace. Later chat edits retain the
  // user's chosen chat visibility; clearing starts a new presentation cycle.
  useEffect(() => {
    if (!flow) { presentedFlow.current = false; return; }
    if (!busy && !presentedFlow.current) {
      presentedFlow.current = true;
      useStudio.getState().setChatOpen(false);
    }
  }, [flow, busy]);

  // Inspecting a payment element takes priority over the conversation sidebar.
  useEffect(() => {
    if (selected) useStudio.getState().setChatOpen(false);
  }, [selected]);
  // Desktop: the Assistant and the Steps panel take turns beside the canvas
  // (useStepsPanel.ts). Opening the Assistant, by its rail, ⌘J, ⌘K or a
  // send, closes Steps so the map keeps its width.
  const chatCollapsed = dock.collapsed;
  const chatWasCollapsed = useRef(chatCollapsed);
  useEffect(() => {
    if (chatWasCollapsed.current && !chatCollapsed && stepsPanelOpen() && !isMobileNow()) yieldStepsToChat();
    chatWasCollapsed.current = chatCollapsed;
  }, [chatCollapsed]);
  const launched = !!flow || messages.length > 0;
  // A /studio#f= link that failed to decode (see the #f= effect below).
  const [badLink, setBadLink] = useState(false);
  const mobileView = useStudio((s) => s.mobileView);
  const libraryOpen = useStudio((s) => s.popover === "library");
  const isMobile = useIsMobile();
  // The phone's default reading mode is the vertical Step list; the spatial
  // canvas is one tap away (Map/Steps toggle). Gated on the isMobile HOOK (server
  // snapshot false) so SSR + first client render both show the canvas — no
  // hydration mismatch — then it flips to Steps on a phone. Needs a real flow.
  const showSteps = launched && isMobile && mobileView === "steps" && !!flow && !libraryOpen && !selected;
  // Phone: the first diagram of a visit that was not asked for in the chat (a
  // saved flow, a shared link, a restored session) opens on the Steps list once
  // it has settled; at 390px the whole map fits only at about 50%, too small
  // to read. "View map" in the sheet is one tap away. A diagram drawn from a
  // prompt keeps the map and the chat sheet it is streaming into.
  const hasFlow = !!flow;
  const busyNow = useStudio((s) => s.busy);
  const phoneStepsDone = useRef(false);
  // A walk link (?walk=1, the share page's "Walk through it" button) opens the
  // diagram straight into the guided walkthrough instead of the Steps list:
  // one step at a time, the map lighting each leg, which is how a phone reader
  // follows the money. Read once at mount; the param is stripped so a reload
  // lands on the plain diagram.
  const walkDone = useRef(false);
  useEffect(() => {
    if (walkDone.current || !hasFlow || busyNow) return;
    if (new URLSearchParams(window.location.search).get("walk") !== "1") return;
    walkDone.current = true;
    phoneStepsDone.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("walk");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    const s = useStudio.getState();
    s.setMobileView("diagram");
    s.setChatOpen(false);
    // Let the canvas mount and fit before the first step frames its leg.
    setTimeout(() => useStudio.getState().startWalk(), 400);
  }, [hasFlow, busyNow]);
  useEffect(() => {
    if (phoneStepsDone.current || !hasFlow || !isMobile || busyNow) return;
    phoneStepsDone.current = true;
    // setMobileView, not openSteps: nobody asked, so the sheet takes focus
    // the quiet way (its own dialog focus) instead of ringing the title.
    if (!useStudio.getState().chatOpen) useStudio.getState().setMobileView("steps");
  }, [hasFlow, isMobile, busyNow]);
  const turnstileHostRef = useRef<HTMLDivElement>(null);

  // Mount the invisible Turnstile widget ONCE here, at this always-rendered
  // location — NOT inside ChatDock, which is unmounted before launch and when
  // chat is collapsed. That guarantees a fresh bot-check token is available for
  // the very first message of a session (including the landing ?q= handoff) and
  // every message after. DORMANT: a no-op unless NEXT_PUBLIC_TURNSTILE_SITE_KEY
  // is set, so it adds nothing to the tool until keys are provisioned.
  useEffect(() => {
    if (!turnstileClientEnabled || !turnstileHostRef.current) return;
    mountTurnstile(turnstileHostRef.current);
    return () => unmountTurnstile();
  }, []);

  // A bare /studio visit used to bounce to / on the theory that it would land
  // on an "empty launch screen that reads as a second landing page." That's no
  // longer true: LaunchHero (rendered below when !launched) is a complete,
  // on-brand entry screen in its own right — wordmark, region coverage, the
  // prompt box and the same provenance/disclosure lines as /. The redirect
  // was actively breaking every internal link that points here on purpose
  // (the header nav "Open the tool") for any fresh tab or incognito visit, since sessionStorage is
  // per-tab — the exact click a curious visitor makes now dead-ends back at
  // the page they just left. Removed; bare /studio just renders LaunchHero.

  // Owner QA view: ?debug=1 shows model, tokens and internal provenance tiers,
  // but only after the server confirms the admin cookie. Visitors who add the
  // param see nothing different.
  useEffect(() => {
    let wanted = false;
    try {
      wanted = new URLSearchParams(window.location.search).get("debug") === "1";
    } catch {
      wanted = false;
    }
    if (!wanted) return;
    let cancelled = false;
    void fetch("/api/admin/whoami", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { admin?: boolean } | null) => {
        if (!cancelled && j?.admin === true) useStudio.getState().setDebug(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Share attribution (lib/share-ref): a visit from a share page arrives with
  // ?ref=<share_id>. Remember it for this tab and strip it before anything
  // else reads the URL, so this visit's prompt_submitted and diagram_rendered
  // can say they started from a share. Declared first: effects run in order.
  useEffect(() => {
    const shareId = consumeShareRefFromUrl();
    if (!shareId) return;
    const hasQ = !!window.__fofHandoff?.q;
    const via = window.location.hash.startsWith("#f=") ? "open_in_studio" : hasQ ? "describe_your_own" : "other";
    track("studio_from_share", { share_id: shareId, via });
  }, []);

  // Printing the studio (Cmd+P) is a share action too. Content-free.
  useEffect(() => {
    const onPrint = () => track("print", { surface: "studio" });
    window.addEventListener("beforeprint", onPrint);
    return () => window.removeEventListener("beforeprint", onPrint);
  }, []);

  // Restore the last session and keep persisting this one (sessionStorage,
  // per-tab — see persist.ts; deliberately NOT localStorage).
  useEffect(() => {
    track("studio_entered");
    // On a phone, start with the canvas in view (chat is a summonable bottom
    // sheet, not a permanent half-screen) — unless a ?q handoff is arriving,
    // where chat should be open to show the generation stream. The handoff
    // effect re-opens chat via send() anyway, so this only affects restores.
    const hasQ =
      !!window.__fofHandoff?.q || !!new URLSearchParams(window.location.search).get("q");
    if (isMobileNow() && !hasQ) useStudio.getState().setChatOpen(false);
    return startSessionPersistence();
  }, []);

  // A saved-work link (?library=1) opens My flows without clearing the flow.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("library") === "1") {
      useStudio.getState().setPopover("library");
      url.searchParams.delete("library");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, []);

  // Handoff from the public landing page: arriving with ?q=… starts a fresh
  // generation immediately, so "type on the landing → the diagram builds" is
  // one continuous motion. Declared after the restore effect so it supersedes
  // any persisted session; the param is stripped first so a reload doesn't
  // re-run (and re-spend).
  useEffect(() => {
    // The payment query arrives via ?q=. The inline sanitizer in the root layout
    // has already lifted it out of the URL (so it never hit analytics/history)
    // and parked it on window.__fofHandoff. Fall back to the raw URL only if that
    // script didn't run (e.g. JS-disabled edge cases), stripping it ourselves.
    let q: string | null = window.__fofHandoff?.q ?? null;
    if (q == null) {
      try {
        q = new URLSearchParams(window.location.search).get("q");
        if (q) {
          const url = new URL(window.location.href);
          url.searchParams.delete("q");
          window.history.replaceState(null, "", url.pathname + url.search + url.hash);
        }
      } catch {
        q = null;
      }
    }
    // Consume the one-shot landing token regardless, so it can't be replayed.
    const token = consumeHandoffToken();
    if (!q || !q.trim()) return;
    const state = useStudio.getState();
    if (state.busy) return;
    // An old example link (/examples/<id>, ?seed=<id>) arrives here as one of
    // our own fixed prompts (lib/flows/legacyLinks.ts). seed_deeplink keeps the
    // owner's attribution for those visits (catalog id only, never text).
    const legacyId = legacyExampleIdForPrompt(q);
    if (legacyId) track("seed_deeplink", { seedId: legacyId, via: "redirect" });
    // Security review M1: only auto-spend when the handoff provably came from
    // our own landing (one-shot token or same-origin referrer). Any other ?q,
    // old example links included, is prefilled and waits for the visitor to
    // press send.
    const action = handoffAction({
      q,
      token,
      referrer: document.referrer,
      origin: window.location.origin,
    });
    if (action === "run") {
      state.clear();
      void state.send(q.trim());
    } else {
      state.setChatOpen(true);
      state.setComposerPrefill(q.trim().slice(0, 4_000));
    }
  }, []);

  // Shared-flow deep link: a "Copy link" share (ShareMenu) encodes the EXACT
  // flow into #f=<hash> (lib/share). On load, decode and load it directly — no
  // AI, no regeneration, so a colleague sees precisely what was shared. The hash
  // is UNTRUSTED input: decodeHashToFlow validates and returns null on anything
  // malformed/oversized/hostile; a bad link then shows the "We couldn't open
  // this link" notice (EmptyCanvasHint) instead of a silent empty studio.
  // Cleared after so a reload doesn't re-hydrate over later edits.
  useEffect(() => {
    const m = window.location.hash.match(/^#f=(.*)$/);
    if (!m) return;
    let cancelled = false;
    void decodeHashToFlow(m[1]).then((flow) => {
      if (cancelled) return;
      if (!flow) {
        setBadLink(true);
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        return;
      }
      const state = useStudio.getState();
      if (state.busy) return;
      state.loadFlow(flow, `Opened **${flow.metadata.title}**, a shared flow. Ask about it or describe a change.`);
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      // Attribution: the share page's ?ref when it came through one, else the
      // id a /share/<hash> page would have shown for this same hash. Stashed
      // for the tab so the visit's next prompt and diagram carry it.
      const known = currentShareRef();
      void (known ? Promise.resolve(known) : shareIdFor("h", m[1]).catch(() => null)).then((shareId) => {
        if (shareId) rememberShareRef(shareId);
        track("shared_flow_loaded", shareId ? { share_id: shareId } : {});
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keyboard: Esc closes topmost surface; 1/2/3 set detail; ⌘Z undoes;
  // ⌘K focuses the composer; ⌘S saves to My flows — detail/undo are no-ops
  // while typing in an input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.tagName === "TEXTAREA" ||
          e.target.tagName === "INPUT" ||
          e.target.tagName === "SELECT" ||
          e.target.isContentEditable);
      // Cmd/Ctrl+J: show or hide the assistant (the docked panel on desktop,
      // the expanded sheet on a phone). Works while typing, like Miro's chat.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j") {
        const state = useStudio.getState();
        if (!state.flow && !state.messages.length) return;
        e.preventDefault();
        if (isMobileNow()) state.setChatOpen(!state.chatOpen);
        else toggleChatCollapsed();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setChatDock({ collapsed: false });
        const composer = document.getElementById("fof-composer");
        if (composer) {
          composer.focus();
        } else {
          // Chat is collapsed — open it, then focus on the next frame.
          useStudio.getState().setChatOpen(true);
          requestAnimationFrame(() => document.getElementById("fof-composer")?.focus());
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        // Swallow the browser's save-page dialog even when there's nothing to
        // save — inside the studio ⌘S always means "save to My flows".
        e.preventDefault();
        const state = useStudio.getState();
        if (state.flow && !state.busy) state.saveMyFlow();
        return;
      }
      if (e.key === "Escape" && !typing) {
        const state = useStudio.getState();
        if (state.selected) state.select(null);
        else if (state.popover) state.setPopover(null);
        else if (stepsPanelOpen()) closeSteps();
        return;
      }
      if (typing) return;
      if (e.key === "1" || e.key === "2" || e.key === "3") {
        const level = (["overview", "standard", "full"] as const)[Number(e.key) - 1];
        if (useStudio.getState().flow) useStudio.getState().setDetail(level);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        if (!useStudio.getState().busy) useStudio.getState().undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The assistant column: open (360px), collapsed to its 48px rail, or absent
  // (before the first prompt, and in focus mode). Phones always render the
  // bottom sheet, so the grid ignores the column there (studio-chrome.css).
  const chatState = !launched || focusMode ? "none" : dock.collapsed && !isMobile ? "collapsed" : "open";

  return (
    <main
      id="fof-studio-main"
      // Focusable (not just a landmark) so scripted focus has a safe place to
      // land. The skip link (StudioA11y.tsx) targets the Steps list itself.
      tabIndex={-1}
      className="fof-studio fs-app outline-none"
      data-dock={dock.side}
      data-chat={chatState}
    >
      {/* a11y: skip link (first tab stop), a page heading, and one live region
          for real status changes. See StudioA11y.tsx. */}
      <SkipToSteps />
      <h1 className="sr-only">Flow of Funds studio</h1>
      <StudioAnnouncer />
      <ThinkingAnnouncer />
      {turnstileClientEnabled && (
        <>
          <Script
            src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__fofTurnstileOnload"
            strategy="afterInteractive"
          />
          {/* Invisible managed widget host. interaction-only: zero-size until a
              human is actually challenged, then the widget renders here — kept in
              a fixed corner so the rare challenge is visible and usable rather
              than clipped. No aria-hidden: a real challenge must reach AT. */}
          <div ref={turnstileHostRef} className="fixed bottom-3 left-3 z-[60]" />
        </>
      )}
      {/* The charcoal top bar, first in the DOM so Tab reaches it before the
          canvas. Gate on `launched`, never on `flow`: a refused first prompt
          leaves messages but no flow, and the bar must stay up so My flows
          and help remain reachable. */}
      {launched && !focusMode && <WorkspaceToolbar />}
      <div className="fs-work row-start-2">
        <div className="fs-canvas-col">
          {/* The Steps panel (text version of the flow), closed by default. */}
          {!focusMode && <StepsPanel />}
          <section className="fof-canvas-bg relative min-w-0 flex-1">
            <CanvasRegion><FlowCanvas /></CanvasRegion>
            {/* Layer chips + Key, floating top-left over the canvas. */}
            {launched && !focusMode && !showSteps && <CanvasToolbar />}
            {!launched && !badLink && <LaunchHero />}
            {/* After a refused or empty first turn the canvas has nothing on it:
                say so and offer a way in, never a blank page (beta 2 LOW). A
                corrupt shared link says so too, instead of opening silently. */}
            {badLink && !busy && !focusMode ? (
              <EmptyCanvasHint badLink onDismiss={() => setBadLink(false)} />
            ) : (
              launched && !flow && !busy && !focusMode && <EmptyCanvasHint />
            )}
            {/* Assumptions and simplifications are numbered pins on the parties
                and legs they concern (NotePin) and a list in "What this
                simplifies". Never banners stacked over the canvas. */}
            {launched && !focusMode && <ElementEditor />}
            {/* Before the first diagram a small Feedback trigger sits
                bottom-right; afterwards Feedback lives in the top bar's menu. */}
            <FeedbackButton trigger={!launched} />
            {/* Transient cues (a focus the viewer did not set, the export toast),
                top-centre over the canvas. */}
            {launched && !focusMode && (
              <div className="fs-transient pointer-events-none absolute inset-x-0 top-14 z-20 flex flex-col items-center gap-2 px-4 max-md:top-16">
                {!showSteps && <FocusPill />}
                <ExportToast />
              </div>
            )}
            {focusMode && <ShowUiPill />}
            {/* Phone: Steps and the Key open as bottom sheets over the
                full-bleed canvas. */}
            {showSteps && (
              <MobileSheet open onClose={() => closeSteps()} label="Steps" maxVh={80}>
                <StepView asSheet />
                {/* Asked after the steps, once there is something to judge. */}
                <FlowRating placement="sheet" />
              </MobileSheet>
            )}
            {isMobile && legendOpen && flow && (
              <MobileSheet open onClose={() => useCanvasPrefs.getState().setLegend({ open: false })} label="Key" maxVh={70}>
                <Legend sheet />
              </MobileSheet>
            )}
            <MyFlowsDialog />
          </section>
        </div>
        {/* The assistant: a docked side panel on desktop (left or right, or a
            48px rail), a bottom sheet on a phone. It never covers the diagram
            on desktop: the canvas column reflows and refits. */}
        {/* On a phone the walkthrough card owns the bottom of the screen, so
            the assistant sheet steps aside until the walk ends. */}
        {launched && !focusMode && !(isMobile && walking) && <ChatDock onCollapse={() => useStudio.getState().setChatOpen(false)} />}
      </div>
      <PrintColophon />
      <ShortcutsSheet />
    </main>
  );
}

/** Print only (studio-chrome.css): the colophon in its own grid row under the
 *  work area, so a printed diagram carries the byline, contact, link back and
 *  provenance stamp without anything drawn over the canvas. */
function PrintColophon() {
  const flow = useStudio((s) => s.flow);
  return (
    <div className="fs-print-colophon">
      <Colophon data={colophon(flow?.metadata.source, { hasFlow: Boolean(flow) })} />
    </div>
  );
}

/** The playground hint for a launched studio with an empty canvas, and the
 *  notice for a shared link that could not be opened (`badLink`). */
function EmptyCanvasHint({ badLink = false, onDismiss }: { badLink?: boolean; onDismiss?: () => void } = {}) {
  const btn =
    "inline-flex h-8 items-center rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-[12.5px] font-medium text-[var(--ink)] hover:border-[var(--line-2)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]";
  return (
    <div
      className={`pointer-events-none absolute inset-x-0 top-[18%] flex justify-center px-4 ${badLink ? "z-30" : "z-10"}`}
      data-empty-canvas-hint={badLink ? "bad-link" : ""}
      role={badLink ? "alert" : undefined}
    >
      <div className="pointer-events-auto max-w-[420px] rounded-xl border border-[var(--line)] bg-[var(--surface)] px-5 py-4 text-center shadow-[var(--shadow-md)]">
        <p className="text-[14px] font-semibold text-[var(--ink)]">
          {badLink ? "We couldn’t open this link" : "Nothing on the canvas yet"}
        </p>
        <p className="mt-1 text-[13px] leading-snug text-[var(--mute)]">
          {badLink ? (
            "The link may be incomplete or damaged. Ask whoever shared it to copy it again, or describe a payment and we will draw it."
          ) : (
            <>Describe a payment to the assistant, like &ldquo;a Canadian e-Transfer between friends&rdquo;, and we will draw it.</>
          )}
        </p>
        <div className="mt-3 flex justify-center gap-2">
          <button
            type="button"
            onClick={() => {
              onDismiss?.();
              // Open the assistant and put the caret in its composer.
              setChatDock({ collapsed: false });
              useStudio.getState().setChatOpen(true);
              requestAnimationFrame(() => document.getElementById("fof-composer")?.focus());
            }}
            className={btn}
          >
            Describe a payment
          </button>
        </div>
      </div>
    </div>
  );
}
