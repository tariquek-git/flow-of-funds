"use client";

import { canSend, ComposerHints } from "./ComposerHints";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronsRight,
  ChevronUp,
  PanelLeft,
  PanelRight,
  RotateCcw,
  Square,
  Workflow,
  X,
} from "lucide-react";
import { openSteps } from "./useStepsPanel";
import { flipChatSide, setChatDock, useChatDock } from "@/lib/state/chatDock";
import { NorthMark } from "./FintechNorthMark";
import { FlowRating } from "./FlowRating";
import { chipSend, chipText, pickChips } from "@/lib/flows/chipText";
import { getSessionId, useStudio } from "@/lib/state/store";
import { renderText } from "./markdown";
import { stripToolMarkup } from "@/lib/agent/toolMarkup";
import { flagFixPrompt, splitTrapFlag } from "@/lib/agent/reply";
import { internalRequestHeaders } from "@/lib/analytics-context";
import { ThinkingStatus } from "./GenerationProgress";
import { useCanvasPrefs } from "@/lib/state/canvasPrefs";
import { isMobileNow, useIsMobile } from "@/lib/state/useIsMobile";
import { nextPinned } from "@/lib/state/chatScroll";
import { useDialogFocus } from "./useDialogFocus";
import { isMacLike, noopSubscribe } from "@/lib/platform";

/**
 * The assistant, docked beside the canvas (studio rebrand 2026-09-26). Owner:
 * "Chat should be on the left or right, give folks the option like Miro or
 * Lucid chats, because it takes up space from the diagram."
 *
 *  - Desktop: a full-height 360px column beside the canvas (Studio's grid), so
 *    the diagram is never covered. Docked right by default; the header flips it
 *    left; it collapses to a 48px rail. Cmd/Ctrl+J toggles it. Side and
 *    collapsed state are remembered (lib/state/chatDock.ts).
 *  - Phone (<768px): a bottom sheet over the canvas. At rest it PEEKS (the
 *    latest reply, clamped, plus suggestion chips and the prompt); the header
 *    expands it to the full conversation. The peek carries data-fof-dock so
 *    the canvas fit keeps the diagram above it.
 */
export function ChatDock({ onCollapse }: { onCollapse: () => void }) {
  const messages = useStudio((s) => s.messages);
  const followups = useStudio((s) => s.followups);
  const busy = useStudio((s) => s.busy);
  const flow = useStudio((s) => s.flow);
  const provider = useStudio((s) => s.provider);
  const paused = useStudio((s) => s.paused);
  const send = useStudio((s) => s.send);
  const stop = useStudio((s) => s.stop);
  const clear = useStudio((s) => s.clear);
  const startWalk = useStudio((s) => s.startWalk);
  const debug = useStudio((s) => s.debug);
  const [input, setInput] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  // "Right as drawn" on a "Check this" flag hides it for this reply (U1).
  const [dismissedFlags, setDismissedFlags] = useState<ReadonlySet<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Armed by a prefill. The caret move has to wait for the controlled textarea to
  // actually render the prefill, so it rides the `input` effect below. A REF,
  // not state: this is a one-shot latch for a DOM call, and setting state from
  // inside an effect would cost a cascading render for nothing.
  const caretPendingRef = useRef(false);
  const isMobile = useIsMobile();
  // Phone: while the Steps sheet is up, "Is this right?" sits at its top
  // instead (Studio.tsx), so the header leaves it out.
  const stepsSheetOpen = useStudio((s) => s.mobileView === "steps" && !!s.flow && s.popover !== "library" && !s.selected);
  const dock = useChatDock();
  const mac = useSyncExternalStore(noopSubscribe, isMacLike, () => false);

  // An unproven ?q= handoff (security review M1) lands here pre-typed; the user
  // must press send. Consume once so it can't re-apply after edits.
  const composerPrefill = useStudio((s) => s.composerPrefill);
  const setComposerPrefill = useStudio((s) => s.setComposerPrefill);
  useEffect(() => {
    if (composerPrefill == null) return;
    setComposerPrefill(null);
    caretPendingRef.current = true;
    if (!isMobileNow()) setChatDock({ collapsed: false });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot external handoff
    setInput(composerPrefill);
  }, [composerPrefill, setComposerPrefill]);

  useEffect(() => {
    if (!caretPendingRef.current) return;
    caretPendingRef.current = false;
    const el = composerRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [input]);

  // Phone: the sheet is expanded (the full conversation) or peeking. The store's
  // chatOpen is that switch. Desktop: anything that asks for the conversation
  // (a send, "Ask about this" in the inspector, ⌘K) opens a collapsed panel.
  const threadOpen = useStudio((s) => s.chatOpen);
  const threadWasOpen = useRef(threadOpen);
  useEffect(() => {
    // Only a change to open counts: the store starts with chatOpen true, and a
    // remembered collapsed rail must survive a reload.
    if (threadOpen && !threadWasOpen.current && !isMobileNow()) setChatDock({ collapsed: false });
    threadWasOpen.current = threadOpen;
  }, [threadOpen]);
  // The expanded phone sheet is modal: focus in, trap Tab, restore on close.
  useDialogFocus(sheetRef, isMobile && threadOpen);

  // Mobile: keep the composer above the on-screen keyboard. interactiveWidget
  // (viewport export) resizes the layout viewport on Android — so window.innerHeight
  // shrinks and `overlap` stays ~0 there. On iOS Safari the layout viewport does
  // NOT shrink for the keyboard, so visualViewport reports the overlap and we lift
  // the fixed sheet by it. Using window.innerHeight makes the same formula correct
  // on both (no double-count).
  useEffect(() => {
    if (!isMobileNow()) return;
    const vv = window.visualViewport;
    const el = sheetRef.current; // the sheet node is stable for this mount
    if (!vv || !el) return;
    const apply = () => {
      const overlap = window.innerHeight - vv.height - vv.offsetTop;
      el.style.transform = overlap > 1 ? `translateY(${-overlap}px)` : "";
    };
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    apply();
    return () => {
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      el.style.transform = "";
    };
  }, [threadOpen, isMobile]);

  // The in-flight assistant message (the last one while busy). Its "thinking"
  // indicator must stay visibly alive even AFTER prose has streamed — gpt-5
  // keeps reasoning while it draws, and a static phase line reads as frozen.
  const inFlightId = busy ? messages[messages.length - 1]?.id : undefined;

  // "Drew N parties, M steps": pinned to the assistant reply whose turn (or
  // load) produced the current diagram, not to every later answer.
  const [drewCards, setDrewCards] = useState<Record<string, { n: number; m: number }>>({});
  const flowId = flow?.id ?? null;
  const [turn, setTurn] = useState({ busy, flowId, flowAtStart: flow });
  if (busy !== turn.busy || flowId !== turn.flowId) {
    // Derived state (React's "adjust state while rendering" pattern): a busy
    // turn that ended with a different diagram, or a new diagram loaded
    // outside a turn (an example, a shared link), earns the card. A rename or
    // hand edit does not.
    const ended = turn.busy && !busy;
    const loaded = !busy && !turn.busy && flowId !== turn.flowId;
    setTurn({ busy, flowId, flowAtStart: busy && !turn.busy ? flow : turn.flowAtStart });
    const last = [...messages].reverse().find((m) => m.role === "assistant" && !m.isError);
    if (flow && last && ((ended && flow !== turn.flowAtStart) || loaded)) {
      setDrewCards({ ...drewCards, [last.id]: { n: flow.nodes.length, m: flow.edges.length } });
    }
  }

  // Follow the newest reply while the reader is pinned near the bottom. Only
  // the reader can unpin (by scrolling up, see lib/state/chatScroll); content
  // growing under them never does. Long generations stream chunks for 60-90s,
  // and a reader who scrolled up to re-read is never yanked back down.
  const pinnedRef = useRef(true);
  const lastTopRef = useRef(0);
  const snapToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
    lastTopRef.current = el.scrollTop;
  }, []);
  // Sending is an explicit "show me the answer": pin again for the new turn.
  // (The assistant's placeholder reply lands in the same commit as the user's
  // message, so watch the count of the reader's own messages.)
  const sentCount = messages.filter((m) => m.role === "user").length;
  const sentSeen = useRef(sentCount);
  useEffect(() => {
    if (sentCount > sentSeen.current) pinnedRef.current = true;
    sentSeen.current = sentCount;
  }, [sentCount]);
  useEffect(() => {
    snapToBottom();
    // A second pass after layout: the chips row, the "Drew N parties" card and
    // the footer settle a frame later and change how much the thread can show.
    const raf = requestAnimationFrame(snapToBottom);
    return () => cancelAnimationFrame(raf);
  }, [messages, busy, followups, dock.collapsed, threadOpen, snapToBottom]);
  // The thread's own height changes when the footer grows (chips arrive below
  // it) or the phone sheet resizes; stay on the newest reply through that.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(snapToBottom);
    ro.observe(el);
    return () => ro.disconnect();
  }, [snapToBottom, dock.collapsed, threadOpen, isMobile]);

  const submit = () => {
    const prompt = input.trim();
    if (!prompt || busy || !canSend(input)) return;
    setInput("");
    void send(prompt);
  };

  const exchanges = messages.filter((m) => m.role === "user").length;
  const lastId = messages[messages.length - 1]?.id;

  const messageList = (
    <div
      ref={scrollRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinnedRef.current = nextPinned(pinnedRef.current, el, lastTopRef.current);
        lastTopRef.current = el.scrollTop;
      }}
      className="fs-chat-b"
    >
      {messages.map((m) => {
        // While this message is the in-flight turn, keep a LIVE indicator —
        // pulsing dots + a line that rotates every couple of seconds — visible
        // the whole time, even after the intro prose has streamed. gpt-5 keeps
        // reasoning while it draws the legs, so a static phase line ("Drawing
        // the flow…") reads as a freeze; the rotation makes it obviously alive.
        const streaming = m.id === inFlightId;
        // Backstop for the server-side filter (openai.ts): model tool-call
        // markup (e.g. DeepSeek DSML) is never prose, so never render it, even
        // mid-stream with a marker split across deltas.
        const shown = m.role === "assistant" && m.text ? stripToolMarkup(m.text, { streaming }).text : m.text;
        const last = m.id === lastId ? "last" : "";
        if (m.role === "user") {
          return (
            <div key={m.id} className={`fs-msg-user ${last}`}>
              <div className="fs-bubble">
                {shown}
                {m.meta && !streaming && debug && (
                  <div className="mt-1.5 border-t border-white/20 pt-1 text-[10px] text-white/55">{m.meta}</div>
                )}
              </div>
            </div>
          );
        }
        const card = drewCards[m.id];
        return (
          <div key={m.id} className={`fs-msg-ai ${last}`}>
            <span className="fs-av sm" aria-hidden>
              <NorthMark size={18} />
            </span>
            <div className="min-w-0">
            <div className="fs-ai-meta">Flow of Funds</div>
            <div className={`fs-ai ${m.isError ? "error" : ""}`}>
              {shown && (() => {
                // A settled reply's "Check this" flag gets its own line and
                // two chips: fix it (an edit about that flag only) or keep it
                // (dismissed, logged as a checker miss, no AI call).
                const split = !streaming && !m.isError ? splitTrapFlag(shown) : null;
                if (!split) return renderText(shown);
                const dismissed = dismissedFlags.has(m.id);
                const actionable = m.id === lastId && !busy && !!flow;
                return (
                  <>
                    {split.before && renderText(split.before)}
                    {!dismissed && (
                      <div className="fs-flag mt-2">
                        {renderText(split.flag)}
                        {actionable && (
                          <div role="group" aria-label="This flag" className="fs-sugg mt-1.5">
                            <button type="button" className="fof-followup-chip" onClick={() => void send(flagFixPrompt(split.sentence), "edit")}>
                              Fix it
                            </button>
                            <button
                              type="button"
                              className="fof-followup-chip utility"
                              onClick={() => {
                                setDismissedFlags((prev) => new Set(prev).add(m.id));
                                reportFlagMiss(split.sentence);
                              }}
                            >
                              Right as drawn
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {split.after && renderText(split.after)}
                  </>
                );
              })()}
              {streaming ? (
                <>
                  <div className={shown ? "mt-2" : ""}>
                    {/* The draw stage (or, on an edit or a question, the
                        stream narration), the steady wait line, counts and
                        elapsed after 15s. Announced only via
                        ThinkingAnnouncer. */}
                    <ThinkingStatus />
                  </div>
                </>
              ) : (
                !shown && <span className="text-[var(--mute)]">(interrupted)</span>
              )}
            </div>
            {/* Phone peek: the sheet shows only the END of the reply (its closing
                question); this says there is more above and opens the thread. */}
            {!streaming && !m.isError && (
              <button
                type="button"
                className="fs-peek-more"
                onClick={() => useStudio.getState().setChatOpen(true)}
              >
                Read the whole reply
                <ChevronUp size={13} aria-hidden />
              </button>
            )}
            {card && !streaming && (
              <div className="fs-change">
                <span className="ct" aria-hidden>
                  <Workflow size={15} strokeWidth={1.7} />
                </span>
                <span className="txt">
                  Drew {card.n} {card.n === 1 ? "party" : "parties"} · {card.m} {card.m === 1 ? "step" : "steps"}
                </span>
                <button type="button" className="lnk" onClick={() => openSteps()}>
                  View steps
                  <ArrowRight size={14} strokeWidth={1.8} aria-hidden />
                </button>
              </div>
            )}
            {/* Settled meta (provider · model · usage), debug view only. */}
            {m.meta && !streaming && debug && (
              <div className="mt-1.5 border-t border-[var(--line)] pt-1 font-[family-name:var(--num)] tabular-nums text-[10px] text-[var(--mute)]">{m.meta}</div>
            )}
            </div>
          </div>
        );
      })}
    </div>
  );

  // Quick actions, deduped against the agent's own follow-ups (see git history
  // for the reasoning). Shown as chips only when the agent suggests fewer than
  // three next steps, so the row never grows past one line of choices.
  const quickActions = (() => {
    const covered = (re: RegExp) =>
      followups.some((f) => re.test(f.prompt) || (f.rationale ? re.test(f.rationale) : false));
    // Progressive disclosure: the default menu is exactly two chips.
    // The deeper cuts (narrate, critique, compliance) surface once the
    // user has taken their first edit/ask turn after the generate, so
    // a first-time visitor isn't staring at five options. The first
    // user message is the generating prompt itself; a second one means
    // they're in conversation.
    const inConversation = messages.filter((m) => m.role === "user").length >= 2;
    const actions: { label: string; hide: boolean; title?: string; run: () => void }[] = [
      {
        label: "Explain simply",
        hide: covered(/explain|plain english|simpl/i),
        run: () =>
          void send(
            "Re-explain this whole flow in plain English for someone who has never worked in payments. Decode every acronym and piece of jargon the first time it appears (for example: ODFI is just the sender's bank, interchange is the fee the store's side pays, settlement is when the money actually moves between the banks). Keep it short and friendly, follow the money from start to finish, and don't change the diagram.",
            "explain",
          ),
      },
      {
        label: "What could go wrong?",
        hide: covered(/wrong|exception|chargeback|refund|return|dispute|failure/i),
        run: () =>
          void send(
            "What could go wrong here? Add the exception and failure paths that genuinely apply to this flow's rails, for example chargebacks and refunds on cards, ACH returns and NSF on ACH debits, recall requests on wires, or the relevant dispute path. Keep everything already drawn and just add the exception legs, labelled clearly, then say one short line naming what you added.",
            "edit",
          ),
      },
      ...(inConversation
        ? [
            {
              // Free action: drives the on-canvas walkthrough, no AI call.
              // On a phone the expanded sheet covers the canvas, so drop it
              // back to the peek first: the walkthrough caption is a canvas
              // effect, and a tap that changes nothing visible reads as dead.
              label: "Walk me through it",
              title: "steps through the flow on the canvas, free",
              hide: covered(/narrat|walk .*through|end to end/i),
              run: () => {
                startWalk();
                if (isMobileNow()) useStudio.getState().setChatOpen(false);
              },
            },
            {
              label: "Is anything missing?",
              hide: covered(/critiqu|missing|inconsistent rail|wrong rail/i),
              run: () =>
                void send(
                  "Is anything missing or wrong in this diagram? Check for missing parties, wrong rails or unrealistic timing.",
                  "critique",
                ),
            },
            {
              label: "Who oversees this?",
              hide: covered(/complianc|oversee|regulat/i),
              run: () => void send("Who oversees this payment, and which rules apply?", "critique"),
            },
          ]
        : []),
    ];
    return actions.filter((a) => !a.hide);
  })();

  // At most three short, plain chips, never truncated: follow-ups first
  // (their authored label, or the prompt when it is already short and plain),
  // then the quick actions.
  type Chip = { key: string; text: string; title?: string; run: () => void };
  const chipCandidates: Chip[] = [
    ...followups.map((f): Chip | null => {
      const text = chipText(f);
      if (!text) return null;
      // A deeper-layer chip goes out as an explicit add request (chipSend).
      return { key: f.id, text, title: f.prompt, run: () => { const s = chipSend(f, flow); void send(s.prompt, s.capability); } };
    }).filter((c): c is Chip => c !== null),
    ...(flow ? quickActions.map((a): Chip => ({ key: a.label, text: a.label, title: a.title, run: a.run })) : []),
  ];
  const chips = pickChips(chipCandidates, (c) => c.text, 3).map((c) => c.item);
  const suggestionChips = !busy && chips.length > 0 && (
    <div role="group" aria-label={flow ? "Suggested next steps" : "Suggestions"} className="fs-sugg">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={c.run}
          title={c.title}
          className="fof-followup-chip"
        >
          <ArrowUpRight size={14} strokeWidth={1.8} aria-hidden />
          {c.text}
        </button>
      ))}
    </div>
  );

  const disclosure = (
    <p className="fs-disc">
      {provider === "fixture" ? "Offline demo. " : ""}
      {flow?.metadata.source === "seed"
        ? "Curated example. "
        : flow?.metadata.source === "user-edited"
          ? "Edited diagram. "
          : flow
            ? "Drawn by AI. "
            : "AI can make mistakes. "}
      Check details before you rely on them.
      <button type="button" className="mx-auto mt-0.5 block underline underline-offset-2" onClick={() => {
        if (isMobileNow()) useStudio.getState().setChatOpen(false);
        useCanvasPrefs.getState().setFeedbackOpen(true);
      }}>Give feedback</button>
    </p>
  );

  const clearControl = confirmClear ? (
    <div className="fs-clear">
      <span>Clear?</span>
      <button
        type="button"
        className="yes"
        onClick={() => {
          clear();
          setConfirmClear(false);
        }}
      >
        Clear
      </button>
      <button type="button" onClick={() => setConfirmClear(false)} aria-label="Cancel clear" className="fs-cbtn h-6 w-6">
        <X size={13} aria-hidden />
      </button>
    </div>
  ) : (
    <button
      type="button"
      onClick={() => {
        setConfirmClear(true);
        // Wide window so the armed state can't time out mid-decision
        // (the old 2.5s read as "nothing happened" to testers/users).
        setTimeout(() => setConfirmClear(false), 4500);
      }}
      disabled={busy}
      className="fs-cbtn"
      title="Start over"
      aria-label="Start over, clear the canvas and conversation"
    >
      <RotateCcw size={16} strokeWidth={1.6} aria-hidden />
    </button>
  );

  const composer = (
    <div className="fs-composer">
      <textarea
        ref={composerRef}
        id="fof-composer"
        aria-label="Describe or edit a payments scenario"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onFocus={() => {
          // Typing on a phone opens the sheet so the reply lands in view.
          if (isMobileNow() && !useStudio.getState().chatOpen && messages.length > 1) useStudio.getState().setChatOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") e.currentTarget.blur();
        }}
        rows={2}
        placeholder={flow ? "Ask about this flow, or describe a change…" : "Describe a payment…"}
      />
      <div className="fs-comp-row">
        <button
          type="button"
          onClick={busy ? stop : submit}
          disabled={!busy && !canSend(input)}
          aria-label={busy ? "Stop" : "Send"}
          title={busy ? "Stop, in-flight AI changes are rolled back" : "Send (Enter)"}
          className={`fs-send ${busy ? "stop" : ""}`}
        >
          <span className="lbl">{busy ? "Stop" : "Send"}</span>
          {busy ? <Square size={11} fill="currentColor" aria-hidden /> : <ArrowUp size={15} strokeWidth={2.2} aria-hidden />}
        </button>
      </div>
      <ComposerHints value={input} className="mt-1.5" />
    </div>
  );

  const footer = (
    <div className="fs-chat-f">
      {paused && !busy && (
        <div className="fs-notice">
          <p className="font-semibold">New diagrams are paused right now.</p>
          <p>Editing, saved flows and sharing still work. Click any party or arrow to change it.</p>
        </div>
      )}
      {suggestionChips}
      {composer}
      {disclosure}
    </div>
  );

  const flipLabel = dock.side === "left" ? "Dock right" : "Dock left";
  const collapseLabel = `Collapse the assistant (${mac ? "⌘J" : "Ctrl+J"})`;

  // ── Desktop, collapsed: the 48px rail.
  if (!isMobile && dock.collapsed) {
    return (
      <nav data-fof-chrome className="fs-rail" aria-label="Assistant (collapsed)">
        <button
          type="button"
          className="open"
          aria-label={`Open the assistant (${mac ? "⌘J" : "Ctrl+J"})${exchanges ? `, ${exchanges} ${exchanges === 1 ? "exchange" : "exchanges"}` : ""}`}
          title={`Open the assistant  ${mac ? "⌘J" : "Ctrl+J"}`}
          onClick={() => {
            setChatDock({ collapsed: false });
            requestAnimationFrame(() => document.getElementById("fof-composer")?.focus());
          }}
        >
          <NorthMark size={24} />
          {exchanges > 0 && <b aria-hidden>{exchanges}</b>}
        </button>
        <button type="button" className="fs-cbtn" aria-label={flipLabel} title={flipLabel} onClick={flipChatSide}>
          {dock.side === "left" ? <PanelRight size={16} strokeWidth={1.6} aria-hidden /> : <PanelLeft size={16} strokeWidth={1.6} aria-hidden />}
        </button>
        {busy && <span className="busy motion-safe:animate-pulse" aria-label="Working" />}
        <hr aria-hidden />
        <span className="fs-kbd">{mac ? "⌘J" : "^J"}</span>
      </nav>
    );
  }

  return (
    <aside
      ref={sheetRef}
      data-fof-chrome
      {...(isMobile ? { "data-fof-dock": "" } : {})}
      {...(isMobile && threadOpen ? { role: "dialog", "aria-modal": true } : {})}
      aria-label="Assistant"
      className={`fs-chat ${isMobile ? (threadOpen ? "expanded" : "peek") : ""}`}
    >
      <div className="fs-chat-h">
        <span className="fs-av" aria-hidden>
          <NorthMark size={22} />
        </span>
        <div className="ttl">
          <span className="name">
            Assistant
            {provider === "fixture" && (
              <span className="badge" title="Offline demo mode: composed from known patterns, no live AI right now">
                Offline demo
              </span>
            )}
          </span>
          <span className="sub">
            {[flow?.metadata.title, exchanges > 0 ? `${exchanges} ${exchanges === 1 ? "exchange" : "exchanges"}` : null]
              .filter(Boolean)
              .join(" · ") || "Describe a payment to start"}
          </span>
        </div>
        <div className="fs-grow" />
        {messages.length > 0 && clearControl}
        <button type="button" className="fs-cbtn dock-ctl" aria-label={flipLabel} title={flipLabel} onClick={flipChatSide}>
          {dock.side === "left" ? <PanelRight size={16} strokeWidth={1.6} aria-hidden /> : <PanelLeft size={16} strokeWidth={1.6} aria-hidden />}
        </button>
        <button
          type="button"
          className="fs-cbtn dock-ctl"
          aria-label={collapseLabel}
          title={collapseLabel}
          onClick={() => setChatDock({ collapsed: true })}
        >
          <ChevronsRight size={16} strokeWidth={1.6} aria-hidden className="fs-flip-x" />
        </button>
        {isMobile && (
          <button
            type="button"
            className="fs-cbtn"
            aria-label={threadOpen ? "Show less of the conversation" : "Show the whole conversation"}
            aria-expanded={threadOpen}
            onClick={() => (threadOpen ? onCollapse() : useStudio.getState().setChatOpen(true))}
          >
            {threadOpen ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
          </button>
        )}
      </div>
      {messageList}
      {/* Phone: "Is this right?" sits under the reply, above the composer, so
          it is asked after the answer is read (desktop has it in the top bar).
          Off the map, so it never covers a party. */}
      {isMobile && !stepsSheetOpen && <FlowRating placement="chat" />}
      {footer}
    </aside>
  );
}

/** "Right as drawn": the reader says a "Check this" flag was wrong. Logged as
 *  feedback for the owner (a checker false positive), fire and forget, no AI
 *  call. */
function reportFlagMiss(sentence: string) {
  const { flow, messages } = useStudio.getState();
  if (!flow) return;
  const lastPrompt = [...messages].reverse().find((m) => m.role === "user")?.text ?? "";
  void fetch("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...internalRequestHeaders() },
    body: JSON.stringify({
      source: "flag",
      sentiment: "flag-ok",
      message: `Right as drawn: ${sentence}`,
      flowId: flow.id,
      flowTitle: flow.metadata.title ?? null,
      flow,
      lastPrompt,
      sessionId: getSessionId(),
      path: typeof window !== "undefined" ? window.location.pathname : null,
    }),
  }).catch(() => {});
}
