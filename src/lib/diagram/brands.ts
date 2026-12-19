/**
 * Brand identification for payment rails and network parties, as plain text.
 * Names belong to their owners and are shown only to identify the network.
 *
 * No logos or marks, anywhere (PRODUCT.md "No third-party logos", now without
 * exception, 2026-10-02): a logo makes a guess look official. The card badge
 * (brandBadge) is a short wordmark in the product's own type.
 *
 * Diners Club and PULSE are Discover Global Network brands but keep their own
 * names. Every matcher uses word boundaries so ordinary words never pick up a
 * brand ("Separate" is not SEPA, "interaction" is not Interac, "impulse" is
 * not PULSE, "swiftly" is not SWIFT). See src/lib/kb/knowledge.ts for
 * the source-verified matrix.
 */
export type BrandChip = {
  label: string;
  /** Shorter wordmark for the card badge when the name is long. */
  short?: string;
};

const BRANDS: { rx: RegExp; chip: BrandChip }[] = [
  { rx: /\bvisa(?:net)?\b/i, chip: { label: "Visa" } },
  { rx: /\bmastercard\b|\bbanknet\b/i, chip: { label: "Mastercard" } },
  { rx: /\bamerican express\b|\bamex\b/i, chip: { label: "American Express", short: "Amex" } },
  { rx: /\bdiners(?: club)?\b/i, chip: { label: "Diners Club" } },
  { rx: /\bpulse\b/i, chip: { label: "PULSE" } },
  { rx: /\bdiscover\b/i, chip: { label: "Discover" } },
  { rx: /\bjcb\b/i, chip: { label: "JCB" } },
  { rx: /\bunionpay\b|\bcup\b/i, chip: { label: "UnionPay" } },
  { rx: /\bpix\b/i, chip: { label: "Pix" } },
  { rx: /\balipay\b/i, chip: { label: "Alipay" } },
  { rx: /\bwechat\b|\bweixin\b|\btenpay\b/i, chip: { label: "WeChat Pay" } },
  { rx: /\binterac\b/i, chip: { label: "Interac" } },
  { rx: /\bfednow\b/i, chip: { label: "FedNow" } },
  { rx: /\bfedach\b/i, chip: { label: "FedACH" } },
  { rx: /\bfedwire\b|\bfederal reserve\b|\bfed\b/i, chip: { label: "Federal Reserve", short: "Fed" } },
  { rx: /\bach\b|\bnacha\b/i, chip: { label: "ACH" } },
  { rx: /\brtp\b|\bclearing house\b/i, chip: { label: "RTP" } },
  { rx: /\bswift\b/i, chip: { label: "SWIFT" } },
  { rx: /\bpayments canada\b|\blynx\b|\bacss\b/i, chip: { label: "Payments Canada" } },
  { rx: /\beft\b/i, chip: { label: "EFT" } },
  // Global rails: text only (no marks).
  { rx: /\bsct inst\b|\bsepa\b/i, chip: { label: "SEPA" } },
  { rx: /\brt1\b|\beba clearing\b/i, chip: { label: "EBA CLEARING", short: "EBA Clearing" } },
  { rx: /\btarget2\b|\btips\b|\bt2\b|\beurosystem\b|\becb\b/i, chip: { label: "Eurosystem" } },
  { rx: /\bfaster payments?\b|\bfps\b|\bpay\.?uk\b/i, chip: { label: "Faster Payments", short: "FPS" } },
  { rx: /\bbank of england\b|\bboe\b/i, chip: { label: "Bank of England", short: "BoE" } },
  { rx: /\bupi\b|\bnpci\b/i, chip: { label: "UPI" } },
  { rx: /\breserve bank of india\b|\brbi\b/i, chip: { label: "RBI" } },
  { rx: /\bspi\b|\bbanco central do brasil\b|\bbcb\b/i, chip: { label: "Banco Central do Brasil", short: "BCB" } },
];

export function railBrand(text: string): BrandChip | null {
  for (const b of BRANDS) if (b.rx.test(text)) return b.chip;
  return null;
}

/**
 * The small wordmark beside a network or operator's name on its card: the
 * brand's short name ("Interac", "FedACH", "Amex"), never two-letter
 * initials, which read as country codes next to the jurisdiction tag (beta
 * QA3: "IN" for Interac, "FR" for FedACH). Null when the party's own name
 * already says it ("Interac network"), so the badge only appears when it
 * adds something ("Banknet" -> Mastercard, "Lynx" -> Payments Canada).
 */
export function brandBadge(label: string): string | null {
  const brand = railBrand(label);
  if (!brand) return null;
  const text = brand.short ?? brand.label;
  const words = (t: string) => ` ${t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  return words(label).includes(words(text)) ? null : text;
}
