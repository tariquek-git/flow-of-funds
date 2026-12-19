import type { AgentRequest, Emit, RunAccounting } from "./types";
import { newRunAccounting } from "./types";
import { runFixture } from "./fixture";

export type Provider = "openai" | "fixture";

/**
 * The app speaks ONE live protocol: OpenAI-compatible chat completions at
 * OPENAI_BASE_URL (default OpenRouter, see models.ts). Model fallback happens
 * inside OpenRouter (the `models` list, openrouter.ts), not in this process, so
 * there is no second adapter and no in-process retry. `fixture` is the offline,
 * zero-spend provider.
 */
export function activeProvider(): Provider {
  if (process.env.AI_PROVIDER === "fixture") return "fixture";
  // Belt and suspenders with the middleware's fail-closed 503: a Vercel
  // deployment without the access gate must never spend ANY key, even if a
  // request somehow reaches the route.
  if (process.env.VERCEL && !process.env.FOF_GATE_SECRET) return "fixture";
  if (process.env.OPENAI_API_KEY?.trim()) return "openai";
  return "fixture";
}

export async function runAgent(
  req: AgentRequest,
  emit: Emit,
  signal?: AbortSignal,
  // Optional run accounting the route fills so it can record spend + log the
  // conversation even on abort/error (see RunAccounting). Defaults are no-ops
  // for callers (e.g. eval) that don't need it.
  acct?: RunAccounting,
): Promise<void> {
  // Scope guardrail: Flow of Funds is purpose-built, not a free-for-all chatbot.
  // Every path to the heavy model (generate/edit/critique) is classified first —
  // off-topic, code-execution, unrelated-task, and jailbreak prompts get a polite
  // refusal with no heavy-model spend. A FLOW-LESS explain is the one remaining
  // soft channel into the (cheap) model with no deterministic gate — the path a
  // public abuser would use as a free chat proxy — so it is classified too.
  // Security review M4: an explain WITH a flow attached used to skip both
  // gates, and any trivial 2-node flow reopened the chat-proxy path. Every
  // capability is now scope-classified (the free fast-path still clears
  // obvious payments asks without a model call) and moderated, including the
  // user turns of the explain history that is forwarded to the model.
  // Run accounting charges the daily cap and records spend even on abort/error.
  // Synthesized here (throwaway for eval/CLI callers that pass none) BEFORE the
  // scope block so the classifier's own light-model tokens can be threaded in and
  // counted — otherwise they were invisible to the cap.
  const runAcct = acct ?? newRunAccounting();

  // Start loading the provider module NOW, concurrently with the scope/
  // moderation preflight below, instead of after it (a cold lambda pays the
  // module-eval cost of the provider + its SDK on this path). Loading code is
  // side-effect free — no request, no spend — so it cannot weaken the scope
  // gate: nothing is CALLED until the verdict is in. `.catch` keeps an import
  // failure from surfacing as an unhandled rejection before it is awaited.
  const provider = activeProvider();
  // The `await import()` in the switch below then resolves from the module cache.
  const prefetch = provider === "openai" ? import("./openai") : null;
  prefetch?.catch(() => {});

  {
    const { classifyScope, scopeRefusal, moderateContent, legitimatePart, PARTIAL_REFUSAL, SCOPE_STARTER_FOLLOWUPS } = await import("./scope");
    // Scope (topic) and moderation (hateful/harassing/violent content) are
    // different concerns checked in parallel — neither adds to the other's
    // latency. Scope asks "is this about payments?"; moderation is the
    // content-safety net for a prompt that LOOKS on-topic but carries abuse
    // (this app is a public, unauthenticated API, so that net matters).
    // Each leg is timed separately (timing.ts) so a slow classifier and a slow
    // moderation call are distinguishable; wall time is the max of the two.
    // Laundering / reporting-evasion asks are declined deterministically with a
    // specific message (declineGate.ts), no classifier or model call.
    const { evasionSignal } = await import("./declineGate");
    const evasion = evasionSignal(req.prompt);
    const [verdict, moderation] = await Promise.all([
      evasion
        ? Promise.resolve({ inScope: false, reason: "evasion" })
        : runAcct.timing.time("scope", () =>
            classifyScope(req.prompt, { capability: req.capability, hasFlow: !!req.currentFlow }, runAcct),
          ),
      runAcct.timing.time("moderation", () => moderateContent(moderationText(req))),
    ]);
    if (!verdict.inScope || moderation.flagged) {
      // A message that mixes an ACTUAL prompt-injection / instruction-
      // extraction attempt with a real payment gets the payment offered back
      // as a one-tap prompt (never run on its own) — legitimatePart itself
      // requires an injection signal, so this is never true for a merely
      // off-topic ask or an evasion ask. Not for moderation hits.
      const legit = moderation.flagged ? null : legitimatePart(req.prompt);
      // The injection-only "we never share our instructions or any keys" line
      // (PARTIAL_REFUSAL) fires ONLY when that recovery succeeded. Every other
      // unclassified decline — off-topic content, a jailbreak attempt with no
      // salvageable payment, anything the classifier flagged without a
      // specific reason — falls to the plain scope message (evasion asks are
      // already peeled off into EVASION_DECLINE inside scopeRefusal itself).
      const refusal = legit ? PARTIAL_REFUSAL : scopeRefusal(req.prompt);
      // Capture the refusal prose for the conversation log. The scope classifier
      // spent a few light-model tokens (now folded into runAcct by classifyScope,
      // so they DO count toward the daily cap); moderation is free, nothing to
      // fold in. Report the refusal prose honestly either way.
      if (acct) acct.responseText += refusal;
      await emit({ type: "text", delta: refusal });
      if (legit) {
        await emit({ type: "followups", followups: [{ id: "scope-payment-part", label: "Draw that payment", prompt: legit, rationale: "The payment part of your message" }] });
      } else if (!moderation.flagged && !evasion) {
        // Plain off-topic (or otherwise unclassified): fixed starter chips,
        // never built from the user's own off-topic text (2026-09-27
        // adversarial QA, i2 — see SCOPE_STARTER_FOLLOWUPS).
        await emit({ type: "followups", followups: SCOPE_STARTER_FOLLOWUPS });
      }
      await emit({
        type: "done",
        provider: activeProvider(),
        model: runAcct.model ?? undefined,
        usage: {
          input: runAcct.usage.input,
          output: runAcct.usage.output,
          cacheRead: runAcct.usage.cacheRead,
          cacheWrite: runAcct.usage.cacheWrite,
        },
        diagnostics: {
          droppedOps: 0,
          stopReason: moderation.flagged
            ? `refused: moderation (${moderation.categories.join(", ") || "flagged"})`
            : `refused: ${verdict.reason || "out of scope"}`,
        },
      });
      return;
    }
  }

  // Lazy imports keep each provider's deps out of the bundle when unused.
  // The signal stops the upstream stream when the client goes away — a
  // stopped demo must not keep spending tokens server-side.
  switch (provider) {
    case "openai": {
      const { runOpenAI } = await import("./openai");
      await runOpenAI(req, emit, signal, runAcct);
      break;
    }
    default:
      await runFixture(req, emit);
  }
}

/** Text to moderate for a request: the prompt plus, for explain (the only
 *  capability that forwards history to the model), the recent USER turns.
 *  Capped at moderateContent's own 4k input. Exported for tests. */
export function moderationText(req: Pick<AgentRequest, "capability" | "prompt" | "history">): string {
  if (req.capability !== "explain" || !Array.isArray(req.history)) return req.prompt;
  const userTurns = req.history
    .filter((t) => t && t.role === "user" && typeof t.text === "string")
    .slice(-8)
    .map((t) => t.text);
  return [req.prompt, ...userTurns].join("\n\n").slice(0, 4_000);
}
