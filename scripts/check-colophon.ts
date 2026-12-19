/**
 * Colophon checks (owner requirement, 2026-10-01): every export and share
 * surface carries the Fintech North mark, "Built by Tarique" linking to
 * tariquekhan.ca, the one-line why, the contact (hello@fintechnorth.ca), the
 * link back to flows.fintechnorth.ca and the provenance stamp.
 *
 * Surfaces: the PNG exhibit footer, the PDF (the same image plus links and
 * document properties), the email draft, the share page (/s/ and /share/ both
 * render SharedFlowPage) and print (share page in flow; the studio's print-only
 * row). Pure pieces are tested directly; canvas and page wiring are checked in
 * source, since they need a browser or the Next.js runtime.
 *
 * Run: npx tsx scripts/check-colophon.ts
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AUTHOR_URL,
  COLOPHON_CONTACT_EMAIL,
  COLOPHON_WHY,
  SITE_HOST,
  SITE_URL,
  STAMP_AI,
  STAMP_CURATED,
  STAMP_EDITED,
} from "../src/lib/site";
import { colophon, colophonText, exhibitColophonRows, provenanceStamp, shareEmailDraft } from "../src/lib/colophon";
import { Colophon } from "../src/components/Colophon";

let passed = 0;
let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`✗ ${name} — ${(e as Error).message}`);
  }
}
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const WHY = "I've spent years explaining how payments move on whiteboards. This is the whiteboard.";
const BUILT_BY = "Built by Tarique";

/** Every element a plain-text surface must carry. */
function assertAllText(text: string, stamp: string, label: string) {
  for (const needle of [BUILT_BY, "tariquekhan.ca", WHY, "hello@fintechnorth.ca", "flows.fintechnorth.ca", stamp]) {
    assert.ok(text.includes(needle), `${label}: missing ${JSON.stringify(needle)}`);
  }
}

// --- Constants -------------------------------------------------------------
check("site: the owner's colophon strings, defined once", () => {
  assert.equal(COLOPHON_WHY, WHY);
  assert.equal(COLOPHON_CONTACT_EMAIL, "hello@fintechnorth.ca");
  assert.equal(SITE_HOST, "flows.fintechnorth.ca");
  assert.equal(SITE_URL, "https://flows.fintechnorth.ca");
  assert.equal(AUTHOR_URL, "https://tariquekhan.ca");
  assert.equal(STAMP_AI, "Drawn by AI, check details");
});

check("stamp: AI and edited diagrams say check details; a curated example says so", () => {
  assert.equal(provenanceStamp(undefined), STAMP_AI);
  assert.equal(provenanceStamp("ai"), STAMP_AI);
  assert.equal(provenanceStamp("user-edited"), STAMP_EDITED);
  assert.equal(provenanceStamp("seed"), STAMP_CURATED);
  assert.equal(colophon("ai", { hasFlow: false }).stamp, null, "no diagram, no stamp");
});

check("text: the plain-text colophon (email, PDF properties) carries every element", () => {
  assertAllText(colophonText(colophon(undefined)), STAMP_AI, "colophonText");
  assert.ok(!colophonText(colophon(undefined, { hasFlow: false })).includes(STAMP_AI), "no stamp without a diagram");
});

// --- Email draft -----------------------------------------------------------
check("email: the draft body carries the link and the whole colophon", () => {
  const url = "https://flows.fintechnorth.ca/s/AbCdEfGhIj";
  const { subject, body } = shareEmailDraft("Visa four-party", url, undefined);
  assert.equal(subject, "Flow of Funds: Visa four-party");
  assert.ok(body.includes(url));
  assertAllText(body, STAMP_AI, "email");
  assertAllText(shareEmailDraft("x", url, "seed").body, STAMP_CURATED, "email (curated)");
});
check("email: ShareMenu builds its draft from lib/colophon", () => {
  const menu = src("src/components/ShareMenu.tsx");
  assert.ok(menu.includes("shareEmailDraft(flow.metadata.title, url, flow.metadata.source)"));
  assert.ok(!/Made with Flow of Funds/.test(menu), "old hard-coded sign-off removed");
});

// --- PNG and PDF exhibit ---------------------------------------------------
check("png: the footer band rows carry every element", () => {
  const rows = exhibitColophonRows(undefined, "Typical flow, simplified.", "2026-10-01");
  const text = [rows.left1, rows.right1.map((s) => s.text).join(""), rows.left2, rows.right2.map((s) => s.text).join("")].join("\n");
  assertAllText(text, STAMP_AI, "png footer");
  assert.ok(rows.left1.startsWith(`${STAMP_AI}.`), "stamp leads the scope line");
  assert.ok(text.includes("2026-10-01"), "export date");
});
check("pdf: author site, contact and the link back are clickable segments", () => {
  const rows = exhibitColophonRows("seed", "x", "d");
  const urls = [...rows.right1, ...rows.right2].filter((s) => s.url).map((s) => s.url);
  assert.deepEqual(urls.sort(), ["https://flows.fintechnorth.ca", "https://tariquekhan.ca", "mailto:hello@fintechnorth.ca?subject=Flow%20of%20Funds"].sort());
  assert.ok(rows.left1.startsWith(STAMP_CURATED));
});
check("png/pdf: exhibit draws the colophon band and the mark below the legend", () => {
  const ex = src("src/lib/export/exhibit.ts");
  assert.ok(ex.includes("exhibitColophonRows(flow.metadata.source, EXHIBIT_FOOTER_NOTE, exportDateStamp())"));
  assert.ok(/drawNorthStarMark\(ctx, right1X/.test(ex), "mark leads the brand row");
  assert.ok(ex.includes("pdf.addImage(image.dataUrl"), "the PDF is the same image");
  assert.ok(ex.includes("pdf.link("), "the PDF makes the colophon links clickable");
  assert.ok(ex.includes("subject: colophonText(colophon(flow.metadata.source))"), "PDF properties carry the colophon text");
  // The band sits in the bottom 70px; the legend and diagram end above it.
  assert.ok(ex.includes("ctx.moveTo(70, H - 70)"), "hairline above the band");
  assert.ok(/const ly = H - 96;/.test(ex), "legend stays above the band");
  assert.ok(/const DIAGRAM = \{ x: 70, y: 200, w: W - 140, h: 980 \}/.test(ex), "diagram panel ends at y=1180, above the band");
});

// --- Share page and print (HTML) -------------------------------------------
check("html: the colophon component renders every element", () => {
  for (const [source, stamp] of [[undefined, STAMP_AI], ["seed", STAMP_CURATED], ["user-edited", STAMP_EDITED]] as const) {
    const html = renderToStaticMarkup(createElement(Colophon, { data: colophon(source) }));
    const text = html.replace(/&#x27;/g, "'");
    assertAllText(text, stamp, `colophon (${source ?? "ai"})`);
    assert.ok(html.includes('data-mark="constellation"'), "the Fintech North mark");
    assert.ok(/<a href="https:\/\/tariquekhan.ca"[^>]*>Built by Tarique<\/a>/.test(html), "byline links to tariquekhan.ca");
    assert.ok(html.includes('href="https://flows.fintechnorth.ca"'), "link back");
    assert.ok(html.includes("mailto:hello@fintechnorth.ca"), "contact link");
  }
});
check("html: colophon is theme-aware (tokens, not fixed colours) and prints whole", () => {
  const html = renderToStaticMarkup(createElement(Colophon, { data: colophon(undefined) }));
  assert.ok(html.includes("var(--mark-node)"), "mark nodes flip with the theme");
  assert.ok(html.includes("text-[var(--mute)]") && html.includes("border-[var(--line)]"), "theme tokens");
  assert.ok(html.includes("break-inside-avoid"), "not split across printed pages");
  // Only the North Star's fixed crimson may be a literal colour.
  const hexes = new Set(html.match(/#[0-9a-fA-F]{6}\b/g) ?? []);
  hexes.delete("#C41E3A");
  assert.equal(hexes.size, 0, `literal colours: ${[...hexes].join(", ")}`);
});
check("share page: /s/ and /share/ render the colophon with the tracked clean-copy link", () => {
  const page = src("src/components/share/SharedFlowPage.tsx");
  assert.ok(page.includes("<Colophon"), "SharedFlowPage renders the colophon");
  assert.ok(page.includes("colophon(flow?.metadata.source, { hasFlow: Boolean(flow) })"));
  assert.ok(/<CleanCopyLink href=\{COLOPHON_CLEAN_COPY_HREF\} shareId=\{shareId\}>/.test(page), "contact keeps clean_copy_requested");
  for (const route of ["src/app/s/[id]/page.tsx", "src/app/share/[hash]/page.tsx"]) {
    assert.ok(src(route).includes("<SharedFlowPage"), `${route} uses SharedFlowPage`);
  }
});
check("print: the studio prints the colophon in its own row, under the diagram", () => {
  const studio = src("src/components/Studio.tsx");
  assert.ok(studio.includes("<PrintColophon />") && studio.includes("<Colophon data={colophon("));
  const css = src("src/components/studio-chrome.css").replace(/\s+/g, " ");
  assert.ok(css.includes(".fs-print-colophon { display: none; }"), "hidden on screen");
  assert.ok(/@media print \{ \.fs-app \{ grid-template-rows: auto minmax\(0, 1fr\) auto; \} \.fs-print-colophon \{ display: block; grid-row: 3;/.test(css), "own grid row in print");
});

// --- One source of truth ---------------------------------------------------
check("strings: the why line and the colophon contact live only in lib/site.ts", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f)) files.push(p);
    }
  };
  walk(join(process.cwd(), "src"));
  const hits = (needle: string) => files.filter((f) => readFileSync(f, "utf8").includes(needle)).map((f) => f.replace(`${process.cwd()}/`, ""));
  assert.deepEqual(hits("whiteboards. This is the whiteboard"), ["src/lib/site.ts"]);
  assert.deepEqual(hits("hello@fintechnorth.ca"), ["src/lib/site.ts"]);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
