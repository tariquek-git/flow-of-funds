import type { FlowOfFunds, FoFNode } from "@/lib/schema/flow";
import {
  cardIssuers,
  CHAIN_NODE,
  checkTraps,
  cryptoRailKind,
  depositBanks,
  isCentralBankVenue,
  isComputationLeg,
  isFedVenue,
  isChainNode,
  isCardSwitch,
  isForeignBank,
  isMessagingOnlyNode,
  isPrivateOperatorNode,
  NET_OF_INTERCHANGE,
  processorAtCentralBank,
  railCurrency,
  CURRENCY_CODE,
  REPAIRABLE_TRAPS,
  reversedCardClearing,
  SAME_BANK_BOOK,
  trapUserSentences,
  type TrapViolation,
} from "@/lib/flows/traps";
import { edgeMoves } from "@/lib/diagram/edgeStyle";
import { drawnContradictions } from "@/lib/flows/coherence";
import { placeFor } from "@/lib/flows/place";
import { isCountryCode } from "@/lib/schema/countries";
import { LANGUAGE_NAME, languageDrift } from "./language";

/** Edge types that move money; on a leg into a messaging switch they become notifications. */
const SWITCH_MONEY_TYPES = new Set(["funding", "settlement", "transfer"]);
import { namedPlaces, namedRailHomes, readsCrossBorder } from "./premise";
import { paymentFamilies, type PaymentFamily } from "./signals";

/**
 * Post-generation fixes and lints for AI-built flows (2026-09-24 beta).
 *
 * fixGeneratedFlow: deterministic, always-safe corrections applied at finalize.
 * Each one targets a mistake a payments reader called out in the beta and that
 * can be repaired from the flow alone, with no model call:
 *   - a leg into or out of a messaging-only operator (Interac, SWIFT, NPCI)
 *     does not carry money: its money/settlement story layers come off, so the
 *     Steps list stops saying "moves or holds money" for Interac;
 *   - country tags: SWIFT is a global messaging network, not a US party, and a
 *     party whose own label names a place (Hanoi, Vietcombank, Frankfurt) takes
 *     that place's code (any country, 2026-10-02 d);
 *   - a head count in the prompt ("500 employees") is never a dollar amount;
 *   - Interac e-Transfer settles deferred bilateral over Lynx, not ACSS
 *     (2026-09-25; Interac e-Transfer PPS self-assessment, as at 30 Apr 2026):
 *     a settlement leg on rail ACSS / AFT / "Payments Canada" becomes "Lynx";
 *   - 2026-10-01 depth review (fixDepth): every CAD interbank money settlement
 *     leg is Lynx, the merchant is funded once, and a network or switch
 *     holds no funds.
 *
 * lintGeneratedFlow: accuracy problems the model has to fix itself (language
 * drift, a floating operational party, a processor settling at a central bank,
 * the accuracy traps). The op loop feeds them into its single repair round.
 */

const COUNT_NOUNS =
  /\b(\d[\d,]*)\s+(employees|staff|workers|people|persons|customers|users|members|items|entries|transactions|payments|payees|recipients|suppliers|vendors|merchants|stores|cards|accounts|invoices)\b/gi;

/** Numbers the prompt uses as head counts ("500 employees") and never as money. */
export function countNumbers(prompt: string): Set<number> {
  const out = new Set<number>();
  for (const m of prompt.matchAll(COUNT_NOUNS)) {
    const raw = m[1].replace(/,/g, "");
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    // Also written as money somewhere ("$500", "500 USD")? Then it may be an amount.
    const money = new RegExp(`(\\$|€|£|₹|R\\$)\\s?${m[1].replace(/[,]/g, ",?")}\\b|\\b${m[1].replace(/[,]/g, ",?")}\\s?(usd|cad|eur|gbp|inr|brl|mxn|dollars?)\\b`, "i");
    if (!money.test(prompt)) out.add(n);
  }
  return out;
}

/** A card scheme's authorization/clearing switch ("Visa", "Mastercard network",
 *  a generic "Card network"), not its settlement service ("Visa settlement
 *  (VSS)", "Network settlement service"), which is a treasury node. */
function isCardNetworkSwitch(n: FoFNode): boolean {
  if (n.type === "treasury" || n.type === "endpoint") return false;
  return /\b(visa|mastercard|visanet|banknet)\b|\bcard (network|scheme)\b/i.test(n.label) && !/settlement|\bbank\b|\bVSS\b/i.test(n.label);
}

const isInteracETransfer = (flow: FlowOfFunds) =>
  /e-?Transfer/i.test([flow.metadata.title, ...flow.metadata.primaryRails, ...flow.edges.map((e) => e.rail)].join(" "));

export function fixGeneratedFlow(flow: FlowOfFunds, prompt: string): FlowOfFunds {
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  const counts = countNumbers(prompt);
  const eTransfer = isInteracETransfer(flow);

  const fixedNodes = flow.nodes.map((n) => {
    let next = n;
    // SWIFT (and any other messaging-only network) is not a party in one country.
    if (/\bSWIFT\b/i.test(n.label) && !/\bbank\b/i.test(n.label) && n.jurisdiction) {
      next = { ...next };
      delete next.jurisdiction;
    } else if (n.jurisdiction && hasNoJurisdiction(n)) {
      // 2026-09-30: a blockchain, its validators, a token contract or a
      // self-custody wallet has no home country (the pressure test tagged
      // Ethereum and the wallets "US"). A hosted wallet or exchange keeps its
      // operator's country.
      next = { ...next };
      delete next.jurisdiction;
    } else if (n.jurisdiction) {
      const place = placeFor(n.label);
      if (place !== undefined && place !== n.jurisdiction) next = { ...next, jurisdiction: place };
    }
    return next;
  });

  const fixedEdges = flow.edges.map((e) => {
    let next = e;
    const ends = [nodes.get(e.source), nodes.get(e.target)];
    // Fees paid TO the operator (an Interac switch fee, a Visa assessment) are
    // real money to it; only principal legs are messages when they touch a
    // messaging operator or a card network's switch.
    // The type goes too: a leg already marked message-only can still carry a
    // money type (UPI "Credit request"), and the money-through-messaging trap
    // reads the type.
    if (
      e.type !== "fee" &&
      ends.some((n) => n && (isMessagingOnlyNode(n) || isCardNetworkSwitch(n))) &&
      (e.layers?.some((l) => l === "money" || l === "settlement") || SWITCH_MONEY_TYPES.has(e.type))
    ) {
      const layers = (e.layers ?? []).filter((l) => l !== "money" && l !== "settlement");
      next = {
        ...next,
        layers: layers.includes("message") ? layers : ["message", ...layers],
        ...(SWITCH_MONEY_TYPES.has(e.type) ? { type: "notification" as const } : {}),
      };
    }
    // A head count is not money, and a $0 principal leg is a placeholder.
    if (next.amount && next.amount.unit === "fixed" && (counts.has(next.amount.value) || next.amount.value === 0)) {
      next = { ...next };
      delete next.amount;
    }
    if (
      eTransfer &&
      (next.type === "settlement" || next.layers?.includes("settlement")) &&
      /^\s*(ACSS|AFT|ACSS\s*\/\s*AFT|Payments Canada( ACSS)?)\s*$/i.test(next.rail)
    ) {
      next = { ...next, rail: "Lynx" };
    }
    return next;
  });

  const nodesChanged = fixedNodes.some((n, i) => n !== flow.nodes[i]);
  const edgesChanged = fixedEdges.some((e, i) => e !== flow.edges[i]);
  const fixed = fixLookalikeCountry(fixDomesticCountry(!nodesChanged && !edgesChanged ? flow : { ...flow, nodes: fixedNodes, edges: fixedEdges }, prompt), prompt);
  // dropOrphanInfrastructure runs LAST: the fixes before it connect the
  // orphans they know how to (a cardholder, a wallet holder, an MTO's FX box).
  return dropOrphanInfrastructure(fixDepth(ensureCryptoWarning(fixWeekOne(fixRound3(fixFinalReview(fixWireMechanics(fixed)))))));
}

/**
 * Local currencies and the one country each belongs to. USD and EUR are
 * left out on purpose: they are held and paid well outside their home (a
 * Canadian's USD account, a euro invoice from a US firm), so they never pin
 * a country on their own.
 */
const CURRENCY_HOME: Record<string, string> = {
  CAD: "CA", GBP: "GB", INR: "IN", BRL: "BR", MXN: "MX", PHP: "PH", AUD: "AU", ZAR: "ZA",
  SGD: "SG", NZD: "NZ", CHF: "CH", JPY: "JP", HKD: "HK", AED: "AE", KES: "KE", NGN: "NG",
  IDR: "ID", THB: "TH", MYR: "MY", VND: "VN", PKR: "PK", BDT: "BD", EGP: "EG", GHS: "GH",
  CNY: "CN", KRW: "KR", SEK: "SE", PLN: "PL",
  // 2026-10-02 d: any country can carry its own tag now, so more single-country
  // currencies pin one (shared ones such as XOF, XAF and XCD never do).
  TZS: "TZ", UGX: "UG", RWF: "RW", ZMW: "ZM", MWK: "MW", ETB: "ET", MAD: "MA", TND: "TN", DZD: "DZ",
  MZN: "MZ", BWP: "BW", NAD: "NA", AOA: "AO", CDF: "CD", SLE: "SL", LRD: "LR", GMD: "GM", MUR: "MU",
  TRY: "TR", ILS: "IL", SAR: "SA", QAR: "QA", KWD: "KW", BHD: "BH", OMR: "OM", JOD: "JO", LBP: "LB",
  LKR: "LK", NPR: "NP", BTN: "BT", MMK: "MM", KHR: "KH", LAK: "LA", TWD: "TW", MNT: "MN", KZT: "KZ",
  UZS: "UZ", ARS: "AR", COP: "CO", CLP: "CL", PEN: "PE", UYU: "UY", PYG: "PY", BOB: "BO", GTQ: "GT",
  HNL: "HN", NIO: "NI", CRC: "CR", DOP: "DO", JMD: "JM", HTG: "HT", TTD: "TT", NOK: "NO", DKK: "DK",
  ISK: "IS", CZK: "CZ", HUF: "HU", RON: "RO", UAH: "UA", RSD: "RS", GEL: "GE", AMD: "AM", AZN: "AZ",
  FJD: "FJ", PGK: "PG",
};

/** A party that only a cross-border flow has. */
const CROSS_BORDER_PARTY = /transfer service|money transfer|remittance|\bMTO\b|\bIMTO\b|correspondent|nostro|\bSWIFT\b|\bWise\b|Remitly|Western Union|MoneyGram|WorldRemit|\bFX\b|foreign exchange|on-?ramp|off-?ramp/i;

/** Global networks and settlement services keep whatever tag they carry. */
const GLOBAL_PARTY = /\b(swift|visa|visanet|vss|mastercard|banknet|american express|amex|unionpay|jcb|discover|cls)\b|\bcard (network|scheme)\b|\bnetwork settlement\b/i;

/**
 * The one country a domestic flow is pinned to, or null (2026-10-02 c). Every
 * signal must agree, and at least one must be present: the rails named in the
 * title, primary rails, legs and prompt (premise.ts namedRailHomes), the
 * places the prompt names (namedPlaces), and the flow's currency when it is a
 * single local one. Two currencies, a prompt that names another country or
 * reads as sending money across a border, or a cross-border party (a
 * transfer service, a correspondent, SWIFT, an FX desk) means it is not a
 * domestic flow.
 */
export function domesticCountry(flow: FlowOfFunds, prompt: string): string | null {
  if (readsCrossBorder(prompt) || flow.nodes.some((n) => CROSS_BORDER_PARTY.test(`${n.label} ${n.subtype ?? ""}`))) return null;
  const currencies = new Set([...flow.metadata.currencies, ...flow.edges.map((e) => e.currency)].filter(Boolean));
  if (currencies.size > 1) return null;
  const codes = new Set<string>();
  const railText = [flow.metadata.title, ...flow.metadata.primaryRails, ...flow.edges.map((e) => e.rail)].join(" · ");
  for (const r of namedRailHomes(railText)) codes.add(r.code);
  for (const r of namedRailHomes(prompt)) codes.add(r.code);
  for (const p of namedPlaces(prompt)) codes.add(p.code);
  const [currency] = [...currencies];
  if (currency && CURRENCY_HOME[currency]) codes.add(CURRENCY_HOME[currency]);
  return codes.size === 1 ? [...codes][0] : null;
}

/**
 * A domestic flow whose country tags contradict it (2026-10-02 c, live QA): a
 * Jakarta QRIS payment in IDR came back with every party tagged IN (India).
 * When domesticCountry() pins one country, a party tagged with another one
 * takes the pinned country's code, and the flow's own jurisdiction list
 * follows. Never on a cross-border flow (two currencies, two countries named
 * or drawn), never on a party whose own label names a place (the label wins,
 * see fixGeneratedFlow), and never on a global network or settlement service.
 * (Since 2026-10-02 d every ISO country has a code, so a party is retagged,
 * never left untagged.)
 */
export function fixDomesticCountry(flow: FlowOfFunds, prompt: string): FlowOfFunds {
  const home = domesticCountry(flow, prompt);
  if (!home || !isCountryCode(home)) return flow;
  const wrong = (j: string | undefined, label: string) => !!j && j !== home && placeFor(label) === undefined && !GLOBAL_PARTY.test(label);
  if (!flow.nodes.some((n) => wrong(n.jurisdiction, n.label)) && !(flow.swimlanes ?? []).some((l) => wrong(l.jurisdiction, l.label))) return flow;
  const retag = <T extends { label: string; jurisdiction?: string }>(x: T): T => (wrong(x.jurisdiction, x.label) ? { ...x, jurisdiction: home } : x);
  const nodes = flow.nodes.map(retag);
  const swimlanes = flow.swimlanes?.map(retag);
  // The flow's list: the pinned country, plus any tag a party still carries
  // (a global network's, a party whose label names its place).
  const kept = new Set<string>(nodes.map((n) => n.jurisdiction).filter((j): j is string => !!j));
  kept.add(home);
  const list = flow.metadata.jurisdiction.filter((j) => kept.has(j));
  for (const j of kept) if (!list.includes(j)) list.push(j);
  return { ...flow, metadata: { ...flow.metadata, jurisdiction: list }, nodes, ...(swimlanes ? { swimlanes } : {}) };
}

/** Codes that look alike and that the model has swapped (live: IN for ID,
 *  NG for GH), or that read alike (AT/AU, CH/CN, KR/SK). */
const LOOKALIKES: Readonly<Record<string, readonly string[]>> = {
  IN: ["ID"], ID: ["IN"],
  NG: ["GH", "NE"], GH: ["NG", "NE"], NE: ["NG", "GH"],
  AT: ["AU"], AU: ["AT"],
  CH: ["CN"], CN: ["CH"],
  KR: ["SK"], SK: ["KR"],
};

/** Every country the request and flow give evidence for: places the prompt
 *  names, named rails (prompt, title, primary rails, legs), single-country
 *  currencies on the flow, and places named in party labels. */
function countryEvidence(flow: FlowOfFunds, prompt: string): Set<string> {
  const codes = new Set<string>();
  const railText = [flow.metadata.title, ...flow.metadata.primaryRails, ...flow.edges.map((e) => e.rail)].join(" · ");
  for (const r of [...namedRailHomes(railText), ...namedRailHomes(prompt)]) codes.add(r.code);
  for (const p of namedPlaces(prompt)) codes.add(p.code);
  for (const c of [...flow.metadata.currencies, ...flow.edges.map((e) => e.currency)]) if (c && CURRENCY_HOME[c]) codes.add(CURRENCY_HOME[c]);
  for (const n of flow.nodes) {
    const place = placeFor(n.label);
    if (place) codes.add(place);
  }
  return codes;
}

/**
 * A look-alike code swapped in (2026-10-02 d, live: "remit to Ghana mobile
 * money" tagged the Ghana side NG, Nigeria). Works on cross-border flows too,
 * where fixDomesticCountry stays out: a tag with no evidence at all (the
 * prompt never names that country, no leg carries its currency, no rail or
 * label points to it) whose single look-alike HAS evidence takes the
 * look-alike's code. A party whose label names a place keeps the label's code,
 * and a global network keeps its tag.
 */
export function fixLookalikeCountry(flow: FlowOfFunds, prompt: string): FlowOfFunds {
  const tags = new Set([...flow.metadata.jurisdiction, ...flow.nodes.map((n) => n.jurisdiction), ...(flow.swimlanes ?? []).map((l) => l.jurisdiction)]);
  if (![...tags].some((j) => j && LOOKALIKES[j])) return flow;
  const evidence = countryEvidence(flow, prompt);
  const swap = (j: string | undefined): string | undefined => {
    if (!j || evidence.has(j) || !LOOKALIKES[j]) return undefined;
    const seen = LOOKALIKES[j].filter((p) => evidence.has(p));
    return seen.length === 1 ? seen[0] : undefined;
  };
  const retag = <T extends { label: string; jurisdiction?: string }>(x: T): T => {
    const to = swap(x.jurisdiction);
    return to && placeFor(x.label) === undefined && !GLOBAL_PARTY.test(x.label) ? { ...x, jurisdiction: to } : x;
  };
  const nodes = flow.nodes.map(retag);
  const swimlanes = flow.swimlanes?.map(retag);
  const jurisdiction = [...new Set(flow.metadata.jurisdiction.map((j) => swap(j) ?? j))];
  const changed = nodes.some((n, i) => n !== flow.nodes[i]) || (swimlanes ?? []).some((l, i) => l !== flow.swimlanes?.[i]) || jurisdiction.join() !== flow.metadata.jurisdiction.join();
  return changed ? { ...flow, metadata: { ...flow.metadata, jurisdiction }, nodes, ...(swimlanes ? { swimlanes } : {}) } : flow;
}

/** Labels of parties that exist nowhere in particular: a chain or its
 *  validators, a token or smart contract, an unhosted wallet. */
const NO_JURISDICTION_LABEL = /self-?custod\w*|non-?custodial|unhosted|smart[- ]contract|\b(token|usdc|usdt|erc-?20) contract\b|\bvalidators?\b|\bminers?\b|\bmining pool\b/i;
const HOSTED_LABEL = /exchange|off-?ramp|on-?ramp|custodian|\bPSP\b|processor|hosted|\bbank\b/i;

/** A node that must carry no `jurisdiction`: the chain itself (any type), its
 *  validators or miners, a token contract, or a self-custody wallet. */
export function hasNoJurisdiction(n: FoFNode): boolean {
  if (HOSTED_LABEL.test(n.label) && !NO_JURISDICTION_LABEL.test(n.label)) return false;
  if (NO_JURISDICTION_LABEL.test(n.label)) return true;
  return CHAIN_NODE.test(n.label) && !/\bwallets?\b/i.test(n.label);
}

/**
 * Orphan infrastructure comes off a fresh build (2026-09-30 pressure test:
 * the Mexican bank's US correspondent was drawn, connected to nothing, and
 * shipped with a "Check this" caveat). The model gets first go in the repair
 * round (lintGeneratedFlow); what it still leaves floating is removed here,
 * the same backstop fixEditedFlow applies after an edit. Only institutions,
 * intermediaries and treasury nodes are dropped: a floating ENDPOINT (a payer
 * or payee the model forgot to wire in) is a missing leg, not a spare box, so
 * it stays and the orphan-node trap keeps flagging it. Context-only parties
 * (a regulator, a rulebook owner) are exempt in the trap itself.
 */
export function dropOrphanInfrastructure(flow: FlowOfFunds): FlowOfFunds {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const orphans = new Set(
    checkTraps(flow)
      .filter((v) => v.trap === "orphan-node" && v.targetId && byId.get(v.targetId)?.type !== "endpoint")
      .map((v) => v.targetId as string),
  );
  if (!orphans.size) return flow;
  return {
    ...flow,
    nodes: flow.nodes.filter((n) => !orphans.has(n.id)),
    ...(flow.annotations ? { annotations: flow.annotations.filter((a) => !(a.targetType === "node" && a.targetId && orphans.has(a.targetId))) } : {}),
  };
}

const RAIL_NAMES = /\b(Fedwire|CHIPS|Lynx|ACSS|FedNow|RTP|SWIFT|ACH|TARGET2|T2|TIPS|CHAPS|SPEI|SPI|UPI|Pix)\b/gi;
const CUSTOMER_TRANSFER = /pacs\.008|MT ?103|payment instruction|customer credit/i;

/**
 * QA round 3 (2026-09-26) fixes, each safe from the flow alone:
 *  - a leg on a single domestic rail moves that rail's currency (an MXN payout
 *    over SPEI is never tagged USD), and a leg whose own label names one
 *    currency carries it;
 *  - a computation ("Net positions calculated") drawn as money becomes a
 *    message: the money moves on the settlement legs;
 *  - a customer credit transfer (pacs.008 / MT103) that stops at SWIFT
 *    continues to the beneficiary bank when there is exactly one;
 *  - a leg-less box naming a rail the legs already carry ("Fedwire Funds
 *    Service" next to Fedwire legs) comes off (release gate
 *    xb-wire-beginner).
 */
export function fixRound3(flow: FlowOfFunds): FlowOfFunds {
  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  let changed = false;
  let edges = flow.edges.map((e) => {
    let next = e;
    if (edgeMoves(e) === "money" || edgeMoves(e) === "both") {
      const railCur = railCurrency(e.rail, e.currency);
      const named = /USDC|USDT|stablecoin|on-?chain/i.test(`${e.rail} ${e.label ?? ""}`)
        ? []
        : [...new Set((e.label ?? "").match(CURRENCY_CODE) ?? [])];
      const want = railCur ?? (named.length === 1 ? named[0] : null);
      if (want && e.currency && e.currency !== want) next = { ...next, currency: want as FlowOfFunds["edges"][number]["currency"] };
    }
    if (isComputationLeg(next)) {
      next = {
        ...next,
        layers: ["message"],
        ...(["settlement", "funding", "transfer"].includes(next.type) ? { type: "clearing" as const } : {}),
      };
    }
    if (next !== e) changed = true;
    return next;
  });

  // Onward leg out of SWIFT for a customer credit transfer.
  for (const n of flow.nodes) {
    if (!isMessagingOnlyNode(n) || !/\bSWIFT\b/i.test(n.label)) continue;
    const into = edges.filter(
      (e) =>
        e.target === n.id &&
        edgeMoves(e) !== "money" &&
        CUSTOMER_TRANSFER.test(`${e.label ?? ""} ${e.messageStandard ?? ""}`) &&
        !/rebalanc|liquidity|cover|funding|top-?up|prefund/i.test(e.label ?? ""),
    );
    const outOf = edges.some((e) => e.source === n.id);
    if (into.length !== 1 || outOf) continue;
    const src = into[0].source;
    const beneficiaryBanks = flow.nodes.filter(
      (b) =>
        b.type === "institution" &&
        b.id !== src &&
        !isMessagingOnlyNode(b) &&
        !isPrivateOperatorNode(b) &&
        !/correspondent|intermediary/i.test(`${b.label} ${b.subtype ?? ""}`) &&
        edges.some((e) => e.source === b.id && nodes.get(e.target)?.type === "endpoint" && edgeMoves(e) !== "message"),
    );
    if (beneficiaryBanks.length !== 1) continue;
    const leg = into[0];
    const ids = new Set(edges.map((e) => e.id));
    let id = `${leg.id}-to-beneficiary`;
    while (ids.has(id)) id = `${id}-1`;
    edges = [
      ...edges,
      {
        ...leg,
        id,
        source: n.id,
        target: beneficiaryBanks[0].id,
        label: `${(leg.label ?? "Payment instruction").replace(/\s+(sent|to)\b.*$/i, "")} delivered`,
        ordinal: leg.ordinal,
      },
    ];
    changed = true;
  }

  // Leg-less boxes that only repeat a rail the legs already carry.
  const touched = new Set(edges.flatMap((e) => [e.source, e.target]));
  const drawnRails = new Set(edges.flatMap((e) => (e.rail.match(RAIL_NAMES) ?? []).map((r) => r.toLowerCase())));
  const redundant = new Set(
    flow.nodes
      .filter((n) => !touched.has(n.id) && n.type !== "endpoint")
      .filter((n) => {
        const named = (n.label.match(RAIL_NAMES) ?? []).map((r) => r.toLowerCase());
        return named.length > 0 && named.every((r) => drawnRails.has(r));
      })
      .map((n) => n.id),
  );
  if (!changed && !redundant.size) return flow;
  return {
    ...flow,
    nodes: redundant.size ? flow.nodes.filter((n) => !redundant.has(n.id)) : flow.nodes,
    edges,
    ...(flow.annotations && redundant.size
      ? { annotations: flow.annotations.filter((a) => !(a.targetType === "node" && a.targetId && redundant.has(a.targetId))) }
      : {}),
  };
}

/** Canvas warnings for crypto flows, used only when the model wrote none. */
export const CRYPTO_WARNINGS = {
  stablecoin:
    "Not a bank deposit and not deposit-insured: a stablecoin is a claim on its issuer, and a balance left at an exchange or hosted wallet is a claim on that firm. On-chain transfers can't be reversed, and the bank legs keep their cut-offs.",
  crypto:
    "Not a bank deposit and not deposit-insured: no issuer stands behind it, on-chain transfers can't be reversed, and finality builds up with confirmations.",
} as const;

/**
 * Backstop (2026-09-25 release gate): a stablecoin or crypto flow always ships
 * with its not-insured warning. The prompt asks for it in the parties turn;
 * when a budget stop cut the build before any warning landed, add the generic
 * one here so it is never silently missing.
 */
export function ensureCryptoWarning(flow: FlowOfFunds): FlowOfFunds {
  const kind = cryptoRailKind(flow);
  // An assumption note is not a risk warning: only a warning or regulatory
  // footnote counts here (an assumption-only off-ramp shipped without one).
  const warned = (flow.annotations ?? []).some((a) => a.type === "warning" || a.type === "regulatory_footnote");
  if (!kind || warned) return flow;
  const ids = new Set((flow.annotations ?? []).map((a) => a.id));
  const id = ids.has("crypto-risk-warning") ? `crypto-risk-warning-${ids.size}` : "crypto-risk-warning";
  return {
    ...flow,
    annotations: [...(flow.annotations ?? []), { id, type: "warning", targetType: "canvas", text: CRYPTO_WARNINGS[kind] }],
  };
}

const SWIFT_RAIL = /^\s*(swift|mt ?103|mt ?202)/i;
const NOSTRO = /\b(nostro|vostro)\b/i;
const CORRESPONDENT = /correspondent|intermediary bank/i;

/**
 * Cross-border wire mechanics (beta round 2, 2026-09-25), cheap and safe:
 *  - A nostro is an ACCOUNT at the correspondent, not a separate party: a
 *    nostro node is folded into its correspondent (legs re-pointed, the
 *    resulting self-leg dropped, the account noted on the correspondent's
 *    custody and description).
 *  - The customer's own legs (importer → RBC, Vietcombank → supplier) are
 *    book entries at their bank, not "over SWIFT".
 *  - When SWIFT instructions go both to the beneficiary bank and to a
 *    correspondent, the one to the correspondent is the cover payment:
 *    pacs.009 COV (MT202 COV legacy), not a second pacs.008.
 * Returns the same object when nothing applies.
 */
export function fixWireMechanics(flow: FlowOfFunds): FlowOfFunds {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const isSwiftNode = (id: string) => /\bSWIFT\b/i.test(byId.get(id)?.label ?? "");
  let nodes = flow.nodes;
  let edges = flow.edges;
  let annotations = flow.annotations;

  // 1. Fold nostro nodes into their correspondent.
  const correspondents = nodes.filter((n) => CORRESPONDENT.test(join(n.label, n.subtype)) && !NOSTRO.test(n.label));
  for (const nostro of nodes.filter((n) => NOSTRO.test(join(n.label, n.subtype)) && n.type !== "endpoint")) {
    const neighbours = new Set(edges.filter((e) => e.source === nostro.id || e.target === nostro.id).flatMap((e) => [e.source, e.target]));
    const host = correspondents.find((c) => neighbours.has(c.id)) ?? (correspondents.length === 1 ? correspondents[0] : undefined);
    if (!host) continue;
    edges = edges
      .map((e) => (e.source === nostro.id || e.target === nostro.id
        ? { ...e, source: e.source === nostro.id ? host.id : e.source, target: e.target === nostro.id ? host.id : e.target }
        : e))
      .filter((e) => e.source !== e.target);
    annotations = annotations?.map((a) => (a.targetType === "node" && a.targetId === nostro.id ? { ...a, targetId: host.id } : a));
    const note = `Holds the ${nostro.label.replace(/^the\s+/i, "")} (an account here, not a separate party).`;
    nodes = nodes
      .filter((n) => n.id !== nostro.id)
      .map((n) =>
        n.id === host.id
          ? {
              ...n,
              description: [n.description, note].filter(Boolean).join(" "),
              custody: n.custody ?? { kind: "nostro" as const, holder: host.label },
            }
          : n,
      );
  }

  // 2. A customer's own leg is a book entry at their bank, not a SWIFT leg.
  const endpoint = (id: string) => nodes.find((n) => n.id === id)?.type === "endpoint";
  edges = edges.map((e) =>
    SWIFT_RAIL.test(e.rail) && (endpoint(e.source) || endpoint(e.target))
      ? { ...e, rail: "Book transfer / ledger", ...(e.messageStandard && /pacs|MT ?\d/i.test(e.messageStandard) ? { messageStandard: undefined } : {}) }
      : e,
  );

  // 3. Cover method: the instruction to the correspondent is pacs.009 COV.
  const isCorr = (id: string) => CORRESPONDENT.test(join(nodes.find((n) => n.id === id)?.label, nodes.find((n) => n.id === id)?.subtype));
  const toBeneficiaryBank = edges.some(
    (e) => isSwiftNode(e.source) && !isCorr(e.target) && !endpoint(e.target) && /pacs\.008|MT ?103/i.test(join(e.label, e.messageStandard)),
  );
  if (toBeneficiaryBank) {
    edges = edges.map((e) =>
      isSwiftNode(e.source) && isCorr(e.target) && /pacs\.008|MT ?103/i.test(join(e.label, e.messageStandard))
        ? {
            ...e,
            messageStandard: "ISO 20022 pacs.009 COV (MT202 COV legacy)",
            ...(e.label && /pacs\.008|MT ?103/i.test(e.label) ? { label: e.label.replace(/pacs\.008|MT ?103/gi, "pacs.009 COV") } : {}),
          }
        : e,
    );
  }

  const cleaned = edges.map((e) => {
    if (!("messageStandard" in e) || e.messageStandard !== undefined) return e;
    const copy = { ...e };
    delete copy.messageStandard;
    return copy;
  });
  const same = nodes === flow.nodes && cleaned.length === flow.edges.length && cleaned.every((e, i) => JSON.stringify(e) === JSON.stringify(flow.edges[i]));
  return same ? flow : { ...flow, nodes, edges: cleaned, ...(annotations ? { annotations } : {}) };
}

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");

// ---------------------------------------------------------------------------
// Edits that change the rail (QA round 3, 2026-09-26: "make it instant" on an
// ACH rent flow kept the "ACH Debit" title, the ODFI/RDFI labels, the ACH
// notes and a Federal Reserve box with no legs).
// ---------------------------------------------------------------------------

/** Words that describe a rail family on the canvas (title, labels, notes). */
const RAIL_TERMS: Record<PaymentFamily, RegExp> = {
  ach: /\b(Same[- ]Day ACH|ACH|Nacha|FedACH|ODFI|RDFI|PPD|CCD)\b/,
  etransfer: /\be-?Transfer\b/i,
  eft: /\b(EFT|AFT|PAD|ACSS)\b/,
  wire: /\b(SWIFT|wire|pacs\.00[89]|MT ?103|correspondent)\b/i,
  "instant-rail": /\b(FedNow|RTP|RTR)\b/,
  card: /\b(Visa|Mastercard|card network|interchange|chargebacks?)\b/i,
  sepa: /\b(SEPA|SCT)\b/,
  "uk-fps": /\b(Faster Payments|FPS)\b/,
  upi: /\bUPI\b/,
  pix: /\bPix\b/,
  stablecoin: /\b(USDC|USDT|stablecoin|on-chain)\b/i,
  cheque: /\bcheques?\b/i,
  payroll: /(?!)/, // a scenario, not a rail: never stale on a rail switch
};

// The rails of the forward flow: every leg except the exception path (a
// template can put ACH only on its clearing messages and "Federal Reserve" on
// its money legs, and a left-over return leg must not hide the switch).
const forwardRails = (flow: FlowOfFunds) =>
  flow.edges
    .filter((e) => !["refund", "chargeback"].includes(e.type) && !e.layers?.includes("exception"))
    .map((e) => e.rail);
const railFamilies = (flow: FlowOfFunds) => paymentFamilies(forwardRails(flow).join(" \n "), false);

/** The rail switch an edit made: the families its money legs left and joined,
 *  and the new rails by name. Null when the edit did not change the rail. */
export function railSwitch(before: FlowOfFunds, after: FlowOfFunds): { left: PaymentFamily[]; joined: PaymentFamily[]; newRails: string[] } | null {
  const was = railFamilies(before);
  const now = railFamilies(after);
  const left = [...was].filter((f) => !now.has(f) && f !== "payroll");
  const joined = [...now].filter((f) => !was.has(f) && f !== "payroll");
  if (!left.length || !joined.length) return null;
  const newRails = [...new Set(forwardRails(after).filter((r) => joined.some((f) => RAIL_TERMS[f].test(r))))];
  return { left, joined, newRails };
}

const staleIn = (text: string | undefined, left: PaymentFamily[], joined: PaymentFamily[]) =>
  !!text && left.some((f) => RAIL_TERMS[f].test(text)) && !joined.some((f) => RAIL_TERMS[f].test(text));

/** Nodes that had a leg before this edit and have none after it. */
function orphanedByEdit(before: FlowOfFunds, after: FlowOfFunds): Set<string> {
  const hadLeg = new Set(before.edges.flatMap((e) => [e.source, e.target]));
  const hasLeg = new Set(after.edges.flatMap((e) => [e.source, e.target]));
  return new Set(after.nodes.filter((n) => hadLeg.has(n.id) && !hasLeg.has(n.id)).map((n) => n.id));
}

// ACH role names that mean nothing on another rail.
const ACH_ROLE_PAREN = /\s*\((?:ODFI|RDFI)\)/g;
const ACH_ROLE_FULL: Array<[RegExp, string]> = [
  [/\bOriginating Depository Financial Institution\b/i, "Originating bank"],
  [/\bReceiving Depository Financial Institution\b/i, "Receiving bank"],
  [/^\s*ODFI\s*$/i, "Originating bank"],
  [/^\s*RDFI\s*$/i, "Receiving bank"],
];

/**
 * Deterministic backstop after an EDIT (the model is asked first, in the
 * repair round): a party this edit left with no leg comes off, and when the
 * edit moved the money legs to another rail, nothing on the canvas may keep
 * describing the old one. The title and primary rails name the new rail (so
 * "What this simplifies" picks the right card), ACH-only role names come off
 * the party labels, and notes that only describe the old rail are dropped.
 * Returns the same object when nothing applies.
 */
export function fixEditedFlow(flow: FlowOfFunds, before: FlowOfFunds): FlowOfFunds {
  // Week-one accuracy (2026-09-27): an on-us collapse settles by book
  // transfer; a card edit keeps interchange (when the canvas had it) and the
  // merchant's funding (when the canvas paid the merchant).
  let next = fixCopiedCustody(fixOnUsEdit(restoreReplacedIds(flow, before), before));
  if (before.edges.some((e) => e.type === "interchange")) next = fixCardInterchange(next);
  if (!checkTraps(before).some((v) => v.trap === "merchant-unfunded")) next = fixMerchantFunding(next);
  const orphans = orphanedByEdit(before, next);
  if (orphans.size) {
    next = {
      ...next,
      nodes: next.nodes.filter((n) => !orphans.has(n.id)),
      annotations: next.annotations?.filter((a) => !(a.targetType === "node" && a.targetId && orphans.has(a.targetId))),
    };
  }
  const sw = railSwitch(before, next);
  if (!sw) return next;
  const { left, joined, newRails } = sw;
  const newName = newRails[0];
  const m = next.metadata;
  let title = m.title;
  if (newName && staleIn(title, left, joined)) {
    for (const f of left) {
      const re = new RegExp(`${RAIL_TERMS[f].source}(?:\\s+(?:[Dd]ebits?|[Cc]redits?|[Tt]ransfers?|[Pp]ayments?|[Pp]ull|[Pp]ush))?`, `${RAIL_TERMS[f].flags.replace("g", "")}g`);
      title = title.replace(re, newName);
    }
    title = title.replace(/\s{2,}/g, " ").trim();
  }
  const keptRails = m.primaryRails.filter((r) => !left.some((f) => RAIL_TERMS[f].test(r)));
  const primaryRails = [...new Set([...keptRails, ...newRails])];
  const achLeft = left.includes("ach");
  const nodes = next.nodes.map((n) => {
    if (!achLeft) return n;
    let label = n.label.replace(ACH_ROLE_PAREN, "");
    for (const [re, to] of ACH_ROLE_FULL) label = label.replace(re, to);
    label = label.trim();
    return label && label !== n.label ? { ...n, label } : n;
  });
  const annotations = next.annotations?.filter(
    (a) => !(["assumption", "note", "callout", "warning"].includes(a.type) && staleIn(a.text, left, joined)),
  );
  return {
    ...next,
    metadata: { ...m, title, primaryRails: primaryRails.length ? primaryRails : m.primaryRails },
    nodes,
    ...(annotations ? { annotations } : {}),
  };
}

/** What an edit left behind that the model should fix in its repair round. */
function editLints(flow: FlowOfFunds, before: FlowOfFunds): LintIssue[] {
  const out: LintIssue[] = [];
  const labels = new Map(flow.nodes.map((n) => [n.id, n.label]));
  for (const id of orphanedByEdit(before, flow)) {
    out.push({
      kind: "orphan",
      message: `Node "${id}" ("${labels.get(id)}") lost every leg in this edit. remove_node it, or connect it with the leg that makes it real on the new flow.`,
    });
  }
  const sw = railSwitch(before, flow);
  if (sw) {
    const { left, joined, newRails } = sw;
    const stale: string[] = [];
    if (staleIn(flow.metadata.title, left, joined) || flow.metadata.primaryRails.some((r) => left.some((f) => RAIL_TERMS[f].test(r))))
      stale.push(`the title and primaryRails ("${flow.metadata.title}"; set_metadata)`);
    for (const n of flow.nodes) if (staleIn(`${n.label} ${n.description ?? ""}`, left, joined)) stale.push(`node "${n.id}" ("${n.label}"; update_node)`);
    for (const e of flow.edges) if (staleIn(`${e.label ?? ""} ${e.description ?? ""} ${e.timing ?? ""}`, left, joined)) stale.push(`edge "${e.id}" ("${e.label ?? e.id}"; update_edge)`);
    for (const a of flow.annotations ?? []) if (staleIn(a.text, left, joined)) stale.push(`annotation "${a.id}" (update it or remove_annotation)`);
    if (stale.length) {
      out.push({
        kind: "stale-rail",
        message: `This edit moved the money legs to ${newRails.join(", ") || "a new rail"}, but these still describe the old rail: ${stale.slice(0, 8).join("; ")}. Update them so nothing on the canvas describes the old rail (ODFI and RDFI are ACH roles).`,
      });
    }
  }
  return out;
}

export type LintIssue = { kind: "language" | "orphan" | "processor-central-bank" | "trap" | "stale-rail"; message: string };

const trapKey = (v: TrapViolation) => `${v.trap}|${v.targetId ?? ""}|${v.message}`;

/**
 * Accuracy traps the model should fix (traps.ts REPAIRABLE_TRAPS). With a
 * `baseline` (an edit: the flow before this turn), only traps this turn
 * introduced count: the rest of the canvas is the user's own.
 */
export function repairableTraps(flow: FlowOfFunds, baseline?: FlowOfFunds | null): TrapViolation[] {
  const before = baseline ? new Set(checkTraps(baseline).map(trapKey)) : null;
  return checkTraps(flow).filter((v) => REPAIRABLE_TRAPS.has(v.trap) && !(before && before.has(trapKey(v))));
}

/** Plain-English flag for accuracy traps that survived the repair round:
 *  the reader-facing sentence for each (labels, never ids; what looks wrong,
 *  never an editing instruction). */
export function trapFlagNote(traps: TrapViolation[], flow: FlowOfFunds): string | null {
  if (!traps.length) return null;
  const sentences = trapUserSentences(traps, flow);
  const shown = sentences.slice(0, 2).join(" ");
  const more = sentences.length > 2 ? ` (${sentences.length - 2} more under Core mechanics.)` : "";
  return `Check this: ${shown}${more}`;
}

export function lintGeneratedFlow(flow: FlowOfFunds, baseline?: FlowOfFunds | null): LintIssue[] {
  const out: LintIssue[] = [];
  // English-only product (2026-09-25): any non-English text is a repair lint.
  const drift = languageDrift(flow);
  if (drift) {
    out.push({
      kind: "language",
      message: `Parts of the flow are written in ${LANGUAGE_NAME[drift.language]}, but every word of the diagram must be English, whatever language the user wrote in (e.g. ${drift.samples.map((s) => `"${s}"`).join(", ")}). Re-emit EVERY swimlane (add_swimlane with the same id), node and edge text (update_node / update_edge set label, description, timing), annotation (add_annotation with the same id), set_metadata and suggest_followups in English.`,
    });
  }
  // Orphan parties come from the orphan-node trap (traps.ts), so an orphan
  // that survives the repair round is also flagged to the reader ("Check this").
  for (const v of repairableTraps(flow, baseline)) {
    if (v.trap === "orphan-node") {
      out.push({
        kind: "orphan",
        message: `Node "${v.targetId}": ${v.message} Connect it with the leg that makes it real, or remove_node it if it plays no part.`,
      });
    } else if (v.trap === "processor-central-bank") out.push({ kind: "processor-central-bank", message: v.message });
    else out.push({ kind: "trap", message: `${v.targetId ? `"${v.targetId}": ` : ""}${v.message}` });
  }
  if (baseline) {
    // The orphan trap exempts context parties ("Federal Reserve"), but one
    // this edit stripped of its legs is a leftover, not context.
    const flagged = new Set(out.filter((i) => i.kind === "orphan").map((i) => /^Node "([^"]*)"/.exec(i.message)?.[1]));
    for (const issue of editLints(flow, baseline)) {
      if (issue.kind === "orphan" && flagged.has(/^Node "([^"]*)"/.exec(issue.message)?.[1])) continue;
      out.push(issue);
    }
  }
  return out;
}

/** One-line user note when a drift could not be repaired in time. */
export const LANGUAGE_DRIFT_NOTE =
  "Some labels came out in another language. Ask us to redraw it in English and we'll fix them.";

// ---------------------------------------------------------------------------
// 2026-09-26 final review: deterministic repairs for traps the model's one
// repair round kept missing. Each applies only to the recognisable shape and
// returns the same object when nothing applies; anything else stays with the
// repair round and the reader-facing "Check this" flag.
// ---------------------------------------------------------------------------

type Flow = FlowOfFunds;
type Edge = FlowOfFunds["edges"][number];
type Note = NonNullable<FlowOfFunds["annotations"]>[number];

function freshId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  return id;
}

const moneyLeg = (e: Edge) => edgeMoves(e) === "money" || edgeMoves(e) === "both";
const BOOK = "Book transfer / ledger";

function addAssumption(annotations: Note[] | undefined, base: string, textLine: string): Note[] {
  const list = annotations ?? [];
  if (list.some((a) => a.text === textLine)) return list;
  return [...list, { id: freshId(base, list.map((a) => a.id)), type: "assumption", targetType: "canvas", text: textLine }];
}

/**
 * A processor (an acquirer that is not a bank, a PSP, a fintech) settling
 * directly at a central bank (Interac Debit flagship: "Acquirer / processor"
 * receiving its net position from the Bank of Canada). The leg goes to the
 * party's bank instead: a drawn acquiring, sponsor or settlement bank when
 * there is exactly one, otherwise a new "settlement bank (direct
 * participant)" node, with an assumption note. That bank then pays the
 * processor (or is funded by it) on its books.
 */
export function fixProcessorAtCentralBank(flow: Flow): Flow {
  let nodes = flow.nodes;
  let edges = flow.edges;
  let annotations = flow.annotations;
  let changed = false;
  for (const e0 of flow.edges) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const e = edges.find((x) => x.id === e0.id);
    if (!e) continue;
    const hit = processorAtCentralBank(e, byId)[0];
    if (!hit) continue;
    const { party, venue } = hit;
    const bankish = (n: FoFNode) =>
      n.type === "institution" &&
      n.id !== party.id &&
      !isMessagingOnlyNode(n) &&
      !isPrivateOperatorNode(n) &&
      !isCentralBankVenue(n) &&
      /acquir|sponsor|settlement (agent|bank)|direct (participant|clearer)|clearing bank|merchant bank/i.test(`${n.label} ${n.subtype ?? ""}`) &&
      /\bbank\b|credit union|caisse|agent|clearer|participant/i.test(`${n.label} ${n.subtype ?? ""}`);
    const linked = (n: FoFNode) => edges.some((x) => (x.source === n.id && x.target === party.id) || (x.target === n.id && x.source === party.id));
    const candidates = nodes.filter(bankish);
    let bank = candidates.filter(linked).length === 1 ? candidates.filter(linked)[0] : candidates.length === 1 ? candidates[0] : undefined;
    if (!bank) {
      const acquirer = /acquir/i.test(`${party.label} ${party.subtype ?? ""}`);
      const lane = nodes.find((n) => n.type === "institution" && /\bbank\b/i.test(n.label) && n.swimlaneId)?.swimlaneId ?? party.swimlaneId;
      bank = {
        id: freshId(acquirer ? "acquirer-settlement-bank" : "settlement-bank", nodes.map((n) => n.id)),
        type: "institution",
        subtype: "settlement agent",
        label: acquirer ? "Acquirer's settlement bank" : "Settlement bank (direct participant)",
        description: `A direct clearer that holds the settlement account at ${venue.label} and settles for ${party.label}, which holds no central-bank account.`,
        ...(party.jurisdiction ? { jurisdiction: party.jurisdiction } : venue.jurisdiction ? { jurisdiction: venue.jurisdiction } : {}),
        ...(lane ? { swimlaneId: lane } : {}),
      };
      nodes = [...nodes, bank];
      annotations = addAssumption(
        annotations,
        "settlement-agent-assumption",
        `Assumes ${party.label} settles through a bank that is a direct participant (its settlement agent): ${party.label} holds no central-bank account.`,
      );
    }
    const receives = e.target === party.id;
    const b = bank;
    edges = edges.map((x) => (x.id === e.id ? { ...x, [receives ? "target" : "source"]: b.id } : x));
    const [from, to] = receives ? [b.id, party.id] : [party.id, b.id];
    if (!edges.some((x) => x.source === from && x.target === to && moneyLeg(x))) {
      edges = [
        ...edges,
        {
          id: freshId(`${e.id}-agent`, edges.map((x) => x.id)),
          source: from,
          target: to,
          type: "funding",
          layers: ["money"],
          rail: BOOK,
          currency: e.currency,
          direction: "unidirectional",
          label: receives ? "Settlement proceeds passed on" : "Funds its settlement position",
          ...(e.timing ? { timing: e.timing } : {}),
          ...(e.ordinal !== undefined ? { ordinal: e.ordinal + 0.5 } : {}),
        },
      ];
    }
    changed = true;
  }
  return changed ? { ...flow, nodes, edges, ...(annotations ? { annotations } : {}) } : flow;
}

const CORRESPONDENT_BANK = /correspondent|intermediary bank/i;
const FED_OR_CHIPS = /\b(via|over|through|on|by) (the )?(Fedwire( Funds( Service)?)?|CHIPS)\b|\bFedwire( Funds( Service)?)?\b|\bCHIPS\b/gi;

/**
 * A bank outside the US settling at the Fed (a Vietnamese beneficiary bank
 * receiving USD from the Federal Reserve; a Canadian bank "sending Fedwire"
 * to its own correspondent). Only US-based banks with a master account settle
 * there: Fedwire or CHIPS pays the foreign bank's US correspondent, which
 * credits the respondent's USD account by book transfer.
 *  - A Fedwire/CHIPS leg straight between the foreign bank and a US bank is
 *    that book transfer on the correspondent's books.
 *  - A leg between the foreign bank and the Fed itself goes to a US
 *    correspondent instead (a drawn one that is not already on the other side
 *    of the payment, or a new one), plus the book transfer.
 */
export function fixForeignBankAtFed(flow: Flow): Flow {
  let nodes = flow.nodes;
  let edges = flow.edges;
  let annotations = flow.annotations;
  let changed = false;
  const made = new Map<string, string>(); // foreign bank id + side -> correspondent id
  for (const e0 of flow.edges) {
    const e = edges.find((x) => x.id === e0.id);
    if (!e || !moneyLeg(e) || e.type === "fee" || e.type === "interchange") continue;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const src = byId.get(e.source);
    const dst = byId.get(e.target);
    if (!src || !dst) continue;
    const foreign = isForeignBank(src) ? src : isForeignBank(dst) ? dst : undefined;
    if (!foreign) continue;
    const other = foreign === src ? dst : src;
    const receives = foreign === dst;
    if (!isFedVenue(other)) {
      // Only a US bank can hold the account; a non-bank on the other end stays
      // with the repair round and the reader flag.
      const usBank = other.type === "institution" && !isMessagingOnlyNode(other) && !isPrivateOperatorNode(other) && /\bbank\b|correspondent/i.test(`${other.label} ${other.subtype ?? ""}`);
      if (!/Fedwire|\bCHIPS\b|FedNow/i.test(e.rail) || !usBank) continue;
      // The US bank holds the foreign bank's USD account: a book transfer there.
      const label = e.label?.replace(FED_OR_CHIPS, (m) => (/^(via|over|through|on|by)\b/i.test(m) ? "by book transfer" : "book transfer"));
      edges = edges.map((x) => (x.id === e.id ? { ...x, rail: BOOK, ...(label ? { label } : {}) } : x));
      changed = true;
      continue;
    }
    // The leg touches the Fed: route it to a US correspondent.
    const key = `${foreign.id}|${receives ? "in" : "out"}`;
    let corrId = made.get(key);
    if (!corrId) {
      const payingIntoFed = new Set(edges.filter((x) => x.target === other.id && moneyLeg(x)).map((x) => x.source));
      const paidByFed = new Set(edges.filter((x) => x.source === other.id && moneyLeg(x)).map((x) => x.target));
      const busy = receives ? payingIntoFed : paidByFed;
      const corr = nodes.filter(
        (n) => n.type !== "endpoint" && n.type !== "treasury" && CORRESPONDENT_BANK.test(`${n.label} ${n.subtype ?? ""}`) && !isForeignBank(n) && !busy.has(n.id) && n.id !== foreign.id,
      );
      if (corr.length === 1) corrId = corr[0].id;
      else {
        const lane = nodes.find((n) => CORRESPONDENT_BANK.test(n.label) && n.swimlaneId)?.swimlaneId ?? other.swimlaneId ?? foreign.swimlaneId;
        const node: FoFNode = {
          id: freshId(receives ? "beneficiary-us-correspondent" : "sending-us-correspondent", nodes.map((n) => n.id)),
          type: "institution",
          subtype: "correspondent bank",
          label: receives ? "Beneficiary bank's US correspondent" : "Sending bank's US correspondent",
          description: `Holds ${foreign.label}'s USD account and settles over Fedwire or CHIPS for it; ${foreign.label} has no Federal Reserve account.`,
          jurisdiction: "US",
          ...(lane ? { swimlaneId: lane } : {}),
        };
        nodes = [...nodes, node];
        corrId = node.id;
        annotations = addAssumption(
          annotations,
          "us-correspondent-assumption",
          `Assumes ${foreign.label} holds its USD account at a US correspondent bank, which settles over Fedwire for it and ${receives ? "credits" : "debits"} that account by book transfer.`,
        );
      }
      made.set(key, corrId);
    }
    const c = corrId;
    edges = edges.map((x) => (x.id === e.id ? { ...x, [receives ? "target" : "source"]: c } : x));
    const [from, to] = receives ? [c, foreign.id] : [foreign.id, c];
    if (!edges.some((x) => x.source === from && x.target === to && moneyLeg(x))) {
      edges = [
        ...edges,
        {
          id: freshId(`${e.id}-book`, edges.map((x) => x.id)),
          source: from,
          target: to,
          type: "transfer",
          layers: ["money"],
          rail: BOOK,
          currency: e.currency,
          direction: "unidirectional",
          label: receives ? "Credits the respondent's USD account" : "Debits the respondent's USD account",
          ...(e.ordinal !== undefined ? { ordinal: e.ordinal + (receives ? 0.5 : -0.5) } : {}),
        },
      ];
    }
    changed = true;
  }
  return changed ? { ...flow, nodes, edges, ...(annotations ? { annotations } : {}) } : flow;
}

const ONCHAIN_RAIL = /on-?chain|blockchain|bitcoin|\bBTC\b|USDC|USDT|PYUSD|stablecoin|\bERC-?20\b|lightning|ethereum|solana|crypto/i;

/**
 * Miners and validators confirm; the money goes wallet to wallet (bitcoin
 * flagship: the transfer "stopped at" the miners). For a chain node that
 * money reaches but never leaves:
 *  - when a wallet-to-wallet on-chain money leg is already drawn, the legs
 *    into the chain node are the broadcast: messages, not money;
 *  - otherwise, when the chain node passes on to exactly one party, the money
 *    leg goes straight to that party and the chain node keeps a broadcast
 *    message.
 */
export function fixOnchainPath(flow: Flow): Flow {
  let edges = flow.edges;
  let changed = false;
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const isChain = (id: string) => {
    const n = byId.get(id);
    return !!n && isChainNode(n);
  };
  for (const chain of flow.nodes.filter((n) => isChain(n.id))) {
    const moneyIn = edges.filter((e) => e.target === chain.id && moneyLeg(e) && e.type !== "fee");
    const moneyOut = edges.some((e) => e.source === chain.id && moneyLeg(e) && e.type !== "fee");
    if (!moneyIn.length || moneyOut) continue;
    const walletToWallet = edges.some((e) => moneyLeg(e) && ONCHAIN_RAIL.test(e.rail) && !isChain(e.source) && !isChain(e.target) && byId.get(e.source)?.type !== "endpoint");
    const asMessage = (e: Edge): Edge => ({
      ...e,
      type: ["transfer", "funding", "settlement"].includes(e.type) ? "notification" : e.type,
      layers: ["message"],
    });
    if (walletToWallet) {
      const ids = new Set(moneyIn.map((e) => e.id));
      edges = edges.map((e) => (ids.has(e.id) ? asMessage(e) : e));
      changed = true;
      continue;
    }
    const onward = [...new Set(edges.filter((e) => e.source === chain.id && !isChain(e.target)).map((e) => e.target))];
    if (moneyIn.length !== 1 || onward.length !== 1) continue;
    const leg = moneyIn[0];
    const hasBroadcast = edges.some((e) => e.source === leg.source && e.target === chain.id && !moneyLeg(e));
    edges = edges.map((e) => (e.id === leg.id ? { ...e, target: onward[0] } : e));
    if (!hasBroadcast) {
      edges = [
        ...edges,
        {
          id: freshId(`${leg.id}-broadcast`, edges.map((e) => e.id)),
          source: leg.source,
          target: chain.id,
          type: "notification",
          layers: ["message"],
          rail: leg.rail,
          currency: leg.currency,
          direction: "unidirectional",
          label: "Broadcast for confirmation",
          ...(leg.ordinal !== undefined ? { ordinal: leg.ordinal - 0.5 } : {}),
        },
      ];
    }
    changed = true;
  }
  return changed ? { ...flow, edges } : flow;
}

const WALLET_WORD = /\bwallets?\b/i;

/**
 * An orphan holder next to its own wallet (bitcoin flagship: "Payee" with no
 * leg beside "Payee self-custody wallet"). A wallet is its holder's account,
 * not a separate party: each "<holder> ... wallet" node folds into its holder
 * (legs re-pointed, the self-leg dropped, "self-custody wallet" kept in the
 * description). Runs only when a holder is orphaned.
 */
export function foldHolderWallets(flow: Flow): Flow {
  const touched = new Set(flow.edges.flatMap((e) => [e.source, e.target]));
  const holders = flow.nodes.filter((n) => n.type === "endpoint");
  const orphanHolder = holders.some((h) => !touched.has(h.id));
  if (!orphanHolder) return flow;
  const walletOf = new Map<string, FoFNode>();
  for (const w of flow.nodes) {
    if (w.type === "endpoint" || !WALLET_WORD.test(w.label)) continue;
    const owners = holders.filter((h) => new RegExp(`^${h.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}('s)?\\b`, "i").test(w.label.trim()));
    if (owners.length === 1) walletOf.set(w.id, owners[0]);
  }
  // Only fold when it actually connects an orphaned holder.
  if (![...walletOf.values()].some((h) => !touched.has(h.id))) return flow;
  const to = (id: string) => walletOf.get(id)?.id ?? id;
  const edges = flow.edges.map((e) => ({ ...e, source: to(e.source), target: to(e.target) })).filter((e) => e.source !== e.target);
  const nodes = flow.nodes
    .filter((n) => !walletOf.has(n.id))
    .map((n) => {
      const wallets = [...walletOf.entries()].filter(([, h]) => h.id === n.id).map(([id]) => flow.nodes.find((x) => x.id === id)!);
      if (!wallets.length) return n;
      const note = wallets.map((w) => `Holds the funds in the ${w.label.replace(new RegExp(`^${n.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}('s)?\\s*`, "i"), "")}.`).join(" ");
      return { ...n, description: [n.description, note].filter(Boolean).join(" ") };
    });
  const annotations = flow.annotations?.map((a) => (a.targetType === "node" && a.targetId && walletOf.has(a.targetId) ? { ...a, targetId: walletOf.get(a.targetId)!.id } : a));
  return { ...flow, nodes, edges, ...(annotations ? { annotations } : {}) };
}

const MTO = /money transfer operator|remittance (operator|provider|company|app|service)|\bMTO\b|\bWise\b|Remitly|Western Union|transfer operator/i;
const FX_BOX = /\bFX\b|foreign exchange|currency (exchange|conversion)|conversion/i;

/**
 * FX at the operator is the operator (MTO flagship: an orphan "Money transfer
 * operator" beside an "Operator FX" box that carried all its legs). When an
 * MTO is drawn with no leg and a non-bank FX box names the operator, the FX
 * box folds into the operator, so the pay-in account pays the operator, the
 * operator converts, and it funds its payout account.
 */
export function foldOperatorFx(flow: Flow): Flow {
  const touched = new Set(flow.edges.flatMap((e) => [e.source, e.target]));
  const op = flow.nodes.find((n) => n.type !== "endpoint" && n.type !== "treasury" && !touched.has(n.id) && MTO.test(`${n.label} ${n.subtype ?? ""}`) && !/\bbank\b/i.test(n.label));
  if (!op) return flow;
  const fx = flow.nodes.filter(
    (n) => n.id !== op.id && n.type !== "endpoint" && n.type !== "treasury" && touched.has(n.id) && FX_BOX.test(`${n.label} ${n.subtype ?? ""}`) && !/\bbank\b/i.test(n.label) && /operator|MTO|remit|Wise|Remitly/i.test(n.label),
  );
  if (fx.length !== 1) return flow;
  const box = fx[0];
  const edges = flow.edges.map((e) => ({ ...e, source: e.source === box.id ? op.id : e.source, target: e.target === box.id ? op.id : e.target })).filter((e) => e.source !== e.target);
  const nodes = flow.nodes
    .filter((n) => n.id !== box.id)
    .map((n) => (n.id === op.id && box.description && !(n.description ?? "").includes(box.description) ? { ...n, description: [n.description, box.description].filter(Boolean).join(" ") } : n));
  const annotations = flow.annotations?.map((a) => (a.targetType === "node" && a.targetId === box.id ? { ...a, targetId: op.id } : a));
  return { ...flow, nodes, edges, ...(annotations ? { annotations } : {}) };
}

const NET_RAIL = /Faster Payments|\bFPS\b|\bUPI\b|\bACH\b|Nacha|Interac|ACSS|\bAFT\b/i;
const INSTANT_ON_NET_FLOW = /Faster Payments|\bUPI\b|Interac e-Transfer/i;
const INSTANT_WORD = /\binstant|\bseconds?\b|real[- ]time|immediate/i;
const SAYS_NET = /\b(deferred )?(multilateral )?net settlement\b|\bnetted\b|\bsettles? net\b|\bnet positions?\b|\bDNS\b/i;

/**
 * On a rail where the payee is credited in seconds but the banks settle later
 * on a net basis (UPI, Faster Payments), an interbank settlement leg timed
 * "instant" is the payee's credit time, not settlement (MTO beginner: "Local
 * INR settlement" over UPI timed instant). Its timing says so instead.
 */
export function fixInstantNetTiming(flow: Flow): Flow {
  const rails = [flow.metadata.title, ...flow.metadata.primaryRails, ...flow.edges.map((e) => e.rail)].join(" ");
  if (!INSTANT_ON_NET_FLOW.test(rails)) return flow;
  let changed = false;
  const edges = flow.edges.map((e) => {
    const settles = e.type === "settlement" || e.layers?.includes("settlement");
    if (!settles || !NET_RAIL.test(e.rail) || !e.timing || !INSTANT_WORD.test(e.timing)) return e;
    if (SAYS_NET.test([e.rail, e.label, e.description, e.timing].filter(Boolean).join(" "))) return e;
    changed = true;
    return { ...e, timing: "Deferred net settlement between the banks, after the payee is credited" };
  });
  return changed ? { ...flow, edges } : flow;
}

/**
 * 2026-09-27 polish review: a card clearing (presentment) leg drawn from the
 * issuer to the network ("Clearing record: Barclays -> Visa") is flipped to
 * run network -> issuer, which is how clearing flows (acquirer -> network ->
 * issuer). Only when that leg is not already drawn the right way round; a
 * description that narrates the old direction is replaced. Anything else
 * stays with the repair round and the "Check this" flag.
 */
export function fixClearingDirection(flow: Flow): Flow {
  const reversed = new Set(reversedCardClearing(flow).map((e) => e.id));
  if (!reversed.size) return flow;
  let changed = false;
  const edges = flow.edges.map((e) => {
    if (!reversed.has(e.id)) return e;
    const twin = flow.edges.some((x) => x.id !== e.id && x.source === e.target && x.target === e.source && edgeMoves(x) === "message" && (x.type === "clearing" || /clear|present/i.test(x.label ?? "")));
    if (twin) return e;
    changed = true;
    const narrates = /\b(issuer|issuing bank|sends?|submits?|presents?|to (the )?(network|visa|mastercard))\b/i.test(e.description ?? "");
    return {
      ...e,
      source: e.target,
      target: e.source,
      ...(narrates ? { description: "The network passes the acquirer's clearing record to the issuer, which posts the purchase to the cardholder's account." } : {}),
    };
  });
  return changed ? { ...flow, edges } : flow;
}

/** The final-review repairs, in order. */
export function fixFinalReview(flow: Flow): Flow {
  return fixClearingDirection(fixInstantNetTiming(foldOperatorFx(foldHolderWallets(fixOnchainPath(fixForeignBankAtFed(fixProcessorAtCentralBank(flow)))))));
}

// ---------------------------------------------------------------------------
// 2026-09-27 week-one accuracy (release gate): deterministic repairs for the
// misses the one repair round kept leaving. Same posture as the final-review
// repairs above: only the recognisable shape, the same object back when
// nothing applies, and curated templates are never touched.
// ---------------------------------------------------------------------------

const INTERCHANGE_SCHEME = /\bVisa\b|VisaNet|Mastercard|Banknet|Maestro|\bcard (network|scheme)\b/i;
/** Card programs with no open-loop interchange: Interac Debit, three-party
 *  Amex / Discover, closed-loop and stored-value programs. */
const NO_INTERCHANGE = /Interac|American Express|\bAmex\b|\bDiscover\b|closed[- ]loop|private[- ]label|\bPLCC\b|stored[- ]value/i;
const ACQUIRER_ROLE = /acquir|merchant'?s bank|merchant bank/i;
const MERCHANT_ROLE = /\b(merchant|store|shop|retailer|restaurant|caf[eé]|seller)\b/i;
const HOLDER_ROLE = /card ?holder|customer|consumer|shopper|buyer|\byou\b/i;
const isExceptionLeg = (e: Edge) => e.type === "refund" || e.type === "chargeback" || !!e.layers?.includes("exception");
const settlesMoney = (e: Edge) => (e.type === "settlement" || !!e.layers?.includes("settlement")) && moneyLeg(e);
const notesOn = (flow: Flow, id: string) =>
  (flow.annotations ?? []).filter((a) => a.targetType === "edge" && a.targetId === id).map((a) => a.text);

/** An open-loop (Visa / Mastercard four-party) card flow with an authorization phase. */
function openLoopCard(flow: Flow): boolean {
  const drawn = join(flow.metadata.title, ...flow.metadata.primaryRails, ...flow.edges.map((e) => e.rail), ...flow.nodes.map((n) => n.label));
  const whole = join(drawn, flow.metadata.description, ...(flow.metadata.tags ?? []));
  return INTERCHANGE_SCHEME.test(drawn) && !NO_INTERCHANGE.test(whole) && flow.edges.some((e) => e.type === "authorization");
}

/** The one acquirer of a card flow (never its settlement bank), or undefined. */
function soleAcquirer(flow: Flow): FoFNode | undefined {
  const found = flow.nodes.filter(
    (n) => (n.type === "institution" || n.type === "intermediary") && ACQUIRER_ROLE.test(join(n.label, n.subtype)) && !/settlement/i.test(n.label) && !isCardSwitch(n),
  );
  return found.length === 1 ? found[0] : undefined;
}

/** The one issuer of a card flow (never its settlement bank), or undefined. */
function soleIssuer(flow: Flow): FoFNode | undefined {
  const ids = cardIssuers(flow);
  const found = flow.nodes.filter((n) => ids.has(n.id) && !/settlement/i.test(n.label));
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Interchange never reaches the issuer (gate: cards-visa-beginner,
 * edit-debit-card). Interchange runs acquirer -> issuer, netted inside scheme
 * settlement. A beginner flow may fold it into the settlement leg, but only
 * when that leg (or its note) says "net of interchange". Otherwise the netted
 * leg is added: type interchange (drawn as "netted", never a second
 * payment), acquirer -> issuer, next to the issuer's settlement leg. An
 * interchange leg drawn issuer -> acquirer is turned round. When a note says
 * interchange is not drawn, the settlement leg says "net of interchange"
 * instead, so the note stays true.
 */
export function fixCardInterchange(flow: Flow): Flow {
  if (!openLoopCard(flow)) return flow;
  const issuer = soleIssuer(flow);
  const acquirer = soleAcquirer(flow);
  if (!issuer || !acquirer) return flow;
  const edges = flow.edges.map((e) =>
    e.type === "interchange" && e.source === issuer.id && e.target === acquirer.id ? { ...e, source: acquirer.id, target: issuer.id } : e,
  );
  const turned = edges.some((e, i) => e !== flow.edges[i]);
  if (edges.some((e) => e.type === "interchange")) return turned ? { ...flow, edges } : flow;
  // Only a flow that talks about interchange, or a four-party credit card
  // purchase, owes the leg (a simplified sponsor-debit or payfac view may
  // leave it out, as the curated templates do).
  const says = join(
    flow.metadata.title,
    flow.metadata.description,
    flow.metadata.narrative,
    ...(flow.metadata.tags ?? []),
    ...flow.nodes.map((n) => join(n.label, n.description)),
    ...flow.edges.map((e) => join(e.label, e.description)),
    ...(flow.annotations ?? []).map((a) => a.text),
  );
  if (!/\binterchange\b|\bcredit card\b|four[- ]party/i.test(says)) return flow;
  const settlement = edges.filter(settlesMoney);
  if (!settlement.length) return flow;
  if (settlement.some((e) => NET_OF_INTERCHANGE.test(join(e.label, e.description, ...notesOn(flow, e.id))))) return flow;
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const issuerSide =
    settlement.find((e) => [e.source, e.target].some((id) => id === issuer.id || /\bissu(er|ing)\b/i.test(byId.get(id)?.label ?? ""))) ?? settlement[0];
  const leg: Edge = {
    id: freshId("interchange", edges.map((e) => e.id)),
    source: acquirer.id,
    target: issuer.id,
    type: "interchange",
    layers: ["money"],
    rail: issuerSide.rail,
    currency: issuerSide.currency,
    direction: "unidirectional",
    emphasis: "secondary",
    label: "Interchange (netted in settlement)",
    description:
      "The acquirer's side pays interchange to the issuer inside the scheme's net settlement: the issuer settles the purchase net of it, so it is never a separate payment.",
    ...(issuerSide.timing ? { timing: issuerSide.timing } : {}),
    ...(issuerSide.ordinal !== undefined ? { ordinal: issuerSide.ordinal + 0.5 } : {}),
  };
  const withLeg: Flow = { ...flow, edges: [...edges, leg] };
  const contradicts = (flow.annotations ?? []).some((a) => drawnContradictions(withLeg, a.text ?? "").some((c) => c.topic === "interchange"));
  if (!contradicts) return withLeg;
  return {
    ...flow,
    edges: edges.map((e) =>
      e.id === issuerSide.id ? { ...e, description: join(e.description, "The amount is net of interchange, which the issuer keeps.") } : e,
    ),
  };
}

/**
 * The merchant is never paid (gate: cards-chargeback-beginner, where the
 * repair round tried and failed). The acquirer funding the merchant, net of
 * the merchant discount, is always drawn on a card flow; on a dispute flow it
 * is the original sale, drawn first. Only with exactly one acquirer.
 */
export function fixMerchantFunding(flow: Flow): Flow {
  const unpaid = checkTraps(flow)
    .filter((v) => v.trap === "merchant-unfunded" && v.targetId)
    .map((v) => v.targetId as string);
  if (!unpaid.length) return flow;
  const acquirer = soleAcquirer(flow);
  if (!acquirer) return flow;
  const dispute = flow.edges.some(isExceptionLeg);
  const currency = flow.edges.find((e) => moneyLeg(e))?.currency ?? flow.edges[0]?.currency ?? "USD";
  const forward = flow.edges.filter((e) => !isExceptionLeg(e) && e.ordinal !== undefined).map((e) => e.ordinal as number);
  const ordinals = flow.edges.filter((e) => e.ordinal !== undefined).map((e) => e.ordinal as number);
  const ordinal = dispute
    ? (ordinals.length ? Math.min(...ordinals) : 1) - 0.5
    : forward.length
      ? Math.max(...forward) + 0.5
      : undefined;
  let edges = flow.edges;
  for (const m of unpaid) {
    edges = [
      ...edges,
      {
        id: freshId("merchant-funding", edges.map((e) => e.id)),
        source: acquirer.id,
        target: m,
        type: "funding",
        layers: ["money"],
        rail: BOOK,
        currency,
        direction: "unidirectional",
        label: dispute ? "Original sale funded, net of merchant discount" : "Merchant funded net of merchant discount",
        description: dispute
          ? "Before the dispute, the acquirer paid the merchant for the sale out of settlement, net of its merchant discount fee."
          : "The acquirer pays the merchant out of settlement, net of its merchant discount fee, without waiting for the cardholder.",
        timing: "T+1 to T+2",
        ...(ordinal !== undefined ? { ordinal } : {}),
      },
    ];
  }
  return { ...flow, edges };
}

const SETTLEMENT_VENUE = /\bLynx\b|Fedwire|FedNow|\bRTGS\b|\bCHAPS\b|\bT2\b|TARGET|\bTIPS\b|\bSPI\b|\bCHIPS\b|settlement|central bank|reserve account|master account/i;

/**
 * The receiving bank credits the payee but nothing reaches it, while the
 * payment stops at a settlement system (gate: ca-lynx-wire-expert, a Lynx
 * wire into "Lynx" and no leg out). When exactly one bank is unfunded and
 * exactly one settlement venue takes the payment in and sends nothing on,
 * the payment continues from that venue into the bank, on the same rail.
 */
export function fixReceivingBankUnfunded(flow: Flow): Flow {
  const banks = checkTraps(flow)
    .filter((v) => v.trap === "receiving-bank-unfunded" && v.targetId)
    .map((v) => v.targetId as string);
  if (banks.length !== 1) return flow;
  const bank = flow.nodes.find((n) => n.id === banks[0]);
  if (!bank) return flow;
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const inLeg = (v: FoFNode) =>
    flow.edges.find(
      (e) =>
        e.target === v.id &&
        moneyLeg(e) &&
        e.type !== "fee" &&
        e.type !== "interchange" &&
        !isExceptionLeg(e) &&
        byId.get(e.source)?.type === "institution" &&
        (settlesMoney(e) || SETTLEMENT_VENUE.test(join(v.label, v.subtype))),
    );
  const venues = flow.nodes.filter(
    (v) =>
      v.type !== "endpoint" &&
      v.id !== bank.id &&
      !isMessagingOnlyNode(v) &&
      !isPrivateOperatorNode(v) &&
      !flow.edges.some((e) => e.source === v.id) &&
      !!inLeg(v),
  );
  if (venues.length !== 1) return flow;
  const venue = venues[0];
  const from = inLeg(venue) as Edge;
  const onward: Edge = {
    id: freshId(`${from.id}-onward`, flow.edges.map((e) => e.id)),
    source: venue.id,
    target: bank.id,
    type: from.type,
    ...(from.layers ? { layers: from.layers } : {}),
    rail: from.rail,
    currency: from.currency,
    direction: "unidirectional",
    label: `${bank.label} credited`,
    description: `${venue.label} settles the payment into ${bank.label}, which then credits its customer.`,
    ...(from.timing ? { timing: from.timing } : {}),
    ...(from.messageStandard ? { messageStandard: from.messageStandard } : {}),
    ...(from.amount ? { amount: from.amount } : {}),
    ...(from.ordinal !== undefined ? { ordinal: from.ordinal + 0.5 } : {}),
  };
  return { ...flow, edges: [...flow.edges, onward] };
}

/**
 * A card flow's cardholder drawn with no leg (gate: gen-neobank-sponsor, the
 * authorization starting at the merchant). The purchase starts with the
 * cardholder paying by card at the merchant: that message leg is added.
 */
export function connectOrphanCardholder(flow: Flow): Flow {
  const auth = flow.edges.filter((e) => e.type === "authorization" && !isExceptionLeg(e));
  if (!auth.length || !INTERCHANGE_SCHEME.test(join(...flow.edges.map((e) => e.rail), ...flow.nodes.map((n) => n.label)))) return flow;
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const holders = checkTraps(flow)
    .filter((v) => v.trap === "orphan-node" && v.targetId)
    .map((v) => byId.get(v.targetId as string))
    .filter((n): n is FoFNode => !!n && n.type === "endpoint" && HOLDER_ROLE.test(join(n.label, n.subtype)) && !MERCHANT_ROLE.test(n.label));
  const merchants = flow.nodes.filter((n) => n.type === "endpoint" && MERCHANT_ROLE.test(join(n.label, n.subtype)));
  if (holders.length !== 1 || merchants.length !== 1) return flow;
  const first = [...auth].sort((a, b) => (a.ordinal ?? Infinity) - (b.ordinal ?? Infinity))[0];
  const leg: Edge = {
    id: freshId("card-presented", flow.edges.map((e) => e.id)),
    source: holders[0].id,
    target: merchants[0].id,
    type: "authorization",
    layers: ["message"],
    rail: first.rail,
    currency: first.currency,
    direction: "unidirectional",
    label: "Pays by card",
    description: "The cardholder presents the card (or its details online) at checkout, which starts the authorization.",
    ...(first.ordinal !== undefined ? { ordinal: first.ordinal - 0.5 } : {}),
  };
  return { ...flow, edges: [...flow.edges, leg] };
}

const FBO_ACCOUNT = /\bFBO\b|for[- ]benefit[- ]of|pooled (custodial|customer|program)|custodial (deposit )?account/i;
export const PASS_THROUGH_NOTE =
  "FDIC pass-through insurance can cover each customer's share of this pooled account, up to the insurance limit, only if the account is titled for the customers' benefit and the records show who owns what. It protects against the bank failing, not the fintech.";

/**
 * A US sponsor-bank flow with a pooled FBO / custodial account never leaves
 * out where FDIC pass-through applies (gate: us-sponsor-beginner). When
 * nothing on the canvas mentions pass-through, a regulatory footnote on the
 * FBO account says it, with its conditions.
 */
export function ensurePassThroughNote(flow: Flow): Flow {
  const fbo = flow.nodes.find((n) => n.type !== "endpoint" && (FBO_ACCOUNT.test(join(n.label, n.subtype)) || n.custody?.kind === "fbo-custodial"));
  if (!fbo) return flow;
  const all = join(
    flow.metadata.title,
    flow.metadata.description,
    flow.metadata.narrative,
    ...flow.nodes.map((n) => join(n.label, n.description, n.custody?.protection)),
    ...flow.edges.map((e) => join(e.label, e.description)),
    ...(flow.annotations ?? []).map((a) => a.text),
  );
  const us = flow.metadata.jurisdiction.includes("US") || fbo.jurisdiction === "US" || /\bFDIC\b|\bACH\b|Fedwire|FedNow|Federal Reserve/i.test(all);
  // A bank-sponsored program (fintech, neobank, BaaS). Never a crypto
  // exchange's omnibus account: what its customers hold there is a separate
  // question the flow must answer itself.
  const program = /sponsor bank|partner bank|program manager|fintech|neobank|\bBaaS\b/i.test(all);
  if (!us || !program || cryptoRailKind(flow) || /crypto|bitcoin|stablecoin|\bexchange\b/i.test(all) || /pass[- ]?through/i.test(all)) return flow;
  const list = flow.annotations ?? [];
  return {
    ...flow,
    annotations: [
      ...list,
      { id: freshId("fdic-pass-through", list.map((a) => a.id)), type: "regulatory_footnote", targetType: "node", targetId: fbo.id, text: PASS_THROUGH_NOTE },
    ],
  };
}

/**
 * An edit that removed exactly one party of a kind and added exactly one of
 * the same kind replaced it (gate: edit-debit-card swapped "settlement" for a
 * new "visa-settlement" box). The newcomer takes the old id, as the edit
 * contract asks ("preserve existing ids"), so the rest of the canvas, notes
 * and follow-ups that point at it keep working.
 */
export function restoreReplacedIds(flow: Flow, before: Flow): Flow {
  const had = new Set(before.nodes.map((n) => n.id));
  const has = new Set(flow.nodes.map((n) => n.id));
  const renames = new Map<string, string>();
  for (const type of ["endpoint", "institution", "intermediary", "treasury"] as const) {
    const removed = before.nodes.filter((n) => n.type === type && !has.has(n.id));
    const added = flow.nodes.filter((n) => n.type === type && !had.has(n.id));
    if (removed.length === 1 && added.length === 1) renames.set(added[0].id, removed[0].id);
  }
  if (!renames.size) return flow;
  const r = (id: string) => renames.get(id) ?? id;
  return {
    ...flow,
    nodes: flow.nodes.map((n) => (renames.has(n.id) ? { ...n, id: r(n.id) } : n)),
    edges: flow.edges.map((e) => (renames.has(e.source) || renames.has(e.target) ? { ...e, source: r(e.source), target: r(e.target) } : e)),
    ...(flow.annotations
      ? { annotations: flow.annotations.map((a) => (a.targetType === "node" && a.targetId && renames.has(a.targetId) ? { ...a, targetId: r(a.targetId) } : a)) }
      : {}),
  };
}

/** The week-one repairs for a fresh build, in order. */
export function fixWeekOne(flow: Flow): Flow {
  return ensurePassThroughNote(fixCardInterchange(fixMerchantFunding(connectOrphanCardholder(fixReceivingBankUnfunded(flow)))));
}

const INTERBANK_RAIL = /\b(Lynx|ACSS|AFT|Fedwire|CHIPS|FedNow|RTP|ACH|SWIFT|TARGET2|T2|TIPS|CHAPS|SPEI|SPI|UPI|Pix|Faster Payments|FPS|SEPA|Interac|e-?Transfer|Payments Canada)\b/i;

/**
 * An edit that collapses two banks into one (gate: edit-on-us, "what if both
 * people bank at the same bank?"). When one bank holds both accounts, the
 * payment settles as a book transfer on that bank's own ledger: the
 * interbank settlement legs come off (their venue then goes as an orphan),
 * and the payee's credit is the one money leg labelled "Book transfer (same
 * bank)", with no interbank rail. The primary rails stop naming a rail no
 * leg uses any more.
 */
export function fixOnUsEdit(flow: Flow, before: Flow): Flow {
  if (depositBanks(before).length < 2) return flow;
  const now = depositBanks(flow);
  if (now.length !== 1) return flow;
  const bank = now[0];
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const isEnd = (id: string) => byId.get(id)?.type === "endpoint";
  const interbank = new Set(
    flow.edges.filter((e) => (e.type === "settlement" || e.layers?.includes("settlement")) && !isEnd(e.source) && !isEnd(e.target)).map((e) => e.id),
  );
  let edges = flow.edges.filter((e) => !interbank.has(e.id));
  const principal = (e: Edge) => moneyLeg(e) && e.type !== "fee" && e.type !== "interchange" && !isExceptionLeg(e);
  const booked = edges.some((e) => principal(e) && (e.source === bank.id || e.target === bank.id) && SAME_BANK_BOOK.test(join(e.rail, e.label, e.description)));
  if (!booked) {
    const credits = edges.filter((e) => principal(e) && e.source === bank.id && isEnd(e.target));
    const BOOK_TEXT = "The bank debits the payer's account and credits the payee's on its own ledger; no money moves between banks, so there is no interbank settlement.";
    if (credits.length === 1) {
      const c = credits[0];
      edges = edges.map((e) =>
        e.id === c.id
          ? { ...e, label: "Book transfer (same bank)", rail: INTERBANK_RAIL.test(e.rail) ? BOOK : e.rail, description: e.description ?? BOOK_TEXT }
          : e,
      );
    } else if (!credits.length) {
      const beforeById = new Map(before.nodes.map((n) => [n.id, n]));
      const credited = before.edges.find(
        (e) => principal(e) && beforeById.get(e.source)?.type === "institution" && beforeById.get(e.target)?.type === "endpoint" && isEnd(e.target),
      );
      if (credited) {
        edges = [
          ...edges,
          {
            id: freshId("book-transfer", edges.map((e) => e.id)),
            source: bank.id,
            target: credited.target,
            type: "transfer",
            layers: ["money"],
            rail: BOOK,
            currency: credited.currency,
            direction: "unidirectional",
            label: "Book transfer (same bank)",
            description: BOOK_TEXT,
            ...(credited.ordinal !== undefined ? { ordinal: credited.ordinal } : {}),
          },
        ];
      }
    }
  }
  if (edges.length === flow.edges.length && edges.every((e, i) => e === flow.edges[i])) return flow;
  const drawnRails = edges.map((e) => e.rail).join(" \n ");
  const primaryRails = flow.metadata.primaryRails.filter((r) => {
    const named = r.match(RAIL_NAMES) ?? [];
    return !named.length || named.some((x) => new RegExp(`\\b${x}\\b`, "i").test(drawnRails));
  });
  const annotations = flow.annotations?.filter((a) => !(a.targetType === "edge" && a.targetId && interbank.has(a.targetId)));
  return {
    ...flow,
    metadata: { ...flow.metadata, primaryRails: primaryRails.length ? primaryRails : flow.metadata.primaryRails },
    edges,
    ...(annotations ? { annotations } : {}),
  };
}

// ---------------------------------------------------------------------------
// 2026-10-01 depth review: three deterministic repairs. Same posture as the
// week-one repairs: only the recognisable shape, the same object back when
// nothing applies.
// ---------------------------------------------------------------------------

/** A CAD settlement venue named for its operator (or Lynx's former name). An
 *  ACSS-railed net settlement leg is left alone: the reviewed ACSS template
 *  draws it that way, and the e-Transfer case is fixed in fixGeneratedFlow. */
const PAYMENTS_CANADA_RAIL = /^\s*(Payments Canada|Paiements Canada|LVTS)\s*(\(.*\))?\s*$/i;
const PAYMENTS_CANADA_VENUE = /^\s*(Payments Canada|Paiements Canada)(\s*(\/|-)?\s*(ACSS|settlement( systems?)?|ACSS settlement))?\s*$/i;
export const LYNX_VENUE_LABEL = "Lynx (settlement accounts at the Bank of Canada)";

/**
 * Bank of Canada settlement is Lynx, not "Payments Canada" (recurring slip in
 * live flows). Payments Canada operates Lynx and ACSS; the Bank of Canada
 * holds the settlement accounts; every CAD interbank money settlement in
 * those accounts runs over Lynx (gross for a Lynx payment, the net positions
 * of ACSS and Interac otherwise). So a CAD money settlement leg between two
 * institutions railed "Payments Canada" (or "LVTS") is re-railed "Lynx", and
 * a venue box named only for Payments Canada that those legs settle into
 * becomes the Lynx venue. Clearing and message legs keep their rail.
 */
export function fixLynxVenue(flow: Flow): Flow {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const interbank = (e: Edge) => byId.get(e.source)?.type !== "endpoint" && byId.get(e.target)?.type !== "endpoint";
  const isCadSettlement = (e: Edge) => e.currency === "CAD" && settlesMoney(e) && !isExceptionLeg(e) && interbank(e);
  const edges = flow.edges.map((e) => (isCadSettlement(e) && PAYMENTS_CANADA_RAIL.test(e.rail) ? { ...e, rail: "Lynx" } : e));
  const venues = new Set(
    flow.nodes
      .filter((n) => n.type !== "endpoint" && PAYMENTS_CANADA_VENUE.test(n.label) && edges.some((e) => isCadSettlement(e) && (e.source === n.id || e.target === n.id)))
      .map((n) => n.id),
  );
  const edgesChanged = edges.some((e, i) => e !== flow.edges[i]);
  if (!edgesChanged && !venues.size) return flow;
  return {
    ...flow,
    nodes: venues.size ? flow.nodes.map((n) => (venues.has(n.id) ? { ...n, label: LYNX_VENUE_LABEL } : n)) : flow.nodes,
    edges,
  };
}

/** A leg that reads as paying the merchant its proceeds. */
const MERCHANT_FUNDING_TEXT =
  /\bmerchant\b[^.;]{0,30}\b(fund\w*|paid|pay\w*|payouts?|proceeds|credit\w*|settle\w*)\b|\b(fund\w*|pay\w*|credit\w*)\b[^.;]{0,15}\bmerchant\b|net of (the )?(merchant )?discount|merchant discount/i;
/** Intermediaries that legitimately hold merchant funds (a payfac or PSP pays
 *  its sub-merchants), so a relay through them is not a duplicate. */
const HOLDS_MERCHANT_FUNDS = /\bPSP\b|payfac|payment facilitator|aggregator|marketplace|\bStripe\b|\bSquare\b|\bAdyen\b|PayPal/i;
const PLAIN_PROCESSOR = /processor|gateway/i;

/**
 * The merchant is funded once (Rain prepaid flow: "Merchant proceeds" from
 * the acquirer to its processor, then "Merchant credited" from the processor
 * to the merchant, each net of the merchant discount). The acquirer funds the
 * merchant once, net of the merchant discount. Two shapes are folded into one
 * leg, the first by the acquirer:
 *  - parallel: the merchant receives two or more forward payout legs (the
 *    acquirer's is kept; a relay left feeding only the dropped payout loses
 *    that feed too);
 *  - relay: acquirer -> plain processor or gateway -> merchant, where both
 *    legs read as the merchant's payout and the processor does nothing else
 *    with money. A PSP or payfac that holds merchant funds is left alone.
 * Only with exactly one acquirer. Message legs to the processor are kept.
 */
export function fixDuplicateMerchantFunding(flow: Flow): Flow {
  const acquirer = soleAcquirer(flow);
  if (!acquirer) return flow;
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const payout = (e: Edge) => moneyLeg(e) && !isExceptionLeg(e) && e.type !== "fee" && e.type !== "interchange";
  const reads = (e: Edge) => e.type === "funding" || MERCHANT_FUNDING_TEXT.test(join(e.label, e.description));
  const merchants = flow.nodes.filter((n) => n.type === "endpoint" && MERCHANT_ROLE.test(join(n.label, n.subtype)));
  const drop = new Set<string>();
  const reroute = new Map<string, string>();
  for (const m of merchants) {
    const into = flow.edges.filter((e) => e.target === m.id && payout(e) && reads(e));
    if (into.length >= 2) {
      const keep = into.find((e) => e.source === acquirer.id) ?? [...into].sort((a, b) => (a.ordinal ?? Infinity) - (b.ordinal ?? Infinity))[0];
      for (const e of into) {
        if (e === keep) continue;
        drop.add(e.id);
        const relayOut = flow.edges.filter((x) => x.source === e.source && payout(x));
        const relay = byId.get(e.source);
        if (relay && relay.id !== acquirer.id && relay.type === "intermediary" && relayOut.length === 1) {
          for (const x of flow.edges) if (x.target === relay.id && x.source === keep.source && payout(x) && x.type === "funding") drop.add(x.id);
        }
      }
      continue;
    }
    if (into.length !== 1) continue;
    const last = into[0];
    const relay = byId.get(last.source);
    if (!relay || relay.id === acquirer.id || relay.type === "endpoint" || relay.type === "treasury") continue;
    if (!PLAIN_PROCESSOR.test(join(relay.label, relay.subtype)) || HOLDS_MERCHANT_FUNDS.test(join(relay.label, relay.subtype, relay.description))) continue;
    if (ACQUIRER_ROLE.test(join(relay.label, relay.subtype))) continue;
    const feeds = flow.edges.filter((e) => e.target === relay.id && payout(e));
    const outs = flow.edges.filter((e) => e.source === relay.id && payout(e));
    if (feeds.length !== 1 || outs.length !== 1 || feeds[0].source !== acquirer.id || !reads(feeds[0])) continue;
    drop.add(feeds[0].id);
    reroute.set(last.id, acquirer.id);
  }
  if (!drop.size && !reroute.size) return flow;
  const edges = flow.edges
    .filter((e) => !drop.has(e.id))
    .map((e) => {
      const src = reroute.get(e.id);
      if (!src) return e;
      const fed = flow.edges.find((x) => x.target === e.source && x.source === src && drop.has(x.id));
      const ordinal = [e.ordinal, fed?.ordinal].filter((o): o is number => typeof o === "number");
      return {
        ...e,
        source: src,
        ...(ordinal.length ? { ordinal: Math.min(...ordinal) } : {}),
        ...(!/net of/i.test(join(e.label, e.description)) ? { description: join(e.description, "The acquirer pays the merchant net of its merchant discount fee.") } : {}),
      };
    });
  const annotations = flow.annotations?.filter((a) => !(a.targetType === "edge" && a.targetId && drop.has(a.targetId)));
  return { ...flow, edges, ...(annotations ? { annotations } : {}) };
}

/** What a messaging operator or card-network switch holds: nothing. */
export const SWITCH_CUSTODY_HOLDER = "No funds (routes messages only)";
/** Filler the model writes into custody fields it cannot answer. */
const CUSTODY_FILLER = /^\s*(n\/?a|not (specified|applicable|known|stated)|none( specified)?|unspecified|unknown|tbd|-+)?\s*\.?\s*$/i;
const CUSTODY_TEXT = ["holder", "beneficiary", "atRisk", "finality", "protection"] as const;

/** A switch that never holds the money: a messaging-only operator (Interac,
 *  SWIFT, NPCI) or a four-party card network's switch (Visa, Mastercard).
 *  Three-party networks (Amex, Discover) issue and acquire, so they are not. */
export function isFundlessSwitch(n: FoFNode): boolean {
  return isMessagingOnlyNode(n) || (isCardSwitch(n) && !/american express|\bamex\b|discover|unionpay|\bjcb\b|rupay/i.test(n.label));
}

/**
 * Custody backstop for the one certain case. A network or switch never holds
 * funds, so custody the model authored on one is replaced by exactly that
 * (live flows gave Visa and Interac a "bank-owned" or "omnibus" account). Elsewhere, filler
 * the model wrote into a field it could not answer ("Not specified", "N/A",
 * "") comes off; a block that was all filler goes, kind and money-kind
 * included, so the canvas shows the honest "custody: not specified". Real
 * authored claims are never touched.
 */
export function fixSwitchCustody(flow: Flow): Flow {
  let changed = false;
  const nodes = flow.nodes.map((n) => {
    if (isFundlessSwitch(n)) {
      const c = n.custody;
      // Only a block the model authored is corrected; a switch with none
      // stays as drawn (custody plates render on treasury nodes only).
      if (!c || (c.holder === SWITCH_CUSTODY_HOLDER && Object.keys(c).length === 1)) return n;
      changed = true;
      return { ...n, custody: { holder: SWITCH_CUSTODY_HOLDER } };
    }
    const c = n.custody;
    if (!c) return n;
    const filler = CUSTODY_TEXT.filter((k) => typeof c[k] === "string" && CUSTODY_FILLER.test(c[k] as string));
    if (!filler.length) return n;
    changed = true;
    const next = { ...c };
    for (const k of filler) delete next[k];
    if (!CUSTODY_TEXT.some((k) => typeof next[k] === "string")) {
      const rest = { ...n };
      delete rest.custody;
      return rest;
    }
    return { ...n, custody: next };
  });
  return changed ? { ...flow, nodes } : flow;
}

/** A hand edit (ElementEditor, add party, connect) is the user's fact. */
export const isUserEdited = (x: { metadata?: Record<string, unknown> }) => x.metadata?.provenance === "user-edited";

const norm = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/[\u2018\u2019']/g, "").replace(/\s+/g, " ").trim() : "");

/**
 * Copy-pasted custody (2026-10-01 audit, live prepaid run 145): the model
 * gave Visa, the acquirer, both processors and both settlement banks the same
 * FBO block ("Sponsor bank" holds it for the program's customers), so the
 * "Where it sits" lens showed Visa holding the FBO. When one custody claim
 * (same holder and kind) sits on more than one node, it stays
 * only on the node that holds it: the party named as its holder, or the
 * account at that holder ("FBO account at sponsor bank"). The rest are
 * cleared, which shows the honest "custody: not specified". With no holder
 * on the canvas the claim stays where it is (nothing to prefer). Hand-edited
 * nodes are never touched.
 */
export function fixCopiedCustody(flow: Flow): Flow {
  const groups = new Map<string, FoFNode[]>();
  for (const n of flow.nodes) {
    const c = n.custody;
    if (!c || !norm(c.holder) || isUserEdited(n)) continue;
    const key = [norm(c.holder), c.kind ?? ""].join("|");
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const clear = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const holder = norm(group[0].custody?.holder);
    const owners = group.filter((n) => {
      const label = norm(n.label);
      return label === holder || label.includes(holder) || (label.length > 4 && holder.includes(label));
    });
    if (!owners.length) continue;
    for (const n of group) if (!owners.includes(n)) clear.add(n.id);
  }
  if (!clear.size) return flow;
  return {
    ...flow,
    nodes: flow.nodes.map((n) => {
      if (!clear.has(n.id)) return n;
      const rest = { ...n };
      delete rest.custody;
      return rest;
    }),
  };
}

/** A hedge with no object: "service-dependent", a bare "varies" or
 *  "depends", "bank processing". "Varies by settlement service" says on what. */
const TIMING_HEDGE = /\b(service|currency|bank|program|issuer|scheme|network)(\s+and\s+\w+)?[- ]dependent\b|\bdepend(s|ing)?\b(?!\s+on\b)|\bvar(y|ies)\b(?!\s+(by|with|on|across|between)\b)|^\s*bank processing\s*$/i;

/**
 * A timing is a time or blank (2026-10-01 audit: "Clearing cycle;
 * service-dependent", "Visa service-dependent settlement schedule"). Clauses
 * that only hedge come off; a timing left with nothing is removed. Hand-edited
 * legs are never touched.
 */
export function fixHedgedTiming(flow: Flow): Flow {
  let changed = false;
  const edges = flow.edges.map((e) => {
    if (!e.timing || isUserEdited(e) || !TIMING_HEDGE.test(e.timing)) return e;
    const kept = e.timing.split(/\s*[;,]\s*/).filter((c) => c.trim() && !TIMING_HEDGE.test(c)).join(", ").trim();
    changed = true;
    if (kept) return { ...e, timing: kept };
    const rest = { ...e };
    delete rest.timing;
    return rest;
  });
  return changed ? { ...flow, edges } : flow;
}

/** The depth-review repairs for a fresh build, in order. */
export function fixDepth(flow: Flow): Flow {
  return fixHedgedTiming(fixSwitchCustody(fixCopiedCustody(fixDuplicateMerchantFunding(fixLynxVenue(flow)))));
}
