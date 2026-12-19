import { ImageResponse } from "next/og";
import type { FlowOfFunds } from "@/lib/schema/flow";
import { buildTrustReceipt } from "@/lib/trust/receipt";
import { ILLUSTRATIVE_NOTE_SHORT } from "@/lib/flows/framing";
import { BUILT_BY, SITE_HOST } from "@/lib/site";
import { C, OG_SIZE, SANS, Lockup, type OgFont } from "./brand";
import { moneyPath } from "./moneyPath";

/**
 * The per-diagram social card, shared by /share/<hash> and /s/<id>: the
 * flow's title, a small schematic of its money path, its origin label and the
 * illustrative stance. `flow` null renders the neutral fallback card.
 * Satori needs an explicit display:flex on every multi-child node.
 */

/** Clip to n chars, preferring a word boundary so a label never ends "accou…". */
function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > n * 0.6 ? cut.slice(0, space) : cut).replace(/[\s·,;:/(-]+$/, "")}…`;
}

const SCHEMATIC_WIDTH = 1056;
const CONNECTOR = 64;

function Schematic({ steps, elided }: { steps: string[]; elided: boolean }) {
  const n = steps.length;
  // Fixed geometry (Satori's flex shrink is unreliable with wrapped text): each
  // stop gets an equal box, each leg a fixed connector.
  const box = Math.floor((SCHEMATIC_WIDTH - (n - 1) * CONNECTOR) / n);
  const fontSize = n > 4 ? 19 : 22;
  // The coin sits on the second leg when there is one (money mid-journey),
  // with the leg behind it in faded cobalt and the legs ahead in hairline ink.
  const coinLeg = Math.min(1, n - 2);
  return (
    <div style={{ display: "flex", alignItems: "center", width: SCHEMATIC_WIDTH }}>
      {steps.map((label, i) => {
        const travelled = i < coinLeg;
        const current = i === coinLeg;
        const legColor = travelled || current ? C.cobalt : "rgba(28,28,28,0.3)";
        // When middle hops were dropped, the last leg is a jump: draw it dashed.
        const jump = elided && i === n - 2;
        return (
          <div key={i} style={{ display: "flex", alignItems: "center" }}>
            <div
              style={{
                display: "flex",
                width: box,
                background: "#ffffff",
                border: `1.5px solid ${C.line}`,
                borderRadius: 10,
                padding: "12px 14px",
                fontSize,
                fontWeight: 600,
                color: C.ink,
                lineHeight: 1.15,
              }}
            >
              {clip(label, n > 4 ? 40 : 52)}
            </div>
            {i < n - 1 ? (
              <div style={{ display: "flex", alignItems: "center", width: CONNECTOR, position: "relative" }}>
                <div
                  style={{
                    display: "flex",
                    width: CONNECTOR - 11,
                    height: 0,
                    borderTop: `${travelled || current ? 4 : 3}px ${jump ? "dashed" : "solid"} ${legColor}`,
                    opacity: travelled ? 0.45 : 1,
                  }}
                />
                <svg width="11" height="14" viewBox="0 0 11 14" style={{ opacity: travelled ? 0.45 : 1 }}>
                  <path d="M0 0 L11 7 L0 14 Z" fill={legColor} />
                </svg>
                {current ? (
                  <div
                    style={{
                      display: "flex",
                      position: "absolute",
                      left: CONNECTOR / 2 - 20,
                      top: -14,
                      width: 28,
                      height: 28,
                      borderRadius: 999,
                      background: C.cobalt,
                      border: `2px solid ${C.cobalt}`,
                      boxShadow: "0 0 0 6px rgba(37,99,235,0.2)", // C.cobalt (cobalt) at 20%
                    }}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Card title: drop a trailing parenthetical on long catalog titles, then clip. */
function cardTitle(raw: string): string {
  const base = raw.length > 60 ? raw.replace(/\s*\([^)]*\)\s*$/, "") : raw;
  return clip(base, 80);
}

export function renderFlowCard(flow: FlowOfFunds | null, fonts: OgFont[]): ImageResponse {
  const receipt = flow ? buildTrustReceipt(flow) : null;

  const title = cardTitle(flow?.metadata.title ?? "A shared flow of funds");
  const path = flow ? moneyPath(flow) : { stops: [], elided: false };
  const meta = [
    (flow?.metadata.jurisdiction ?? []).join(" · "),
    flow ? `${flow.nodes.length} parties · ${flow.edges.length} legs` : "",
    ...(flow?.metadata.primaryRails ?? []).filter(Boolean).slice(0, 3),
  ]
    .filter(Boolean)
    .join("  ·  ");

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
        <div style={{ display: "flex", flexDirection: "column", flex: 1, padding: "46px 72px 40px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Lockup compact />
            {receipt ? (
              <div
                style={{
                  display: "flex",
                  border: `1px solid ${C.line}`,
                  borderRadius: 999,
                  background: "#ffffff",
                  padding: "6px 16px",
                  fontFamily: SANS,
                  fontSize: 18,
                  fontWeight: 600,
                  color: C.ink,
                }}
              >
                {receipt.origin.label}
              </div>
            ) : null}
          </div>

          <div
            style={{
              display: "flex",
              fontSize: title.length > 56 ? 50 : 62,
              fontWeight: 600,
              letterSpacing: -1,
              lineHeight: 1.08,
              marginTop: 30,
              maxWidth: 1056,
            }}
          >
            {title}
          </div>
          {meta ? (
            <div style={{ display: "flex", fontFamily: SANS, fontSize: 21, color: C.muted, marginTop: 18 }}>
              {clip(meta, 84)}
            </div>
          ) : null}

          <div style={{ display: "flex", marginTop: "auto", marginBottom: 30 }}>
            {path.stops.length >= 2 ? (
              <Schematic steps={path.stops} elided={path.elided} />
            ) : (
              <div style={{ display: "flex", fontSize: 26, color: C.muted }}>
                {flow
                  ? "Open the link to explore this diagram in the studio."
                  : "This link could not be read. Start a fresh diagram in the studio."}
              </div>
            )}
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              paddingTop: 18,
              borderTop: `1px solid ${C.line}`,
              fontFamily: SANS,
              fontSize: 23,
            }}
          >
            {/* The colophon's host and byline: a share card names whose tool it is. */}
            <div style={{ display: "flex", gap: 14 }}>
              <span style={{ color: C.crimson, fontWeight: 600 }}>{SITE_HOST}</span>
              <span style={{ color: C.muted }}>· {BUILT_BY}</span>
            </div>
            <div style={{ display: "flex", color: C.muted }}>{ILLUSTRATIVE_NOTE_SHORT}</div>
          </div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
