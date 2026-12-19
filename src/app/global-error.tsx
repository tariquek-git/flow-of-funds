"use client";

import { useEffect } from "react";

/** Last-resort boundary: replaces the ENTIRE document (root layout included)
 *  when the failure is in the layout itself, so per Next requirements it must
 *  render its own <html>/<body>. We can't assume globals.css, fonts, or the
 *  zustand store survived whatever broke the layout, so this is deliberately
 *  self-contained: inline styles only, system fonts, no app imports.
 *
 *  "Start over" can't reach the store here (it may be the casualty), so it
 *  clears the live session straight from localStorage — but preserves the
 *  recovery snapshot (fof-native-session-prev) and the unlock cookie/gate — then
 *  hard-reloads to a clean mount. Motion is intentionally absent (no animations
 *  to make reduced-motion-safe). */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Global error boundary:", error);
  }, [error]);

  const startOver = () => {
    try {
      // Wipe only the live working session; keep the recovery snapshot
      // (fof-native-session-prev) and saved flows (fof-native-myflows-v1).
      // The session now lives in sessionStorage (per-tab; no cross-person leak).
      sessionStorage.removeItem("fof-native-session-v1");
    } catch {
      // best-effort — storage may be unavailable
    }
    // The root layout threw, so reset() may immediately re-throw. A hard reload
    // gives the cleanest possible remount.
    try {
      window.location.reload();
    } catch {
      reset();
    }
  };

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "16px",
          background: "#F6F7F9",
          color: "#1c1c1c",
          fontFamily:
            "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
        }}
      >
        <div style={{ width: "min(420px, calc(100vw - 32px))" }}>
          <div
            style={{
              marginBottom: "20px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
            }}
          >
            {/* Inline Fintech North constellation (simplified). This boundary
                can't import components (the layout may be the casualty), so the
                brand mark is hand-rolled in SVG with no app dependencies. */}
            <svg
              viewBox="0 0 200 200"
              width="32"
              height="32"
              aria-hidden
              style={{ marginBottom: "8px" }}
            >
              <line x1="100" y1="22" x2="100" y2="110" stroke="#C41E3A" strokeWidth="3" opacity="0.6" />
              <line x1="100" y1="22" x2="38" y2="80" stroke="#1c1c1c" strokeWidth="2" opacity="0.34" />
              <line x1="100" y1="22" x2="162" y2="72" stroke="#1c1c1c" strokeWidth="2" opacity="0.34" />
              <line x1="38" y1="80" x2="100" y2="110" stroke="#1c1c1c" strokeWidth="1.6" opacity="0.24" />
              <line x1="162" y1="72" x2="100" y2="110" stroke="#1c1c1c" strokeWidth="1.6" opacity="0.24" />
              <line x1="38" y1="80" x2="58" y2="160" stroke="#1c1c1c" strokeWidth="1.4" opacity="0.18" />
              <line x1="162" y1="72" x2="148" y2="160" stroke="#1c1c1c" strokeWidth="1.4" opacity="0.18" />
              <line x1="100" y1="110" x2="58" y2="160" stroke="#1c1c1c" strokeWidth="1.4" opacity="0.18" />
              <line x1="100" y1="110" x2="148" y2="160" stroke="#1c1c1c" strokeWidth="1.4" opacity="0.18" />
              <line x1="58" y1="160" x2="148" y2="160" stroke="#1c1c1c" strokeWidth="1.2" opacity="0.12" />
              <circle cx="100" cy="22" r="9" fill="#C41E3A" />
              <circle cx="38" cy="80" r="6" fill="#1c1c1c" opacity="0.55" />
              <circle cx="162" cy="72" r="6" fill="#1c1c1c" opacity="0.55" />
              <circle cx="100" cy="110" r="5" fill="#1c1c1c" opacity="0.45" />
              <circle cx="58" cy="160" r="4.5" fill="#1c1c1c" opacity="0.35" />
              <circle cx="148" cy="160" r="4.5" fill="#1c1c1c" opacity="0.35" />
            </svg>
            <h1
              style={{
                margin: 0,
                fontSize: "22px",
                fontWeight: 700,
                letterSpacing: "-0.01em",
                color: "#1c1c1c",
              }}
            >
              Something went wrong
            </h1>
            <p style={{ margin: "4px 0 0", fontSize: "12px", fontWeight: 500, color: "#6B6F78" }}>
              Flow of Funds · Fintech North
            </p>
          </div>
          <div
            style={{
              borderRadius: "16px",
              border: "1px solid #E3E5EA",
              background: "#ffffff",
              padding: "20px",
              boxShadow: "0 8px 30px rgba(10,10,15,0.08)",
            }}
          >
            <p style={{ margin: 0, fontSize: "13px", lineHeight: 1.6, color: "#6B6F78" }}>
              The page could not finish loading. Your saved flows are untouched. Try again, or
              start over to reload with a fresh session.
            </p>
            <div style={{ marginTop: "16px", display: "flex", gap: "8px" }}>
              <button
                onClick={() => reset()}
                style={{
                  borderRadius: "8px",
                  border: "none",
                  background: "#C41E3A",
                  padding: "8px 14px",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#ffffff",
                  cursor: "pointer",
                }}
              >
                Try again
              </button>
              <button
                onClick={startOver}
                style={{
                  borderRadius: "8px",
                  border: "1px solid #E3E5EA",
                  background: "#ffffff",
                  padding: "8px 14px",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#6B6F78",
                  cursor: "pointer",
                }}
              >
                Start over
              </button>
            </div>
            {error.digest && (
              <p
                style={{
                  margin: "12px 0 0",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  fontSize: "10px",
                  color: "#6B6F78",
                }}
              >
                Reference: {error.digest}
              </p>
            )}
          </div>
        </div>
      </body>
    </html>
  );
}
