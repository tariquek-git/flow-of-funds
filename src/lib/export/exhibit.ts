import { FACTS_CHECKED_NOTE, ILLUSTRATIVE_NOTE_SHORT } from "@/lib/flows/framing";
import { buildTrustReceipt } from "@/lib/trust/receipt";
import { edgeHex, edgeLooks } from "@/lib/diagram/edgeStyle";
import { legendForEdges } from "@/lib/export/legend";
import { kbCoverageForEdge } from "@/lib/kb/knowledge";
import type { FlowOfFunds, FoFEdge, FoFMetadata, FoFNode } from "@/lib/schema/flow";
import { stripTypeLabel } from "@/lib/schema/annotationText";
import { AUTHOR_NAME, COMMUNITY_NAME, SITE_URL } from "@/lib/site";
import { colophon, colophonText, exhibitColophonRows, type ColophonSegment } from "@/lib/colophon";

/**
 * Single source of truth for provenance copy. The on-canvas badge
 * (CommandBar) and the exported exhibit footer both read from here so they can
 * never disagree about whether a flow is grounded in audited sources or is
 * AI-generated/edited and must be verified before client use.
 *
 * `tone: "grounded"` is the calm, audited-seed state; `tone: "caution"` is the
 * amber "verify before client use" state for anything AI touched.
 */
export type ProvenanceTone = "grounded" | "caution";

export interface Provenance {
  tone: ProvenanceTone;
  /** Short label for the compact on-canvas badge. */
  short: string;
  /** Full sentence for the exhibit footer (survives into a client deck). */
  long: string;
}

export function sourceProvenance(source: FoFMetadata["source"]): Provenance {
  if (source === "seed") {
    return {
      tone: "grounded",
      short: "Curated example",
      long: "Curated example. Source links do not establish claim verification or human review.",
    };
  }
  if (source === "user-edited") {
    return {
      tone: "caution",
      short: "Edited flow",
      long: "Edited flow. Source links do not establish claim verification or human review.",
    };
  }
  // "ai-generated" (and any future non-seed source) defaults to the AI caution.
  return {
    tone: "caution",
    short: "AI draft",
    long: "AI draft. Source links do not establish claim verification or human review.",
  };
}

export type ExhibitTrustLines = {
  originAndSupport: string;
  reviewAndCaveat: string;
  caveats: string[];
};

/** Pure export copy, kept outside canvas code so tests can lock the trust line. */
export function exhibitTrustLines(flow: FlowOfFunds): ExhibitTrustLines {
  const receipt = buildTrustReceipt(flow);
  const humanReview = receipt.humanReview.recorded
    ? `${receipt.humanReview.reviewer} · ${receipt.humanReview.reviewedAt}`
    : "not recorded";
  const caveats = [
    ...receipt.assumptions.map((text) => `Assumption: ${stripTypeLabel(text, "assumption")}`),
    ...receipt.warnings.map((text) => `Warning: ${stripTypeLabel(text, "warning")}`),
  ];

  return {
    originAndSupport:
      `${receipt.origin.label} · Document/rail support ${receipt.evidence.coveredLegs}/${receipt.evidence.relevantLegs} matched legs · not claim verification`,
    reviewAndCaveat: caveats.length
      ? `Human review: ${humanReview} · ${caveats.length} attached caveat${caveats.length === 1 ? "" : "s"}`
      : `Human review: ${humanReview} · No attached caveats`,
    caveats,
  };
}

/**
 * Per-element provenance — the product's headline differentiator. Tap any leg
 * or party and learn whether it is a VERIFIED seed fact (audited, sometimes with
 * a cited source) or AI-INFERRED (must be checked before client use), plus a
 * confidence and the primary source when one exists.
 *
 * BESIDE sourceProvenance() on purpose: both live here as the single source of
 * truth so the on-canvas glyph, the editor row, and the exhibit footer can never
 * disagree. No schema change — derivation reads the existing open
 * node.metadata / edge.metadata record and the annotations array.
 *
 *   verified    = warm, grounded (a check/seal). The element is from an audited
 *                 seed, optionally with an explicit cited source.
 *   kb-grounded = warm, honest middle tier (a small KB/book glyph). The element
 *                 is an AI-assembled EDGE whose RAIL is documented in our
 *                 knowledge base. It is BELOW verified: the rail is sound, but the
 *                 AI wrote this specific leg, so the details still want a look. It
 *                 must NEVER read like an audited "Verified" seal.
 *   inferred    = amber/maple caution (a question-mark glyph). AI-generated beyond the
 *                 knowledge base, user-edited, or otherwise not vouched for;
 *                 verify rails, timing, and parties.
 */
export type ElementProvenanceKind = "verified" | "kb-grounded" | "inferred";
export type ElementConfidence = "high" | "medium" | "low";

export interface ElementProvenance {
  kind: ElementProvenanceKind;
  userEdited?: boolean;
  /** Present when a confidence override was stamped on the element. */
  confidence?: ElementConfidence;
  /** The primary citation:
      - verified: footnote text (verified-with-citation), optional URL from metadata.
      - kb-grounded: the KB doc that documents this rail (full title as `text`, doc
        source url, plus a short human `label` for easygoing inline prose). */
  source?: { text: string; url?: string; label?: string };
}

const CONFIDENCE_VALUES: readonly ElementConfidence[] = ["high", "medium", "low"];

/** Read a string field off an element's open metadata record, or undefined. */
function metaString(
  el: Pick<FoFNode, "metadata"> | Pick<FoFEdge, "metadata">,
  key: string,
): string | undefined {
  const v = el.metadata?.[key];
  return typeof v === "string" ? v : undefined;
}

/**
 * Any source URL the element carries in its open metadata. Optional helper so a
 * caller (editor row, future export legend) can linkify a citation the same way
 * the Sources tab does, without duplicating the metadata-shape guard.
 */
export function elementSourceUrl(
  el: Pick<FoFNode, "metadata"> | Pick<FoFEdge, "metadata">,
): string | undefined {
  return metaString(el, "sourceUrl") ?? metaString(el, "url");
}

export function elementProvenance(
  flow: FlowOfFunds,
  target: { kind: "node" | "edge"; id: string },
): ElementProvenance {
  const el: FoFNode | FoFEdge | undefined =
    target.kind === "node"
      ? flow.nodes.find((n) => n.id === target.id)
      : flow.edges.find((e) => e.id === target.id);

  // Optional explicit overrides stamped on the element win where present.
  const confOverride = el ? metaString(el, "confidence") : undefined;
  const confidence = CONFIDENCE_VALUES.includes(confOverride as ElementConfidence)
    ? (confOverride as ElementConfidence)
    : undefined;
  const provOverride = el ? metaString(el, "provenance") : undefined;
  const url = el ? elementSourceUrl(el) : undefined;

  // (a) An element-targeted regulatory_footnote is an explicit cited source →
  //     verified-with-citation, regardless of the flow-level source. But a
  //     user-edited element forfeits the verified stamp even when footnoted (the
  //     citation may no longer describe the edited content): it falls through to
  //     inferred, mirroring the guard in (b).
  const footnote = flow.annotations?.find(
    (a) =>
      a.type === "regulatory_footnote" &&
      a.targetType === target.kind &&
      a.targetId === target.id,
  );
  if (footnote && provOverride !== "user-edited") {
    return { kind: "verified", confidence, source: { text: footnote.text, url } };
  }

  // (b) Seed-grounded, no explicit citation: a verified seed whose element has
  //     not been individually user-edited reads verified (no source line).
  if (
    flow.metadata.source === "seed" &&
    el &&
    provOverride !== "user-edited"
  ) {
    return { kind: "verified", confidence };
  }

  // (c) Everything else (an AI-generated flow, a user-edited element, or an
  //     element absent from a seed). This is where the AI's own legs live. If the
  //     element is an EDGE whose RAIL is documented in our knowledge base, it
  //     earns the honest middle tier: kb-grounded. The rail is sound; the AI
  //     assembled THIS leg, so the specifics still want a look. RTR, Lynx, and any
  //     rail with no doc fall through to inferred (kbCoverageForEdge returns null).
  //     Nodes stay inferred for v1: the rail is the accurate unit of KB coverage.
  if (target.kind === "edge" && el) {
    const coverage = kbCoverageForEdge(el as FoFEdge);
    if (coverage) {
      return {
        kind: "kb-grounded",
        ...(provOverride === "user-edited" ? { userEdited: true } : {}),
        confidence,
        source: { text: coverage.docTitle, url: coverage.source?.url, label: coverage.shortLabel },
      };
    }
  }

  // Otherwise AI-inferred → caution.
  return { kind: "inferred", confidence, ...(provOverride === "user-edited" ? { userEdited: true } : {}) };
}

/**
 * Exhibit export: a composed 16:9 PNG that drops straight into a deck —
 * title block, the full diagram fitted independently of the current
 * viewport, edge-color legend, and provenance/caveat footer. The personas'
 * verdict on the old raw viewport grab: "if I'm cropping screenshots I've
 * lost the time the tool saved me."
 */

const W = 2400;
const H = 1350;

/** The exhibit is always Graphite light (a deck, a print): the same literal
    values as the light tokens in globals.css. Edge colours resolve through
    edgeHex(), so they stay in lockstep with edgeStyle.ts. */
const X = {
  ink: "#111318",
  ink2: "#3A3F4A",
  mute: "#5F6574",
  panel: "#F4F5F7",
  line: "#E1E4E9",
  white: "#FFFFFF",
  red: "#C41E3A",
} as const;
/** The diagram panel at its FULL size, i.e. with no assumptions block. The real
    rect is derived per export (`diagram` in exportExhibitPng): an "Assumes:"
    block sits between the subtitle and the panel, and the panel gives up exactly
    that much height so the 16:9 frame stays fixed. */
const DIAGRAM = { x: 70, y: 200, w: W - 140, h: 980 };

/**
 * Draw the Fintech North North-Star mark on a 2D canvas, ported from
 * FintechNorthMark.tsx (viewBox 0 0 200 200). Centred on (cx, cy), scaled to
 * `size` px. The apex star is the fixed crimson accent; the constellation lines
 * and lower nodes are charcoal ink so the glyph reads cleanly on the white
 * footer ground. Used as the lead-in to the exported credit line.
 */
function drawNorthStarMark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): void {
  const ink = X.ink;
  const crimson = X.red;
  // Source geometry spans roughly y=22..160 in the 200-unit box; map that band
  // to a `size`-tall glyph centred on (cx, cy).
  const s = size / 150;
  const ox = cx - 100 * s;
  const oy = cy - 91 * s;
  const px = (x: number) => ox + x * s;
  const py = (y: number) => oy + y * s;

  ctx.save();
  ctx.lineCap = "round";
  const line = (
    x1: number, y1: number, x2: number, y2: number,
    color: string, width: number, alpha: number,
  ) => {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.6, width * s);
    ctx.beginPath();
    ctx.moveTo(px(x1), py(y1));
    ctx.lineTo(px(x2), py(y2));
    ctx.stroke();
  };
  const dot = (x: number, y: number, r: number, color: string, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px(x), py(y), r * s, 0, Math.PI * 2);
    ctx.fill();
  };

  line(100, 22, 100, 110, crimson, 3, 0.6);
  line(100, 22, 38, 80, ink, 2, 0.34);
  line(100, 22, 162, 72, ink, 2, 0.34);
  line(38, 80, 100, 110, ink, 1.6, 0.24);
  line(162, 72, 100, 110, ink, 1.6, 0.24);
  line(38, 80, 58, 160, ink, 1.4, 0.18);
  line(162, 72, 148, 160, ink, 1.4, 0.18);
  line(100, 110, 58, 160, ink, 1.4, 0.18);
  line(100, 110, 148, 160, ink, 1.4, 0.18);
  line(58, 160, 148, 160, ink, 1.2, 0.12);
  dot(100, 22, 9, crimson, 1);
  dot(38, 80, 6, ink, 0.55);
  dot(162, 72, 6, ink, 0.55);
  dot(100, 110, 5, ink, 0.45);
  dot(58, 160, 4.5, ink, 0.35);
  dot(148, 160, 4.5, ink, 0.35);
  ctx.restore();
}

/** How many canvas assumptions the exhibit prints before it starts counting. */
export const EXHIBIT_ASSUMPTION_MAX = 3;

/**
 * Which assumptions the exported exhibit carries, and how many it had to leave
 * behind. Canvas-level `assumption` annotations are the agent's own record of
 * the interpretations it chose when several were valid ("assumed the FBO sits
 * at the sponsor bank"), and until now they lived ONLY in the live session —
 * the PNG, which is the thing that actually gets shown to a risk committee,
 * dropped them silently. That is the difference between an exhibit someone can
 * defend and one they merely hope nobody probes.
 *
 * Pure and exported so the invariant is testable without a canvas: node- and
 * edge-targeted notes stay off (they belong to an element, not the exhibit),
 * empty text never claims a line, and anything past the cap is COUNTED rather
 * than dropped, so a trimmed list can never read as the complete story.
 */
export function exhibitAssumptions(
  flow: Pick<FlowOfFunds, "annotations">,
  max: number = EXHIBIT_ASSUMPTION_MAX,
): { shown: string[]; extra: number } {
  const all = (flow.annotations ?? [])
    .filter((a) => a.type === "assumption" && a.targetType === "canvas")
    .map((a) => stripTypeLabel(a.text.trim(), "assumption").trim())
    .filter(Boolean);
  const shown = all.slice(0, Math.max(0, max));
  return { shown, extra: all.length - shown.length };
}

/** One row of the exhibit's numbered step list. */
export type ExhibitStep = {
  ordinal?: number;
  label: string;
  /** "From → To · rail · timing", the detail the canvas shows on hover. */
  detail: string;
  color: string;
  message: boolean;
  dimmed: boolean;
};

/**
 * The numbered step list printed beside the diagram when the canvas shows
 * step dots instead of full labels: a deck has no hover, so every dot needs its
 * words somewhere on the page. Takes the legs that were actually rendered (and
 * whether each was dimmed by a lens), in step order. Pure so it is testable.
 */
export function exhibitSteps(
  flow: Pick<FlowOfFunds, "nodes" | "edges">,
  rendered: Array<{ id: string; dimmed: boolean }>,
): ExhibitStep[] {
  const label = new Map(flow.nodes.map((n) => [n.id, n.label]));
  const byId = new Map(flow.edges.map((e) => [e.id, e]));
  const seen = new Set<string>();
  const steps: Array<ExhibitStep & { idx: number }> = [];
  const looks = edgeLooks(flow.edges);
  rendered.forEach((r, idx) => {
    const e = byId.get(r.id);
    if (!e || seen.has(e.id)) return;
    seen.add(e.id);
    const from = label.get(e.source) ?? e.source;
    const to = label.get(e.target) ?? e.target;
    steps.push({
      idx,
      ordinal: e.ordinal,
      label: e.label || e.type,
      detail: [`${from} → ${to}`, e.rail, e.timing].filter(Boolean).join(" · "),
      color: looks.get(e.id)!.color,
      message: looks.get(e.id)!.message,
      dimmed: r.dimmed,
    });
  });
  steps.sort(
    (a, b) =>
      (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER) || a.idx - b.idx,
  );
  return steps.map(({ idx: _idx, ...s }) => s);
}

/**
 * The date printed on an export, in the VIEWER'S local calendar (YYYY-MM-DD).
 * toISOString() is UTC, which reads a day ahead for anyone west of Greenwich
 * in the evening (a Toronto export at 9 pm showed tomorrow's date). Pure.
 */
export function exportDateStamp(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}


/** The exhibit's only scope line: the product's fixed hedge, once, plus when
    the facts behind it were last checked (2026-09-25). */
export const EXHIBIT_FOOTER_NOTE = `${ILLUSTRATIVE_NOTE_SHORT} ${FACTS_CHECKED_NOTE}`;

/** Width of the step-list column in the exhibit (px, at the 2400px frame). */
const STEPS_W = 600;
const STEPS_GAP = 28;

/** A clickable rect on the exhibit, in canvas px (the PDF turns these into links). */
type ExhibitLink = { x: number; y: number; w: number; h: number; url: string };

async function createExhibitImage(flow: FlowOfFunds): Promise<{ dataUrl: string; links: ExhibitLink[] } | null> {
  const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
  if (!viewport) return null;

  // Capture the rendered diagram, including filters, manual positions, layout
  // choice and labels. Recomputing the whole-model dagre layout can crop or
  // miscenter a filtered canvas that the user has edited.
  const origin = viewport.getBoundingClientRect();
  const matrix = new DOMMatrixReadOnly(getComputedStyle(viewport).transform);
  const zoom = Math.hypot(matrix.a, matrix.b) || 1;
  const rects = [...viewport.querySelectorAll<HTMLElement>(
    ".react-flow__node, .react-flow__node *, .react-flow__edge-path, .react-flow__edgelabel-renderer > *:not(.fof-leg-pop)",
  )].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 || r.height > 0);
  if (!rects.length) return null;
  // Step dots on the canvas (labels on demand) need their words on the page:
  // collect the rendered legs for a numbered step list beside the diagram.
  const dotMode = !!viewport.querySelector(".fof-leg-dot");
  const steps = dotMode
    ? exhibitSteps(
        flow,
        [...viewport.querySelectorAll<HTMLElement>(".fof-leg-dot[data-edge-id]")].map((el) => ({
          id: el.dataset.edgeId ?? "",
          dimmed: el.dataset.dimmed === "1",
        })),
      )
    : [];
  // Legend rows come from the legs actually drawn (every leg marker carries
  // data-edge-id, dots and full labels alike), so each row matches a line.
  const drawnIds = new Set(
    [...viewport.querySelectorAll<HTMLElement>("[data-edge-id]")].map((el) => el.dataset.edgeId ?? ""),
  );
  const drawn = flow.edges.filter((e) => drawnIds.has(e.id));
  const legend = legendForEdges(drawn.length ? drawn : flow.edges);
  const minX = (Math.min(...rects.map((r) => r.left)) - origin.left) / zoom;
  const minY = (Math.min(...rects.map((r) => r.top)) - origin.top) / zoom;
  const maxX = (Math.max(...rects.map((r) => r.right)) - origin.left) / zoom;
  const maxY = (Math.max(...rects.map((r) => r.bottom)) - origin.top) / zoom;
  const bw = maxX - minX;
  const bh = maxY - minY;

  // The composition canvas is built BEFORE the capture, not after, because the
  // assumptions block below has to be measured (ctx.measureText) to know how
  // tall it is, and that height is what the diagram panel gives up.
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const font = (weight: number, size: number) =>
    `${weight} ${size}px ${getComputedStyle(document.body).fontFamily || "system-ui, sans-serif"}`;

  /** Trim `text` to fit `maxW`, ending in an ellipsis. Binary search over the
      cut point so a long sentence costs a handful of measures, not one per
      character. Assumes the caller has already set ctx.font. */
  const ellipsize = (text: string, maxW: number): string => {
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return `${text.slice(0, lo).trimEnd()}…`;
  };

  // Canvas-level assumptions: the "I picked this interpretation" notes the agent
  // leaves when several implementations are valid. They were visible in the live
  // session (Studio's CanvasCallouts) and then DIED at export, which is exactly
  // backwards: the PNG is the artifact that gets defended in a meeting, and the
  // assumptions are what make it defensible instead of merely confident. Three
  // is the cap — enough to carry the real caveats, few enough that the diagram
  // stays the subject of its own exhibit; the rest are counted, not hidden.
  const ASSUME_LINE_H = 25;
  const { shown: assumeShown, extra: assumeExtra } = exhibitAssumptions(flow);
  const assumeLineCount = assumeShown.length ? assumeShown.length + (assumeExtra > 0 ? 1 : 0) : 0;
  const assumeH = assumeLineCount ? 8 + assumeLineCount * ASSUME_LINE_H : 0;

  // The diagram panel yields exactly the height the assumptions take, so the
  // block can never overlap the drawing and the 16:9 frame never grows.
  const diagram = {
    x: DIAGRAM.x,
    y: DIAGRAM.y + assumeH,
    w: DIAGRAM.w - (steps.length ? STEPS_W + STEPS_GAP : 0),
    h: DIAGRAM.h - assumeH,
  };

  const pad = 24;
  const scale = Math.min(1.4, (diagram.w - pad * 2) / bw, (diagram.h - pad * 2) / bh);
  const tx = (diagram.w - bw * scale) / 2 - minX * scale;
  const ty = (diagram.h - bh * scale) / 2 - minY * scale;

  // Force any in-flight reveal cascade to its end state during capture so the
  // PNG shows fully-drawn legs (see [data-exporting] in globals.css). The
  // capture always renders in the light theme: a dark studio still exports a
  // white, print-ready exhibit. The theme is restored right after.
  const root = document.documentElement;
  const theme = root.getAttribute("data-theme");
  root.setAttribute("data-exporting", "1");
  root.setAttribute("data-theme", "light");
  // Let the theme swap land (style recalc + paint) before the clone reads
  // computed styles.
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  // Lazy-load the heavy capture lib only when an export actually runs, so
  // importing sourceProvenance() into first-paint UI (the provenance badge)
  // doesn't pull html-to-image into the initial bundle.
  const { toPng } = await import("html-to-image");
  let diagramUrl: string;
  try {
    diagramUrl = await toPng(viewport, {
      width: diagram.w,
      height: diagram.h,
      backgroundColor: X.white,
      style: {
        width: `${diagram.w}px`,
        height: `${diagram.h}px`,
        transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
      },
    });
  } finally {
    root.removeAttribute("data-exporting");
    if (theme) root.setAttribute("data-theme", theme);
    else root.removeAttribute("data-theme");
  }
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = reject;
    img.src = diagramUrl;
  });

  // Background + header
  ctx.fillStyle = X.white;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = X.ink;
  ctx.font = font(700, 46);
  ctx.fillText(ellipsize(flow.metadata.title, W - 140), 70, 104);
  ctx.fillStyle = X.mute;
  ctx.font = font(500, 23);
  const sub = [
    flow.metadata.primaryRails.join(" · "),
    flow.metadata.currencies.join("/"),
    flow.metadata.jurisdiction.join(" & "),
  ]
    .filter(Boolean)
    .join("   ·   ");
  ctx.fillText(ellipsize(sub, W - 140), 70, 148);

  // "Assumes:" block — the agent's own stated interpretations, carried out of
  // the live canvas and onto the artifact. Labelled once on the left, with the
  // notes stacked against a shared text column so three of them read as one
  // block rather than three competing lines.
  if (assumeLineCount) {
    const label = "Assumes:";
    ctx.font = font(700, 19);
    const labelW = ctx.measureText(label).width;
    ctx.fillStyle = X.ink;
    ctx.fillText(label, 70, 180);
    const textX = 70 + labelW + 12;
    const textMaxW = W - 70 - textX;
    ctx.font = font(500, 19);
    ctx.fillStyle = X.mute;
    assumeShown.forEach((text, i) => {
      ctx.fillText(ellipsize(text, textMaxW), textX, 180 + i * ASSUME_LINE_H);
    });
    if (assumeExtra > 0) {
      // Says where the rest live, so a trimmed exhibit never reads as the whole
      // truth. "live map", not "app": the reader may not be the person who made it.
      ctx.font = font(500, 18);
      ctx.fillStyle = X.mute;
      ctx.fillText(
        `+${assumeExtra} more in the live map`,
        textX,
        180 + assumeShown.length * ASSUME_LINE_H,
      );
    }
  }

  // Diagram panel
  ctx.fillStyle = X.panel;
  ctx.strokeStyle = X.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(diagram.x, diagram.y, diagram.w, diagram.h, 16);
  ctx.fill();
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(diagram.x, diagram.y, diagram.w, diagram.h, 16);
  ctx.clip();
  ctx.drawImage(img, diagram.x, diagram.y, diagram.w, diagram.h);
  ctx.restore();

  // One quiet diagonal mark remains with the diagram even if the footer is
  // cropped. Tiled watermarks added too much texture on dense payment maps.
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(diagram.x, diagram.y, diagram.w, diagram.h, 16);
  ctx.clip();
  ctx.translate(diagram.x + diagram.w / 2, diagram.y + diagram.h / 2);
  ctx.rotate(-Math.PI / 12);
  ctx.font = font(700, 54);
  ctx.fillStyle = "rgba(28, 28, 28, 0.065)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(COMMUNITY_NAME, 0, 0);
  ctx.restore();

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  // Numbered step list: the words behind every step dot, in step order, so the
  // exhibit reads without hover. Two lines per step when they fit, one line
  // when the flow is long, and an explicit "+N more" rather than a silent cut.
  if (steps.length) {
    const sx = diagram.x + diagram.w + STEPS_GAP;
    const sw = STEPS_W;
    ctx.fillStyle = X.panel;
    ctx.strokeStyle = X.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(sx, diagram.y, sw, diagram.h, 16);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = X.ink;
    ctx.font = font(700, 24);
    ctx.fillText("Steps", sx + 28, diagram.y + 46);
    const listTop = diagram.y + 76;
    const listH = diagram.h - 76 - 20;
    const twoLine = steps.length * 56 <= listH;
    const rowH = twoLine ? 56 : 34;
    const maxRows = Math.floor(listH / rowH);
    const shown = steps.length > maxRows ? steps.slice(0, maxRows - 1) : steps;
    const textX = sx + 28 + 30 + 14;
    const textW = sw - (textX - sx) - 24;
    shown.forEach((st, i) => {
      const cy = listTop + i * rowH + 13;
      ctx.save();
      if (st.dimmed) ctx.globalAlpha = 0.45;
      // Dot: filled for a solid leg, hollow + dashed for a message leg, the
      // same code the canvas uses.
      ctx.beginPath();
      ctx.arc(sx + 28 + 15, cy, 14, 0, Math.PI * 2);
      const stHex = edgeHex(st.color);
      // The fee amber is too light for white numbers at AA: its dot uses the
      // deeper fee tone (dotFill, as on the canvas).
      const fillHex = st.color === "var(--fee)" ? "#8F5E12" : stHex;
      ctx.fillStyle = st.message ? X.white : fillHex;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = st.message ? stHex : fillHex;
      ctx.setLineDash(st.message ? [5, 3] : []);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = st.message ? X.ink2 : X.white;
      ctx.font = font(700, 15);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(st.ordinal != null ? String(st.ordinal) : "·", sx + 28 + 15, cy + 1);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      if (twoLine) {
        ctx.fillStyle = X.ink;
        ctx.font = font(600, 19);
        ctx.fillText(ellipsize(st.label, textW), textX, cy + 1);
        ctx.fillStyle = X.mute;
        ctx.font = font(500, 15);
        ctx.fillText(ellipsize(st.detail, textW), textX, cy + 24);
      } else {
        ctx.fillStyle = X.ink;
        ctx.font = font(600, 17);
        const head = ellipsize(st.label, textW * 0.55);
        ctx.fillText(head, textX, cy + 6);
        const headW = ctx.measureText(head).width;
        ctx.fillStyle = X.mute;
        ctx.font = font(500, 15);
        ctx.fillText(ellipsize(`  ${st.detail}`, textW - headW), textX + headW, cy + 6);
      }
      ctx.restore();
    });
    if (shown.length < steps.length) {
      ctx.fillStyle = X.mute;
      ctx.font = font(500, 16);
      ctx.fillText(
        `+${steps.length - shown.length} more steps in the live map`,
        textX,
        listTop + shown.length * rowH + 18,
      );
    }
  }

  // Legend — lead with the numbered-chip key so the exported exhibit explains
  // its own sequence numbers (no hover or menu available in a deck).
  let lx = 70;
  const ly = H - 96;
  {
    const chipW = 26;
    ctx.fillStyle = X.ink;
    ctx.beginPath();
    ctx.roundRect(lx, ly - 18, chipW, 24, steps.length ? 12 : 5);
    ctx.fill();
    ctx.fillStyle = X.white;
    ctx.font = font(700, 16);
    ctx.textAlign = "center";
    ctx.fillText("1", lx + chipW / 2, ly - 0.5);
    ctx.textAlign = "left";
    ctx.fillStyle = X.mute;
    ctx.font = font(600, 21);
    ctx.fillText("order of steps", lx + chipW + 10, ly);
    lx += chipW + 10 + ctx.measureText("order of steps").width + 44;
  }
  // Shrink the legend type (never below 16px) so every row fits on one line.
  let legendSize = 21;
  const legendWidth = (size: number) => {
    ctx.font = font(600, size);
    return legend.reduce((w, item) => w + 54 + ctx.measureText(item.label).width + 44, 0);
  };
  while (legendSize > 16 && lx + legendWidth(legendSize) > W - 70) legendSize--;
  for (const item of legend) {
    ctx.strokeStyle = edgeHex(item.color);
    ctx.lineWidth = 5;
    ctx.setLineDash(item.dash ? item.dash.split(" ").map((n) => Number(n) * 2.4) : []);
    // The netted-fee dots are zero-length dashes: they need round caps.
    ctx.lineCap = item.cap === "round" ? "round" : "butt";
    ctx.beginPath();
    ctx.moveTo(lx, ly - 7);
    ctx.lineTo(lx + 44, ly - 7);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = X.mute;
    ctx.font = font(600, legendSize);
    ctx.fillText(item.label, lx + 54, ly);
    lx += 54 + ctx.measureText(item.label).width + 44;
  }

  // Footer band (owner requirement, 2026-10-01): a hairline, then two quiet
  // rows below the legend, never over the diagram. Row 1: the provenance
  // stamp and scope line, and the mark with product, host and date. Row 2:
  // the why, and the byline, author site and contact. Text from
  // lib/colophon (constants in lib/site), shared with the PDF, email and
  // share page.
  const rows = exhibitColophonRows(flow.metadata.source, EXHIBIT_FOOTER_NOTE, exportDateStamp());
  const links: ExhibitLink[] = [];
  /** Draw segments right-aligned to `right`; collect link rects. Returns the left x. */
  const drawRight = (segments: ColophonSegment[], right: number, y: number, size: number): number => {
    const widths = segments.map((seg) => ctx.measureText(seg.text).width);
    let x = right - widths.reduce((a, b) => a + b, 0);
    const left = x;
    segments.forEach((seg, i) => {
      ctx.fillText(seg.text, x, y);
      if (seg.url) links.push({ x, y: y - size, w: widths[i], h: size * 1.3, url: seg.url });
      x += widths[i];
    });
    return left;
  };
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.strokeStyle = X.line;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(70, H - 70);
  ctx.lineTo(W - 70, H - 70);
  ctx.stroke();

  ctx.font = font(500, 16);
  ctx.fillStyle = X.mute;
  const right1X = drawRight(rows.right1, W - 70, H - 40, 16);
  drawNorthStarMark(ctx, right1X - 10 - 11, H - 46, 22);
  const right2X = drawRight(rows.right2, W - 70, H - 14, 16);

  ctx.font = font(600, 18);
  ctx.fillStyle = X.ink;
  ctx.fillText(ellipsize(rows.left1, right1X - 40 - 70 - 22), 70, H - 40);
  ctx.font = `italic ${font(500, 16)}`;
  ctx.fillStyle = X.mute;
  ctx.fillText(ellipsize(rows.left2, right2X - 40 - 70), 70, H - 14);

  return { dataUrl: canvas.toDataURL("image/png"), links };
}

function exhibitFilename(flow: FlowOfFunds, extension: "png" | "pdf"): string {
  const slug = flow.metadata.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || flow.id}-exhibit.${extension}`;
}

export async function exportExhibitPng(flow: FlowOfFunds): Promise<boolean> {
  const image = await createExhibitImage(flow);
  if (!image) return false;
  const a = document.createElement("a");
  a.href = image.dataUrl;
  a.download = exhibitFilename(flow, "png");
  a.click();
  return true;
}

export async function exportExhibitPdf(flow: FlowOfFunds): Promise<boolean> {
  const image = await createExhibitImage(flow);
  if (!image) return false;
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: [960, 540], compress: true });
  pdf.addImage(image.dataUrl, "PNG", 0, 0, 960, 540);
  // The colophon is drawn into the image; make its site, author and contact
  // clickable, and carry it in the document properties too.
  const k = 960 / W;
  for (const l of image.links) pdf.link(l.x * k, l.y * k, l.w * k, l.h * k, { url: l.url });
  pdf.setProperties({
    title: flow.metadata.title,
    subject: colophonText(colophon(flow.metadata.source)),
    author: `${AUTHOR_NAME}, ${COMMUNITY_NAME}`,
    keywords: SITE_URL,
    creator: SITE_URL,
  });
  pdf.save(exhibitFilename(flow, "pdf"));
  return true;
}
