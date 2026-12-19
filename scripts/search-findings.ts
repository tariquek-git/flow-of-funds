/**
 * Print recent gated-web-search findings grouped by rail, then host, for owner
 * review before anything is promoted into the KB (PRODUCT.md growth loop).
 * Findings are `kb_search_finding` events in fof.events (no user text); this
 * reads them through the admin events endpoint, like scripts/admin-smoke.ts.
 *
 *   FOF_ADMIN_SECRET=... pnpm search:findings [url] [--since=2026-10-01] [--internal] [--json]
 *   pnpm search:findings --file=findings.json     (an /api/admin/events response, offline)
 *
 * The secret is read from the environment for this one process and never
 * logged. The endpoint returns the 50 most recent findings; internal/QA runs
 * are left out unless --internal is passed.
 */
import { readFileSync } from "node:fs";
import { ADMIN_COOKIE, adminToken } from "../src/lib/gate";
import { formatFindings, parseFindings, SEARCH_FINDING_EVENT } from "../src/lib/agent/searchFindings";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const url = args.find((a) => !a.startsWith("--"));
const base = (url ?? "https://flows.fintechnorth.ca").replace(/\/$/, "");

async function load(): Promise<unknown> {
  const file = flag("file");
  if (file) return JSON.parse(readFileSync(file, "utf8"));
  const secret = process.env.FOF_ADMIN_SECRET?.trim();
  if (!secret) {
    console.error("FOF_ADMIN_SECRET is not set (or use --file=<saved /api/admin/events response>).");
    process.exit(1);
  }
  const q = new URLSearchParams({ event: SEARCH_FINDING_EVENT });
  const since = flag("since");
  if (since) q.set("since", since);
  const res = await fetch(`${base}/api/admin/events?${q}`, {
    headers: { Cookie: `${ADMIN_COOKIE}=${await adminToken(secret)}` },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    console.error(`HTTP ${res.status} from ${base}/api/admin/events`);
    process.exit(1);
  }
  return res.json();
}

async function main(): Promise<void> {
  const body = (await load()) as { stats?: { recent?: unknown } | null; pending?: boolean };
  if (!body.stats) {
    console.error("No event store reachable (pending). Findings are in the server logs as {\"evt\":\"fof.search_finding\"} lines.");
    process.exit(1);
  }
  const all = parseFindings(body.stats.recent);
  const findings = args.includes("--internal") ? all : all.filter((f) => !f.internal);
  if (args.includes("--json")) console.log(JSON.stringify(findings, null, 2));
  else {
    console.log(formatFindings(findings));
    console.log(`\n${findings.length} finding(s)${all.length !== findings.length ? `, ${all.length - findings.length} internal hidden (--internal to show)` : ""}.`);
  }
}

void main();
