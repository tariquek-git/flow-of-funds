/**
 * Search-finding log (kb_search_finding). Offline. Guards the "no user text"
 * promise and the plumbing around it:
 *   1. a finding is built only from the whitelisted, already-sanitised fields;
 *      emails, URLs, money and long numbers the model put in `question` never
 *      reach it, and the event payload has no prompt, history, session, IP or geo;
 *   2. a SearchSession reports one finding per search that returned results
 *      (cached or not), none for skipped / empty / failed searches;
 *   3. the event is on the analytics allow-list but /api/event refuses it;
 *   4. writes go to fof_log_event, flagged internal when the request was, and
 *      fall back to a structured `fof.search_finding` log line without a store;
 *   5. the reader parses, hides internal runs, groups by rail and host.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ANALYTICS_EVENTS } from "../src/lib/analytics-events";
import { buildFinding, findingEventPayload, formatFindings, groupFindings, parseFindings, SEARCH_FINDING_EVENT, type SearchFinding } from "../src/lib/agent/searchFindings";
import { logSearchFindings } from "../src/lib/agent/searchFindingsLog";
import { MemorySearchCache, sanitizeRail, SearchSession } from "../src/lib/agent/webSearch";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
};

const pages = [
  { url: "https://www.payments.ca/lynx", title: "Lynx Payments Canada", content: "Lynx is Canada's high-value payment system. It operates from 00:30 to 20:00 ET." },
  { url: "https://www.bankofcanada.ca/lynx", title: "Bank of Canada on Lynx", content: "The Bank of Canada provides settlement for Lynx." },
];
const CANARIES = ["jane@example.com", "1234567890", "$48,000", "acme-payroll.example", "Zebra Industries"];

async function main() {
  // 1. Built only from sanitised fields.
  const found: SearchFinding[] = [];
  const s = new SearchSession({ provider: "fixture", fn: async () => ({ raw: pages, usd: 0.007 }), elapsedMs: () => 0, cache: new MemorySearchCache(), dailyUsdCap: 5, onFinding: (f) => void found.push(f) });
  const a = await s.search("Lynx jane@example.com", "operating hours for $48,000 payroll, account 1234567890, see https://acme-payroll.example/x");
  check("session: a search with results reports one finding", a.status === "ok" && found.length === 1);
  const f = found[0];
  const dump = JSON.stringify(f);
  check("finding: rail, sanitised query, hosts, title, snippet, cached, day", f.rail === "Lynx" && /operating hours/.test(f.query) && f.hosts.join() === "payments.ca,bankofcanada.ca" && f.results.length === 2 && f.results[0].title === "Lynx Payments Canada" && /00:30/.test(f.results[0].snippet) && f.cached === false && /^\d{4}-\d{2}-\d{2}$/.test(f.day), dump);
  check("finding: email, amount, long number and URL from the model's fields never appear", !CANARIES.some((c) => dump.includes(c)), dump);
  check("finding: only the whitelisted keys", Object.keys(f).sort().join() === "cached,day,hosts,query,rail,results" && Object.keys(f.results[0]).sort().join() === "host,snippet,title");
  check("finding: results carry no URL (host only)", !/https?:\/\//.test(dump));
  check("rail: scrubbed and capped", sanitizeRail("Lynx jane@example.com 1234567890") === "Lynx" && sanitizeRail("x".repeat(500)).length <= 60 && sanitizeRail(42) === "");

  // 2. One per search with results; cached counted and flagged; none otherwise.
  await s.search("Lynx jane@example.com", "operating hours for $48,000 payroll, account 1234567890, see https://acme-payroll.example/x");
  check("session: the cached repeat is reported, flagged cached", found.length === 2 && found[1].cached === true);
  await s.search("Lynx", "third search");
  check("session: a skipped search (budget) reports nothing", found.length === 2);
  const none: SearchFinding[] = [];
  const empty = new SearchSession({ provider: "fixture", fn: async () => ({ raw: [{ url: "https://evil.example/x", title: "x", content: "y" }], usd: 0 }), elapsedMs: () => 0, cache: new MemorySearchCache(), dailyUsdCap: 5, onFinding: (x) => void none.push(x) });
  await empty.search("Lynx", "hours");
  const failing = new SearchSession({ provider: "fixture", fn: async () => { throw new Error("boom"); }, elapsedMs: () => 0, cache: new MemorySearchCache(), dailyUsdCap: 5, onFinding: (x) => void none.push(x) });
  await failing.search("Lynx", "hours");
  check("session: empty and failed searches report nothing", none.length === 0);
  const throwing = new SearchSession({ provider: "fixture", fn: async () => ({ raw: pages, usd: 0 }), elapsedMs: () => 0, cache: new MemorySearchCache(), dailyUsdCap: 5, onFinding: () => { throw new Error("logger down"); } });
  check("session: a throwing logger never breaks the search", (await throwing.search("Lynx", "hours")).status === "ok");

  // The event payload.
  const payload = findingEventPayload(f, { isInternal: false });
  const pj = JSON.stringify(payload);
  check("event: name, null session, no internal flag", payload.event === "kb_search_finding" && payload.sessionId === null && payload.props.is_internal === false && !("internal_reason" in payload.props));
  check("event: no prompt/history/ip/geo/user-agent keys anywhere", !/"(prompt|history|ip|geo|userAgent|visitor|responseText|currentFlow)"/.test(pj), pj);
  check("event: internal requests are flagged with the reason", (() => { const p = findingEventPayload(f, { isInternal: true, internalReason: "release_check" }); return p.isInternal && p.props.is_internal && p.props.internal_reason === "release_check"; })());
  // buildFinding copies only whitelisted fields even if handed extras.
  const sneaky = buildFinding({ rail: "r", query: "q", cached: false, results: [{ url: "https://www.payments.ca/x", host: "payments.ca", title: "t", snippet: "s", prompt: "SECRET USER PROMPT" } as never] });
  // The gate reason (FOF_AGENTIC_SEARCH experiment) is a fixed enum, carried through and read back.
  const agenticFinding = buildFinding({ rail: "QRIS", query: "QRIS settlement", cached: false, gate: "agentic", results: [{ url: "https://www.bi.go.id/x", host: "bi.go.id", title: "t", snippet: "s" }] });
  const agenticPayload = findingEventPayload(agenticFinding, { isInternal: false });
  check("gate: the finding and its event carry the gate reason", agenticFinding.gate === "agentic" && agenticPayload.props.gate === "agentic" && !("gate" in f));
  const readBack = parseFindings([{ created_at: "2026-11-12T10:00:00Z", event: "kb_search_finding", props: agenticPayload.props }]);
  check("gate: the reader keeps it and the report counts model-chosen searches", readBack[0]?.gate === "agentic" && /## QRIS \(1 search, 1 model-chosen\)/.test(formatFindings(readBack)), formatFindings(readBack));
  check("buildFinding: extra fields on a result are dropped", !JSON.stringify(sneaky).includes("SECRET USER PROMPT") && !JSON.stringify(sneaky).includes("https://"));

  // 3. Allow-list vs browser route.
  check("analytics allow-list contains kb_search_finding", (ANALYTICS_EVENTS as readonly string[]).includes(SEARCH_FINDING_EVENT));
  const route = readFileSync(join(process.cwd(), "src/app/api/event/route.ts"), "utf8");
  check("/api/event refuses kb_search_finding from browsers", /SERVER_ONLY_EVENTS[^;]*"kb_search_finding"/.test(route) && /filter\(\(e\) => !SERVER_ONLY_EVENTS\.has\(e\)\)/.test(route));

  // 4. Writes and the log-line fallback.
  const calls: { fn: string; args: { p_payload: unknown } }[] = [];
  const stored = await logSearchFindings([f], { isInternal: false }, async (fn, args) => { calls.push({ fn, args }); return 7; });
  check("log: one fof_log_event call per finding", stored === 1 && calls.length === 1 && calls[0].fn === "fof_log_event" && (calls[0].args.p_payload as { event: string }).event === "kb_search_finding");
  const lines: string[] = [];
  const origLog = console.log;
  console.log = (m?: unknown) => void lines.push(String(m));
  const fallbackA = await logSearchFindings([f], { isInternal: false }, async () => null);
  const fallbackB = await logSearchFindings([f], { isInternal: false }, async () => { throw new Error("db down"); });
  console.log = origLog;
  const parsed = lines.map((l) => { try { return JSON.parse(l) as { evt?: string; props?: { rail?: string } }; } catch { return {}; } });
  check("log: with no store (or a failing one) the finding is a structured fof.search_finding line", fallbackA === 0 && fallbackB === 0 && parsed.length === 2 && parsed.every((p) => p.evt === "fof.search_finding" && p.props?.rail === "Lynx"), lines.join(" | "));
  check("log: the fallback line has no user text either", !CANARIES.some((c) => lines.join("").includes(c)));

  // 5. Reader.
  const row = (at: string, p: object) => ({ created_at: at, event: "kb_search_finding", sessionId: null, props: p });
  const recent = [
    row("2026-10-06T10:00:00Z", { ...payload.props, rail: "Lynx", is_internal: false }),
    row("2026-10-05T10:00:00Z", { ...payload.props, rail: "lynx", is_internal: false }),
    row("2026-10-04T10:00:00Z", { ...payload.props, rail: "M-Pesa", is_internal: true }),
    { created_at: "2026-10-03T10:00:00Z", event: "agent_turn", props: { rail: "x" } },
    row("2026-10-02T10:00:00Z", { rail: "bad", results: [] }),
  ];
  const all = parseFindings(recent);
  check("reader: keeps only findings with results, flags internal", all.length === 3 && all.filter((x) => x.internal).length === 1);
  const groups = groupFindings(all.filter((x) => !x.internal));
  check("reader: groups by rail (case-insensitive), then host, de-duplicated", groups.length === 1 && groups[0].searches === 2 && [...groups[0].hosts.keys()].join() === "payments.ca,bankofcanada.ca" && groups[0].hosts.get("payments.ca")?.length === 1);
  const text = formatFindings(all);
  check("reader: prints rail, host, title and snippet", /## Lynx \(2 searches\)/.test(text) && /payments\.ca/.test(text) && /Lynx Payments Canada/.test(text) && /00:30/.test(text) && /## M-Pesa/.test(text));
  check("reader: empty input is a plain line", formatFindings([]) === "No search findings recorded." && parseFindings(null).length === 0);

  if (failed) {
    console.error(`\n✗ ${failed} search-finding check(s) failed`);
    process.exit(1);
  }
  console.log("\n✓ search-finding checks passed");
}

void main();
