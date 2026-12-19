/**
 * Shared building blocks for the next/og share cards (the site default card at
 * app/opengraph-image.tsx and the per-diagram card at
 * app/share/[hash]/opengraph-image.tsx). `_og` is a private folder, so nothing
 * here becomes a route.
 *
 * Satori rules that bite: every element with more than one child needs an
 * explicit `display: "flex"`, and fonts must be TTF/OTF/WOFF (never WOFF2).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactElement } from "react";
import { NorthMark } from "@/components/FintechNorthMark";

export const OG_SIZE = { width: 1200, height: 630 };

// Brand tokens: the look v2 light values from globals.css (2026-09-26).
// Satori cannot read CSS variables, so the literals live here.
export const C = {
  canvas: "#F4F5F7",
  surface: "#FFFFFF",
  ink: "#111318",
  muted: "#5F6574",
  line: "#E1E4E9",
  crimson: "#C41E3A",
  cobalt: "#2563EB",
} as const;

export const SANS = "Outfit";
export const MONO = "JetBrains Mono";

export type OgFont = {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 600 | 700;
  style: "normal";
};

// Static WOFF files committed under src/app/fonts (SIL OFL 1.1); Satori reads
// TTF/OTF/WOFF but not WOFF2. The site's own faces (Outfit, JetBrains Mono),
// which it loads through next/font/google; the share cards read these copies.
// The Outfit pair are static 400/600 instances of the brand kit's variable
// Outfit, subset to Latin (Satori would read a variable font at Thin).
const FONT_FILES: Array<[string, 400 | 600 | 700, string]> = [
  [SANS, 400, "outfit-latin-400-normal.woff"],
  [SANS, 600, "outfit-latin-600-normal.woff"],
  [MONO, 400, "jetbrains-mono-latin-400-normal.woff"],
  [MONO, 700, "jetbrains-mono-latin-700-normal.woff"],
];

async function readFont(file: string): Promise<ArrayBuffer | null> {
  try {
    const buf = await readFile(join(process.cwd(), "src/app/fonts", file));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  } catch {
    return null;
  }
}

let fontsPromise: Promise<OgFont[]> | null = null;

/**
 * Load the brand faces (Outfit, JetBrains Mono) from the repo. No network:
 * builds and share-card requests never depend on Google Fonts. A missing file
 * resolves to an empty slot and the card falls back to the next/og default
 * sans, so a preview image never fails to render because of a font.
 */
export function loadBrandFonts(): Promise<OgFont[]> {
  if (!fontsPromise) {
    fontsPromise = Promise.all(
      FONT_FILES.map(async ([name, weight, file]) => {
        const data = await readFont(file);
        return data ? ({ name, data, weight, style: "normal" } as OgFont) : null;
      }),
    ).then((list) => {
      const fonts = list.filter((f): f is OgFont => f !== null);
      if (fonts.length === 0) fontsPromise = null;
      return fonts;
    });
  }
  return fontsPromise;
}

/**
 * Card lockup: the constellation (the site's NorthMark, light tone, with the
 * motif's cobalt coin on it), then the parent brand and product name.
 */
export function Lockup({ compact = false }: { compact?: boolean }): ReactElement {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      {NorthMark({ size: compact ? 40 : 46, tone: "light", coin: true })}
      <div
        style={{
          display: "flex",
          fontFamily: SANS,
          fontSize: compact ? 20 : 22,
          fontWeight: 600,
          letterSpacing: 4,
          color: C.muted,
        }}
      >
        FINTECH NORTH · FLOW OF FUNDS
      </div>
    </div>
  );
}

/**
 * The default card as a metadata image entry. A page that declares its own
 * `openGraph` stops inheriting the file-based app/opengraph-image.tsx, so such
 * pages reference the same route explicitly with this constant.
 */
export const DEFAULT_OG_IMAGE = {
  url: "/opengraph-image",
  width: OG_SIZE.width,
  height: OG_SIZE.height,
  alt: "Flow of Funds by Fintech North: a coin moving along a path from payer to payee. Typical flows, simplified.",
};
