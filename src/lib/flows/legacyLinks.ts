/**
 * Old example links, kept working (2026-10-02).
 *
 * There is no example library or template any more: the tool draws every flow
 * live. Links to the old library are still out in the wild (LinkedIn posts,
 * Slack threads, bookmarks), so each one redirects (308) to the studio with a
 * plain prompt for that payment, and the studio draws it live:
 *
 *   /examples                 -> /studio
 *   /examples/<id>            -> /studio?q=<prompt>
 *   /studio?seed=<id>[&sel=]  -> /studio?q=<prompt>
 *   /?seed=<id>               -> /studio?q=<prompt>
 *
 * An unknown id lands on /studio, never a 404. The ids are the FLOW_CATALOG
 * keys (scripts/check-content.ts asserts the two never drift). The curated
 * flows themselves stay in the repo as internal accuracy references.
 *
 * Dependency-free on purpose: the middleware imports it.
 */

/** One plain prompt per old example id, worded the way a visitor would ask. */
export const LEGACY_EXAMPLE_PROMPTS: Readonly<Record<string, string>> = {
  // Canada
  "interac-etransfer": "An Interac e-Transfer between two people in Canada",
  "interac-debit": "A customer taps an Interac debit card at a store in Canada",
  "acss-eft-aft-ca": "A payroll direct deposit by EFT in Canada",
  "pad-debit-ca": "A pre-authorized debit for a monthly bill in Canada",
  "lynx-wire-ca": "A large CAD wire between two Canadian banks over Lynx",
  "rtr-instant-ca": "An instant payment on Canada's Real-Time Rail",
  "prepaid-sponsor-ca": "A prepaid card from a Canadian fintech with a sponsor bank",
  // United States
  "visa-four-party": "A credit card purchase at a store in the US",
  "neobank-sponsor-us": "A US neobank debit card issued by a sponsor bank",
  "ach-payroll": "US payroll paid by ACH direct deposit",
  "ach-debit-web": "A subscription paid by recurring ACH debit in the US",
  "fednow-p2p": "Splitting a bill with a friend over FedNow",
  "fednow-b2b": "A FedNow payment between two US businesses",
  "rtp-b2b": "A US business paying a supplier over RTP",
  "card-dispute-rege": "A US debit card dispute under Reg E",
  "payfac-us": "A payment facilitator taking card payments for small US sellers",
  "crypto-exchange-onramp": "Buying crypto on a US exchange funded by ACH",
  "usdc-onchain-payment": "Sending USDC from one wallet to another",
  "stablecoin-merchant-accept": "A US merchant accepts USDC and is paid in dollars",
  // International
  "wire-fx": "A wire from Canada to a US supplier with CAD to USD conversion",
  "cross-border-card": "A Canadian Visa card used at a merchant in Europe",
  "usdc-cross-border-payout": "A US business pays an EU supplier in USDC, paid out in euros by SEPA",
  "sepa-instant-eu": "A SEPA Instant transfer between two banks in the euro area",
  "uk-faster-payments": "A UK Faster Payments transfer between two people",
  "india-upi": "A UPI payment to a merchant in India",
  "brazil-pix": "A Pix transfer between two people in Brazil",
  "brazil-pix-merchant-checkout": "Paying a merchant by Pix QR code at checkout in Brazil",
};

const ID_BY_PROMPT = new Map(Object.entries(LEGACY_EXAMPLE_PROMPTS).map(([id, p]) => [p, id]));

/** The old example id a prompt came from, when it is exactly one of ours. */
export function legacyExampleIdForPrompt(q: string): string | null {
  return ID_BY_PROMPT.get(q.trim()) ?? null;
}

function studioFor(id: string | null | undefined): string {
  const prompt =
    id && Object.prototype.hasOwnProperty.call(LEGACY_EXAMPLE_PROMPTS, id) ? LEGACY_EXAMPLE_PROMPTS[id] : null;
  return prompt ? `/studio?q=${encodeURIComponent(prompt)}` : "/studio";
}

/**
 * Where an old example link should go, or null when the request is not one.
 * Pure: takes the pathname and the query string, returns a same-origin path.
 */
export function legacyExampleRedirect(pathname: string, search: URLSearchParams): string | null {
  if (pathname === "/examples" || pathname === "/examples/") return "/studio";
  if (pathname.startsWith("/examples/")) {
    // /examples/<id> and anything under it (the old per-example share card).
    const raw = pathname.slice("/examples/".length).split("/")[0] ?? "";
    let id: string | null = null;
    try {
      id = decodeURIComponent(raw);
    } catch {
      id = null; // malformed escape: still a working link, just no prompt
    }
    return studioFor(id);
  }
  if ((pathname === "/studio" || pathname === "/") && search.has("seed")) {
    return studioFor(search.get("seed"));
  }
  return null;
}
