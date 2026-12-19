/**
 * Checks for the 2026-10-07 live-QA P2 fixes (UI only, no DOM, no AI spend):
 *   1. chat thread follows the newest reply (chatScroll) and the phone peek
 *      shows the END of a reply
 *   2. (roles live in check-studio.ts)
 *   3. phone lens changes never re-lay the cards (layoutLegs: see check-canvas.ts)
 *   4. keyboard focus on a connection is visible
 *   5. share-page step pills carry the $ / arrows / envelope cue, cards carry
 *      their HOLDS line, and no pill is drawn past the drawing's edge
 *
 * Run: pnpm exec tsx scripts/check-studio-ui.ts   (also part of `pnpm test`)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextPinned, PIN_SLACK } from "../src/lib/state/chatScroll";
import { staticDiagramV2, V2_HOLDS_EXTRA } from "../src/lib/export/staticDiagram";
import { holdsLine } from "../src/lib/diagram/custody";
import { edgeKind } from "../src/lib/diagram/edgeStyle";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";

let failures = 0;
const pending: Promise<void>[] = [];
function check(name: string, fn: () => void | Promise<void>): void {
  pending.push(
    Promise.resolve()
      .then(fn)
      .catch((e: Error) => {
        failures++;
        console.error(`FAIL ${name}: ${e.message}`);
      }),
  );
}

// ─── 1. chat follows the newest reply ───────────────────────────────────────
check("chat scroll: content growing under a pinned reader never unpins", () => {
  // The thread was at the bottom (scrollTop 400 of 800 in a 400 box); the chips
  // row then appeared below it, shrinking the box, and a scroll event fired.
  const grown = { scrollTop: 400, scrollHeight: 1400, clientHeight: 330 };
  assert.equal(nextPinned(true, grown, 400), true);
});
check("chat scroll: scrolling up away from the bottom unpins; coming back re-pins", () => {
  const up = { scrollTop: 100, scrollHeight: 1400, clientHeight: 400 };
  assert.equal(nextPinned(true, up, 1000), false);
  // Further scroll events with no upward move stay unpinned (content growth).
  assert.equal(nextPinned(false, { ...up, scrollHeight: 1800 }, 100), false);
  const back = { scrollTop: 1400 - 400 - (PIN_SLACK - 10), scrollHeight: 1400, clientHeight: 400 };
  assert.equal(nextPinned(false, back, 100), true);
});

const chat = readFileSync("src/components/ChatDock.tsx", "utf8");
const css = readFileSync("src/components/studio-chrome.css", "utf8");
check("chat: snaps to the newest reply on messages, chips and resize; a send re-pins", () => {
  assert.match(chat, /nextPinned\(/);
  assert.match(chat, /new ResizeObserver\(snapToBottom\)/);
  assert.match(chat, /\[messages, busy, followups,/);
  assert.match(chat, /sentCount > sentSeen\.current\) pinnedRef\.current = true/);
});
check("phone peek: shows the last block of the reply and a way to the rest", () => {
  const peek = css.slice(css.indexOf(".fs-chat.peek .fs-chat-b {"));
  assert.match(peek, /\.fs-ai > :not\(:last-child\) \{\s*display: none;/);
  assert.match(peek, /\.fs-ai > :last-child \{[^}]*-webkit-line-clamp: 3/);
  assert.match(chat, /Read the whole reply/);
  // The old rule hid every block after the first, which cut the closing question.
  assert.ok(!/\.fs-ai > \* \+ \* \{\s*display: none;/.test(peek), "the peek no longer keeps only the first block");
});

// ─── 4. visible focus on a connection ───────────────────────────────────────
check("canvas: a focused connection gets a thick halo that beats the inline stroke", () => {
  const g = readFileSync("src/app/globals.css", "utf8");
  const rule = g.slice(g.indexOf(".fof-studio .react-flow__edge:focus-visible .react-flow__edge-path"));
  assert.match(rule, /stroke-width: [\d.]+px !important/);
  assert.match(rule, /filter: drop-shadow\(0 0 [\d.]+px var\(--focus\)\)/);
});

// ─── 5. share page ──────────────────────────────────────────────────────────
check("share: every pill has a kind cue, HOLDS cards are taller, no pill past the edge", async () => {
  let withHolds = 0;
  let withPill = 0;
  for (const [seed, flow] of Object.entries(FLOW_CATALOG)) {
    for (const shape of ["grid", "stack"] as const) {
      const d = await staticDiagramV2(flow, shape);
      for (const e of d.edges) {
        const src = flow.edges.find((x) => x.id === e.id)!;
        assert.equal(e.kind, edgeKind(src), `${seed}/${shape}/${e.id}: kind matches the studio's`);
        if (e.pill) {
          withPill++;
          assert.ok(e.pill.x + e.pill.w <= d.width, `${seed}/${shape}/${e.id}: pill inside the drawing`);
          assert.ok(e.pill.y + e.pill.h <= d.height, `${seed}/${shape}/${e.id}: pill inside the drawing (y)`);
        }
      }
      for (const n of d.nodes) {
        const src = flow.nodes.find((x) => x.id === n.id)!;
        assert.equal(!!n.holds, !!holdsLine(src), `${seed}/${shape}/${n.id}: HOLDS line iff the studio card has one`);
        if (n.holds) {
          withHolds++;
          assert.ok(n.h >= V2_HOLDS_EXTRA + 40, `${seed}/${n.id}: room for the HOLDS line`);
        }
      }
    }
  }
  assert.ok(withPill > 0 && withHolds > 0, "the catalog exercises pills and HOLDS lines");
});
const share = readFileSync("src/components/share/SharedFlowPage.tsx", "utf8");
check("share: pills draw the step cue and the HOLDS line", () => {
  assert.match(share, /STEP_CUE_ICON\[e\.kind\]/);
  assert.match(share, /HOLDS/);
});

void Promise.all(pending).then(() => {
  if (failures) {
    console.error(`check-studio-ui: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log("check-studio-ui: ok");
});
