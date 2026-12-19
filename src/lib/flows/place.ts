/**
 * Place words in a party's own label → that place's ISO 3166-1 alpha-2 code
 * (any country, 2026-10-02 d; EU for the euro area). Shared by the country-tag
 * fix (agent/flowFixes.ts), the domestic-country repair and the foreign-bank
 * trap (flows/traps.ts). Before every code was accepted, places outside a
 * short list mapped to null and lost their tag; they now keep their own code.
 */
const PLACE_HINTS: Array<[RegExp, string]> = [
  [/\b(canada|canadian|toronto|montr[ée]al|vancouver|calgary|ottawa|qu[ée]bec)\b/i, "CA"],
  [/\b(united states|usa|new york|chicago|san francisco|los angeles|delaware)\b/i, "US"],
  [/\bU\.?S\.?\b/, "US"],
  [/\b(germany|german|frankfurt|france|paris|spain|madrid|italy|milan|netherlands|dutch|amsterdam|ireland|dublin|belgium|brussels|portugal|lisbon|austria|vienna|finland|helsinki|euro ?area|eurozone)\b/i, "EU"],
  [/\b(united kingdom|britain|british|london|england|scotland)\b/i, "GB"],
  [/\bUK\b/, "GB"],
  [/\b(india|indian|mumbai|delhi|bengaluru|bangalore)\b/i, "IN"],
  [/\b(brazil|brazilian|s[ãa]o paulo|rio de janeiro)\b/i, "BR"],
  [/\b(mexico|mexican|monterrey|guadalajara)\b/i, "MX"],
  [/\b(philippines|filipino|manila)\b/i, "PH"],
  [/\b(australia(n)?|sydney|melbourne)\b/i, "AU"],
  [/\b(south africa(n)?|johannesburg|cape town)\b/i, "ZA"],
  [/\bsingapore\b/i, "SG"],
  [/\b(new zealand|auckland|wellington)\b/i, "NZ"],
  [/\b(switzerland|swiss|zurich|geneva)\b/i, "CH"],
  [/\b(japan(ese)?|tokyo)\b/i, "JP"],
  [/\bhong kong\b/i, "HK"],
  [/\b(uae|dubai|abu dhabi|emirati)\b/i, "AE"],
  [/\b(kenya(n)?|nairobi)\b/i, "KE"],
  [/\b(nigeria(n)?|lagos|abuja)\b/i, "NG"],
  [/\b(ghana(ian)?|accra|kumasi)\b/i, "GH"],
  [/\b(niger|nigerien|niamey)\b/i, "NE"],
  [/\b(indonesia(n)?|jakarta|surabaya|bandung)\b/i, "ID"],
  [/\b(viet ?nam(ese)?|vietcombank|hanoi|ho chi minh)\b/i, "VN"],
  [/\b(china|chinese|beijing|shanghai)\b/i, "CN"],
  [/\b(saudi|riyadh)\b/i, "SA"],
  [/\b(pakistan(i)?|karachi|lahore)\b/i, "PK"],
  [/\b(bangladesh(i)?|dhaka)\b/i, "BD"],
  [/\b(south korea|korea(n)?|seoul)\b/i, "KR"],
  [/\b(thailand|thai|bangkok)\b/i, "TH"],
  [/\b(malaysia(n)?|kuala lumpur)\b/i, "MY"],
  [/\b(turkey|turkish|t[üu]rkiye|istanbul)\b/i, "TR"],
  [/\b(egypt(ian)?|cairo)\b/i, "EG"],
  [/\b(argentina|argentine|buenos aires)\b/i, "AR"],
  [/\b(colombia(n)?|bogot[áa])\b/i, "CO"],
  [/\b(chile(an)?|santiago de chile)\b/i, "CL"],
  [/\b(peru(vian)?|lima)\b/i, "PE"],
  [/\b(bhutan(ese)?|thimphu)\b/i, "BT"],
  [/\b(nepal(i|ese)?|kathmandu)\b/i, "NP"],
  [/\b(sri lanka(n)?|colombo)\b/i, "LK"],
  [/\b(tanzania(n)?|dar es salaam)\b/i, "TZ"],
  [/\b(uganda(n)?|kampala)\b/i, "UG"],
  [/\b(ethiopia(n)?|addis ababa)\b/i, "ET"],
  [/\b(jamaica(n)?)\b/i, "JM"],
  [/\b(guatemala(n)?)\b/i, "GT"],
];

const ANOTHERS_CORRESPONDENT = /['’]s\s+(?:[\w-]+\s+){0,2}(?:correspondent|nostro)\b|\b(?:correspondent|nostro)\s+(?:bank\s+)?(?:for|of)\b/i;

/** The place a label names (its ISO code), or undefined (no place, or several). */
export function placeFor(label: string): string | undefined {
  // "Bhutanese bank's USD correspondent" names the respondent's country, not
  // the correspondent's (live 2026-10-02: it was retagged BT): no place.
  if (ANOTHERS_CORRESPONDENT.test(label)) return undefined;
  const hits = new Set<string>();
  for (const [re, j] of PLACE_HINTS) if (re.test(label)) hits.add(j);
  // No place, or several (a "US correspondent for Vietcombank"): leave it alone.
  return hits.size === 1 ? [...hits][0] : undefined;
}
