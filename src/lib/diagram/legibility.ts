import type { DetailLevel } from "@/lib/state/store";

/**
 * Legibility floor for the desktop auto-fit (beta QA3 item 5: a big SWIFT flow
 * fitted to the screen rendered its labels at about 7px).
 *
 * The floor is derived from the smallest READING text the canvas draws at
 * each label mode, in CSS px at zoom 1. Keep these in step with the classes in
 * FofEdgeV2.tsx (leg pill text), FofEdge.tsx (v1 chip) and FofNode.tsx (card
 * name, and the description line at Technical); scripts/check-studio.ts reads
 * those files to hold them together. Step numbers, the small-caps role line,
 * the mono timing text and the Technical licence/regulator lines are secondary
 * marks read on hover or in the inspector, so they do not set the floor.
 */
export const LABEL_FONT_PX = {
  /** Leg label in the pill (v2) or chip (v1). */
  leg: 12.5,
  /** Party name on the card: Brief uses the compact card. */
  cardName: { overview: 14, standard: 17, full: 17 } as Record<DetailLevel, number>,
  /** Party description, shown at Technical only. */
  cardDescription: 11,
} as const;

/** On-screen size (CSS px) no reading text may drop below in an auto-fit. */
export const READABLE_LABEL_PX = 10;

/** The smallest reading text drawn at this label mode (CSS px at zoom 1). */
export function smallestLabelPx(detail: DetailLevel): number {
  const sizes = [LABEL_FONT_PX.leg, LABEL_FONT_PX.cardName[detail] ?? LABEL_FONT_PX.cardName.standard];
  if (detail === "full") sizes.push(LABEL_FONT_PX.cardDescription);
  return Math.min(...sizes);
}

/** Lowest zoom an automatic desktop fit may use: the smallest reading text
    lands at READABLE_LABEL_PX on screen. A diagram that needs less to fit
    whole opens at this zoom and is panned instead; Fit to screen still shows
    the whole diagram on request. */
export function legibleMinZoom(detail: DetailLevel): number {
  return READABLE_LABEL_PX / smallestLabelPx(detail);
}

/** Lowest zoom the automatic desktop fit may drop to so that every party card
    is on screen (QA round 4: a 10-party flow opened at the floor with its
    last party cut off under the chat until Fit to screen). Party names stay at
    READABLE_LABEL_PX here; only the leg pills go below it, and only on a flow
    whose cards do not fit at the floor. */
export function cardsMinZoom(detail: DetailLevel): number {
  return READABLE_LABEL_PX / (LABEL_FONT_PX.cardName[detail] ?? LABEL_FONT_PX.cardName.standard);
}

/** Lowest zoom the Fit to screen control may use (2026-10-02 QA: it shrank a
    14-step card map to 41%, where party names and step numbers could not be
    read). 60% keeps the default (Standard) 17px party name at 10px on screen;
    Brief's compact 14px names need about 72%. A diagram that does not fit at
    this zoom opens on the start of the flow and is panned. */
export const FIT_TO_SCREEN_MIN_ZOOM = 0.6;

export function fitToScreenMinZoom(detail: DetailLevel): number {
  return Math.max(FIT_TO_SCREEN_MIN_ZOOM, cardsMinZoom(detail));
}

/** Zoom for an automatic fit whose whole frame (cards, legs and pills) does
    not fit at the legibility floor: the floor, lowered only as far as needed
    to fit every party CARD in the band on both axes (with a gutter on each
    side), and never below `min`. Legs and pills may still overflow; Fit to
    screen shows everything. `cards` is in flow units, `band` and `gutter` in
    pane px. */
export function zoomForCards(
  floor: number,
  min: number,
  cards: { width: number; height: number },
  band: { width: number; height: number },
  gutter: number,
): number {
  const fit = Math.min(
    (band.width - 2 * gutter) / Math.max(1, cards.width),
    (band.height - 2 * gutter) / Math.max(1, cards.height),
  );
  return Math.min(floor, Math.max(min, fit));
}

/** Pane offset for a floor fit that is wider (or taller) than the pane; the
    same rule serves the y axis with top/bottom passed as left/right. `x` parks the
    frame's start (often a side-routed leg or its pill, not a card) at the
    gutter; this slides the view left just enough to bring the last party card
    inside the band, but never so far that the first card leaves the gutter.
    So the cards overflow only on the right, and only when the cards alone
    are wider than the band at the floor. `cards` is in flow units; `band` and
    the result are in pane px. */
export function keepCardsInBand(
  x: number,
  cards: { left: number; right: number },
  zoom: number,
  band: { left: number; width: number },
  gutter: number,
): number {
  const overRight = x + cards.right * zoom - (band.left + band.width - gutter);
  const roomLeft = x + cards.left * zoom - (band.left + gutter);
  const shift = Math.min(overRight, roomLeft);
  return shift > 0 ? x - shift : x;
}
