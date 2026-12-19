/**
 * Database contract test: loads db/setup.sql into an in-process Postgres
 * (PGlite, WASM build of real Postgres; no docker, no network, no real DB) and
 * exercises all 18 public.fof_* functions THROUGH src/lib/db.ts's own query
 * builder + runner (buildFofQuery / runFofQuery). So what is tested is the exact
 * SQL text the app sends to Neon, and the exact return shapes the call sites
 * consume (the fofRpc JSON contract).
 *
 * Also covers: setup.sql drift vs db/migrations, idempotent re-apply,
 * db/seed-admin.sql, the legacy-overload ambiguity, backend selection by env,
 * and the null-on-error / timeout / never-throws semantics.
 *
 * Shims: none. The migrations use only core Postgres (sha256() is built in
 * since PG 11; no pgcrypto, no pg_cron, no provider roles), all of which PGlite
 * runs as-is. If a future migration needs an extension PGlite lacks, add the
 * shim HERE (test harness only), never in db/migrations.
 *
 * Run: pnpm check:db   (also part of `pnpm test`)
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { buildFofQuery, createLivenessProbe, dbBackend, dbEnabled, dbLive, fofRpc, FOF_FUNCTIONS, runFofQuery, type SqlExecutor } from "../src/lib/db";
import { ipRateKey } from "../src/lib/ratelimit";
import { generateShareId, loadSharedFlow, prepareFlowForSharing, storeSharedFlow } from "../src/lib/sharedFlows";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { composeDigest, digestWindow, type DigestRaw } from "../src/lib/digestMail";
import { buildSetupSql, SETUP_PATH } from "./db-build-setup";

let failures = 0;
let passes = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail !== undefined ? `  -> ${JSON.stringify(detail)}` : ""}`);
  }
}

const SECRET = "test-admin-secret-not-real";
const HASH = createHash("sha256").update(SECRET, "utf8").digest("hex");
const DAY = "2026-09-23";

async function main() {
  console.log("db: setup.sql drift");
  const setupSql = readFileSync(SETUP_PATH, "utf8");
  check("db/setup.sql matches db/migrations (run `pnpm db:build-setup`)", setupSql === buildSetupSql());

  const pg = await PGlite.create();
  const exec: SqlExecutor = async (text, params) => (await pg.query<Record<string, unknown>>(text, params)).rows;
  const rpc = <T>(fn: string, args: Record<string, unknown>, t = 5000) => runFofQuery<T>(exec, fn, args, t);

  console.log("db: apply");
  await pg.exec(setupSql);
  await pg.exec(setupSql); // idempotent re-apply must not throw or duplicate
  const fns = await pg.query<{ proname: string; n: number }>(
    `select proname, count(*)::int as n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and proname like 'fof\\_%' group by proname order by proname`,
  );
  const names = fns.rows.map((r) => r.proname);
  check("all 18 functions exist", names.length === 18 && Object.keys(FOF_FUNCTIONS).every((f) => names.includes(f)), names);
  check("exactly one signature per function", fns.rows.every((r) => r.n === 1), fns.rows);
  const cfg = await pg.query<{ secret_sha256: string | null }>("select secret_sha256 from fof.admin_config where id = 1");
  check("admin_config row seeded with NULL hash", cfg.rows.length === 1 && cfg.rows[0].secret_sha256 === null);
  const cron = await pg.query("select 1 from pg_extension where extname = 'pg_cron'");
  check("no pg_cron / no scheduled purge", cron.rows.length === 0);

  console.log("db: admin gate fails closed before seeding");
  check("stats with NULL hash -> {}", JSON.stringify(await rpc("fof_admin_stats", { p_secret: SECRET, p_since: null })) === "{}");
  check("list with NULL hash -> []", JSON.stringify(await rpc("fof_admin_list", { p_secret: SECRET })) === "[]");

  console.log("db: seed-admin.sql");
  const seed = readFileSync(join(process.cwd(), "db", "seed-admin.sql"), "utf8").replaceAll(":'admin_hash'", `'${HASH.toUpperCase()}'`);
  await pg.exec(seed);
  await pg.exec(seed); // re-seed/rotate is an upsert
  const seeded = await pg.query<{ secret_sha256: string }>("select secret_sha256 from fof.admin_config");
  check("hash stored lowercase hex, single row", seeded.rows.length === 1 && seeded.rows[0].secret_sha256 === HASH);
  let rejected = false;
  try {
    await pg.query("update fof.admin_config set secret_sha256 = 'my plaintext password' where id = 1");
  } catch {
    rejected = true;
  }
  check("CHECK rejects a non-hash value (e.g. plaintext)", rejected);
  const sqlHash = await pg.query<{ h: string }>(`select encode(sha256(convert_to($1,'UTF8')),'hex') as h`, [SECRET]);
  check("README SQL hash recipe == node sha256", sqlHash.rows[0].h === HASH);

  console.log("db: fof_rate_hit");
  const r1 = await rpc<{ allowed: boolean; remaining: number; reset_at: number }[]>("fof_rate_hit", { p_key: "t:1", p_limit: 2, p_window_seconds: 60 });
  const r2 = await rpc<typeof r1>("fof_rate_hit", { p_key: "t:1", p_limit: 2, p_window_seconds: 60 });
  const r3 = await rpc<NonNullable<typeof r1>>("fof_rate_hit", { p_key: "t:1", p_limit: 2, p_window_seconds: 60 });
  check("returns array of row objects", Array.isArray(r1) && r1.length === 1 && typeof r1[0].allowed === "boolean", r1);
  check("1st allowed, remaining 1", r1?.[0].allowed === true && r1[0].remaining === 1, r1);
  check("2nd allowed, remaining 0", r2?.[0].allowed === true && r2[0].remaining === 0, r2);
  const now = Date.now() / 1000;
  check("3rd denied", r3?.[0].allowed === false && r3[0].remaining === 0, r3);
  check("reset_at is epoch seconds number ~now+60", typeof r3?.[0].reset_at === "number" && Math.abs(r3[0].reset_at - (now + 60)) < 5, r3);
  const other = await rpc<NonNullable<typeof r1>>("fof_rate_hit", { p_key: "t:2", p_limit: 2, p_window_seconds: 60 });
  check("independent key", other?.[0].allowed === true && other[0].remaining === 1);

  console.log("db: fof_rate_refund (0006)");
  for (let i = 0; i < 2; i++) await rpc("fof_rate_hit", { p_key: "t:3", p_limit: 2, p_window_seconds: 60 }); // at the limit
  check("refund gives one token back", (await rpc("fof_rate_refund", { p_key: "t:3" })) === true);
  const r4 = await rpc<NonNullable<typeof r1>>("fof_rate_hit", { p_key: "t:3", p_limit: 2, p_window_seconds: 60 });
  check("the refunded token can be used again", r4?.[0].allowed === true && r4[0].remaining === 0, r4);
  check("unknown key -> false", (await rpc("fof_rate_refund", { p_key: "t:none" })) === false);
  await pg.exec("update fof.rate_counters set count = 0 where key = 't:2'");
  check("never below zero", (await rpc("fof_rate_refund", { p_key: "t:2" })) === false);
  await pg.exec("insert into fof.rate_counters (key, count, reset_at) values ('t:old', 3, now() - interval '1 second')");
  check("expired window untouched", (await rpc("fof_rate_refund", { p_key: "t:old" })) === false);

  console.log("db: fof_spend_add / fof_spend_peek");
  check("peek empty day -> 0", (await rpc("fof_spend_peek", { p_day: DAY })) === 0);
  check("add 0.25 -> 0.25 (number)", (await rpc("fof_spend_add", { p_day: DAY, p_usd: 0.25 })) === 0.25);
  check("add 50 clamps to $2 -> 2.25", (await rpc("fof_spend_add", { p_day: DAY, p_usd: 50 })) === 2.25);
  check("negative add is ignored -> 2.25", (await rpc("fof_spend_add", { p_day: DAY, p_usd: -10 })) === 2.25);
  check("peek -> 2.25", (await rpc("fof_spend_peek", { p_day: DAY })) === 2.25);
  check("other day isolated -> 0", (await rpc("fof_spend_peek", { p_day: "2026-09-22" })) === 0);

  console.log("db: logging");
  const q1 = await rpc<number>("fof_log_query", { p_payload: { outcome: "success", capability: "generate", sessionId: "s1", prompt: "a", geo: { country: "CA" } } });
  await rpc("fof_log_query", { p_payload: { outcome: "error", error: "boom", capability: "generate", sessionId: "s1" } });
  await rpc("fof_log_query", { p_payload: { outcome: "refused", capability: "explain", sessionId: "s2" } });
  check("fof_log_query returns numeric id", typeof q1 === "number" && q1 > 0, q1);
  const e1 = await rpc<number>("fof_log_event", { p_payload: { event: "export_png", sessionId: "s1", props: { a: 1 } } });
  await rpc("fof_log_event", { p_payload: { event: "share", sessionId: "s2" } });
  check("fof_log_event returns numeric id", typeof e1 === "number", e1);
  const f1 = await rpc<number>("fof_feedback_add", { p_payload: { rating: 5, text: "ok" } });
  check("fof_feedback_add returns numeric id", typeof f1 === "number", f1);
  const d1 = await rpc<number>("fof_log_daily_audit", { p_payload: { kind: "summary", date: DAY, checked: 1 } });
  check("fof_log_daily_audit returns numeric id", typeof d1 === "number", d1);
  const stored = await pg.query<{ payload: { geo: { country: string } } }>("select payload from fof.conversations where id = $1", [q1]);
  check("jsonb payload round-trips", stored.rows[0]?.payload?.geo?.country === "CA");

  console.log("db: admin reads, correct secret");
  type Row = { id: number; created_at: string; payload: Record<string, unknown> };
  const list = await rpc<Row[]>("fof_admin_list", { p_secret: SECRET, p_limit: 50, p_offset: 0, p_outcome: null });
  check("admin_list -> 3 rows {id,created_at,payload}", Array.isArray(list) && list.length === 3 && "payload" in list[0] && typeof list[0].id === "number", list);
  const listF = await rpc<Row[]>("fof_admin_list", { p_secret: SECRET, p_limit: 50, p_offset: 0, p_outcome: "error,refused" });
  check("admin_list outcome filter (csv)", listF?.length === 2, listF);
  const listP = await rpc<Row[]>("fof_admin_list", { p_secret: SECRET, p_limit: 1, p_offset: 1 });
  check("admin_list pagination", listP?.length === 1);
  const sess = await rpc<Row[]>("fof_admin_session_list", { p_secret: SECRET, p_session: "s1", p_limit: 500 });
  check("admin_session_list s1 -> 2", sess?.length === 2, sess);
  const stats = await rpc<Record<string, unknown>>("fof_admin_stats", { p_secret: SECRET, p_since: null });
  check("admin_stats populated", !!stats && stats.total === 3 && stats.feedback_total === 1 && stats.distinct_sessions === 2, stats);
  check("admin_stats by_outcome", JSON.stringify(stats?.by_outcome) === JSON.stringify({ error: 1, success: 1, refused: 1 }) || (stats?.by_outcome as Record<string, number>)?.success === 1);
  check("admin_stats spend_total number", stats?.spend_total === 2.25, stats?.spend_total);
  check("admin_stats by_day / by_hour arrays (America/Toronto tz)", Array.isArray(stats?.by_day) && Array.isArray(stats?.by_hour) && (stats?.by_day as unknown[]).length >= 1);
  const statsFuture = await rpc<Record<string, unknown>>("fof_admin_stats", { p_secret: SECRET, p_since: "2999-01-01T00:00:00" });
  check("admin_stats p_since window", statsFuture?.total === 0, statsFuture?.total);
  const statsNoSince = await rpc<Record<string, unknown>>("fof_admin_stats", { p_secret: SECRET });
  check("admin_stats without p_since uses default", statsNoSince?.total === 3);
  const fb = await rpc<Row[]>("fof_admin_feedback", { p_secret: SECRET, p_limit: 50, p_offset: 0 });
  check("admin_feedback -> 1 row", fb?.length === 1 && (fb[0].payload as { rating: number }).rating === 5, fb);
  const ev = await rpc<Record<string, unknown>>("fof_admin_events", { p_secret: SECRET, p_since: null, p_event: null });
  check("admin_events totals", ev?.total === 2 && Array.isArray(ev?.recent) && (ev.recent as unknown[]).length === 2, ev);
  const evF = await rpc<Record<string, unknown>>("fof_admin_events", { p_secret: SECRET, p_since: null, p_event: "share" });
  check("admin_events p_event filter", (evF?.recent as unknown[])?.length === 1);
  const au = await rpc<Row[]>("fof_admin_daily_audits", { p_secret: SECRET, p_limit: 200 });
  check("admin_daily_audits -> 1 row", au?.length === 1 && au[0].payload.kind === "summary", au);

  console.log("db: fof_admin_digest (0008)");
  {
    // A bounded day with real and internal rows; deleted afterwards so the
    // retention counts below are unchanged.
    const w = digestWindow(new Date("2031-03-05T13:07:00Z"));
    const at = (t: string) => `2031-03-04T${t}Z`;
    const conv = [
      [at("01:00:00"), { outcome: "success", capability: "generate", sessionId: "s9", prompt: "SECRET PROMPT TEXT", responseText: "SECRET REPLY", ms: 12000, geo: { country: "CA", city: "Toronto" }, visitor: { org: "Acme Bank" }, flow: { metadata: { title: "SECRET TITLE" }, edges: [{ rail: "Interac e-Transfer" }, { rail: "Interac e-Transfer" }, { rail: "Send $500 to bob@example.com" }] }, diag: { fallbackReason: "dropped", webSearchCalls: 2, webSearchUsd: 0.02 } }],
      [at("02:00:00"), { outcome: "success", capability: "generate", sessionId: "s11", ms: 20000, geo: { country: "US" }, flow: { edges: [{ rail: "ACH" }] } }],
      [at("03:00:00"), { outcome: "error", capability: "edit", sessionId: "s11", error: "SECRET ERROR", ms: 4000, geo: { country: "US" }, diag: { timedOut: "turn" } }],
      [at("04:00:00"), { outcome: "success", capability: "generate", sessionId: "owner", isInternal: true, internalReason: "flag", ms: 1000, geo: { country: "CA" } }],
      ["2031-03-05T00:00:00Z", { outcome: "success", capability: "generate", sessionId: "tomorrow", ms: 1 }],
      ["2031-03-03T23:59:59Z", { outcome: "success", capability: "generate", sessionId: "yesterday", ms: 1 }],
    ] as const;
    const ev = [
      [at("01:00:01"), { event: "diagram_rendered", sessionId: "s9", props: { is_internal: false } }],
      [at("05:00:00"), { event: "export_pdf", sessionId: "s10", props: { is_internal: false } }],
      [at("06:00:00"), { event: "cap_hit", sessionId: null, props: { reason: "cap_reached", is_internal: false } }],
      [at("07:00:00"), { event: "diagram_rendered", sessionId: "owner", props: { is_internal: true, internal_reason: "flag" } }],
    ] as const;
    const fb = [
      [at("01:30:00"), { rating: "up", comment: "SECRET COMMENT", email: "reader@example.com", flowTitle: "SECRET TITLE", sessionId: "s9" }],
      [at("02:30:00"), { rating: "down", sessionId: "s11" }],
      [at("04:30:00"), { rating: "down", isInternal: true }],
    ] as const;
    const ins = async (table: string, rows: ReadonlyArray<readonly [string, unknown]>) => {
      const out: number[] = [];
      for (const [t, p] of rows) out.push(Number((await pg.query<{ id: number }>(`insert into fof.${table} (created_at, payload) values ($1, $2) returning id`, [t, JSON.stringify(p)])).rows[0].id));
      return out;
    };
    const ids = { conversations: await ins("conversations", conv), events: await ins("events", ev), feedback: await ins("feedback", fb) };
    type Digest = DigestRaw & { conversations: Record<string, unknown>; events: Record<string, unknown>; feedback: Record<string, unknown> };
    const d = await rpc<Digest>("fof_admin_digest", { p_secret: SECRET, p_from: w.from, p_to: w.to });
    const c = d?.conversations ?? {};
    check("digest: window is the previous UTC day", w.day === "2031-03-04" && w.from === "2031-03-04T00:00:00.000Z" && w.to === "2031-03-05T00:00:00.000Z", w);
    check("digest: conversations in [from, to) only, internal left out", c.total === 3 && c.internal_excluded === 1, c);
    check("digest: by_outcome / success_by_capability", JSON.stringify(c.by_outcome) === JSON.stringify({ error: 1, success: 2 }) && (c.success_by_capability as Record<string, number>)?.generate === 2, c);
    check("digest: sessions across conversations and events", d?.sessions === 3 && c.sessions === 2 && d?.events.sessions === 2, d);
    check("digest: countries by count", (c.countries as { country: string; count: number }[]).map((r) => `${r.country}:${r.count}`).join() === "US:2,CA:1", c.countries);
    check("digest: rails counted once per conversation", (c.rails as { rail: string; count: number }[]).map((r) => `${r.rail}:${r.count}`).join("|") === "ACH:1|Interac e-Transfer:1|Send $500 to bob@example.com:1", c.rails);
    check("digest: latency over successful runs", JSON.stringify(c.latency_ms) === JSON.stringify({ n: 2, p50: 16000, p90: 19200 }), c.latency_ms);
    check("digest: fallbacks, timeouts, web searches", (c.fallbacks as Record<string, number>)?.dropped === 1 && (c.timeouts as Record<string, number>)?.turn === 1 && c.web_search_calls === 2 && c.web_search_usd === 0.02, c);
    const byEvent = (d?.events.by_event ?? {}) as Record<string, number>;
    check("digest: events, internal left out", d?.events.total === 3 && d?.events.internal_excluded === 1 && byEvent.cap_hit === 1 && byEvent.export_pdf === 1 && byEvent.diagram_rendered === 1, d?.events);
    check("digest: feedback up/down/notes, internal left out", d?.feedback.total === 2 && d?.feedback.up === 1 && d?.feedback.down === 1 && d?.feedback.with_note === 1 && d?.feedback.internal_excluded === 1, d?.feedback);
    const json = JSON.stringify(d);
    check("digest: no prompt, reply, error, comment, email, title, city or org in the SQL result", !/SECRET|reader@example\.com|Toronto|Acme/.test(json), json);
    const stats = await rpc<Record<string, unknown>>("fof_admin_stats", { p_secret: SECRET, p_since: "2031-03-04T00:00:00" });
    // fof_admin_stats has no upper bound, so it also counts the row at 00:00 the next day.
    check("digest: same internal exclusion as fof_admin_stats (0007)", stats?.internal_excluded === 1 && stats?.total === 4, stats);
    const mail = composeDigest({ window: w, raw: d, spendUsd: 1.5, capUsd: 20, credit: { remainingUsd: 40, low: false }, adminUrl: "https://flows.fintechnorth.ca/admin" });
    const sent = `${mail.subject}\n${mail.text}\n${mail.html}`;
    check("digest email from real SQL output: keeps catalogue rails, drops the free-text rail", mail.text.includes("Interac e-Transfer 1") && mail.text.includes("ACH 1") && mail.text.includes("other 1") && !sent.includes("bob@example.com") && !sent.includes("$500"), mail.text);
    check("digest email from real SQL output: no text, no emails", !/SECRET|reader@example\.com|Toronto|Acme|@/.test(sent), sent);
    check("digest: wrong secret -> {}", JSON.stringify(await rpc("fof_admin_digest", { p_secret: "wrong", p_from: w.from, p_to: w.to })) === "{}");
    check("digest: window over 7 days -> {}", JSON.stringify(await rpc("fof_admin_digest", { p_secret: SECRET, p_from: "2031-01-01T00:00:00Z", p_to: w.to })) === "{}");
    check("digest: reversed window -> {}", JSON.stringify(await rpc("fof_admin_digest", { p_secret: SECRET, p_from: w.to, p_to: w.from })) === "{}");
    const exec4 = await pg.query<{ ok: boolean }>("select has_function_privilege('public', 'public.fof_admin_digest(text, text, text)', 'execute') as ok");
    check("digest: EXECUTE revoked from PUBLIC", exec4.rows[0].ok === false);
    for (const [table, list] of Object.entries(ids)) await pg.query(`delete from fof.${table} where id = any($1::bigint[])`, [list]);
  }

  console.log("db: admin reads, wrong / missing secret");
  for (const bad of ["wrong", "", null]) {
    const label = bad === null ? "null" : JSON.stringify(bad);
    check(`stats ${label} -> {}`, JSON.stringify(await rpc("fof_admin_stats", { p_secret: bad, p_since: null })) === "{}");
    check(`events ${label} -> {}`, JSON.stringify(await rpc("fof_admin_events", { p_secret: bad })) === "{}");
    check(`list ${label} -> []`, JSON.stringify(await rpc("fof_admin_list", { p_secret: bad })) === "[]");
    check(`session_list ${label} -> []`, JSON.stringify(await rpc("fof_admin_session_list", { p_secret: bad, p_session: "s1" })) === "[]");
    check(`feedback ${label} -> []`, JSON.stringify(await rpc("fof_admin_feedback", { p_secret: bad })) === "[]");
    check(`daily_audits ${label} -> []`, JSON.stringify(await rpc("fof_admin_daily_audits", { p_secret: bad })) === "[]");
  }
  check("secret is compared untrimmed (app trims first)", JSON.stringify(await rpc("fof_admin_stats", { p_secret: ` ${SECRET}` })) === "{}");

  console.log("db: legacy overload ambiguity");
  // Recreate the legacy 1-arg overload; direct SQL must still pick the
  // 2-arg signature because every parameter is named + cast.
  await pg.exec(`create function public.fof_admin_stats(p_secret text) returns jsonb language sql as $$ select '{"legacy":true}'::jsonb $$`);
  const amb = await rpc<Record<string, unknown>>("fof_admin_stats", { p_secret: SECRET });
  check("status probe resolves the 2-arg overload", amb?.total === 3 && !("legacy" in (amb ?? {})), amb);
  await pg.exec(setupSql); // 0002 drops the legacy overload again
  const after = await pg.query("select 1 from pg_proc where proname = 'fof_admin_stats'");
  check("re-running setup drops the legacy overload", after.rows.length === 1);

  console.log("db: query builder + fail-open semantics");
  check("unknown function -> no query", buildFofQuery("fof_nope", {}) === null);
  check("unknown argument -> no query", buildFofQuery("fof_admin_stats", { p_secret: "x", p_bogus: 1 }) === null);
  check("missing required argument -> no query", buildFofQuery("fof_spend_peek", {}) === null);
  const origErr = console.error;
  console.error = () => {};
  try {
    check("runFofQuery unknown arg -> null", (await rpc("fof_admin_stats", { p_bogus: 1, p_secret: SECRET })) === null);
    const hang: SqlExecutor = () => new Promise(() => {});
    const t0 = Date.now();
    check("hung executor -> null after timeout", (await runFofQuery(hang, "fof_spend_peek", { p_day: DAY }, 50)) === null && Date.now() - t0 < 1000);
    const boom: SqlExecutor = async () => {
      throw new Error("connection refused");
    };
    check("throwing executor -> null", (await runFofQuery(boom, "fof_spend_peek", { p_day: DAY }, 500)) === null);
    const late: SqlExecutor = () => new Promise((_, rej) => setTimeout(() => rej(new Error("late")), 30));
    check("late rejection after timeout is swallowed", (await runFofQuery(late, "fof_spend_peek", { p_day: DAY }, 5)) === null);
    await new Promise((r) => setTimeout(r, 60));
    const sqlErr = await rpc("fof_spend_add", { p_day: "not-a-date", p_usd: 1 });
    check("SQL error -> null", sqlErr === null);
  } finally {
    console.error = origErr;
  }


  console.log("db: shared flows (0005)");
  {
    const seed = Object.values(FLOW_CATALOG)[0];
    const prepared = prepareFlowForSharing({ ...seed, suggestedFollowups: [{ id: "f1", prompt: "a private prompt" }] });
    check("prepareFlowForSharing accepts a curated flow", prepared.ok);
    if (prepared.ok) {
      const shareRpc = <T,>(fn: "fof_share_put" | "fof_share_get", args: Record<string, unknown>) => rpc<T>(fn, args);
      const id = await storeSharedFlow(shareRpc, prepared.flow);
      check("storeSharedFlow returns a 10-char base62 id", typeof id === "string" && /^[A-Za-z0-9]{10}$/.test(id), id);
      const loaded = id ? await loadSharedFlow(shareRpc, id) : null;
      check("loadSharedFlow round-trips the flow", loaded?.metadata.title === seed.metadata.title && loaded?.edges.length === seed.edges.length);
      const row = await pg.query<{ flow: Record<string, unknown> }>("select flow from fof.shared_flows where id = $1", [id]);
      check("stored row holds no follow-up prompts", row.rows.length === 1 && !("suggestedFollowups" in row.rows[0].flow) && !JSON.stringify(row.rows[0].flow).includes("a private prompt"));
      check("put never overwrites an existing id", (await rpc("fof_share_put", { p_id: id, p_flow: { x: 1 } })) === false);
      let n = 0;
      const clashing = () => (n++ === 0 ? (id as string) : generateShareId());
      const id2 = await storeSharedFlow(shareRpc, prepared.flow, clashing);
      check("storeSharedFlow retries on an id collision", !!id2 && id2 !== id && n === 2, { id2, n });
      check("get unknown id -> null", (await rpc("fof_share_get", { p_id: "ZZZZZZZZZZ" })) === null);
      check("get malformed id -> null", (await rpc("fof_share_get", { p_id: "../etc'--" })) === null);
      check("loadSharedFlow malformed id -> null without a query", (await loadSharedFlow(async () => { throw new Error("should not query"); }, "short")) === null);
      check("put refuses a malformed id", (await rpc("fof_share_put", { p_id: "bad id!", p_flow: { a: 1 } })) === false);
      check("put refuses a non-object", (await rpc("fof_share_put", { p_id: "AAAAAAAAAA", p_flow: [1, 2] })) === false);
      check("put refuses > 64 KB", (await rpc("fof_share_put", { p_id: "BBBBBBBBBB", p_flow: { big: "x".repeat(70_000) } })) === false);
      await pg.query("update fof.shared_flows set created_at = now() - interval '91 days' where id = $1", [id2]);
      check("get stops returning a row older than 90 days", (await rpc("fof_share_get", { p_id: id2 })) === null);
      const exec3 = await pg.query<{ a: boolean; b: boolean }>("select has_function_privilege('public', 'public.fof_share_put(text, jsonb)', 'execute') as a, has_function_privilege('public', 'public.fof_share_get(text)', 'execute') as b");
      check("share functions: EXECUTE revoked from PUBLIC", exec3.rows[0].a === false && exec3.rows[0].b === false);
    }
  }

  console.log("db: least-privilege.sql (fof_app)");
  const lp = readFileSync(join(process.cwd(), "db", "least-privilege.sql"), "utf8").replaceAll(":'app_password'", "'test-only-not-a-real-password'");
  await pg.exec(lp);
  await pg.exec(lp); // idempotent
  await pg.exec("set role fof_app");
  const asApp = <T>(fn: string, args: Record<string, unknown>) => rpc<T>(fn, args);
  check("fof_app can EXECUTE spend_peek", (await asApp("fof_spend_peek", { p_day: DAY })) === 2.25);
  check("fof_app can EXECUTE log_event", typeof (await asApp("fof_log_event", { p_payload: { event: "as_app" } })) === "number");
  check("fof_app admin read still secret-gated", JSON.stringify(await asApp("fof_admin_stats", { p_secret: "wrong" })) === "{}");
  const denied = async (sql: string) => {
    try {
      await pg.query(sql);
      return false;
    } catch {
      return true;
    }
  };
  check("fof_app cannot SELECT fof tables", await denied("select * from fof.conversations limit 1"));
  check("fof_app cannot INSERT into fof tables", await denied("insert into fof.daily_spend(day, usd) values ('2020-01-01', 1)"));
  check("fof_app cannot read admin_config", await denied("select secret_sha256 from fof.admin_config"));
  check("fof_app cannot CREATE in fof", await denied("create table fof.evil(x int)"));
  check("fof_app can EXECUTE rate_refund", (await asApp("fof_rate_refund", { p_key: "t:none" })) === false);
  check("fof_app can EXECUTE share_get", (await asApp("fof_share_get", { p_id: "ZZZZZZZZZZ" })) === null);
  check("fof_app cannot SELECT fof.shared_flows", await denied("select * from fof.shared_flows limit 1"));
  await pg.exec("reset role");

  console.log("db: fof_purge_expired (retention, 0004)");
  {
    type Purge = Record<string, number>;
    const ids = async (sql: string) => (await pg.query<{ id: number }>(sql)).rows.map((r) => Number(r.id));
    // Old (100 days) rows must go; recent (89 days, now) rows must stay.
    const oldConv = await ids(`insert into fof.conversations (created_at, payload) values
      (now() - interval '100 days', '{"outcome":"success","old":1}'), (now() - interval '400 days', '{"old":2}') returning id`);
    const edgeConv = await ids(`insert into fof.conversations (created_at, payload) values (now() - interval '89 days', '{"edge":1}') returning id`);
    const oldFb = await ids(`insert into fof.feedback (created_at, payload) values (now() - interval '91 days', '{"rating":1}') returning id`);
    const oldEv = await ids(`insert into fof.events (created_at, payload) values
      (now() - interval '120 days', '{"event":"old"}'), (now() - interval '95 days', '{"event":"old"}'), (now() - interval '91 days', '{"event":"old"}') returning id`);
    const edgeEv = await ids(`insert into fof.events (created_at, payload) values (now() - interval '80 days', '{"event":"edge"}') returning id`);
    const oldAu = await ids(`insert into fof.daily_audits (created_at, payload) values (now() - interval '200 days', '{"kind":"old"}') returning id`);
    await pg.exec(`insert into fof.rate_counters (key, count, reset_at) values
      ('purge:stale', 3, now() - interval '2 hours'), ('purge:recent', 3, now() - interval '30 minutes')`);
    await pg.exec(`insert into fof.daily_spend (day, usd) values
      (current_date - 401, 1.5), (current_date - 399, 1.25), (current_date, 0.5)
      on conflict (day) do update set usd = excluded.usd`);
    const count = async (sql: string) => Number((await pg.query<{ n: number }>(sql)).rows[0].n);
    const expected = {
      conversations: await count("select count(*)::int as n from fof.conversations where created_at < now() - interval '90 days'"),
      feedback: await count("select count(*)::int as n from fof.feedback where created_at < now() - interval '90 days'"),
      events: await count("select count(*)::int as n from fof.events where created_at < now() - interval '90 days'"),
      daily_audits: await count("select count(*)::int as n from fof.daily_audits where created_at < now() - interval '90 days'"),
      rate_counters: await count("select count(*)::int as n from fof.rate_counters where reset_at < now() - interval '1 hour'"),
      daily_spend: await count("select count(*)::int as n from fof.daily_spend where day < current_date - 400"),
      shared_flows: await count("select count(*)::int as n from fof.shared_flows where created_at < now() - interval '90 days'"),
    };
    check("fixture: expected purge counts", expected.conversations === 2 && expected.feedback === 1 && expected.events === 3 && expected.daily_audits === 1 && expected.rate_counters === 1 && expected.daily_spend === 1 && expected.shared_flows === 1, expected);
    const totalsBefore = await count("select (select count(*) from fof.conversations) + (select count(*) from fof.feedback) + (select count(*) from fof.events) + (select count(*) from fof.daily_audits) as n");

    const origErr = console.error;
    console.error = () => {};
    try {
      check("p_days < 30 is refused (-> null)", (await rpc("fof_purge_expired", { p_days: 0 })) === null);
      check("p_days null is refused (-> null)", (await rpc("fof_purge_expired", { p_days: null })) === null);
    } finally {
      console.error = origErr;
    }
    check("refused purge deleted nothing", (await count("select (select count(*) from fof.conversations) + (select count(*) from fof.feedback) + (select count(*) from fof.events) + (select count(*) from fof.daily_audits) as n")) === totalsBefore);

    const q = buildFofQuery("fof_purge_expired", {});
    check("default call uses p_days 90", !!q && q.params[0] === 90, q);
    const out = await rpc<Purge>("fof_purge_expired", { p_days: 90 });
    check("returns jsonb of deleted counts", !!out && out.days === 90 && typeof out.conversations === "number", out);
    check("deleted counts match", !!out && (Object.keys(expected) as (keyof typeof expected)[]).every((k) => out[k] === expected[k]), { out, expected });
    const gone = async (table: string, list: number[]) => (await count(`select count(*)::int as n from fof.${table} where id = any('{${list.join(",")}}'::bigint[])`)) === 0;
    check("old conversations deleted", await gone("conversations", oldConv));
    check("old feedback deleted", await gone("feedback", oldFb));
    check("old events deleted", await gone("events", oldEv));
    check("old daily_audits deleted", await gone("daily_audits", oldAu));
    check("89-day conversation survives", !(await gone("conversations", edgeConv)));
    check("80-day event survives", !(await gone("events", edgeEv)));
    check("recent conversations survive", (await count("select count(*)::int as n from fof.conversations where created_at > now() - interval '1 day'")) === 3);
    check("recent feedback/events/audits survive", (await count("select count(*)::int as n from fof.feedback where created_at > now() - interval '1 day'")) === 1 &&
      (await count("select count(*)::int as n from fof.events where created_at > now() - interval '1 day'")) === 3 &&
      (await count("select count(*)::int as n from fof.daily_audits where created_at > now() - interval '1 day'")) === 1);
    check("stale rate counter deleted, recent + live kept", (await count("select count(*)::int as n from fof.rate_counters where key = 'purge:stale'")) === 0 &&
      (await count("select count(*)::int as n from fof.rate_counters where key in ('purge:recent', 't:1', 't:2')")) === 3);
    check("daily_spend: only >400-day rows deleted", (await count("select count(*)::int as n from fof.daily_spend where day = current_date - 401")) === 0 &&
      (await count("select count(*)::int as n from fof.daily_spend where day in (current_date - 399, current_date)")) === 2);
    check("expired shared flow deleted, fresh one kept", (await count("select count(*)::int as n from fof.shared_flows")) === 1);
    check("admin_config untouched", (await count("select count(*)::int as n from fof.admin_config where secret_sha256 is not null")) === 1);
    const again = await rpc<Purge>("fof_purge_expired", { p_days: 90 });
    check("second purge deletes nothing", !!again && ["conversations", "feedback", "events", "daily_audits", "shared_flows", "rate_counters", "daily_spend"].every((k) => again[k] === 0), again);
    const exec2 = await pg.query<{ ok: boolean }>("select has_function_privilege('public', 'public.fof_purge_expired(integer)', 'execute') as ok");
    check("EXECUTE revoked from PUBLIC", exec2.rows[0].ok === false);
    await pg.exec("set role fof_app");
    check("fof_app can EXECUTE purge(90)", typeof (await rpc<Purge>("fof_purge_expired", { p_days: 90 }))?.conversations === "number");
    console.error = () => {};
    try {
      check("fof_app cannot purge recent data (p_days 1 refused)", (await rpc("fof_purge_expired", { p_days: 1 })) === null);
    } finally {
      console.error = origErr;
    }
    await pg.exec("reset role");
  }

  console.log("db: liveness probe cache");
  {
    let clock = 0;
    const seen: number[] = [];
    let up = true;
    const probe = createLivenessProbe(
      async (t) => {
        seen.push(t);
        return up;
      },
      { ttlMs: 45_000, timeoutMs: 2_500, coldTimeoutMs: 5_000, now: () => clock },
    );
    check("first probe uses cold-start timeout (5s)", (await probe.check()) === true && seen[0] === 5_000);
    check("cached within TTL (no second probe)", (await probe.check()) === true && seen.length === 1);
    clock = 50_000;
    check("after TTL re-probes with short timeout", (await probe.check()) === true && seen[1] === 2_500);
    up = false;
    probe.invalidate();
    check("invalidate -> re-probe, reports down", (await probe.check()) === false && seen.length === 3);
    clock = 100_000;
    up = true;
    check("after a failure, next probe gets cold timeout again", (await probe.check()) === true && seen[3] === 5_000);
    const throwing = createLivenessProbe(async () => {
      throw new Error("x");
    }, { ttlMs: 1, timeoutMs: 1, coldTimeoutMs: 1 });
    check("throwing probe -> false", (await throwing.check()) === false);
    let calls = 0;
    const slow = createLivenessProbe(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return true;
    }, { ttlMs: 1000, timeoutMs: 1, coldTimeoutMs: 1 });
    await Promise.all([slow.check(), slow.check(), slow.check()]);
    check("concurrent checks share one in-flight probe", calls === 1);
  }

  console.log("security: ipRateKey (hashed IPv4 /32, IPv6 /64)");
  check("ipv4 hashed, not raw", /^ip_[0-9a-f]{24}$/.test(ipRateKey("203.0.113.7")) && !ipRateKey("203.0.113.7").includes("203.0.113.7"));
  check("ipv6 hashed, not raw or /64", /^ip_[0-9a-f]{24}$/.test(ipRateKey("2001:db8:abcd:12:1:2:3:4")) && !ipRateKey("2001:db8:abcd:12:1:2:3:4").includes("2001:db8"));
  check("same /64 -> same key", ipRateKey("2001:db8:abcd:12::1") === ipRateKey("2001:0db8:abcd:0012:ffff::9"));
  check("different /64 -> different key", ipRateKey("2001:db8:abcd:13::1") !== ipRateKey("2001:db8:abcd:12::1"));
  check("compressed prefix == expanded prefix", ipRateKey("2001:db8::1") === ipRateKey("2001:db8:0:0:1::1"));
  check("ipv4-mapped ipv6 -> same key as ipv4", ipRateKey("::ffff:198.51.100.2") === ipRateKey("198.51.100.2"));
  check("unknown -> one stable hashed bucket", ipRateKey("unknown") === ipRateKey("unknown") && ipRateKey("unknown") !== "unknown");
  {
    // What fof_rate_hit would persist for a hashed key: no IP in rate_counters.
    const k = `admin-unlock:${ipRateKey("203.0.113.7")}`;
    await rpc("fof_rate_hit", { p_key: k, p_limit: 5, p_window_seconds: 60 });
    const leaked = await pg.query("select key from fof.rate_counters where key like '%203.0.113%' or key ~ '[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+'");
    check("rate_counters holds no raw IPv4 after a hashed hit", leaked.rows.length === 0, leaked.rows);
  }

  console.log("db: backend selection by env");
  const keep = { ...process.env };
  const setEnv = (e: Record<string, string | undefined>) => {
    for (const k of ["DATABASE_URL"]) delete process.env[k];
    for (const [k, v] of Object.entries(e)) if (v !== undefined) process.env[k] = v;
  };
  try {
    setEnv({});
    check("no env -> none", dbBackend() === null && !dbEnabled());
    check("no env -> fofRpc null", (await fofRpc("fof_spend_peek", { p_day: DAY })) === null);
    setEnv({ DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db" });
    check("DATABASE_URL -> neon", dbBackend() === "neon" && dbEnabled());
    setEnv({ DATABASE_URL: "   " });
    check("blank DATABASE_URL ignored", dbBackend() === null);
    setEnv({ DATABASE_URL: "not a connection string" });
    check("malformed DATABASE_URL -> fofRpc null, no throw", (await fofRpc("fof_spend_peek", { p_day: DAY }, 1500)) === null);
    setEnv({});
    check("no backend -> dbLive false", (await dbLive()) === false);
    setEnv({ DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db" });
    check("unreachable Neon host -> dbLive false (store reported down)", (await dbLive()) === false);
    check("unreachable Neon host -> fofRpc null, no throw", (await fofRpc("fof_spend_peek", { p_day: DAY }, 1500)) === null);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }

  await pg.close();
  console.log(`\ncheck-db: ${passes} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
