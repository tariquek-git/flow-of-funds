/**
 * One finished example under the prompt (owner, 2026-11-12): the same Visa
 * purchase drawn as the two journeys the headline talks about. It comes from the
 * curated `visa-four-party` flow (src/lib/flows/catalog.ts), so the parties and
 * timings are the verified ones. Static on purpose: it is proof, not a gallery or
 * a template, and it costs no AI call. Line styles follow DESIGN.md: messages grey
 * dashed, settlement cobalt, merchant funding solid ink.
 */
const MESSAGE_PATH = ["Cardholder", "Merchant", "Acquirer", "Visa network", "Issuer bank"];
const MONEY_PATH = ["Issuer bank", "Visa settlement account", "Acquirer", "Merchant"];

function Row({ kind, title, when, steps }: { kind: "message" | "money"; title: string; when: string; steps: string[] }) {
  return (
    <li className={`fl-proof-row fl-proof-${kind}`}>
      <p className="fl-proof-head">
        <strong>{title}</strong>
        <span>{when}</span>
      </p>
      <ol className="fl-proof-steps">
        {steps.map((s, i) => (
          <li key={`${s}-${i}`}>
            {i > 0 && <span className="fl-proof-arrow" aria-hidden />}
            <span className="fl-proof-node">{s}</span>
          </li>
        ))}
      </ol>
    </li>
  );
}

export function LandingProof() {
  return (
    <section className="fl-proof" aria-labelledby="fl-proof-h">
      <h2 id="fl-proof-h">The message isn&rsquo;t the money</h2>
      <p className="fl-proof-lede">
        Take a card purchase. You tap, and in seconds the shop is told it was approved. The money moves on a different path, later.
      </p>
      <ul className="fl-proof-rows">
        <Row kind="message" title="The message" when="Seconds" steps={MESSAGE_PATH} />
        <Row kind="money" title="The money" when="Next business day, then paid out to the merchant net of fees" steps={MONEY_PATH} />
      </ul>
      <p className="fl-proof-note">
        A typical US Visa credit purchase, simplified. Describe yours above to see the real parties, countries and timings.
      </p>
    </section>
  );
}
