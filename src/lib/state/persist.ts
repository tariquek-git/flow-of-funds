import { DEFAULT_LAYERS, layerState, useStudio } from "./store";
import { readMyFlows } from "@/lib/flows/myflows";
import { validateFlow } from "@/lib/schema/validate";
import type { ChatMessage } from "./store";
import type { DetailLevel, ViewMode, FlowLens } from "./store";

const LENSES = new Set<string>(["all", "money", "message", "exception", "settlement", "ledger", "custody"]);

/** A persisted layer set, validated; older snapshots carry only `lens`. */
function restoreLayers(layers: unknown, lens: unknown): readonly FlowLens[] {
  if (Array.isArray(layers)) {
    const ok = layers.filter((l): l is FlowLens => typeof l === "string" && LENSES.has(l));
    if (ok.length) return ok;
  }
  if (typeof lens === "string" && LENSES.has(lens) && lens !== "money") return [lens as FlowLens];
  return DEFAULT_LAYERS;
}

/**
 * Session persistence: the current flow + conversation survive a reload WITHIN
 * the same tab, but never carry across sessions or between people.
 *
 * Stored in sessionStorage (per-tab), deliberately NOT localStorage: a mid-work
 * refresh in the same tab is preserved, but a new tab, a fresh visit, or the
 * next person on a shared-passphrase link / shared device opens CLEAN at the
 * launch screen with no prior flow or chat. localStorage would have hydrated the
 * previous person's flow + conversation for whoever loaded the page next — a
 * privacy leak. "Start over" still wipes it.
 */

const KEY = "fof-native-session-v1";

type Persisted = {
  flow: unknown;
  messages: ChatMessage[];
  detail: DetailLevel;
  viewMode: ViewMode;
  lens?: FlowLens;
  hideOtherLayers?: boolean;
  layers?: string[];
  provider: "fixture" | "openai" | null;
  savedAt: string;
};

let timer: ReturnType<typeof setTimeout> | null = null;

/** Call once on the client after mount. Returns an unsubscribe. */
export function startSessionPersistence(): () => void {
  // Hydrate "My flows" save slots (stored under their own key; saves are
  // written explicitly by the store actions, not by the debounced loop below).
  useStudio.setState({ myFlows: readMyFlows() });

  // Restore (per-tab only — see KEY note: a fresh visit / new tab / next person
  // gets an empty sessionStorage and therefore a clean launch screen).
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) {
      const data = JSON.parse(raw) as Persisted;
      const result = validateFlow(data.flow);
      const messages = (Array.isArray(data.messages) ? data.messages : []).map((m, i, all) =>
        m.role === "assistant" && !m.text && i === all.length - 1
          ? { ...m, text: "(interrupted by reload)" }
          : m,
      );
      // Whitelist the detail level — a tampered or stale snapshot with an
      // invalid value would otherwise crash-loop the canvas on every reload.
      const detail: DetailLevel = (["overview", "standard", "full"] as DetailLevel[]).includes(
        data.detail,
      )
        ? data.detail
        : "standard";
      // Same whitelist guard as `detail`: a stale/tampered snapshot can't smuggle
      // an unknown view mode past the type system into the canvas.
      const viewMode: ViewMode = (["map", "lanes", "timeline"] as ViewMode[]).includes(
        data.viewMode,
      )
        ? data.viewMode
        : "map";
      if (result.ok || messages.length) {
        useStudio.setState({
          flow: result.ok ? result.flow : null,
          messages,
          detail,
          viewMode,
          ...layerState(restoreLayers(data.layers, data.lens)),
          hideOtherLayers: data.hideOtherLayers !== false,
          provider: data.provider ?? null,
          followups: result.ok ? (result.flow.suggestedFollowups ?? []) : [],
        });
      }
    }
  } catch {
    // Corrupt or incompatible snapshot — start clean.
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // sessionStorage unavailable — nothing to clean.
    }
  }

  // Persist (debounced) on every relevant change. The pending write is kept
  // so it can be flushed at once when the page is hidden or the studio
  // unmounts (QA round 3): a reload or a quick navigation inside the debounce
  // window must never leave an OLDER snapshot behind, which the next load
  // would restore over what the user last saw (after Start over, the old
  // diagram).
  let pending: (() => void) | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const write = pending;
    pending = null;
    write?.();
  };
  const unsubscribe = useStudio.subscribe((state) => {
    if (state.busy) return; // persist settled states only
    if (timer) clearTimeout(timer);
    pending = () => writeSnapshot(state);
    timer = setTimeout(flush, 600);
  });
  window.addEventListener("pagehide", flush);
  return () => {
    flush();
    window.removeEventListener("pagehide", flush);
    unsubscribe();
  };
}

/** Write (or, for an empty studio, remove) the session snapshot. */
function writeSnapshot(state: ReturnType<typeof useStudio.getState>): void {
  try {
    if (!state.flow && state.messages.length === 0) {
      sessionStorage.removeItem(KEY);
      return;
    }
    const snapshot: Persisted = {
      flow: state.flow,
      messages: state.messages.slice(-40),
      detail: state.detail,
      viewMode: state.viewMode,
      lens: state.lens,
      layers: state.layers,
      hideOtherLayers: state.hideOtherLayers,
      provider: state.provider,
      savedAt: new Date().toISOString(),
    };
    sessionStorage.setItem(KEY, JSON.stringify(snapshot));
  } catch {
    // Storage full or unavailable — persistence is best-effort.
  }
}
