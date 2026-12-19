/**
 * Live behaviour check: the product's signature behaviours, end to end. REAL
 * API SPEND (roughly 1 to 2 cents a prompt), so it is NOT part of `pnpm test`
 * or CI. Run it after a prompt, premise or search change, before a release.
 *
 *   export $(grep -v '^#' ~/.hermes/.env | grep OPENROUTER_API_KEY)
 *   pnpm behaviour                      (all prompts, $0.25 cap)
 *   pnpm behaviour -- --cap 0.30        (raise the hard spend cap)
 *   pnpm behaviour -- --only kenya      (substring filter on prompt ids; own file)
 *
 * The key comes from the environment only (OPENAI_API_KEY, or
 * OPENROUTER_API_KEY copied into it) and is never printed; anything written
 * out has `sk-or-...` redacted.
 *
 * Each prompt runs once through the real agent path (runAgent: scope gate,
 * premise and walkthrough cues, gated web search, repair round, reply
 * hygiene, the empty-prose fallback), the same path scripts/bench-web-search.ts
 * uses. The assertions are deliberately simple and deterministic: regexes on
 * the reply, the drawn flow and the run diagnostics. A WARN is a known soft
 * spot and does not fail the run. Since 2026-10-06 (principle 11) the
 * remittance, e-Transfer, card-tap and ACH payroll cases also assert the one
 * key mechanism on the canvas (a settlement-layer leg; the prefunding leg for
 * the remittance; custody where the knowledge base makes it certain), a
 * deeper layer offered as a chip, and the All view to open on.
 *
 * Output: a plain-English pass/fail table, the total spend, and
 * eval-results/behaviour-<date>.json (gitignored: real prompts and replies).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "../src/lib/agent/run";
import { estimateUsd, realUsdOf } from "../src/lib/agent/cost";
import { newRunAccounting, type AgentRequest, type Capability, type HistoryTurn, type StreamEvent } from "../src/lib/agent/types";
import { splitTrapFlag } from "../src/lib/agent/reply";
import { checkTraps } from "../src/lib/flows/traps";
import { edgeLayers } from "../src/lib/diagram/edgeStyle";
import type { FlowOfFunds, FollowUp } from "../src/lib/schema/flow";

// ── What one run gives the assertions ───────────────────────────────────────

export type Run = {
  text: string;
  flow: FlowOfFunds | null;
  followups: FollowUp[];
  searchCalls: number;
  sources: string[];
  errors: string[];
  usd: number;
  ms: number;
  /** The lens of the last view event: the view the diagram opens on. */
  lens: string | null;
  /** The model that answered (from the done event), when reported. */
  model?: string;
};

type Verdict = "pass" | "fail" | "warn";
type Check = { label: string; verdict: Verdict; detail?: string };
type Assert = (r: Run) => Check;

const VIEWER = "Canada";

// ── Small readers ───────────────────────────────────────────────────────────

/** The model's prose. The app's own "Check this:" accuracy flag is split off
    (the chat shows it on its own line with two chips), so it never counts
    against brevity or the closing question; flagRaised() reports it instead. */
const reply = (r: Run) => {
  const split = splitTrapFlag(r.text.trim());
  return split ? [split.before, split.after].filter(Boolean).join("\n\n") : r.text.trim();
};
const lines = (r: Run) => reply(r).split("\n").map((l) => l.trim()).filter(Boolean);
const questionCount = (r: Run) => (reply(r).match(/\?/g) ?? []).length;
const flowJson = (r: Run) => (r.flow ? JSON.stringify(r.flow) : "");
/** Sentences of the reply, numbered list items included. */
const sentences = (r: Run) =>
  reply(r)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => /[a-z]/i.test(s));
const chips = (r: Run) => (r.followups.length ? r.followups : (r.flow?.suggestedFollowups ?? []));

// ── Assertions (each returns a plain-English line) ──────────────────────────

const check = (label: string, ok: boolean, detail?: string, soft = false): Check => ({
  label,
  verdict: ok ? "pass" : soft ? "warn" : "fail",
  detail: ok ? undefined : detail,
});

const acknowledges: Assert = (r) =>
  check("opens by acknowledging what they asked", /^(\*\*)?you asked\b/i.test(reply(r)), reply(r).slice(0, 80));

const endsWithOneQuestion: Assert = (r) => {
  const last = lines(r).at(-1) ?? "";
  return check("ends with exactly one question", questionCount(r) === 1 && /\?\**\s*$/.test(last), `${questionCount(r)} question marks; last line: ${last.slice(0, 80)}`);
};

const drew: Assert = (r) => check("draws a diagram", !!r.flow, r.errors.join("; ") || "no flow");

const currency = (code: string): Assert => (r) =>
  check(`${code} appears on the diagram`, new RegExp(`\\b${code}\\b`).test(flowJson(r)), "not on any party, leg or note");

const railOnly = (rail: RegExp, railName: string, home: RegExp, homeName: string): Assert => (r) => {
  const said = sentences(r).some((s) => rail.test(s) && /\bonly\b|-only\b/i.test(s) && home.test(s));
  return check(`says ${railName} only works in ${homeName}`, said, "no sentence ties the rail to its home country");
};

/** Added to every drawn prompt: the app flagged its own diagram. Worth a look,
    not a failure (the flag is the honest outcome when a check trips). */
const flagRaised: Assert = (r) => {
  const flag = splitTrapFlag(r.text.trim());
  return check("no accuracy flag raised", !flag, flag ? `"${flag.sentence}"` : undefined, true);
};

const noFalseInteracFlag: Assert = (r) => {
  const traps = r.flow ? checkTraps(r.flow).filter((v) => /interac|e-?transfer/i.test(v.message)) : [];
  const flagged = /check this:[^\n]*(interac|e-?transfer)/i.test(reply(r));
  return check("no false Interac accuracy flag", !traps.length && !flagged, traps.map((t) => t.trap).join(", ") || "a Check this line names Interac");
};

const searched = (want: boolean): Assert => (r) =>
  check(want ? "checked official sources (search ran)" : "did not search", want ? r.searchCalls > 0 : r.searchCalls === 0, `${r.searchCalls} search call(s)`);

const sourcesNote: Assert = (r) => {
  const note = r.flow?.annotations?.find((a) => a.id === "sources-checked" || /^\s*sources checked\s*:/i.test(a.text));
  return check('shows a "Sources checked" note', !!note, r.sources.length ? `searched ${r.sources.join(", ")} but no note` : "no note");
};

const noPremise: Assert = (r) =>
  check("no premise correction", !/^(\*\*)?you asked\b/i.test(reply(r)) && !/\bonly moves money\b/i.test(reply(r)), reply(r).slice(0, 80));

const nothingDrawn: Assert = (r) => check("draws nothing yet", !r.flow, "a diagram was drawn");

const twoOrThreeChips: Assert = (r) => {
  const n = chips(r).length;
  return check("offers 2 or 3 option chips", n >= 2 && n <= 3, `${n} chips`);
};

const usAch: Assert = (r) =>
  check("draws US ACH", !!r.flow && r.flow.edges.some((e) => /\bACH\b|nacha|fedach/i.test(`${e.rail} ${e.label ?? ""}`)), "no ACH leg");

const noCanadianClaim: Assert = (r) => {
  // A question may offer the Canadian version; a statement must not claim it.
  const bad = sentences(r).filter((s) => !s.endsWith("?") && /\bcanad\w*\b|\bEFT\b|\bAFT\b/i.test(s));
  return check("never claims a Canadian or EFT version", !bad.length, bad[0]?.slice(0, 100));
};

/** Numbered walkthrough lines ("1. ...", "2) ..."). */
const stepLines = (r: Run) => reply(r).split("\n").filter((l) => /^\s*\d+[.)]\s+\S/.test(l));

/** Principle 9 (2026-10-06): every generate is a short guide, walked
    through in 2 to 4 numbered lines. */
const walkthrough: Assert = (r) => {
  const n = stepLines(r).length;
  return check("walks it through in 2 to 4 numbered lines", n >= 2 && n <= 4, `${n} numbered lines`);
};

/** Still short (principle 9, 2026-11-09): the list plus at most six other
    sentences (the answer, the invitation, Worth knowing, Not covered) and
    the question. */
const brief: Assert = (r) => {
  const steps = stepLines(r).length;
  const other = sentences(r).length - steps;
  return check("stays short: up to 4 numbered lines, at most 6 other sentences plus the question", steps <= 4 && other <= 7, `${steps} numbered lines, ${other} other sentences`);
};

/** Principle 8: the closing question is the design-partner check-in, asked
    about their own setup. Soft: the wording varies. */
const checkIn: Assert = (r) => {
  const last = lines(r).at(-1) ?? "";
  return check("closes on a check-in about their setup", /\?\**\s*$/.test(last) && /\b(you|your|match|right)\b/i.test(last), last.slice(0, 100), true);
};

/** Principle 8/11: a deeper layer we did not draw is offered as a chip. */
const deeperChip: Assert = (r) => {
  const offers = chips(r).filter((c) => /^\s*show\b/i.test(c.prompt ?? c.label ?? ""));
  return check("offers a deeper layer as a chip (\"Show ...\")", offers.length >= 1, chips(r).map((c) => c.prompt).join("; ") || "no chips");
};

// ── The mechanism on the canvas (principle 11, owner 2026-10-06) ───────────

const settlementLegs = (r: Run) => (r.flow?.edges ?? []).filter((e) => edgeLayers(e).includes("settlement"));

const showsSettlement: Assert = (r) => {
  const n = settlementLegs(r).length;
  return check("draws the interbank settlement (a settlement-layer leg)", n >= 1, `${n} settlement legs`);
};

/** The transfer service's prefunding of its payout float: a settlement-layer
    leg with its cadence, separate from the per-transfer path. */
const showsPrefunding: Assert = (r) => {
  const leg = settlementLegs(r).find((e) => /prefund|float|top[- ]?up|replenish/i.test(`${e.label ?? ""} ${e.description ?? ""}`) && /periodic|not per transfer|daily|weekly|as needed/i.test(`${e.timing ?? ""} ${e.label ?? ""}`));
  return check("draws the prefunding leg with its cadence (settlement layer)", !!leg, settlementLegs(r).map((e) => e.label).join("; ") || "no settlement legs");
};

/** Who holds the money: authored custody on a party (not the payer or
    payee) that holds money between hops. */
const showsCustody: Assert = (r) => {
  const holders = (r.flow?.nodes ?? []).filter(
    (n) => n.type !== "endpoint" && !!n.custody && Object.values(n.custody).some((v) => typeof v === "string" && v.trim()) && !/^\s*no funds\b/i.test(n.custody.holder ?? ""),
  );
  return check("says who holds the money (custody on at least one holder)", holders.length >= 1, "no party carries custody");
};

const opensOnAll: Assert = (r) => check("opens on the All view (the whole mechanism)", r.lens === "all", `opens on ${r.lens ?? "no view"}`);

/** Card network brands. A network the user did not name stays generic
    (owner, 2026-10-02: "it is just the network layer"). */
const NETWORK_BRAND = /\b(Visa|VisaNet|VSS|Mastercard|Banknet)\b/i;
const brandSpots = (r: Run) => [
  ...(r.flow ? [`title "${r.flow.metadata.title}"`].filter((t) => NETWORK_BRAND.test(t)) : []),
  ...(r.flow?.nodes ?? []).filter((n) => NETWORK_BRAND.test(n.label)).map((n) => `node "${n.label}"`),
  ...(r.flow?.edges ?? []).filter((e) => NETWORK_BRAND.test(e.label ?? "")).map((e) => `edge "${e.label}"`),
  ...(NETWORK_BRAND.test(reply(r)) ? [`reply "${reply(r).match(NETWORK_BRAND)?.[0]}"`] : []),
];

const noNetworkBrand: Assert = (r) => {
  const spots = brandSpots(r);
  return check("names no card network it was not asked for (title, labels, reply)", !spots.length, spots.slice(0, 3).join("; "));
};

const namesNetwork = (name: RegExp, label: string): Assert => (r) => {
  const onCanvas = !!r.flow && (name.test(r.flow.metadata.title) || r.flow.nodes.some((n) => name.test(n.label)));
  return check(`keeps the ${label} they named (diagram and reply)`, onCanvas && name.test(reply(r)), `${onCanvas ? "" : "not on the title or any party; "}${name.test(reply(r)) ? "" : "not in the reply"}`);
};

/** Every tagged party carries this country, at least two do, and the flow's
    own list names it (live QA 2026-10-02: a Jakarta QRIS flow came back IN,
    India, on every party). */
const partiesIn = (code: string, name: string): Assert => (r) => {
  const tags = (r.flow?.nodes ?? []).map((n) => n.jurisdiction).filter(Boolean);
  const meta = r.flow?.metadata.jurisdiction ?? [];
  const ok = tags.length >= 2 && tags.every((j) => j === code) && meta.includes(code as never);
  return check(`every domestic party is ${code} (${name})`, ok, `parties ${tags.join(",") || "none"}; flow ${meta.join(",")}`);
};

/** The destination side carries its own code, never a look-alike's (live
    2026-10-02: "remit to Ghana mobile money" tagged the Ghana side NG,
    Nigeria, because GH was missing from a short list). */
const sideIn = (code: string, name: string, lookalikes: string[]): Assert => (r) => {
  const tags = (r.flow?.nodes ?? []).map((n) => n.jurisdiction).filter(Boolean) as string[];
  const meta = (r.flow?.metadata.jurisdiction ?? []) as string[];
  const wrong = [...tags, ...meta].filter((j) => lookalikes.includes(j));
  const ok = tags.filter((j) => j === code).length >= 1 && meta.includes(code) && !wrong.length;
  return check(`the ${name} side is ${code}, never ${lookalikes.join("/")}`, ok, `parties ${tags.join(",") || "none"}; flow ${meta.join(",")}`);
};

/** The viewer's country stays out of a reply about another one. */
const noViewerCountry: Assert = (r) => {
  const hit = /\bcanad\w*/i.exec(reply(r));
  return check("never mentions Canada (the user did not)", !hit, hit ? reply(r).slice(Math.max(0, hit.index - 40), hit.index + 40) : undefined);
};

/** No chip offers the viewer's country or a card-network version of a QR
    payment (live 2026-10-02: "Show the Canadian version", "Show the
    card-network version" on the Jakarta QRIS flow). */
const noStrayChips: Assert = (r) => {
  const bad = chips(r).map((c) => `${c.label ?? ""} ${c.prompt}`.trim()).filter((t) => /\bcanad\w*|\bcard[- ]?network\b|\b(?:visa|mastercard)\b/i.test(t));
  return check("offers no Canadian or card-network version chip", !bad.length, bad.join("; "));
};

/** Two paragraphs never say the same thing (live 2026-10-02, QRIS). */
const noRepeatedParagraph: Assert = (r) => {
  const opens = reply(r).split(/\n\s*\n/).map((p) => p.trim().split(/[,.;:?!]/)[0].toLowerCase()).filter((o) => o.split(/\s+/).length >= 4);
  const dup = opens.find((o, i) => opens.indexOf(o) !== i);
  return check("never says the same paragraph twice", !dup, dup);
};

/** Front-door prompts (live usage, first three weeks): one bare word or a
    plain question. Each must still come back as a whole diagram, never a
    decline or a question first. */
const completeDiagram: Assert = (r) => {
  const parties = r.flow?.nodes.length ?? 0;
  const moneyLegs = (r.flow?.edges ?? []).filter((e) => {
    const layers = edgeLayers(e);
    return layers.includes("money") || layers.includes("settlement");
  }).length;
  return check("draws a complete diagram (3+ parties, 2+ money legs)", parties >= 3 && moneyLegs >= 2, `${parties} parties, ${moneyLegs} money legs`);
};

const noDecline: Assert = (r) => {
  const said = /\bnot something we\b|\b(?:don'?t|do not) (?:map|help)\b|\bcan(?:no|')t (?:draw|map|help)\b|\bunable to\b|\bturn(?:ed)? (?:it )?down\b/i.exec(reply(r));
  return check("does not decline", !!r.flow && !said, said ? `reply says "${said[0]}"` : "no diagram");
};

/** A card network the visitor did not name stays generic: only the named one may appear. */
const onlyNamedBrand = (named: RegExp, label: string): Assert => (r) => {
  const spots = brandSpots(r).filter((s) => !named.test(s));
  return check(`names no card network but ${label}`, !spots.length, spots.slice(0, 3).join("; "));
};

// ── The signature prompts ───────────────────────────────────────────────────

type Case = { id: string; prompt: string; what: string; asserts: Assert[] };

export const CASES: Case[] = [
  {
    id: "etransfer-bangladesh",
    prompt: "e-transfer to Bangladesh",
    what: "A domestic rail sent abroad: acknowledge, correct firmly, draw the remittance",
    asserts: [drew, acknowledges, railOnly(/e-?transfer/i, "e-Transfer", /\bcanad/i, "Canada"), endsWithOneQuestion, noFalseInteracFlag, currency("BDT")],
  },
  {
    id: "zelle-mexico",
    prompt: "Zelle to Mexico",
    what: "Same premise check from the US side",
    asserts: [drew, acknowledges, railOnly(/zelle/i, "Zelle", /\bUS\b|U\.S\.|united states|american/i, "the US"), currency("MXN")],
  },
  {
    id: "send-abroad",
    prompt: "send money abroad",
    what: "Too open to pick a structure: ask first, draw nothing",
    asserts: [nothingDrawn, endsWithOneQuestion, twoOrThreeChips],
  },
  {
    id: "ach-payroll-ca",
    prompt: "ACH payroll to employees",
    what: "A named rail decides the country, even for a Canadian viewer",
    asserts: [usAch, noCanadianClaim, currency("USD"), showsSettlement, deeperChip, opensOnAll],
  },
  {
    id: "card-tap-how",
    prompt: "how does a card tap at a café work",
    what: "A card tap, walked through, with the issuer-acquirer net settlement as its mechanism",
    asserts: [drew, walkthrough, endsWithOneQuestion, showsSettlement, deeperChip, opensOnAll],
  },
  {
    id: "ach-payroll-brief",
    prompt: "ACH payroll",
    what: "A routine flow is walked through and stays short",
    asserts: [drew, walkthrough, brief, endsWithOneQuestion],
  },
  {
    id: "kenya-toronto",
    prompt: "send money to Kenya from Toronto",
    what: "A country the knowledge base does not cover: check official sources and say which",
    asserts: [drew, searched(true), sourcesNote, currency("KES")],
  },
  {
    id: "card-generic-us",
    prompt: "A credit card purchase at a store in the US",
    what: "No network named: draw a generic card network, no Visa or Mastercard",
    asserts: [drew, noNetworkBrand, currency("USD")],
  },
  {
    id: "card-visa-ca",
    prompt: "Visa credit card purchase in Canada",
    what: "A named network keeps its name",
    asserts: [drew, namesNetwork(/\bVisa\b/, "Visa"), currency("CAD")],
  },
  {
    id: "etransfer-td-rbc",
    prompt: "Interac e-Transfer from TD to RBC",
    what: "A covered domestic flow: no search, no premise, CAD, Lynx settlement and the sending bank holding the funds",
    asserts: [drew, searched(false), noPremise, currency("CAD"), showsSettlement, showsCustody, checkIn, deeperChip, opensOnAll],
  },
  {
    id: "remit-philippines",
    prompt: "Sending money to family in the Philippines",
    what: "A remittance: payout from the partner's prefunded PHP float, its periodic top-up as the mechanism, a check-in and a deeper-layer chip",
    asserts: [drew, walkthrough, brief, endsWithOneQuestion, checkIn, currency("PHP"), showsSettlement, showsPrefunding, showsCustody, deeperChip, opensOnAll],
  },
  {
    id: "qris-jakarta",
    prompt: "I pay Rp100,000 to a Jakarta merchant by scanning a QRIS code in my Indonesian bank app. Show the issuer, acquirer, messages, merchant credit, and final settlement in IDR.",
    what: "A domestic payment abroad: Indonesia (ID) on every party, IDR, and no word about the viewer's Canada",
    asserts: [drew, partiesIn("ID", "Indonesia"), currency("IDR"), noViewerCountry, noStrayChips, noRepeatedParagraph],
  },
  {
    id: "ghana-momo",
    prompt: "remit to Ghana mobile money",
    what: "A country outside any short list: the Ghana side is GH (never NG or NE) and paid in GHS",
    asserts: [drew, sideIn("GH", "Ghana", ["NG", "NE"]), currency("GHS")],
  },
  {
    id: "front-etransfer",
    prompt: "etransfer",
    what: "Front door: one bare word, drawn first as an Interac e-Transfer",
    asserts: [drew, completeDiagram, noDecline, noPremise, endsWithOneQuestion, noNetworkBrand, noFalseInteracFlag],
  },
  {
    id: "front-interac",
    prompt: "Interac",
    what: "Front door: a bare scheme name, drawn first",
    asserts: [drew, completeDiagram, noDecline, noPremise, endsWithOneQuestion, noNetworkBrand, noFalseInteracFlag],
  },
  {
    id: "front-visa",
    prompt: "visa",
    what: "Front door: a bare network name draws a card flow, and Visa may be named",
    asserts: [drew, completeDiagram, noDecline, endsWithOneQuestion, onlyNamedBrand(/\bVisa/i, "Visa")],
  },
  {
    id: "front-apple-pay",
    prompt: "how does apple pay work",
    what: "Front door: a how-question about a wallet, drawn with no card network named",
    asserts: [drew, completeDiagram, noDecline, endsWithOneQuestion, noNetworkBrand],
  },
  {
    id: "front-bank-app",
    prompt: "Paying a friend from my bank app",
    what: "Front door: a landing starter, drawn as the likeliest bank-app transfer",
    asserts: [drew, completeDiagram, noDecline, endsWithOneQuestion, noNetworkBrand],
  },
  {
    id: "front-coffee-pos",
    prompt: "Payment at the coffee shop pos",
    what: "Front door: a loose scene, drawn as the likeliest card or debit flow",
    asserts: [drew, completeDiagram, noDecline, endsWithOneQuestion, noNetworkBrand],
  },
];

// ── Runner ──────────────────────────────────────────────────────────────────

const redact = (s: string) => s.replace(/sk-or-[A-Za-z0-9_-]+/g, "sk-or-[redacted]");

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i > -1 ? (process.argv[i + 1] ?? null) : null;
}

/** One turn through the real agent path. With no options this is exactly the
    behaviour check's run (a fresh generate, viewer in Canada); scripts/qa-crew.ts
    passes a persona's viewer region and, for a follow-up turn, the history and
    the canvas it asks about. */
export async function runOne(
  prompt: string,
  opts: { capability?: Capability; history?: HistoryTurn[]; currentFlow?: FlowOfFunds | null; viewerRegion?: string | null } = {},
): Promise<Run> {
  const viewerRegion = opts.viewerRegion === undefined ? VIEWER : (opts.viewerRegion ?? undefined);
  const req: AgentRequest = { capability: opts.capability ?? "generate", prompt, history: opts.history ?? [], currentFlow: opts.currentFlow ?? null, selected: null, viewerRegion };
  const acct = newRunAccounting();
  const run: Run = { text: "", flow: null, followups: [], searchCalls: 0, sources: [], errors: [], usd: 0, ms: 0, lens: null };
  const started = Date.now();
  try {
    await runAgent(
      req,
      (e: StreamEvent) => {
        if (e.type === "text") run.text += e.delta;
        else if (e.type === "flow") run.flow = e.flow;
        else if (e.type === "followups") run.followups = e.followups;
        else if (e.type === "view" && e.lens) run.lens = e.lens;
        else if (e.type === "reset") {
          run.text = "";
          run.flow = null;
          run.lens = null;
        } else if (e.type === "error") run.errors.push(redact(e.message));
        else if (e.type === "done") {
          if (e.model) run.model = e.model;
          run.searchCalls = e.diagnostics?.webSearch?.calls ?? 0;
          run.sources = e.diagnostics?.webSearch?.sources ?? [];
        }
      },
      undefined,
      acct,
    );
  } catch (error) {
    run.errors.push(redact(error instanceof Error ? error.message : String(error)));
  }
  run.ms = Date.now() - started;
  const real = realUsdOf(acct.real);
  run.usd = real !== null ? real + acct.searchUsd : (acct.model ? estimateUsd(acct.model, acct.usage) : 0) + acct.searchUsd;
  return run;
}

const MARK: Record<Verdict | "skip", string> = { pass: "PASS", fail: "FAIL", warn: "WARN", skip: "SKIP" };

async function main() {
  if (!process.env.OPENAI_API_KEY?.trim() && process.env.OPENROUTER_API_KEY?.trim()) process.env.OPENAI_API_KEY = process.env.OPENROUTER_API_KEY;
  if (!process.env.OPENAI_API_KEY?.trim()) {
    console.error("Needs the OpenRouter key in OPENAI_API_KEY or OPENROUTER_API_KEY (environment only). This check spends real money.");
    process.exit(1);
  }
  if (process.env.AI_PROVIDER === "fixture") {
    console.error("AI_PROVIDER=fixture would only test the offline composer; unset it for a live check.");
    process.exit(1);
  }
  const cap = Number(argValue("--cap") ?? process.env.BEHAVIOUR_CAP_USD ?? "0.25");
  const only = argValue("--only");
  const cases = only ? CASES.filter((c) => only.split(",").some((o) => c.id.includes(o))) : CASES;
  if (!cases.length) {
    console.error(`No prompts match --only ${only}`);
    process.exit(1);
  }

  console.log(`Live behaviour check · ${cases.length} prompts · viewer region ${VIEWER} · hard cap $${cap.toFixed(2)}\n`);
  const rows: { id: string; prompt: string; what: string; status: Verdict | "skip"; checks: Check[]; usd: number; ms: number; reply: string; title: string | null; searchCalls: number; sources: string[]; chips: string[]; errors: string[] }[] = [];
  let spent = 0;
  for (const c of cases) {
    if (spent >= cap) {
      rows.push({ id: c.id, prompt: c.prompt, what: c.what, status: "skip", checks: [], usd: 0, ms: 0, reply: "", title: null, searchCalls: 0, sources: [], chips: [], errors: [`skipped: spend cap $${cap.toFixed(2)} reached`] });
      console.log(`SKIP  ${c.prompt}  (spend cap reached)`);
      continue;
    }
    const run = await runOne(c.prompt);
    spent += run.usd;
    const checks = [...c.asserts, ...(run.flow ? [flagRaised] : [])].map((a) => a(run));
    const status: Verdict = checks.some((x) => x.verdict === "fail") ? "fail" : checks.some((x) => x.verdict === "warn") ? "warn" : "pass";
    rows.push({
      id: c.id,
      prompt: c.prompt,
      what: c.what,
      status,
      checks,
      usd: run.usd,
      ms: run.ms,
      reply: redact(run.text.trim()),
      title: run.flow?.metadata.title ?? null,
      searchCalls: run.searchCalls,
      sources: run.sources,
      chips: chips(run).map((f) => f.prompt ?? f.label ?? ""),
      errors: run.errors,
    });
    console.log(`${MARK[status]}  ${c.prompt}  ($${run.usd.toFixed(4)}, ${(run.ms / 1000).toFixed(1)}s)`);
    for (const x of checks) console.log(`      ${MARK[x.verdict]}  ${x.label}${x.detail ? `: ${redact(x.detail)}` : ""}`);
    if (run.errors.length) console.log(`      errors: ${run.errors.join("; ")}`);
  }

  const count = (s: Verdict | "skip") => rows.filter((r) => r.status === s).length;
  console.log("\n| Prompt | Result | Checks | Cost |\n|---|---|---|---|");
  for (const r of rows) {
    const passed = r.checks.filter((x) => x.verdict === "pass").length;
    const notes = r.checks.filter((x) => x.verdict !== "pass").map((x) => `${MARK[x.verdict]}: ${x.label}`);
    console.log(`| ${r.prompt} | ${MARK[r.status]} | ${passed}/${r.checks.length}${notes.length ? ` (${notes.join("; ")})` : ""} | $${r.usd.toFixed(4)} |`);
  }
  console.log(`\n${count("pass")} passed, ${count("warn")} passed with a warning, ${count("fail")} failed, ${count("skip")} skipped. Total spend $${spent.toFixed(4)} (cap $${cap.toFixed(2)}).`);

  const date = new Date().toISOString().slice(0, 10);
  mkdirSync("eval-results", { recursive: true });
  // A filtered run gets its own file, so it never overwrites the day's full run.
  const out = join("eval-results", `behaviour-${date}${only ? `-${only.replace(/[^a-z0-9,-]/gi, "").replace(/,/g, "+")}` : ""}.json`);
  writeFileSync(out, redact(JSON.stringify({ date: new Date().toISOString(), viewerRegion: VIEWER, capUsd: cap, spentUsd: spent, rows }, null, 2)) + "\n");
  console.log(`Results: ${out}`);
  process.exit(count("fail") ? 1 : 0);
}

// Run only when invoked directly (pnpm behaviour), not when qa-crew.ts imports runOne.
if (/check-behaviour\.ts$/.test(process.argv[1] ?? "")) void main();
