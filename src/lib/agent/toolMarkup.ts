/**
 * In-band tool-call markup filter.
 *
 * Some models reached through an OpenAI-compatible router (seen live 2026-09-24:
 * deepseek/deepseek-v4-flash on OpenRouter) sometimes write their NATIVE tool-call
 * syntax into the assistant TEXT instead of returning structured `tool_calls`:
 *
 *   <｜DSML｜tool_calls> <｜DSML｜invoke name="add_edge"> <｜DSML｜parameter ...>e1</｜DSML｜parameter> ...
 *
 * That text is not prose. It must never reach the chat, the conversation log, or
 * the next round's context. This module recognises the known syntaxes and removes
 * them, including while streaming: text that MIGHT be the start of a marker is
 * held back until the next chunk decides it, so a marker split across chunks
 * ("<｜DS" + "ML｜tool_calls>") never flashes on screen.
 *
 * It does NOT try to parse the markup into ops (too fragile across vendors). The
 * provider treats a turn that carried markup and no structured tool_calls as a
 * protocol failure and asks the model to use the tools API instead (openai.ts).
 *
 * Pure and dependency-free so the chat renderer can use it as a backstop too.
 */

export type ToolMarkupKind = "dsml" | "deepseek-native" | "tool-call-tag" | "function-tag" | "harmony";

type Opener = {
  /** Literal text that starts the markup. */
  open: string;
  kind: ToolMarkupKind;
  /** Text that ends the block; everything up to and including it is dropped.
      "" = drop only the opener (a stray closing tag). If the close never
      arrives, the rest of the turn is dropped. */
  close: string;
};

// U+FF5C FULLWIDTH VERTICAL LINE and U+2581 LOWER ONE EIGHTH BLOCK, as DeepSeek
// writes them. Spelled as escapes so an editor can't silently normalise them.
const BAR = "｜";
const SEP = "▁";

const OPENERS: Opener[] = [
  // DeepSeek DSML. Every DSML tag starts "<｜DSML｜"; a block is wrapped in
  // tool_calls, so drop through its close. A bare invoke/parameter with no
  // wrapper drops to end of turn (never shown, still flagged).
  { open: `<${BAR}DSML${BAR}`, kind: "dsml", close: `</${BAR}DSML${BAR}tool_calls>` },
  { open: `</${BAR}DSML${BAR}`, kind: "dsml", close: ">" },
  // DeepSeek native special tokens.
  {
    open: `<${BAR}tool${SEP}calls${SEP}begin${BAR}>`,
    kind: "deepseek-native",
    close: `<${BAR}tool${SEP}calls${SEP}end${BAR}>`,
  },
  {
    open: `<${BAR}tool${SEP}call${SEP}begin${BAR}>`,
    kind: "deepseek-native",
    close: `<${BAR}tool${SEP}call${SEP}end${BAR}>`,
  },
  // Any other stray DeepSeek tool token (…end｜>, outputs, sep): drop the token.
  { open: `<${BAR}tool${SEP}`, kind: "deepseek-native", close: `${BAR}>` },
  // Hermes / Qwen style.
  { open: "<tool_call>", kind: "tool-call-tag", close: "</tool_call>" },
  { open: "</tool_call>", kind: "tool-call-tag", close: "" },
  // Llama / Functionary style: <function=add_node>{...}</function>
  { open: "<function=", kind: "function-tag", close: "</function>" },
  { open: "</function>", kind: "function-tag", close: "" },
];

// OpenAI-style call text written into the reply, seen live 2026-11-11:
//   to=functions.set_metadata json{...}   to=multi_tool_use.parallel {...}
// It does not start with "<" and has no closing marker, so it is matched on its
// own: everything from the marker to the end of the turn is dropped.
const HARMONY_MARKERS = ["to=functions.", "to=multi_tool_use."];
const HARMONY_RE = /to=(?:functions|multi_tool_use)\./;
const HARMONY_BLOCK: Opener = { open: "to=", kind: "harmony", close: "\u0000" };

/** The tail of `text` that could still grow into a harmony marker, if any ("t", "to", "to=fun"). */
function harmonyTail(text: string): string {
  const longest = Math.min(text.length, Math.max(...HARMONY_MARKERS.map((m) => m.length)) - 1);
  for (let len = longest; len >= 1; len--) {
    const tail = text.slice(-len);
    if (HARMONY_MARKERS.some((m) => m.startsWith(tail))) return tail;
  }
  return "";
}

export type ToolMarkupFilter = {
  /** Feed one streamed delta; returns the text that is safe to show now. */
  push(delta: string): string;
  /** End of the turn: release any held-back text (unless it is markup). */
  end(): string;
  /** First marker kind seen this turn, or null when the turn had none. */
  readonly kind: ToolMarkupKind | null;
};

export function createToolMarkupFilter(): ToolMarkupFilter {
  let pending = ""; // visible-mode text held back as a possible marker prefix
  let block: Opener | null = null; // inside a markup block
  let blockBuf = ""; // tail of suppressed text, to find a split close marker
  let kind: ToolMarkupKind | null = null;

  const note = (k: ToolMarkupKind) => {
    if (!kind) kind = k;
  };

  const run = (input: string, final: boolean): string => {
    let out = "";
    let text = input;
    for (;;) {
      if (block) {
        blockBuf += text;
        const at = blockBuf.indexOf(block.close);
        if (at < 0) {
          // Keep just enough tail to catch a close marker split across chunks.
          blockBuf = blockBuf.slice(-Math.max(0, block.close.length - 1));
          return out;
        }
        text = blockBuf.slice(at + block.close.length);
        blockBuf = "";
        block = null;
        continue;
      }
      text = pending + text;
      pending = "";
      const harmony = HARMONY_RE.exec(text);
      if (harmony) {
        // Prose before the call is kept; the call and the rest of the turn are not.
        note("harmony");
        out += harmony.index > 0 ? run(text.slice(0, harmony.index), true) : "";
        block = HARMONY_BLOCK;
        blockBuf = "";
        return out;
      }
      let from = 0;
      let consumed = false;
      for (;;) {
        const i = text.indexOf("<", from);
        if (i < 0) break;
        const rest = text.slice(i);
        // Could this still grow into a (longer) marker? Hold it for the next chunk.
        if (!final && OPENERS.some((o) => o.open.length > rest.length && o.open.startsWith(rest))) {
          out += text.slice(0, i);
          pending = rest;
          return out;
        }
        let match: Opener | null = null;
        for (const o of OPENERS) {
          if (rest.startsWith(o.open) && (!match || o.open.length > match.open.length)) match = o;
        }
        if (!match) {
          from = i + 1;
          continue;
        }
        note(match.kind);
        out += text.slice(0, i);
        text = rest.slice(match.open.length);
        if (match.close) block = match;
        consumed = true;
        break;
      }
      if (!consumed) {
        // Nothing for the "<" markers to hold; a trailing "to" / "to=fun" might still become a harmony call.
        const tail = final ? "" : harmonyTail(text);
        if (tail) pending = tail;
        return out + (tail ? text.slice(0, -tail.length) : text);
      }
      // Loop: either inside a block now, or a stray token was dropped.
    }
  };

  return {
    push: (delta) => (delta ? run(delta, false) : ""),
    end: () => {
      if (block) {
        // Unterminated block: the rest of the turn was markup. Drop it.
        block = null;
        blockBuf = "";
        return "";
      }
      const held = pending;
      pending = "";
      // A turn cut off mid-way through a DeepSeek special token ("<｜DSML",
      // "<｜tool▁ca") is markup, not prose: "<" + a full-width bar never starts
      // real text. Anything else held back ("<", "<fun") was prose after all.
      if (held.startsWith(`<${BAR}`) || held.startsWith(`</${BAR}`)) return "";
      return held ? run(held, true) : "";
    },
    get kind() {
      return kind;
    },
  };
}

/**
 * One-shot strip for a whole string. `streaming` = the text may still grow, so a
 * trailing possible-marker prefix stays hidden (the chat renderer's case).
 */
export function stripToolMarkup(text: string, opts: { streaming?: boolean } = {}): {
  text: string;
  kind: ToolMarkupKind | null;
} {
  const f = createToolMarkupFilter();
  let out = f.push(text);
  if (!opts.streaming) out += f.end();
  return { text: out, kind: f.kind };
}
