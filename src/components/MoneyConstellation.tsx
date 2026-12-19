import "./money-constellation.css";

/**
 * The motif: the Fintech North constellation read as a money path, with one
 * cobalt coin (the settlement colour, as on the favicon and share cards)
 * travelling payer → payer bank → network → payee bank → payee. The red spine
 * rises to the North Star, where it settles. One component for the landing
 * hero and the empty studio; the host sizes and tilts it through `className`.
 *
 * The coin moves with SVG <animateMotion>, in the drawing's own units, so it
 * stays on the path at any rendered size. Under prefers-reduced-motion the
 * moving coin is hidden and a parked coin shows mid-path (CSS only, so the
 * server HTML is already right). The role labels hide when the drawing renders
 * narrower than ~150px (a container query), where they would be illegible.
 * Decorative: every page that shows it says the same in words.
 */

// The money path, in viewBox units: payer, payer bank, network, payee bank, payee.
const PATH = "M58,160 L38,80 L100,110 L162,72 L148,160";

function Coin() {
  return (
    <>
      <circle className="mc-halo" r="7.5" />
      <circle className="mc-coin" r="4.2" />
    </>
  );
}

export function MoneyConstellation({ className = "" }: { className?: string }) {
  return (
    <div className={`fof-mc ${className}`} aria-hidden="true">
      <svg viewBox="0 0 200 180" focusable="false">
        <circle cx="58" cy="160" r="11" fill="var(--role-person)" opacity=".16" />
        <circle cx="38" cy="80" r="11" fill="var(--role-bank)" opacity=".16" />
        <circle cx="100" cy="110" r="11" fill="var(--role-network)" opacity=".16" />
        <circle cx="162" cy="72" r="11" fill="var(--role-bank)" opacity=".16" />
        <circle cx="148" cy="160" r="11" fill="var(--role-merchant)" opacity=".16" />
        <line className="ln" x1="100" y1="22" x2="38" y2="80" />
        <line className="ln" x1="100" y1="22" x2="162" y2="72" />
        <line className="ln" x1="100" y1="110" x2="58" y2="160" />
        <line className="ln" x1="100" y1="110" x2="148" y2="160" />
        <line className="ln" x1="58" y1="160" x2="148" y2="160" />
        <path className="path" d={PATH} />
        <line className="spine" x1="100" y1="22" x2="100" y2="110" />
        <line x1="86" y1="22" x2="114" y2="22" stroke="#C41E3A" strokeWidth=".7" opacity=".55" />
        <line x1="100" y1="8" x2="100" y2="36" stroke="#C41E3A" strokeWidth=".7" opacity=".55" />
        <circle cx="100" cy="22" r="11" fill="#C41E3A" opacity=".12" />
        <circle cx="100" cy="22" r="6.5" fill="#C41E3A" />
        <circle className="nd" cx="38" cy="80" r="4.2" />
        <circle className="nd" cx="162" cy="72" r="4.2" />
        <circle className="nd" cx="100" cy="110" r="4" />
        <circle className="nd" cx="58" cy="160" r="3.8" />
        <circle className="nd" cx="148" cy="160" r="3.8" />
        <g className="lab">
          <text className="red" x="112" y="12">
            settles
          </text>
          <text x="4" y="72">
            payer bank
          </text>
          <text x="108" y="122">
            network
          </text>
          <text x="160" y="62">
            payee bank
          </text>
          <text x="30" y="176">
            payer
          </text>
          <text x="140" y="176">
            payee
          </text>
        </g>
        {/* Moving coin: in on the payer, along the path, out at the payee. */}
        <g className="mc-moving" opacity="0">
          <Coin />
          <animateMotion
            dur="5.6s"
            repeatCount="indefinite"
            path={PATH}
            calcMode="spline"
            keyPoints="0;1;1"
            keyTimes="0;0.78;1"
            keySplines="0.45 0.05 0.35 1;0 0 1 1"
          />
          <animate
            attributeName="opacity"
            dur="5.6s"
            repeatCount="indefinite"
            values="0;1;1;0;0"
            keyTimes="0;0.06;0.78;0.88;1"
          />
        </g>
        {/* Parked coin for reduced motion: halfway from the payer bank to the network. */}
        <g className="mc-parked" transform="translate(69 95)">
          <Coin />
        </g>
      </svg>
    </div>
  );
}
