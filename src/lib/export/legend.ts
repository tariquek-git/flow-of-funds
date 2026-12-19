/**
 * The legend for an exported or shared diagram, built from the legs that are
 * actually drawn, so every row matches a line on the page exactly.
 *
 * Rows are the drawn kinds from lib/diagram/edgeStyle.ts (money, settlement,
 * fee, netted fee, refund, message only), the same classification the canvas,
 * the Steps list and the share page use. Beta round 2 (2026-09-25): the old
 * type-based rows said "Authorization / clearing / transfer (money moves)",
 * calling messages money. Pure; tested in scripts/test.ts.
 */
export { legendForEdges, type LegendRow } from "@/lib/diagram/edgeStyle";
