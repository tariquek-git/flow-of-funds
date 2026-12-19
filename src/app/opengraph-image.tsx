import { ImageResponse } from "next/og";
import { C, DEFAULT_OG_IMAGE, OG_SIZE, SANS, Lockup, loadBrandFonts } from "./_og/brand";

/**
 * The site-wide default share card (home, studio, about, legal). File
 * convention: every route without its own opengraph-image inherits this one, so
 * a shared homepage link and a shared studio link carry the same identity. The
 * per-diagram card lives at share/[hash]/opengraph-image.tsx.
 *
 * Motif: a cobalt coin travelling along a path between four parties. The path is
 * deliberately generic and correct on the basics: money goes payer, payer's
 * bank, payee's bank, payee. No network node sits on the money path.
 */

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = DEFAULT_OG_IMAGE.alt;

const NODES = [
  { x: 100, label: "PAYER" },
  { x: 433, label: "PAYER'S BANK" },
  { x: 766, label: "PAYEE'S BANK" },
  { x: 1100, label: "PAYEE" },
];
const PATH_Y = 80;

export default async function Image() {
  const fonts = await loadBrandFonts();

  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          background: `linear-gradient(180deg, ${C.canvas} 0%, ${C.surface} 100%)`,
          fontFamily: SANS,
          color: C.ink,
        }}
      >
        <div style={{ display: "flex", height: 8, background: C.crimson }} />

        <div style={{ display: "flex", flexDirection: "column", padding: "52px 80px 0" }}>
          <Lockup />
          <div
            style={{
              display: "flex",
              fontSize: 112,
              fontWeight: 600,
              letterSpacing: -3,
              lineHeight: 1,
              marginTop: 34,
            }}
          >
            Flow of Funds
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: 34,
              lineHeight: 1.3,
              color: C.muted,
              marginTop: 22,
            }}
          >
            <span>Describe a payment in plain English.</span>
            <span>Get an editable flow-of-funds diagram.</span>
          </div>
        </div>

        {/* The path: parties as charcoal nodes, the coin mid-journey. */}
        <div style={{ display: "flex", position: "relative", width: 1200, height: 170, marginTop: 18 }}>
          <svg width="1200" height="170" viewBox="0 0 1200 170" style={{ position: "absolute", top: 0, left: 0 }}>
            {/* Route ahead: warm hairline to the payee. */}
            <path
              d={`M 100 ${PATH_Y} Q 266 20 433 ${PATH_Y} T 766 ${PATH_Y} T 1100 ${PATH_Y}`}
              fill="none"
              stroke={C.ink}
              strokeOpacity="0.22"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {/* Route travelled: cobalt, fading behind the coin. */}
            <path
              d={`M 100 ${PATH_Y} Q 266 20 433 ${PATH_Y}`}
              fill="none"
              stroke={C.cobalt}
              strokeOpacity="0.4"
              strokeWidth="5"
              strokeDasharray="2 12"
              strokeLinecap="round"
            />
            <path
              d={`M 433 ${PATH_Y} Q 516.5 110 600 110`}
              fill="none"
              stroke={C.cobalt}
              strokeWidth="6"
              strokeLinecap="round"
            />
            {NODES.map((n) => (
              <circle key={n.x} cx={n.x} cy={PATH_Y} r="11" fill={C.ink} />
            ))}
            {/* The coin, sitting on the curve at the midpoint of leg two (bezier t=0.5). */}
            <circle cx="600" cy="110" r="30" fill={C.cobalt} fillOpacity="0.18" />
            <circle cx="600" cy="110" r="22" fill={C.cobalt} />
            <circle cx="600" cy="110" r="22" fill="none" stroke={C.cobalt} strokeOpacity="0.55" strokeWidth="2" />
            <circle cx="600" cy="110" r="14" fill="none" stroke="#FFFFFF" strokeOpacity="0.7" strokeWidth="2" />
          </svg>
          {NODES.map((n) => (
            <div
              key={n.label}
              style={{
                display: "flex",
                position: "absolute",
                top: PATH_Y - 56,
                left: n.x - 120,
                width: 240,
                justifyContent: "center",
                fontFamily: SANS,
                fontSize: 17,
                fontWeight: 600,
                letterSpacing: 2,
                color: C.muted,
              }}
            >
              {n.label}
            </div>
          ))}
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            margin: "auto 80px 44px",
            paddingTop: 20,
            borderTop: `1px solid ${C.line}`,
            fontFamily: SANS,
            fontSize: 24,
          }}
        >
          <div style={{ display: "flex", color: C.crimson, fontWeight: 600 }}>flows.fintechnorth.ca</div>
          <div style={{ display: "flex", color: C.muted }}>Typical flows, simplified.</div>
        </div>
      </div>
    ),
    { ...size, fonts },
  );
}
