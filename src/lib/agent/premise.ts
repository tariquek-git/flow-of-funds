import type { FlowOfFunds } from "@/lib/schema/flow";
import { edgeLayers } from "@/lib/diagram/edgeStyle";
/**
 * Premise check (2026-10-02; evidence-only since Stage 1, 2026-10-04). A cheap,
 * deterministic reading of the one premise failure real visitors keep typing:
 * a DOMESTIC rail named as the way to reach ANOTHER country ("etransfer to
 * Bangladesh", "Zelle to Mexico", "ACH to India"). The note states the EVIDENCE
 * in one line (the rail, its reach, the destination); the principles in
 * prompt.ts say what to do with it (acknowledge, correct, draw the remittance).
 * Appended to the runtime user turn, never the cached system prefix.
 *
 * Deliberately narrow: a few rails whose home country is unambiguous, and a
 * destination named by country. A miss falls through to the prompt principle.
 */

type DomesticRail = { re: RegExp; name: string; home: "CA" | "US"; scope: string };

const RAILS: DomesticRail[] = [
  // "e-?trans(?:fer|er)" also catches the common typo "etranser".
  { re: /\b(?:interac\s+)?e-?trans(?:fer|er)s?\b|\binterac\b/i, name: "Interac e-Transfer", home: "CA", scope: "between Canadian accounts" },
  { re: /\b(?:canad\w*\s+)?eft\b/i, name: "Canadian EFT", home: "CA", scope: "between Canadian accounts" },
  { re: /\bzelle\b/i, name: "Zelle", home: "US", scope: "between US accounts" },
  { re: /\bach\b/i, name: "ACH", home: "US", scope: "between US accounts" },
  { re: /\bfednow\b/i, name: "FedNow", home: "US", scope: "between US accounts" },
  { re: /\brtp\b/i, name: "RTP", home: "US", scope: "between US accounts" },
  { re: /\bvenmo\b/i, name: "Venmo", home: "US", scope: "between US accounts" },
];

/** Destination countries, with the viewer's two home countries for exclusion. */
const COUNTRIES: Array<[RegExp, string, "CA" | "US" | null]> = [
  [/\bcanad\w*\b/i, "Canada", "CA"],
  [/\b(?:usa|u\.s\.a?|united\s+states|america)\b/i, "the US", "US"],
  [/\bbang\w*desh\w*\b/i, "Bangladesh", null],
  [/\bindia\w*\b/i, "India", null],
  [/\bmexic\w*\b/i, "Mexico", null],
  [/\bphilippin\w*\b/i, "the Philippines", null],
  [/\bchin\w*\b/i, "China", null],
  [/\bpakistan\w*\b/i, "Pakistan", null],
  [/\bnigeria\w*\b/i, "Nigeria", null],
  [/\bviet\s?nam\w*\b/i, "Vietnam", null],
  [/\begypt\w*\b/i, "Egypt", null],
  [/\bguatemala\w*\b/i, "Guatemala", null],
  [/\bjamaica\w*\b/i, "Jamaica", null],
  [/\bhaiti\w*\b/i, "Haiti", null],
  [/\b(?:uk|u\.k\.|united\s+kingdom|britain|england)\b/i, "the UK", null],
  [/\b(?:eu|europe\w*|germany|france|spain|italy|netherlands|ireland|portugal)\b/i, "Europe", null],
  [/\bbrazil\w*\b/i, "Brazil", null],
  [/\baustralia\w*\b/i, "Australia", null],
  [/\bsouth\s+africa\w*\b/i, "South Africa", null],
  [/\b(?:sri\s+lanka|nepal|kenya|ghana|colombia|peru|el\s+salvador|honduras|dominican\s+republic|lebanon|morocco|ukraine|poland|romania|indonesia|thailand|korea|japan|hong\s+kong|singapore|uae|dubai|saudi\w*)\b/i, "", null], // named from the match
];

export type PremiseNote = { rail: string; destination: string; text: string; lead: string };

/**
 * The note for a prompt that names a domestic rail and a foreign destination,
 * or null. Only the FIRST rail match counts, and a destination that is the
 * rail's own country is not foreign ("e-Transfer to Toronto" is fine).
 */
export function premiseNote(prompt: string): PremiseNote | null {
  const rail = RAILS.find((r) => r.re.test(prompt));
  if (!rail) return null;
  const foreign = COUNTRIES.find(([re, , home]) => home !== rail.home && re.test(prompt));
  if (!foreign) return null;
  const destination = foreign[1] || placeName(foreign[0].exec(prompt)?.[0] ?? "") || "that country";
  // The opening the reply leads with (2026-10-02 guided reply): their words,
  // then why it can't work as written and how it would. Firm, because a
  // domestic rail's reach is certain. Also the fallback's first lines when the
  // model writes no prose (live 2026-10-02: it did not).
  const lead =
    `You asked for ${rail.name} to ${destination}. ` +
    `${rail.name} only moves money ${rail.scope}, so to make that work you'd fund a transfer service by ${rail.name}, and it pays out in ${destination}.`;
  // One line of evidence, with the opening it supports as data (live
  // 2026-10-04 Stage 1 bench: without it the reply dropped "only" on Zelle to
  // Mexico 2 of 2 runs); principle 3 says what to do with it.
  const text = `PREMISE CHECK: ${rail.name} moves money only ${rail.scope}; the request's destination is ${destination} (principle 3). Opening: "${lead}"`;
  return { rail: rail.name, destination, text, lead };
}

/** "sri lanka" -> "Sri Lanka", "uae" -> "UAE": the reply echoes their words. */
function placeName(raw: string): string {
  const words = raw.trim().split(/\s+/);
  if (words.length === 1 && words[0].length <= 3) return words[0].toUpperCase();
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

/**
 * A named rail pins the country (2026-10-02). Live, "ACH payroll to employees"
 * from a Canadian connection drew US ACH correctly, but about one reply in four
 * closed with "the Canadian version uses EFT/AFT, so we've drawn Canadian
 * direct deposit": the VIEWER REGION line pulled the prose toward the viewer's
 * country even though the request named a US rail. A rail whose home country is
 * unambiguous decides the country; the viewer region only breaks ties when
 * nothing in the request pins it. Region names match geo.ts regionHint().
 * Deliberately narrow: generic words (EFT, RTGS, wire, instant) and rails that
 * span many countries (SWIFT, Visa, Wise) pin nothing. The table is also
 * rendered as data in the system prompt (RAIL_HOMES_TABLE below).
 */
const RAIL_HOMES: Array<{ re: RegExp; name: string; region: string; code: string }> = [
  { re: /\b(?:interac\s+)?e-?trans(?:fer|er)s?\b|\binterac\b/i, name: "Interac", region: "Canada", code: "CA" },
  { re: /\bcanad\w*\s+eft\b|\baft\b|\bacss\b/i, name: "Canadian EFT/AFT", region: "Canada", code: "CA" },
  { re: /\blynx\b/i, name: "Lynx", region: "Canada", code: "CA" },
  { re: /\breal[-\s]time\s+rail\b/i, name: "the Real-Time Rail", region: "Canada", code: "CA" },
  { re: /\bach\b|\bnacha\b/i, name: "ACH", region: "the United States", code: "US" },
  { re: /\bzelle\b/i, name: "Zelle", region: "the United States", code: "US" },
  { re: /\bfednow\b/i, name: "FedNow", region: "the United States", code: "US" },
  { re: /\bfedwire\b/i, name: "Fedwire", region: "the United States", code: "US" },
  { re: /\brtp\b/i, name: "RTP", region: "the United States", code: "US" },
  { re: /\bvenmo\b/i, name: "Venmo", region: "the United States", code: "US" },
  { re: /\bfaster\s+payments\b/i, name: "Faster Payments", region: "the United Kingdom", code: "GB" },
  { re: /\bbacs\b/i, name: "Bacs", region: "the United Kingdom", code: "GB" },
  { re: /\bchaps\b/i, name: "CHAPS", region: "the United Kingdom", code: "GB" },
  { re: /\bsepa\b|\bsct\s+inst\b/i, name: "SEPA", region: "the euro area (SEPA)", code: "EU" },
  { re: /\bupi\b|\bimps\b|\bneft\b/i, name: "UPI/IMPS/NEFT", region: "India", code: "IN" },
  { re: /\bpix\b/i, name: "Pix", region: "Brazil", code: "BR" },
  { re: /\binstapay\b|\bpesonet\b/i, name: "InstaPay/PESONet", region: "the Philippines", code: "PH" },
  { re: /\bnpp\b|\bpayid\b|\bosko\b|\bbecs\b/i, name: "NPP/BECS", region: "Australia", code: "AU" },
  { re: /\bpayshap\b/i, name: "PayShap", region: "South Africa", code: "ZA" },
  // 2026-10-02 c: rails the gated web search covers (no KB doc). Live, a
  // Jakarta QRIS payment from a Canadian connection closed on "The Canadian
  // version is not applicable here": QRIS pinned nothing, so the VIEWER
  // REGION line went out. These regions are never a viewer region (geo.ts),
  // so the note always replaces that line.
  { re: /\bqris\b|\bbi-?fast\b/i, name: "QRIS/BI-FAST", region: "Indonesia", code: "ID" },
  { re: /\bspei\b|\bcodi\b/i, name: "SPEI", region: "Mexico", code: "MX" },
  { re: /\bm-?pesa\b/i, name: "M-Pesa", region: "Kenya", code: "KE" },
  { re: /\bnibss\b/i, name: "NIBSS", region: "Nigeria", code: "NG" },
  { re: /\bpaynow\b/i, name: "PayNow", region: "Singapore", code: "SG" },
  { re: /\bpromptpay\b/i, name: "PromptPay", region: "Thailand", code: "TH" },
  { re: /\bduitnow\b/i, name: "DuitNow", region: "Malaysia", code: "MY" },
  { re: /\bnapas\b/i, name: "NAPAS", region: "Vietnam", code: "VN" },
  { re: /\braast\b/i, name: "Raast", region: "Pakistan", code: "PK" },
  { re: /\bbkash\b|\bnagad\b/i, name: "bKash/Nagad", region: "Bangladesh", code: "BD" },
  { re: /\bzengin\b/i, name: "Zengin", region: "Japan", code: "JP" },
  { re: /\btwint\b/i, name: "TWINT", region: "Switzerland", code: "CH" },
  { re: /\bswish\b/i, name: "Swish", region: "Sweden", code: "SE" },
  { re: /\bblik\b/i, name: "BLIK", region: "Poland", code: "PL" },
  // 2026-10-02 d: more one-country rails and wallets, so fixDomesticCountry
  // (agent/flowFixes.ts) has the evidence for any country, not a short list.
  { re: /\bghipss\b|\bgh-?link\b|\bghana\s+instant\s+pay\b/i, name: "GhIPSS", region: "Ghana", code: "GH" },
  { re: /\bpesalink\b/i, name: "PesaLink", region: "Kenya", code: "KE" },
  { re: /\bgcash\b/i, name: "GCash", region: "the Philippines", code: "PH" },
  { re: /\beasypaisa\b|\bjazzcash\b/i, name: "Easypaisa/JazzCash", region: "Pakistan", code: "PK" },
  { re: /\btelebirr\b/i, name: "telebirr", region: "Ethiopia", code: "ET" },
  { re: /\becocash\b/i, name: "EcoCash", region: "Zimbabwe", code: "ZW" },
  { re: /\bbakong\b/i, name: "Bakong", region: "Cambodia", code: "KH" },
  { re: /\besewa\b|\bkhalti\b/i, name: "eSewa/Khalti", region: "Nepal", code: "NP" },
];

/** Every rail-home region, for the test that keeps it in step with geo.ts. */
export const RAIL_HOME_REGIONS: readonly string[] = [...new Set(RAIL_HOMES.map((r) => r.region))];

/**
 * The same table as data the model can read (Stage 1, 2026-10-04): one line
 * per home country, rails grouped. Rendered into the static system prompt
 * (prompt.ts), so a named rail decides the country on every turn, not only on
 * the turns a regex above happens to catch; the regexes stay for the
 * deterministic fixes (flowFixes.ts) and the one-line evidence note below.
 */
export const RAIL_HOMES_TABLE: string = RAIL_HOME_REGIONS.map((region) => {
  const names = RAIL_HOMES.filter((r) => r.region === region).map((r) => r.name);
  return `${names.join(", ")}: ${region}`;
}).join("; ");

/** Every rail home as {code, region}, for the test that keeps a covered
 *  country's region spelled exactly as geo.ts regionHint() reports it. */
export const RAIL_HOME_CODES: ReadonlyArray<{ code: string; region: string }> = RAIL_HOMES.map(({ code, region }) => ({ code, region }));

/** The rails a prompt names whose home country is unambiguous, in table order. */
export function namedRailHomes(prompt: string): Array<{ name: string; region: string; code: string }> {
  return RAIL_HOMES.filter((r) => r.re.test(prompt)).map(({ name, region, code }) => ({ name, region, code }));
}

/**
 * Places a request can name (2026-10-02 c): a country or a major city, with
 * the region name geo.ts would report for it (covered countries) and its ISO
 * code. Used for the named-place note below and by agent/flowFixes.ts
 * fixDomesticCountry. A demonym counts only on a bank, app, account or
 * merchant ("my Indonesian bank app"), never alone: "an Indian restaurant" or
 * "a Thai place" in Toronto is not a payment in India or Thailand.
 * Deliberately a short list of unambiguous words; "us", "Indiana" and
 * "American Express" never match.
 */
const PLACES: Array<{ re: RegExp; region: string; code: string; demonym?: string; exact?: RegExp }> = [
  { re: /\bcanada\b|\b(?:toronto|montr[ée]al|vancouver|calgary|ottawa|winnipeg|halifax)\b/i, demonym: "canadian", region: "Canada", code: "CA" },
  { re: /\b(?:united\s+states|usa|u\.s\.a?\.?|new\s+york|chicago|san\s+francisco|los\s+angeles|texas|california|florida)\b/i, exact: /\bUS\b/, demonym: "american(?!\\s+express)|u\\.?s\\.?", region: "the United States", code: "US" },
  { re: /\b(?:united\s+kingdom|britain|england|scotland|wales|london|manchester)\b/i, exact: /\bUK\b/, demonym: "british|uk", region: "the United Kingdom", code: "GB" },
  { re: /\b(?:euro\s*area|eurozone|germany|france|spain|italy|netherlands|ireland|belgium|portugal|austria|finland|greece|berlin|frankfurt|munich|paris|madrid|barcelona|rome|milan|amsterdam|dublin|lisbon|vienna|brussels)\b/i, demonym: "german|french|spanish|italian|dutch|irish|belgian|portuguese|austrian|finnish|greek|european", region: "the euro area (SEPA)", code: "EU" },
  { re: /\b(?:india|mumbai|delhi|bengaluru|bangalore|chennai|kolkata|hyderabad)\b/i, demonym: "indian", region: "India", code: "IN" },
  { re: /\b(?:bra[sz]il|s[ãa]o\s+paulo|rio\s+de\s+janeiro)\b/i, demonym: "brazilian", region: "Brazil", code: "BR" },
  { re: /\b(?:philippines|manila|cebu)\b/i, demonym: "filipino|philippine", region: "the Philippines", code: "PH" },
  { re: /\b(?:australia|sydney|melbourne|brisbane|perth)\b/i, demonym: "australian", region: "Australia", code: "AU" },
  { re: /\b(?:south\s+africa|johannesburg|cape\s+town|durban)\b/i, demonym: "south\\s+african", region: "South Africa", code: "ZA" },
  { re: /\b(?:indonesia|jakarta|surabaya|bandung|bali)\b/i, demonym: "indonesian", region: "Indonesia", code: "ID" },
  { re: /\b(?:mexico|guadalajara|monterrey)\b/i, demonym: "mexican", region: "Mexico", code: "MX" },
  { re: /\b(?:kenya|nairobi|mombasa)\b/i, demonym: "kenyan", region: "Kenya", code: "KE" },
  { re: /\b(?:nigeria|lagos|abuja)\b/i, demonym: "nigerian", region: "Nigeria", code: "NG" },
  { re: /\b(?:ghana|accra)\b/i, demonym: "ghanaian", region: "Ghana", code: "GH" },
  { re: /\bsingapore\b/i, demonym: "singaporean", region: "Singapore", code: "SG" },
  { re: /\b(?:thailand|bangkok)\b/i, demonym: "thai", region: "Thailand", code: "TH" },
  { re: /\b(?:malaysia|kuala\s+lumpur)\b/i, demonym: "malaysian", region: "Malaysia", code: "MY" },
  { re: /\b(?:viet\s?nam|hanoi|ho\s+chi\s+minh)\b/i, demonym: "vietnamese", region: "Vietnam", code: "VN" },
  { re: /\b(?:pakistan|karachi|lahore|islamabad)\b/i, demonym: "pakistani", region: "Pakistan", code: "PK" },
  { re: /\b(?:bangladesh|dhaka)\b/i, demonym: "bangladeshi", region: "Bangladesh", code: "BD" },
  { re: /\b(?:japan|tokyo|osaka)\b/i, demonym: "japanese", region: "Japan", code: "JP" },
  { re: /\b(?:china|beijing|shanghai|shenzhen)\b/i, demonym: "chinese", region: "China", code: "CN" },
  { re: /\bhong\s+kong\b/i, region: "Hong Kong", code: "HK" },
  { re: /\b(?:south\s+korea|korea|seoul)\b/i, demonym: "korean", region: "South Korea", code: "KR" },
  { re: /\b(?:uae|united\s+arab\s+emirates|dubai|abu\s+dhabi)\b/i, demonym: "emirati", region: "the UAE", code: "AE" },
  { re: /\b(?:egypt|cairo)\b/i, demonym: "egyptian", region: "Egypt", code: "EG" },
  { re: /\b(?:switzerland|zurich|geneva)\b/i, demonym: "swiss", region: "Switzerland", code: "CH" },
  { re: /\b(?:new\s+zealand|auckland|wellington)\b/i, demonym: "new\\s+zealand|kiwi", region: "New Zealand", code: "NZ" },
];

/** A demonym on a payment party ("my Indonesian bank app", "a Kenyan wallet"). */
const onParty = (demonym: string) =>
  new RegExp(`\\b(?:${demonym})\\s+(?:[\\w-]+\\s+)?(?:banks?|bank\\s+apps?|apps?|accounts?|wallets?|cards?|merchants?|shops?|stores?|retailers?|customers?|businesse?s?|companies|company)\\b`, "i");

/** The places a prompt names, one entry per region, in table order. */
export function namedPlaces(prompt: string): Array<{ region: string; code: string }> {
  return PLACES.filter((p) => p.re.test(prompt) || !!p.exact?.test(prompt) || (!!p.demonym && onParty(p.demonym).test(prompt))).map(({ region, code }) => ({ region, code }));
}

/** Wording that sends money from one country to another: the named country is
 *  the destination, so the viewer's region may well be the sender's ("send
 *  money to Kenya", "pay my supplier in Japan"). The named-place note stays
 *  off; a named rail still pins. */
const CROSS_BORDER =
  /\b(?:abroad|overseas|international\w*|cross[- ]border|remit\w*|corridor|back\s+home|wires?|swift|suppliers?|vendors?|invoices?|imports?|exports?|tuition|family|relatives|parents|mom|mum|dad)\b|\b(?:to|into)\s+(?:(?:my|a|an|the|his|her|their|our)\s+)?(?:\S+\s+){0,2}?in\s+\S|\b(?:to|into)\s+(?:the\s+)?(?:[A-Z][a-z]+)(?:\s+[A-Z][a-z]+)?\s*(?:[.,?!]|$)/;

/** True when the request reads as money sent from one country to another. */
export function readsCrossBorder(prompt: string): boolean {
  return CROSS_BORDER.test(prompt);
}

type Pin = { list: string; viewerNamed: boolean };

/**
 * What in the request pins a country other than the viewer's, or null: named
 * rails (always), or named places when the request reads as a payment made
 * there rather than sent there. `viewerNamed` is true when the request also
 * names the viewer's own country or one of its rails (a cross-border request
 * that involves the viewer's side).
 */
function foreignPin(prompt: string, viewerRegion: string): Pin | null {
  const label = (region: string) => region.replace(/\s*\(.*\)$/, ""); // "the euro area (SEPA)" -> "the euro area"
  const rails = namedRailHomes(prompt);
  const places = namedPlaces(prompt);
  const viewerNamed = rails.some((r) => r.region === viewerRegion) || places.some((p) => p.region === viewerRegion);
  const foreignRails = rails.filter((r) => r.region !== viewerRegion);
  if (foreignRails.length) {
    return { list: `names ${rails.map((r) => `${r.name} (${label(r.region)})`).join(", ")}`, viewerNamed };
  }
  const foreignPlaces = places.filter((p) => p.region !== viewerRegion);
  if (!foreignPlaces.length || viewerNamed || CROSS_BORDER.test(prompt)) return null;
  return { list: `puts the payment in ${foreignPlaces.map((p) => label(p.region)).join(", ")}`, viewerNamed: false };
}

/**
 * The runtime note for a request that names a rail, or a place it is paid in,
 * from a country other than the viewer's, or null (no viewer region, nothing
 * pinned, or only the viewer's own country, where the VIEWER REGION line
 * already agrees). When it returns a note, buildUserTurn sends it INSTEAD of
 * the VIEWER REGION line, so nothing in the turn pulls toward the viewer's
 * country. 2026-10-02 c: a named place counts too ("a Jakarta merchant",
 * "my Indonesian bank app"), unless the request sends money there from
 * somewhere ("send money to Kenya"), where the viewer region still decides
 * the sending side.
 */
export function namedRailNote(prompt: string, viewerRegion: string | undefined): string | null {
  if (!viewerRegion) return null;
  const pin = foreignPin(prompt, viewerRegion);
  if (!pin) return null;
  // One line of evidence: what the request pins. The principle says the request
  // decides the country and the viewer's is never mentioned.
  return `NAMED RAIL: the request ${pin.list} (principle 4).`;
}

/**
 * A card payment with no named network (2026-10-02 owner feedback: "we don't
 * have to keep putting only Visa; it is just the network layer"). Live, "A
 * credit card purchase at a store in the US" drew "US In-Store Visa Credit
 * Card Purchase" with a "Visa" switch and a "Visa settlement service", and the
 * reply said "a US in-store Visa credit-card purchase", though the user named
 * no network. The cached prompt says to name a network only when the user did;
 * this one-line cue names the evidence on the prompts where it slipped.
 * Runtime user turn only, never the cached system prefix.
 *
 * Deliberately narrow: a card word in the request, and no network named in it
 * or in an earlier user turn. A scheme with only one network (Interac Debit at
 * a Canadian till) keeps its name; the note says so.
 */
const CARD_ASK =
  /\b(?:credit|debit|prepaid|charge|bank)\s+cards?\b|\bcards?\s+(?:payments?|purchases?|transactions?|taps?|swipes?|sales?|spend)\b|\bcard[- ](?:present|not[- ]present)\b|\b(?:pay|paid|paying|tap|tapped|tapping|swipe|swiped)\b[^.?!]{0,30}\bcards?\b|\bcontactless\b|\bpoint[- ]of[- ]sale\b|\binterchange\b|\bacquir(?:er|ing)\b|\bchargebacks?\b/i;
const CARD_WORD = /\bcards?\b|\bcontactless\b/i;
const NAMED_CARD_NETWORK =
  /\b(?:visa|visanet|vss|master\s?card|banknet|maestro|amex|american\s+express|discover|diners(?:\s+club)?|union\s?pay|jcb|rupay|interac|eftpos|cartes?\s+bancaires?|elo)\b/i;

export function cardNetworkNote(prompt: string, priorUserTurns: readonly string[] = []): string | null {
  if (!CARD_ASK.test(prompt)) return null;
  // "issuer, acquirer" on a named non-card rail is that rail's vocabulary (a
  // QRIS payment has both), not a card ask: live 2026-10-02, a Jakarta QRIS
  // flow got this note and offered "Show the card-network version".
  if (!CARD_WORD.test(prompt) && (namedRailHomes(prompt).length || /\bqr\b/i.test(prompt))) return null;
  if ([prompt, ...priorUserTurns].some((t) => NAMED_CARD_NETWORK.test(t))) return null;
  // One line of evidence; the principle says an unnamed network is drawn generically.
  return `CARD NETWORK: a card payment, and no card network is named in the request or an earlier turn (principle 5).`;
}

/** Words that name each viewer region (geo.ts regionHint() names). */
const VIEWER_WORDS: Record<string, RegExp> = {
  Canada: /\bcanad\w*/i,
  "the United States": /\b(?:united\s+states|americans?(?!\s+express)|u\.s\.a?\.?)\b|\bUSA?\b/,
  "the United Kingdom": /\b(?:united\s+kingdom|britain|british)\b|\bUK\b/,
  India: /\bindia(?:n|ns)?\b/i,
  Brazil: /\bbra[sz]il\w*/i,
  "the Philippines": /\b(?:philippin\w*|filipin\w*)/i,
  Australia: /\baustrali\w*/i,
  "South Africa": /\bsouth\s+africa\w*/i,
  "the euro area (SEPA)": /\b(?:euro\s*area|eurozone|european\s+version)\b/i,
};

/**
 * The viewer's country, as words the reply must not say (2026-10-02 c), or
 * null. Live, a Jakarta QRIS reply said "The Canadian version is not
 * applicable here" to a request that never mentioned Canada: the prompt rule
 * was not enough, so reply hygiene (reply.ts) drops the clause. Only when the
 * request pins another country (namedRailNote fired), names nothing from the
 * viewer's own, and nobody in the conversation has mentioned it.
 */
export function viewerMentionGuard(
  prompt: string,
  viewerRegion: string | undefined,
  history: ReadonlyArray<{ role: string; text: string }> = [],
  currentFlow?: Pick<FlowOfFunds, "metadata" | "nodes" | "edges"> | null,
): RegExp | null {
  if (!viewerRegion) return null;
  const words = VIEWER_WORDS[viewerRegion];
  if (!words) return null;
  const pin = foreignPin(prompt, viewerRegion);
  if (!pin || pin.viewerNamed) return null;
  const said = [prompt, ...history.filter((h) => h.role === "user").map((h) => h.text)];
  if (said.some((t) => words.test(t))) return null;
  // The diagram on screen already says the viewer's country (2026-10-07 e2e
  // QA: on a Canada to Philippines remittance, the edit "add a GCash wallet
  // payout" pinned the Philippines, so every clause saying "Canadian" was cut,
  // taking the what-we-drew sentence and step 1 with it): it is part of the
  // conversation, not a leak.
  if (currentFlow && words.test(flowWords(currentFlow))) return null;
  return words;
}

/** The words a diagram shows: title, rails, tags, parties and legs. */
function flowWords(flow: Pick<FlowOfFunds, "metadata" | "nodes" | "edges">): string {
  return [
    flow.metadata.title ?? "",
    ...(flow.metadata.primaryRails ?? []),
    ...(flow.metadata.tags ?? []),
    ...flow.nodes.flatMap((n) => [n.label, n.description ?? ""]),
    ...flow.edges.flatMap((e) => [e.label ?? "", e.rail ?? ""]),
  ].join(" | ");
}

/**
 * The suggestion chips a finished turn may offer (2026-10-02 live, Jakarta
 * QRIS from a Canadian connection: "Show the Canadian version" and "Show the
 * card-network version"). Filtered server-side where the chips are finalised
 * (openai.ts), whatever the model proposed:
 *  - the viewer's country, when the request pinned another one and nobody
 *    mentioned the viewer's (`viewerLeak`, viewerMentionGuard above): the
 *    request already chose the country;
 *  - a card-network version on a flow that is not a card payment;
 *  - a deeper-layer chip for a layer already drawn (2026-10-07 e2e QA: the
 *    friend e-Transfer offered "Show the settlement between the banks" with
 *    Lynx settlement already step 5); see drawnLayerChip.
 * Order is kept, so the R1 question's two options stay the first two chips.
 */
export function finalFollowups<T extends { prompt: string; label?: string }>(
  followups: readonly T[],
  ctx: { viewerLeak: RegExp | null; flow: Pick<FlowOfFunds, "metadata" | "nodes" | "edges">; prompt: string },
): T[] {
  const card = isCardFlow(ctx.flow, ctx.prompt);
  return followups.filter((f) => {
    const text = `${f.label ?? ""} ${f.prompt}`;
    if (ctx.viewerLeak && ctx.viewerLeak.test(text)) return false;
    if (!card && CARD_VERSION_CHIP.test(text)) return false;
    if (drawnLayerChip(f, ctx.flow)) return false;
    return true;
  });
}

/** A request for more ("Show ...", "Add ..."), not one of the question's options. */
const MORE_REQUEST = /^\s*(?:show|add|draw|include)\b/i;
const FLOAT_CHIP = /\b(?:floats?|top(?:ped|s)?[- ]?ups?|prefund\w*)\b/i;
const SETTLEMENT_CHIP = /\b(?:settle(?:s|d|ment)?|interbank|between (?:the )?banks)\b/i;

/** What a request for more asks for, its opening verb dropped ("Show the
    payout settlement" gives "the payout settlement"), or null when `text`
    is not a request for more (an answer chip such as "Bank deposit"). */
export function moreRequestObject(text: string): string | null {
  const m = MORE_REQUEST.exec(text);
  if (!m) return null;
  return text.slice(m[0].length).trim() || null;
}

/**
 * True for a deeper-layer chip whose layer the flow already draws, judged on
 * the legs, never the words: the float's top-up when a funding leg sits on
 * the settlement layer; the settlement between the banks when a settlement
 * leg is drawn. A remittance whose only settlement-layer leg is the prefund
 * top-up still offers its interbank settlement.
 */
export function drawnLayerChip(f: { prompt: string; label?: string }, flow: Pick<FlowOfFunds, "edges">): boolean {
  const text = `${f.label ?? ""} ${f.prompt}`;
  if (!MORE_REQUEST.test(f.prompt) && !MORE_REQUEST.test(f.label ?? "")) return false;
  if (FLOAT_CHIP.test(text)) return flow.edges.some((e) => e.type === "funding" && edgeLayers(e).includes("settlement"));
  if (SETTLEMENT_CHIP.test(text)) return flow.edges.some((e) => e.type === "settlement");
  return false;
}

/** A chip that switches the diagram to a card network or card version. */
const CARD_VERSION_CHIP = /\bcard[- ]?network\b|\bcard\s+(?:version|rails?|scheme)\b|\b(?:visa|mastercard|amex|american\s+express)\b/i;

/** A card payment: the request or the drawn flow (title, rails, parties) says card or names a network.
 *  An empty flow (a clarifying turn) is never judged a non-card flow. */
export function isCardFlow(flow: Pick<FlowOfFunds, "metadata" | "nodes" | "edges">, prompt: string): boolean {
  if (!flow.nodes.length) return true;
  const said = (t: string) => CARD_WORD.test(t) || NAMED_CARD_NETWORK.test(t) || /\bcard[- ]?network\b/i.test(t);
  if (said(prompt)) return true;
  const drawn = [flow.metadata.title, ...(flow.metadata.primaryRails ?? []), ...flow.edges.map((e) => e.rail), ...flow.nodes.map((n) => n.label)].join(" | ");
  return said(drawn);
}
