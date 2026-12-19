/**
 * Fintech North brand marks for the UI (look v2): the constellation
 * (NorthMark) and the FLOW OF FUNDS | FINTECH NORTH wordmark (Wordmark).
 */

/**
 * The full-colour Fintech North constellation at UI size (look v2, the
 * mockup's mark geometry): six nodes, the red North Star at the apex with its
 * cross-hair and the red spine to the centre node. The North Star is always
 * red. The other nodes and lines are charcoal on light surfaces and cream on
 * dark ones (BRAND.md): by default they read --mark-node, which flips with
 * the theme; pass `tone` to pin one (the PNG export and OG cards).
 * Upright only: BRAND.md keeps the tilt for marketing surfaces.
 *
 * `coin` adds the motif's cobalt coin (the settlement colour, as on the
 * favicon) on the payer-bank leg; "pulse" makes it breathe for the thinking
 * state (callers drop to `true` under reduced motion).
 */
export function NorthMark({
  size = 28,
  className,
  title,
  tone,
  coin,
}: {
  size?: number;
  className?: string;
  title?: string;
  tone?: "light" | "dark";
  coin?: boolean | "pulse";
}) {
  const node = tone === "light" ? "#1C1C22" : tone === "dark" ? "#F5F0EB" : "var(--mark-node)";
  const settle = tone === "light" ? "#2563EB" : tone === "dark" ? "#5E95FF" : "var(--settle)";
  const ground = tone === "light" ? "#FFFFFF" : tone === "dark" ? "#15151c" : "var(--surface)";
  const line = (x1: number, y1: number, x2: number, y2: number, w: number, o: number) => (
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={node} strokeWidth={w} opacity={o} />
  );
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      data-mark="constellation"
    >
      <g strokeLinecap="round">
        <line x1="16" y1="5.5" x2="16" y2="17.5" stroke="#C41E3A" strokeWidth="1.7" />
        {line(16, 5.5, 5.5, 13, 1.05, 0.85)}
        {line(16, 5.5, 26.5, 12, 1.05, 0.85)}
        {line(5.5, 13, 16, 17.5, 0.95, 0.7)}
        {line(26.5, 12, 16, 17.5, 0.95, 0.7)}
        {line(5.5, 13, 9, 27, 0.85, 0.6)}
        {line(26.5, 12, 23.5, 27, 0.85, 0.6)}
        {line(16, 17.5, 9, 27, 0.8, 0.5)}
        {line(16, 17.5, 23.5, 27, 0.8, 0.5)}
        {line(9, 27, 23.5, 27, 0.75, 0.45)}
        <line x1="11" y1="5.5" x2="21" y2="5.5" stroke="#C41E3A" strokeWidth=".6" opacity=".6" />
        <line x1="16" y1=".8" x2="16" y2="5" stroke="#C41E3A" strokeWidth=".6" opacity=".6" />
      </g>
      <circle cx="16" cy="5.5" r="3.5" fill="#C41E3A" />
      <circle cx="5.5" cy="13" r="2" fill={node} />
      <circle cx="26.5" cy="12" r="2" fill={node} />
      <circle cx="16" cy="17.5" r="1.8" fill={node} />
      <circle cx="9" cy="27" r="1.55" fill={node} />
      <circle cx="23.5" cy="27" r="1.55" fill={node} />
      {coin ? (
        <circle
          cx="10.2"
          cy="15"
          r="3.6"
          fill={settle}
          stroke={ground}
          strokeWidth="1"
          className={coin === "pulse" ? "fof-coin-pulse" : undefined}
          data-coin=""
        />
      ) : null}
    </svg>
  );
}

/**
 * The top-bar lockup (look v2): the constellation at 28px, then FLOW OF FUNDS
 * in spaced caps, a small red divider and FINTECH NORTH in light spaced caps.
 * The divider and parent name drop on narrow screens (`.fn-wm-b`).
 */
export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="fn-wm" aria-hidden="true">
      <span className="fn-wm-a">FLOW OF FUNDS</span>
      {!compact && (
        <>
          <span className="fn-wm-rule" />
          <span className="fn-wm-b">FINTECH NORTH</span>
        </>
      )}
    </span>
  );
}
