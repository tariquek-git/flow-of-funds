/**
 * Pressure test for the gated web search (spike 2026-10-01). REAL API SPEND.
 *
 * Runs each prompt twice through the real agent (scope gate, model, repair
 * round): FOF_WEB_SEARCH=0 then =1. Records whether a search fired, latency,
 * estimated cost (tokens + searches), the sources shown, and a compact dump
 * of the flow (title, parties, legs with rail/type/timing, annotations) so a
 * reviewer can score accuracy against primary sources by hand.
 *
 *   export $(grep -v '^#' ~/.hermes/.env | grep OPENROUTER_API_KEY)
 *   OPENAI_API_KEY=$OPENROUTER_API_KEY pnpm tsx scripts/bench-web-search.ts [--only spei] [--mode off|on|both]
 *
 * Output: eval-results/web-search-<stamp>.jsonl and .md (gitignored).
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "../src/lib/agent/run";
import { estimateUsd, realUsdOf } from "../src/lib/agent/cost";
import { newRunAccounting, type AgentRequest, type StreamEvent } from "../src/lib/agent/types";
import type { FlowOfFunds } from "../src/lib/schema/flow";

type BenchPrompt = { id: string; prompt: string; covered?: boolean };

/** The owner's 2026-10-02 live checks (--set live). */
const LIVE_PROMPTS: BenchPrompt[] = [
  { id: "ke-send", prompt: "send money to Kenya" },
  { id: "id-supplier", prompt: "pay a supplier in Indonesia" },
  { id: "gh-remit", prompt: "remit to Ghana" },
  { id: "br-pix-boleto", prompt: "Brazil Pix vs boleto", covered: true },
  { id: "ca-etransfer-td-rbc", prompt: "e-Transfer TD to RBC", covered: true },
  { id: "ng-nip", prompt: "Nigeria NIP", covered: true },
];

/** The same uncovered countries with the rail named (--set rails). */
const RAIL_PROMPTS: BenchPrompt[] = [
  { id: "ke-mpesa-shop", prompt: "Kenya M-Pesa payment from a customer to a shop" },
  { id: "id-bifast", prompt: "Indonesia BI-FAST transfer between two bank customers" },
  { id: "id-qris", prompt: "QRIS payment at a shop in Indonesia" },
  { id: "gh-momo", prompt: "send money from the UK to a mobile money wallet in Ghana" },
];

/** Covered prompts for the search-on-vs-off quality experiment (--set covered,
 *  with --force so the gate opens on them). */
const COVERED_PROMPTS: BenchPrompt[] = [
  { id: "ca-etransfer-td-rbc", prompt: "e-Transfer TD to RBC", covered: true },
  { id: "cards-visa-cafe", prompt: "Visa café purchase", covered: true },
  { id: "wire-ca-us", prompt: "USD wire from Canada to the US", covered: true },
  { id: "us-ach-payroll", prompt: "ACH payroll", covered: true },
  { id: "ph-remittance", prompt: "Philippines remittance", covered: true },
  { id: "etf-purchase", prompt: "ETF purchase", covered: true },
];

const PROMPTS: BenchPrompt[] = [
  { id: "sg-paynow", prompt: "Draw a Singapore PayNow transfer between two people at different banks over FAST." },
  { id: "mx-spei", prompt: "Draw a Mexico SPEI transfer from a consumer at one bank to a business at another bank." },
  { id: "jp-zengin", prompt: "Draw a Japan Zengin bank transfer from a company to a supplier." },
  { id: "ke-mpesa", prompt: "Draw a Kenya M-Pesa payment from a customer to a shop." },
  { id: "ng-nip", prompt: "Draw a Nigeria NIP instant transfer between two bank customers." },
  { id: "ae-ipp", prompt: "Draw a UAE IPP (Aani) instant payment between two bank customers." },
  { id: "hk-fps", prompt: "Draw a Hong Kong FPS payment from a consumer to a merchant." },
  { id: "ch-sic", prompt: "Draw a Swiss SIC interbank payment from a company to a supplier in CHF." },
  { id: "ca-rtr-status", prompt: "Draw a Canadian Real-Time Rail (RTR) payment and tell us the RTR status today." },
  { id: "ca-lynx-hours", prompt: "Draw a Lynx high-value wire between two Canadian banks and note the Lynx operating hours." },
  { id: "ca-etransfer", prompt: "Send $50 to a friend by Interac e-Transfer.", covered: true },
  { id: "cards-visa", prompt: "A four-party Visa credit card payment at a merchant.", covered: true },
];

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i > -1 ? (process.argv[i + 1] ?? null) : null;
}

type Row = {
  id: string;
  mode: "off" | "on";
  prompt: string;
  ms: number;
  rounds: number;
  model: string | null;
  usd: number;
  /** OpenRouter's exact charge (tokens + searches) when every call reported one. */
  realUsd: number | null;
  searchUsd: number;
  webSearch: unknown;
  searchFired: boolean;
  declined: boolean;
  flow: null | { title: string; nodes: string[]; edges: string[]; annotations: string[]; sources: string | null; aiInferred: boolean };
  text: string;
  errors: string[];
  stopReason: string | null;
};

function compact(flow: FlowOfFunds): Row["flow"] {
  return {
    title: flow.metadata.title,
    nodes: flow.nodes.map((n) => `${n.id}:${n.label}${n.subtype ? ` [${n.subtype}]` : ""}`),
    edges: flow.edges.map((e) => `${e.ordinal ?? "?"}. ${e.source}->${e.target} ${e.type} via ${e.rail}${e.timing ? ` (${e.timing})` : ""}${e.label ? ` "${e.label}"` : ""}`),
    annotations: (flow.annotations ?? []).map((a) => `${a.type}: ${a.text}`),
    sources: (flow.annotations ?? []).find((a) => a.id === "sources-checked")?.text ?? null,
    aiInferred: (flow.annotations ?? []).some((a) => a.id === "ai-inferred-note"),
  };
}

async function runOne(id: string, prompt: string, mode: "off" | "on"): Promise<Row> {
  process.env.FOF_WEB_SEARCH = mode === "on" ? "1" : "0";
  const req: AgentRequest = { capability: "generate", prompt, history: [], currentFlow: null, selected: null };
  const acct = newRunAccounting();
  const row: Row = { id, mode, prompt, ms: 0, rounds: 0, model: null, usd: 0, realUsd: null, searchUsd: 0, webSearch: null, searchFired: false, declined: false, flow: null, text: "", errors: [], stopReason: null };
  const started = Date.now();
  try {
    await runAgent(
      req,
      (e: StreamEvent) => {
        if (e.type === "text") row.text += e.delta;
        else if (e.type === "flow") row.flow = compact(e.flow);
        else if (e.type === "error") row.errors.push(e.message);
        else if (e.type === "done") {
          row.model = e.model ?? null;
          row.stopReason = e.diagnostics?.stopReason ?? null;
          row.webSearch = e.diagnostics?.webSearch ?? null;
          row.searchFired = (e.diagnostics?.webSearch?.calls ?? 0) > 0;
        }
      },
      undefined,
      acct,
    );
  } catch (error) {
    row.errors.push(error instanceof Error ? error.message : String(error));
  }
  row.ms = Date.now() - started;
  row.rounds = acct.rounds;
  row.searchUsd = acct.searchUsd;
  row.usd = (acct.model ? estimateUsd(acct.model, acct.usage) : 0) + acct.searchUsd;
  const real = realUsdOf(acct.real);
  row.realUsd = real === null ? null : real + acct.searchUsd;
  row.declined = !row.flow;
  return row;
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY (the OpenRouter key) is required; this bench spends real money.");
    process.exit(1);
  }
  process.env.FOF_KB_SCOPE ??= "1";
  const only = argValue("--only");
  const modeArg = argValue("--mode") ?? "both";
  const set = argValue("--set") ?? "spike";
  // --force opens the gate on covered prompts (FOF_WEB_SEARCH_FORCE, bench only);
  // --provider picks openrouter (plugin), openrouter-tool or exa for the "on" runs.
  if (process.argv.includes("--force")) process.env.FOF_WEB_SEARCH_FORCE = "1";
  const providerArg = argValue("--provider");
  if (providerArg) process.env.FOF_WEB_SEARCH_PROVIDER = providerArg;
  const modes: ("off" | "on")[] = modeArg === "off" ? ["off"] : modeArg === "on" ? ["on"] : ["off", "on"];
  const pool = set === "live" ? LIVE_PROMPTS : set === "rails" ? RAIL_PROMPTS : set === "covered" ? COVERED_PROMPTS : PROMPTS;
  const prompts = only ? pool.filter((p) => only.split(",").some((o) => p.id.includes(o))) : pool;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  mkdirSync("eval-results", { recursive: true });
  const base = join("eval-results", `web-search-${set}${process.env.FOF_WEB_SEARCH_FORCE === "1" ? "-forced" : ""}${providerArg ? `-${providerArg}` : ""}-${stamp}`);
  writeFileSync(`${base}.jsonl`, "");
  const rows: Row[] = [];
  let spent = 0;
  const capUsd = Number(process.env.BENCH_CAP_USD ?? "1.6");
  for (const mode of modes) {
    for (const p of prompts) {
      if (spent >= capUsd) {
        console.log(`\nStopping: bench spend cap $${capUsd} reached ($${spent.toFixed(3)}).`);
        break;
      }
      process.stdout.write(`▸ ${p.id} [${mode}] … `);
      const row = await runOne(p.id, p.prompt, mode);
      rows.push(row);
      spent += row.realUsd ?? row.usd;
      appendFileSync(`${base}.jsonl`, JSON.stringify(row) + "\n");
      const ws = row.webSearch as { calls: number; results: number; sources: string[]; ms: number; skipped: string[]; queries: string[] } | null;
      console.log(
        `${row.flow ? "drew" : "declined"} · ${(row.ms / 1000).toFixed(1)}s · ${row.rounds} rounds · $${row.usd.toFixed(4)} est${row.realUsd === null ? "" : ` / $${row.realUsd.toFixed(4)} real`}` +
          (ws ? ` · search ${ws.calls} call(s), ${ws.results} results in ${ws.ms}ms [${ws.sources.join(", ")}] q=${JSON.stringify(ws.queries)}${ws.skipped.length ? ` skipped=${ws.skipped.join(",")}` : ""}` : " · no search") +
          (row.errors.length ? ` · errors: ${row.errors.join("; ")}` : ""),
      );
    }
  }
  const md: string[] = [`# Gated web search bench (${stamp})`, "", `Total estimated spend: $${spent.toFixed(3)}`, "", "| id | mode | drew | s | rounds | $ | search | sources |", "|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    const ws = r.webSearch as { calls: number; results: number; sources: string[] } | null;
    md.push(`| ${r.id} | ${r.mode} | ${r.flow ? "yes" : "no"} | ${(r.ms / 1000).toFixed(1)} | ${r.rounds} | ${r.usd.toFixed(4)} | ${ws ? `${ws.calls}/${ws.results}` : "-"} | ${ws?.sources.join(", ") ?? ""} |`);
  }
  for (const r of rows) {
    const q = (r.webSearch as { queries?: string[] } | null)?.queries;
    md.push("", `## ${r.id} [${r.mode}]`, "", `Prompt: ${r.prompt}`, ...(q?.length ? ["", `Queries: ${q.join(" | ")}`] : []), "", `Reply: ${r.text.trim().slice(0, 1200)}`);
    if (r.flow) {
      md.push("", `Title: ${r.flow.title}`, `Parties: ${r.flow.nodes.join("; ")}`, "Legs:", ...r.flow.edges.map((e) => `- ${e}`), "Notes:", ...r.flow.annotations.map((a) => `- ${a}`));
    }
    if (r.errors.length) md.push("", `Errors: ${r.errors.join("; ")}`);
  }
  writeFileSync(`${base}.md`, md.join("\n") + "\n");
  console.log(`\nSpent ≈ $${spent.toFixed(3)} · results: ${base}.jsonl, ${base}.md`);
}

void main();
