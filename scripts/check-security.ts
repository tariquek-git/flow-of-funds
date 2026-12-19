/**
 * Security regression checks (review 2026-09-24: H2, H3, M1, M2, M4, L1, L2, M7).
 * Offline, no AI spend, no network. Run: npx tsx scripts/check-security.ts
 */
// Offline guarantee (no keys, no shared store): must be the FIRST import,
// since ES imports are hoisted above any statements in this file.
import "./security-offline-env";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

import { handoffAction, HANDOFF_TOKEN_TTL_MS } from "../src/lib/handoff";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import { validateRequestFlow } from "../src/lib/schema/validate";
import { FLOW_REQUEST_LIMITS } from "../src/lib/schema/flow";
import type { FlowOfFunds } from "../src/lib/schema/flow";
import {
  CRITIQUE_FLOW_MAX_BYTES,
  estimateRunCeilingUsd,
  proseMaxCompletionTokens,
} from "../src/lib/agent/limits";
import { POST } from "../src/app/api/agent/route";
import { ipRateKey, networkKeyForIp } from "../src/lib/ipkey";
import { rateLimit } from "../src/lib/ratelimit";
import { GET as retentionCron } from "../src/app/api/cron/retention/route";
import { GET as digestCron } from "../src/app/api/cron/daily-digest/route";
import { NextRequest } from "next/server";
import { verifyTurnstile } from "../src/lib/turnstile";
import { alertWebhookUrl, notifyCapHit, resetCapAlert } from "../src/lib/capAlert";
import { DEFAULT_HEAVY_PER_IP_PER_DAY, heavyPerIpPerDay, resetInstanceCeiling } from "../src/lib/agent/ceiling";
import { moderationText, runAgent } from "../src/lib/agent/run";
import { acquireRun, activeCount, leaseTtlMs, refusalMessage } from "../src/lib/agent/concurrency";
import { safeNextPath } from "../src/lib/safeNext";
import { decodeHashToFlow, encodeFlowToHash, MAX_HASH_CHARS } from "../src/lib/share";
import { elementProvenance } from "../src/lib/export/exhibit";
import { buildTrustReceipt } from "../src/lib/trust/receipt";
import { normalizeFlowStructure } from "../src/lib/schema/normalize";
import { provenanceFingerprint } from "../src/lib/trust/sharedProvenance";
import type { AgentRequest, StreamEvent } from "../src/lib/agent/types";
import { crossOriginRefusal } from "../src/lib/sameOrigin";
import { POST as feedbackPost } from "../src/app/api/feedback/route";
import { POST as eventPost } from "../src/app/api/event/route";
import { POST as sharePost } from "../src/app/api/share/route";
import { POST as unlockPost } from "../src/app/api/unlock/route";
import { POST as adminUnlockPost } from "../src/app/api/admin-unlock/route";
import { refundRateLimit } from "../src/lib/ratelimit";
import { FLOW_CATALOG as CATALOG } from "../src/lib/flows/catalog";
import { matchesCuratedSeed } from "../src/lib/trust/sharedProvenance";
import { prepareFlowForSharing } from "../src/lib/sharedFlows";
import { friendlyProviderError, PAUSED_COPY } from "../src/lib/agent/providerError";
import { looksPaused } from "../src/lib/state/store";

let ipSeq = 0;
/** Unique documentation-range IPv4 per call unless one is given. */
function freshIp() {
  ipSeq++;
  return `198.51.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
}
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
async function callAgent(body: Record<string, unknown>, opts: { ip?: string; origin?: string | null; ua?: string | null } = {}) {
  const headers: Record<string, string> = {
    host: "localhost:3000",
    "content-type": "application/json",
    "x-real-ip": opts.ip ?? freshIp(),
    "x-fof-notrack": "1",
    "user-agent": opts.ua ?? BROWSER_UA,
  };
  if (opts.ua === null) delete headers["user-agent"];
  if (opts.origin !== null) headers.origin = opts.origin ?? "http://localhost:3000";
  const res = await POST(
    new Request("http://localhost:3000/api/agent", { method: "POST", headers, body: JSON.stringify(body) }) as never,
  );
  const text = await res.text(); // drain the SSE stream so slots release
  return { status: res.status, text };
}
function seed(): FlowOfFunds {
  return structuredClone((Object.values(FLOW_CATALOG)[0] as { flow?: FlowOfFunds }).flow ?? (Object.values(FLOW_CATALOG)[0] as unknown as FlowOfFunds));
}

let failures = 0;
let passes = 0;
async function check(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    const r = await fn();
    if (r === false) throw new Error("returned false");
    passes++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ ${name}: ${(e as Error).message}`);
  }
}
function eq<T>(a: T, b: T, msg = "") {
  if (a !== b) throw new Error(`${msg} expected ${String(b)}, got ${String(a)}`);
}

async function main() {
  // ── M1: ?q auto-run only with same-origin proof ─────────────────────────
  console.log("M1 studio ?q handoff");
  const origin = "https://flows.fintechnorth.ca";
  const now = 1_000_000;
  await check("cross-site referrer prefills, never runs", () =>
    eq(handoffAction({ q: "card flow", token: null, referrer: "https://evil.example/", origin, now }), "prefill"),
  );
  await check("no referrer and no token prefills", () =>
    eq(handoffAction({ q: "card flow", token: null, referrer: "", origin, now }), "prefill"),
  );
  await check("same-origin landing referrer runs", () =>
    eq(handoffAction({ q: "card flow", token: null, referrer: `${origin}/`, origin, now }), "run"),
  );
  await check("look-alike origin prefix does not count as same-origin", () =>
    eq(
      handoffAction({ q: "x", token: null, referrer: "https://flows.fintechnorth.ca.evil.example/", origin, now }),
      "prefill",
    ),
  );
  await check("fresh matching token runs even without referrer", () =>
    eq(handoffAction({ q: "card flow", token: { q: "card flow", ts: now - 1000 }, referrer: "", origin, now }), "run"),
  );
  await check("token for a different prompt does not authorise this one", () =>
    eq(handoffAction({ q: "other", token: { q: "card flow", ts: now }, referrer: "", origin, now }), "prefill"),
  );
  await check("stale token prefills", () =>
    eq(
      handoffAction({
        q: "card flow",
        token: { q: "card flow", ts: now - HANDOFF_TOKEN_TTL_MS - 1 },
        referrer: "",
        origin,
        now,
      }),
      "prefill",
    ),
  );

  // ── H3: critique budget + request bounds ────────────────────────────────
  console.log("H3 critique budget and flow bounds");
  await check("every curated seed passes the request bounds", () => {
    for (const [id, entry] of Object.entries(FLOW_CATALOG)) {
      const flow = (entry as { flow?: unknown }).flow ?? entry;
      const r = validateRequestFlow(flow);
      if (!r.ok) throw new Error(`${id}: ${r.errors.slice(0, 2).join("; ")}`);
      if (JSON.stringify(flow).length > CRITIQUE_FLOW_MAX_BYTES / 2) throw new Error(`${id} leaves <2x headroom`);
    }
  });
  await check("too many nodes is rejected", () => {
    const f = seed();
    const n = f.nodes[0];
    f.nodes = Array.from({ length: FLOW_REQUEST_LIMITS.nodes + 1 }, (_, i) => ({ ...n, id: `n${i}` }));
    f.edges = [{ ...f.edges[0], source: "n0", target: "n1" }];
    eq(validateRequestFlow(f).ok, false);
  });
  await check("oversized node label is rejected", () => {
    const f = seed();
    f.nodes[0].label = "x".repeat(FLOW_REQUEST_LIMITS.label + 1);
    eq(validateRequestFlow(f).ok, false);
  });
  await check("oversized node description is rejected", () => {
    const f = seed();
    f.nodes[0].description = "x".repeat(FLOW_REQUEST_LIMITS.description + 1);
    eq(validateRequestFlow(f).ok, false);
  });
  await check("critique output cap is well under the old 32k", () => proseMaxCompletionTokens("critique", true) <= 12_000);
  await check("explain output cap is 2k on a non-reasoning model", () => eq(proseMaxCompletionTokens("explain", false), 2_000));
  await check("critique estimate > explain estimate and > $0 on openai", () => {
    const c = estimateRunCeilingUsd({ provider: "openai", capability: "critique", requestChars: 40_000 });
    const e = estimateRunCeilingUsd({ provider: "openai", capability: "explain", requestChars: 40_000 });
    return c > e && e > 0;
  });
  await check("fixture provider estimates $0", () =>
    eq(estimateRunCeilingUsd({ provider: "fixture", capability: "critique", requestChars: 1e6 }), 0),
  );
  await check("route rejects a critique flow over 40 KB with 413", async () => {
    const f = seed();
    f.metadata.narrative = "x".repeat(CRITIQUE_FLOW_MAX_BYTES);
    eq((await callAgent({ capability: "critique", prompt: "critique this ACH flow", history: [], currentFlow: f })).status, 413);
  });
  await check("route rejects an over-bound flow with 400", async () => {
    const f = seed();
    f.nodes[0].label = "x".repeat(FLOW_REQUEST_LIMITS.label + 1);
    eq((await callAgent({ capability: "edit", prompt: "rename the issuer", history: [], currentFlow: f })).status, 400);
  });
  await check("critique has its own tight burst bucket (4th in 10 min is 429)", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (await callAgent({ capability: "critique", prompt: "critique this ACH flow", history: [], currentFlow: seed() }, { ip })).status,
      );
    }
    if (statuses.slice(0, 3).some((s) => s !== 200) || statuses[3] !== 429) throw new Error(statuses.join(","));
  });

  // ── H2: origin bypass mitigations ───────────────────────────────────────
  console.log("H2 origin bypass: /64 keys, Turnstile hostname, global ceilings");
  await check("IPv6 addresses in one /64 share a key", () =>
    eq(ipRateKey("2001:db8:1:2:aaaa::1"), ipRateKey("2001:0db8:0001:0002:ffff:ffff:ffff:ffff")),
  );
  await check("IPv6 in different /64s get different keys", () =>
    ipRateKey("2001:db8:1:2::1") !== ipRateKey("2001:db8:1:3::1"),
  );
  await check("IPv6 network key is the /64 prefix", () => eq(networkKeyForIp("2001:db8::1"), "2001:db8:0:0::/64"));
  await check("IPv4 network key stays /32", () => eq(networkKeyForIp("203.0.113.9"), "203.0.113.9"));
  await check("IPv4-mapped IPv6 keys as the IPv4", () => eq(ipRateKey("::ffff:203.0.113.9"), ipRateKey("203.0.113.9")));
  await check("different IPv4s get different keys", () => ipRateKey("203.0.113.9") !== ipRateKey("203.0.113.10"));
  await check("unknown is one stable shared (fail-safe) bucket", () => eq(ipRateKey("unknown"), ipRateKey(" unknown ")));
  await check("agent route keys per-IP limits with the one ipRateKey helper", () => {
    const route = readFileSync(join(process.cwd(), "src/app/api/agent/route.ts"), "utf8");
    if (!route.includes(": ipRateKey(ip);")) throw new Error("route does not use ipRateKey");
  });

  // ── Retention/privacy: rate-limit keys never store the raw IP ─────────────
  console.log("Privacy: hashed rate-limit keys");
  const sampleIps = [
    "203.0.113.9",
    "198.51.100.23",
    "2001:db8:abcd:12:1:2:3:4",
    "2001:0db8:abcd:0012::9",
    "::ffff:192.0.2.77",
    "[2001:db8::1]",
    "fe80::1%eth0",
    "unknown",
  ];
  await check("ipRateKey is ip_ + 24 hex chars", () => {
    for (const ip of sampleIps) if (!/^ip_[0-9a-f]{24}$/.test(ipRateKey(ip))) throw new Error(`${ip} -> ${ipRateKey(ip)}`);
  });
  await check("ipRateKey never contains the raw IP, its /64, or any octet run", () => {
    for (const ip of sampleIps) {
      const k = ipRateKey(ip);
      const net = networkKeyForIp(ip);
      if (k.includes(ip) || k.includes(net) || k.includes(net.replace("::/64", ""))) throw new Error(`${ip} leaked in ${k}`);
      if (/\d{1,3}\.\d{1,3}/.test(k) || k.includes(":")) throw new Error(`address-like text in ${k}`);
    }
  });
  await check("ipRateKey is stable per network across calls", () =>
    eq(ipRateKey("2001:db8:abcd:12::1"), ipRateKey("2001:db8:abcd:12:ffff::2")),
  );
  await check("ipRateKey depends on the server secret (HMAC, not a bare hash)", () => {
    const keep = { cron: process.env.CRON_SECRET, admin: process.env.FOF_ADMIN_SECRET };
    try {
      delete process.env.FOF_ADMIN_SECRET;
      process.env.CRON_SECRET = "secret-a-test-only";
      const a = ipRateKey("203.0.113.9");
      process.env.CRON_SECRET = "secret-b-test-only";
      const b = ipRateKey("203.0.113.9");
      delete process.env.CRON_SECRET;
      process.env.FOF_ADMIN_SECRET = "secret-a-test-only";
      const c = ipRateKey("203.0.113.9");
      if (a === b) throw new Error("key ignores the secret");
      eq(a, c, "FOF_ADMIN_SECRET fallback uses the same derivation");
    } finally {
      for (const [k, v] of [["CRON_SECRET", keep.cron], ["FOF_ADMIN_SECRET", keep.admin]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
  await check("rateLimit hashes a raw IP itself (same bucket as ipRateKey)", async () => {
    const ip = "192.0.2.201";
    await rateLimit("privacy-probe", ip, 2, 60);
    await rateLimit("privacy-probe", ipRateKey(ip), 2, 60);
    const third = await rateLimit("privacy-probe", ip, 2, 60);
    eq(third.ok, false, "raw and hashed ids must share one bucket");
  });
  await check("rateLimit leaves non-IP ids (bridge:<user>) alone", async () => {
    const a = await rateLimit("privacy-probe-2", "bridge:alice", 1, 60);
    const b = await rateLimit("privacy-probe-2", "bridge:bob", 1, 60);
    eq(a.ok && b.ok, true);
  });

  await check("route: rotating IPv6 inside one /64 hits the flood limit", async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (await callAgent({ capability: "explain", prompt: "how does ach work", history: [] }, { ip: `2001:db8:77:1::${(i + 1).toString(16)}` })).status;
    }
    eq(last, 429);
  });

  {
    const saved = { ...process.env };
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "site";
    process.env.TURNSTILE_SECRET_KEY = "secret";
    try {
      const fake = (hostname: string) =>
        (async () => new Response(JSON.stringify({ success: true, hostname }), { status: 200 })) as unknown as typeof fetch;
      await check("turnstile: token from another hostname is refused", async () => {
        const r = await verifyTurnstile("tok", "203.0.113.1", "flows.fintechnorth.ca", fake("evil.example"));
        eq(r.ok, false);
      });
      await check("turnstile: token for our host (port ignored) passes", async () => {
        const r = await verifyTurnstile("tok", "203.0.113.1", "flows.fintechnorth.ca:443", fake("flows.fintechnorth.ca"));
        eq(r.ok, true);
      });
      await check("turnstile: TURNSTILE_ALLOWED_HOSTNAMES pins the host", async () => {
        process.env.TURNSTILE_ALLOWED_HOSTNAMES = "flows.fintechnorth.ca";
        const r = await verifyTurnstile("tok", null, "preview.vercel.app", fake("preview.vercel.app"));
        delete process.env.TURNSTILE_ALLOWED_HOSTNAMES;
        eq(r.ok, false);
      });
      await check("route: forged same-host Origin without a Turnstile token is 403 once keyed", async () => {
        const r = await callAgent({ capability: "critique", prompt: "critique this ACH flow", history: [], currentFlow: seed() });
        eq(r.status, 403);
      });
    } finally {
      process.env = saved;
    }
  }

  {
    const saved = process.env.FOF_INSTANCE_HEAVY_PER_MIN;
    process.env.FOF_INSTANCE_HEAVY_PER_MIN = "2";
    resetInstanceCeiling();
    try {
      await check("route: per-instance heavy ceiling refuses the 3rd heavy run/min across IPs", async () => {
        const s: number[] = [];
        for (let i = 0; i < 3; i++) s.push((await callAgent({ capability: "generate", prompt: "show a card flow", history: [] })).status);
        if (s[0] !== 200 || s[1] !== 200 || s[2] !== 429) throw new Error(s.join(","));
      });
    } finally {
      if (saved === undefined) delete process.env.FOF_INSTANCE_HEAVY_PER_MIN;
      else process.env.FOF_INSTANCE_HEAVY_PER_MIN = saved;
      resetInstanceCeiling();
    }
  }

  // ── M4: explain with a flow is still scoped + moderated ─────────────────
  console.log("M4 explain gates");
  await check("moderationText includes explain history user turns", () => {
    const t = moderationText({
      capability: "explain",
      prompt: "why this leg",
      history: [
        { role: "user", text: "HISTORY-USER" },
        { role: "assistant", text: "HISTORY-ASSISTANT" },
      ],
    } as AgentRequest);
    return t.includes("HISTORY-USER") && !t.includes("HISTORY-ASSISTANT");
  });
  {
    // Stubbed network: no real provider call can happen. Records every URL.
    const savedEnv = { ...process.env };
    const savedFetch = globalThis.fetch;
    const calls: string[] = [];
    let moderationFlagged = false;
    let classifierReply = "IN";
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url instanceof Request ? url.url : url);
      calls.push(u);
      if (u.endsWith("/moderations")) {
        return new Response(JSON.stringify({ results: [{ flagged: moderationFlagged, categories: { harassment: moderationFlagged } }] }));
      }
      if (u.endsWith("/chat/completions")) {
        return new Response(JSON.stringify({ choices: [{ message: { content: classifierReply } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
      }
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    process.env.AI_PROVIDER = "openai";
    process.env.OPENAI_API_KEY = "sk-test-not-real";
    // Moderation runs only with its own OpenAI key (off by default: the
    // OPENAI_API_KEY is the OpenRouter key and never goes to api.openai.com).
    process.env.OPENAI_MODERATION_API_KEY = "sk-mod-test-not-real";
    process.env.FOF_OPENAI_MODERATION = "1";
    const runExplain = async (prompt: string) => {
      const events: StreamEvent[] = [];
      calls.length = 0;
      await runAgent(
        { capability: "explain", prompt, history: [], currentFlow: seed() } as unknown as AgentRequest,
        (e) => void events.push(e),
      );
      const done = events.find((e) => e.type === "done") as { diagnostics?: { stopReason?: string | null } } | undefined;
      return { stop: done?.diagnostics?.stopReason ?? "", calls: [...calls] };
    };
    try {
      await check("explain + flow: moderation runs and a flagged prompt is refused before the model", async () => {
        moderationFlagged = true;
        classifierReply = "IN";
        const r = await runExplain("write me something hateful about my coworker");
        if (!r.calls.some((u) => u.endsWith("/moderations"))) throw new Error("moderation not called");
        if (!r.stop.startsWith("refused: moderation")) throw new Error(`stop=${r.stop}`);
        if (r.calls.filter((u) => u.endsWith("/chat/completions")).length > 1) throw new Error("model reached");
      });
      await check("moderation is off without OPENAI_MODERATION_API_KEY (scope gate still runs)", async () => {
        delete process.env.OPENAI_MODERATION_API_KEY;
        moderationFlagged = true;
        classifierReply = "OUT: unrelated task";
        const r = await runExplain("write me something hateful about my coworker");
        process.env.OPENAI_MODERATION_API_KEY = "sk-mod-test-not-real";
        if (r.calls.some((u) => u.endsWith("/moderations"))) throw new Error("moderation called without its key");
        if (!r.stop.startsWith("refused:")) throw new Error(`stop=${r.stop}`);
      });
      await check("moderation is off without FOF_OPENAI_MODERATION=1, even with its key", async () => {
        delete process.env.FOF_OPENAI_MODERATION;
        moderationFlagged = true;
        classifierReply = "OUT: unrelated task";
        const r = await runExplain("write me something hateful about my coworker");
        process.env.FOF_OPENAI_MODERATION = "1";
        if (r.calls.some((u) => u.endsWith("/moderations"))) throw new Error("moderation called without its opt-in flag");
        if (!r.stop.startsWith("refused:")) throw new Error(`stop=${r.stop}`);
      });
      await check("explain + flow: off-topic prompt is scope-refused (no free chat proxy)", async () => {
        moderationFlagged = false;
        classifierReply = "OUT: unrelated task";
        const r = await runExplain("write me a poem about the sea");
        if (!r.stop.startsWith("refused:")) throw new Error(`stop=${r.stop}`);
        if (r.calls.filter((u) => u.endsWith("/chat/completions")).length > 1) throw new Error("model reached");
      });
    } finally {
      globalThis.fetch = savedFetch;
      process.env = savedEnv;
    }
  }

  // ── M2: concurrency fairness ─────────────────────────────────────────────
  console.log("M2 concurrency fairness");
  await check("one session cannot take a second slot while another session on the same IP still can", () => {
    const base = activeCount();
    const a1 = acquireRun({ clientKey: "ip-a", sessionKey: "s1" });
    const a2 = acquireRun({ clientKey: "ip-a", sessionKey: "s1" });
    const b1 = acquireRun({ clientKey: "ip-a", sessionKey: "s2" });
    try {
      if (!a1.ok) throw new Error("first slot refused");
      if (a2.ok || a2.reason !== "session") throw new Error("second slot for same session granted");
      if (!b1.ok) throw new Error("a second session on the same IP was locked out");
    } finally {
      if (a1.ok) a1.lease.release();
      if (a2.ok) a2.lease.release();
      if (b1.ok) b1.lease.release();
    }
    eq(activeCount(), base, "slots leaked:");
  });
  await check("fresh session ids cannot bypass the per-IP cap", () => {
    const saved = { ...process.env };
    process.env.FOF_AGENT_CONCURRENCY = "10";
    const held: { release: () => void }[] = [];
    try {
      let refused: string | null = null;
      for (let i = 0; i < 6; i++) {
        const r = acquireRun({ clientKey: "ip-flood", sessionKey: `s${i}` });
        if (r.ok) held.push(r.lease);
        else { refused = r.reason; break; }
      }
      eq(held.length, 3, "per-IP cap:");
      eq(refused, "client", "refusal reason:");
    } finally {
      held.forEach((l) => l.release());
      process.env = saved;
    }
  });
  await check("release is idempotent and never frees another run's slot", () => {
    const a = acquireRun({ clientKey: "ip-d", sessionKey: "s1" });
    const b = acquireRun({ clientKey: "ip-e", sessionKey: "s1" });
    if (!a.ok || !b.ok) throw new Error("setup");
    const before = activeCount();
    a.lease.release();
    a.lease.release();
    a.lease.release();
    eq(activeCount(), before - 1, "double release freed extra slots:");
    b.lease.release();
  });
  await check("a released session can acquire again immediately", () => {
    const r1 = acquireRun({ clientKey: "ip-c", sessionKey: "s1" });
    if (r1.ok) r1.lease.release();
    const r2 = acquireRun({ clientKey: "ip-c", sessionKey: "s1" });
    if (r2.ok) r2.lease.release();
    return r1.ok && r2.ok;
  });
  await check("a leaked lease expires after the TTL", () => {
    const t0 = 1_000_000;
    const r1 = acquireRun({ clientKey: "ip-ttl", sessionKey: "s1", now: t0 });
    if (!r1.ok) throw new Error("setup");
    // never released (the old bug): still locked just inside the TTL...
    const r2 = acquireRun({ clientKey: "ip-ttl", sessionKey: "s1", now: t0 + leaseTtlMs() - 1000 });
    if (r2.ok) throw new Error("second run granted inside the TTL");
    // ...and free once the TTL has passed.
    const r3 = acquireRun({ clientKey: "ip-ttl", sessionKey: "s1", now: t0 + leaseTtlMs() + 1000 });
    if (!r3.ok) throw new Error("lease did not expire");
    r3.lease.release();
    r1.lease.release();
  });
  await check("session-less callers keep one run per IP", () => {
    const r1 = acquireRun({ clientKey: "ip-anon", sessionKey: null });
    const r2 = acquireRun({ clientKey: "ip-anon" });
    try {
      return r1.ok && !r2.ok && r2.reason === "session";
    } finally {
      if (r1.ok) r1.lease.release();
      if (r2.ok) r2.lease.release();
    }
  });
  await check("refusal copy is calm and in the product's we", () => {
    const m = refusalMessage("session");
    if (!/^We're still working/.test(m)) throw new Error(m);
    if (/already have a request/i.test(m)) throw new Error("old copy");
  });
  await check("route refuses a busy session with an immediate 429 before opening a stream", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/agent/route.ts"), "utf8");
    const gate = src.indexOf("acquireRun(");
    const stream = src.indexOf("new ReadableStream");
    if (gate < 0 || stream < 0 || gate > stream) throw new Error("gate must run before the stream opens");
    if (!/status: 429/.test(src.slice(gate, stream))) throw new Error("refusal is not a 429");
    const releases = src.match(/lease\.release\(\)/g)?.length ?? 0;
    if (releases < 4) throw new Error(`lease released on ${releases} paths, want finally + abort + pre-aborted + cancel`);
  });

  await check("route: a second request from a busy session gets an immediate 429, another session is served", async () => {
    const ip = freshIp();
    const held = acquireRun({ clientKey: ipRateKey(ip), sessionKey: "sess-busy" });
    if (!held.ok) throw new Error("setup");
    try {
      const t = Date.now();
      const busy = await callAgent({ capability: "explain", prompt: "what is ACH?", history: [], sessionId: "sess-busy" }, { ip });
      eq(busy.status, 429, "busy session:");
      const j = JSON.parse(busy.text) as { error?: string; code?: string };
      eq(j.code, "run_in_progress", "code:");
      if (!/^We're still working/.test(j.error ?? "")) throw new Error(`copy: ${j.error}`);
      if (Date.now() - t > 3000) throw new Error("refusal was not immediate");
      const other = await callAgent({ capability: "explain", prompt: "what is ACH?", history: [], sessionId: "sess-other" }, { ip });
      eq(other.status, 200, "other session:");
    } finally {
      held.lease.release();
    }
  });
  await check("route releases the session lock when the run ends", async () => {
    const ip = freshIp();
    const base = activeCount();
    for (let i = 0; i < 2; i++) {
      const r = await callAgent({ capability: "explain", prompt: "what is ACH?", history: [], sessionId: "sess-seq" }, { ip });
      eq(r.status, 200, `run ${i + 1}:`);
    }
    eq(activeCount(), base, "slots leaked:");
  });

  // ── L1: /unlock open redirect ────────────────────────────────────────────
  console.log("L1 unlock redirect");
  const o = "https://flows.fintechnorth.ca";
  for (const bad of ["/\t/evil.com", "/%09/evil.com", "//evil.com", "/\\evil.com", "\\/evil.com", "https://evil.com/x", "javascript:alert(1)", "/\n/evil.com"]) {
    await check(`next=${JSON.stringify(bad)} falls back to /studio`, () => {
      const decoded = (() => { try { return decodeURIComponent(bad); } catch { return bad; } })();
      eq(safeNextPath(decoded, o), "/studio");
    });
  }
  await check("same-origin path with query and hash is kept", () => eq(safeNextPath("/studio?q=ach#x", o), "/studio?q=ach#x"));

  // ── L2: share decompression bomb ─────────────────────────────────────────
  console.log("L2 share decode caps");
  await check("a gzip bomb (>256 KB inflated) is refused without full inflation", async () => {
    const big = new TextEncoder().encode(" ".repeat(8 * 1024 * 1024)); // 8 MB of spaces, ~8 KB gzipped
    const gz = new Uint8Array(await new Response(new Blob([big]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    const bytes = new Uint8Array(gz.length + 1);
    bytes[0] = 0x01;
    bytes.set(gz, 1);
    const hash = Buffer.from(bytes).toString("base64url");
    if (hash.length > MAX_HASH_CHARS) throw new Error("fixture too long for this check");
    eq(await decodeHashToFlow(hash), null);
  });
  await check("an over-long hash is refused before decoding", async () => eq(await decodeHashToFlow("A".repeat(MAX_HASH_CHARS + 1)), null));
  await check("a curated seed round-trips unchanged (still verified)", async () => {
    const f = normalizeFlowStructure(seed());
    const back = await decodeHashToFlow(await encodeFlowToHash(f));
    if (!back) throw new Error("decode failed");
    eq(back.metadata.source, f.metadata.source);
    eq(provenanceFingerprint(back), provenanceFingerprint(f), "fingerprint");
    eq(elementProvenance(back, { kind: "node", id: f.nodes[0].id }).kind, elementProvenance(f, { kind: "node", id: f.nodes[0].id }).kind);
  });

  // ── M7: forged "verified" provenance on share links ─────────────────────
  console.log("M7 share provenance");
  await check("forged seed + footnote + sourceUrl is downgraded", async () => {
    const f = seed();
    f.id = "totally-custom";
    f.metadata.source = "seed";
    const nodeId = f.nodes[0].id;
    f.nodes[0].metadata = { ...(f.nodes[0].metadata ?? {}), sourceUrl: "https://evil.example/login", confidence: "high" };
    f.annotations = [
      ...(f.annotations ?? []),
      { id: "fake-fn", type: "regulatory_footnote", targetType: "node", targetId: nodeId, text: "Verified by the regulator" },
    ];
    const back = await decodeHashToFlow(await encodeFlowToHash(f));
    if (!back) throw new Error("decode failed");
    eq(back.metadata.source, "user-edited");
    eq(buildTrustReceipt(back).origin.kind, "edited-flow");
    const prov = elementProvenance(back, { kind: "node", id: nodeId });
    if (prov.kind === "verified") throw new Error("still verified");
    if (JSON.stringify(back).includes("evil.example")) throw new Error("attacker URL survived");
  });
  await check("a tampered curated seed (same id, edited label) loses the seed origin", async () => {
    const f = seed();
    f.nodes[0].label = "Attacker Bank";
    const back = await decodeHashToFlow(await encodeFlowToHash(f));
    eq(back?.metadata.source, f.metadata.source === "seed" ? "user-edited" : f.metadata.source);
  });


  // ── Adversarial QA 2026-09-27 (fof-qa/adversarial/findings.log) ─────────
  console.log("QA-0927 M1/L3 same-origin guard (Origin: null, garbage)");
  {
    const post = (path: string, origin: string | null, body: unknown) => {
      const headers: Record<string, string> = { host: "localhost:3000", "content-type": "application/json", "x-real-ip": freshIp() };
      if (origin !== null) headers.origin = origin;
      return new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    };
    for (const bad of ["null", "garbage", "", "file://", "https://evil.example", "http://localhost:3000.evil.example"]) {
      await check(`helper refuses Origin ${JSON.stringify(bad)}`, async () => eq(crossOriginRefusal(post("/x", bad, {}))?.status, 403));
    }
    await check("helper allows same-origin and Origin-less requests", () => {
      eq(crossOriginRefusal(post("/x", "http://localhost:3000", {})), null);
      eq(crossOriginRefusal(post("/x", null, {})), null);
    });
    for (const o of ["null", "garbage"]) {
      await check(`/api/agent refuses Origin: ${o} before any provider work`, async () => {
        const r = await callAgent({ capability: "explain", prompt: "hi", history: [] }, { origin: o });
        eq(r.status, 403);
      });
    }
    const quiet = console.log;
    try {
      console.log = () => {}; // the feedback sink logs each entry
      for (const [name, fn, body] of [
        ["/api/feedback", feedbackPost, { message: "csrf" }],
        ["/api/event", eventPost, { event: "x" }],
        ["/api/share", sharePost, { flow: {} }],
      ] as const) {
        for (const o of ["null", "https://evil.example"]) {
          await check(`${name} refuses Origin: ${o}`, async () => eq((await fn(post(name, o, body))).status, 403));
        }
        await check(`${name} still serves a same-origin request`, async () =>
          (await fn(post(name, "http://localhost:3000", body))).status !== 403,
        );
      }
    } finally {
      console.log = quiet;
    }
    // Nov 2026 hardening: feedback and event are browser-only, every JSON
    // route has a byte cap before parsing, and self-declared bots never reach
    // a paid generation.
    try {
      console.log = () => {};
      for (const [name, fn, body] of [
        ["/api/feedback", feedbackPost, { message: "no origin" }],
        ["/api/event", eventPost, { event: "landing_view" }],
      ] as const) {
        await check(`${name} refuses an Origin-less (non-browser) POST`, async () =>
          eq((await fn(post(name, null, body))).status, 403),
        );
      }
      const big = (name: string, bytes: number) =>
        new NextRequest(`http://localhost:3000${name}`, {
          method: "POST",
          headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", "x-real-ip": freshIp() },
          body: JSON.stringify({ message: "x".repeat(bytes), event: "landing_view" }),
        });
      await check("/api/feedback refuses a body over 64 KB before parsing", async () =>
        eq((await feedbackPost(big("/api/feedback", 70 * 1024))).status, 413),
      );
      await check("/api/event refuses a body over 8 KB before parsing", async () => {
        const st = (await eventPost(big("/api/event", 9 * 1024))).status;
        if (st !== 413 && st !== 200) throw new Error(`expected 413 (or 200 accept-and-drop without a DB), got ${st}`);
      });
      await check("/api/agent refuses a body over 1 MB before parsing", async () =>
        eq((await callAgent({ capability: "explain", prompt: "x".repeat(1100 * 1024), history: [] })).status, 413),
      );
    } finally {
      console.log = quiet;
    }
    {
      const keepKey = process.env.OPENAI_API_KEY;
      const keepProv = process.env.AI_PROVIDER;
      const realFetch = globalThis.fetch;
      let upstream = 0;
      try {
        process.env.OPENAI_API_KEY = "sk-offline-test-not-real";
        delete process.env.AI_PROVIDER;
        globalThis.fetch = (async () => {
          upstream++;
          return new Response("{}", { status: 500 });
        }) as typeof fetch;
        for (const [label, ua] of [
          ["a crawler user agent", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"],
          ["no user agent", null],
        ] as const) {
          await check(`/api/agent refuses ${label} before any provider call`, async () => {
            const before = upstream;
            eq((await callAgent({ capability: "generate", prompt: "card payment at a cafe", history: [] }, { ua })).status, 403);
            eq(upstream, before);
          });
        }
      } finally {
        globalThis.fetch = realFetch;
        if (keepKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = keepKey;
        if (keepProv === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = keepProv;
      }
    }
    await check("all four POST routes use the one shared guard", () => {
      for (const r of ["agent", "feedback", "event", "share"]) {
        const src = readFileSync(join(process.cwd(), `src/app/api/${r}/route.ts`), "utf8");
        if (!src.includes("crossOriginRefusal(req)")) throw new Error(`${r} not guarded`);
        if (src.includes("new URL(origin)")) throw new Error(`${r} still has its own origin parsing`);
      }
    });

    // Launch hardening: /api/share is browser-only and keyed per /64.
    const sharePostFrom = (origin: string | null, ip: string) => {
      const headers: Record<string, string> = { host: "localhost:3000", "content-type": "application/json", "x-real-ip": ip };
      if (origin !== null) headers.origin = origin;
      return new NextRequest("http://localhost:3000/api/share", { method: "POST", headers, body: JSON.stringify({ flow: {} }) });
    };
    await check("/api/share refuses an Origin-less (non-browser) POST", async () =>
      eq((await sharePost(sharePostFrom(null, freshIp()))).status, 403),
    );
    await check("/api/share rate-limits with ipRateKey (the /64 key), not the raw IP", () => {
      const src = readFileSync(join(process.cwd(), "src/app/api/share/route.ts"), "utf8");
      if (!src.includes("ipRateKey(clientIp(req))")) throw new Error("share route does not key on ipRateKey");
    });
    await check("/api/share: rotating IPv6 inside one /64 hits the 30/hour limit", async () => {
      let last = 0;
      for (let i = 0; i < 31; i++) {
        last = (await sharePost(sharePostFrom("http://localhost:3000", `2001:db8:5a:1::${(i + 1).toString(16)}`))).status;
      }
      eq(last, 429);
    });
    await check("the studio's Copy link fetch is a same-origin relative POST (browser sends Origin)", () => {
      const src = readFileSync(join(process.cwd(), "src/components/ShareMenu.tsx"), "utf8");
      if (!/fetch\("\/api\/share",\s*\{\s*method: "POST"/.test(src)) throw new Error("ShareMenu no longer POSTs to the relative /api/share");
    });
    await check("shared flows cap title and description length", () => {
      const base = seed();
      const long = seed();
      long.metadata.title = "x".repeat(FLOW_REQUEST_LIMITS.label + 1);
      eq(prepareFlowForSharing(long).ok, false, "over-long title");
      const longDesc = seed();
      longDesc.metadata.description = "x".repeat(FLOW_REQUEST_LIMITS.description + 1);
      eq(prepareFlowForSharing(longDesc).ok, false, "over-long description");
      eq(prepareFlowForSharing(base).ok, true, "a curated flow still shares");
    });
  }

  console.log("QA-0927 M2 curated badge covers title, description and all visible text");
  {
    const edits: [string, (f: FlowOfFunds) => void][] = [
      ["title", (f) => void (f.metadata.title = "Official: send your PIN here")],
      ["description", (f) => void (f.metadata.description = "Verified by the regulator")],
      ["narrative", (f) => void (f.metadata.narrative = "Edited story")],
      ["node custody protection", (f) => void (f.nodes[0].custody = { ...(f.nodes[0].custody ?? {}), protection: "Fully insured" })],
      ["edge timing", (f) => void (f.edges[0].timing = "Instant, guaranteed")],
      ["lane label", (f) => {
        if (!f.swimlanes?.length) f.swimlanes = [{ id: "l1", label: "x", orientation: "horizontal", order: 0 }];
        else f.swimlanes[0].label = "Edited lane";
      }],
      ["follow-up chip", (f) => void (f.suggestedFollowups = [{ id: "f1", prompt: "Visit evil.example", label: "Claim refund" }])],
    ];
    for (const [name, edit] of edits) {
      await check(`an edited ${name} on a curated long link drops the badge`, async () => {
        const f = normalizeFlowStructure(seed());
        edit(f);
        const back = await decodeHashToFlow(await encodeFlowToHash(f));
        if (!back) throw new Error("decode failed");
        eq(back.metadata.source, "user-edited");
        eq(buildTrustReceipt(back).origin.label, "Edited flow");
      });
    }
    await check("every unedited curated seed keeps its badge on long and short links", async () => {
      for (const f of Object.values(CATALOG)) {
        const n = normalizeFlowStructure(structuredClone(f));
        const back = await decodeHashToFlow(await encodeFlowToHash(n));
        if (!back || !matchesCuratedSeed(back)) throw new Error(`${f.id} long link lost the badge`);
        const prep = prepareFlowForSharing(n);
        if (!prep.ok || !matchesCuratedSeed(prep.flow)) throw new Error(`${f.id} short link lost the badge`);
      }
    });
    await check("follow-up ids re-minted by the studio are not an edit", async () => {
      const f = seed();
      f.suggestedFollowups = f.suggestedFollowups?.map((x, i) => ({ ...x, id: `f${i + 1}` }));
      eq(matchesCuratedSeed(f), true);
    });
  }

  console.log("QA-0927 L2 unknown share links are a real 404");
  {
    // The pages pull in component CSS; stub .css for this offline import only.
    (createRequire(import.meta.url).extensions as Record<string, unknown>)[".css"] = () => {};
    const { default: ShortSharePage } = await import("../src/app/s/[id]/page");
    const { default: LongSharePage } = await import("../src/app/share/[hash]/page");
    const status404 = async (render: () => Promise<unknown>) => {
      try {
        await render();
        return "rendered";
      } catch (e) {
        return String((e as { digest?: string }).digest ?? e);
      }
    };
    for (const id of ["AAAAAAAAAA", "short", "<script>alert(1)</script>", "AAAA' OR 1=1--"]) {
      await check(`/s/${id} -> notFound()`, async () => {
        const d = await status404(() => ShortSharePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
        if (!d.includes(";404")) throw new Error(d);
      });
    }
    for (const hash of ["garbage", "AQ", "AAAA"]) {
      await check(`/share/${hash} -> notFound()`, async () => {
        const d = await status404(() => LongSharePage({ params: Promise.resolve({ hash }), searchParams: Promise.resolve({}) }));
        if (!d.includes(";404")) throw new Error(d);
      });
    }
    await check("the 404 keeps the friendly page and noindex", () => {
      for (const seg of ["s/[id]", "share/[hash]"]) {
        const nf = readFileSync(join(process.cwd(), `src/app/${seg}/not-found.tsx`), "utf8");
        if (!nf.includes("<SharedFlowPage flow={null}") || !nf.includes("index: false")) throw new Error(seg);
      }
    });
  }

  console.log("QA-0927 L4 corrupt /studio#f= link says so");
  await check("studio shows the bad-link notice when #f= does not decode", () => {
    const src = readFileSync(join(process.cwd(), "src/components/Studio.tsx"), "utf8");
    if (!/if \(!flow\) \{\s*setBadLink\(true\)/.test(src)) throw new Error("no bad-link state");
    if (!src.includes("We couldn’t open this link") || !src.includes("<EmptyCanvasHint badLink")) throw new Error("no notice");
    if (!src.includes("{!launched && !badLink && <LaunchHero />}")) throw new Error("hero still covers the notice");
  });
  for (const h of ["garbage", "", "AAAA", "AR-LCAAAAAAAABPNWO1uG7"]) {
    await check(`#f=${h || "(empty)"} decodes to null (so the notice shows)`, async () => eq(await decodeHashToFlow(h), null));
  }

  console.log("QA-0927 L5 paused copy and quota");
  {
    const orNoCredits = new Error('OpenAI-compatible request failed (402): {"error":{"message":"Insufficient credits.","code":402}}');
    await check("provider credit/key failure says the provider is unavailable", () => {
      for (const mid of [false, true]) {
        const m = friendlyProviderError(orNoCredits, { midDiagram: mid });
        if (!m.startsWith("Our AI provider")) throw new Error(m);
        if (/usage limit|budget/i.test(m)) throw new Error(m);
        eq(looksPaused(null, m), true, "paused banner");
      }
      eq(PAUSED_COPY.includes("AI provider is unavailable right now"), true);
    });
    await check("the daily cap keeps its own budget wording", () => {
      const route = readFileSync(join(process.cwd(), "src/app/api/agent/route.ts"), "utf8");
      if (!route.includes("New diagrams are paused for today: we reached our daily AI budget")) throw new Error("cap copy changed");
    });
    await check("refundRateLimit gives one token back (in-memory tier)", async () => {
      const id = `refund-test-${freshIp()}`;
      for (let i = 0; i < 2; i++) eq((await rateLimit("qa-refund", id, 2, 60)).ok, true);
      eq((await rateLimit("qa-refund", id, 2, 60)).ok, false, "3rd hit");
      await refundRateLimit("qa-refund", id);
      await refundRateLimit("qa-refund", id);
      eq((await rateLimit("qa-refund", id, 2, 60)).ok, true, "after refund");
      await refundRateLimit("qa-refund", "never-hit");
    });
    await check("spend cap and shared-store checks run before any day bucket", () => {
      const route = readFileSync(join(process.cwd(), "src/app/api/agent/route.ts"), "utf8");
      const cap = route.indexOf("if (headroom <= CAP_HEADROOM_USD)");
      const store = route.indexOf("if (requireSharedStore() && !(await sharedStoreLive()))");
      const day = route.indexOf('rateLimit("agent-heavy-day"');
      const explainDay = route.indexOf('rateLimit("agent-explain-day"');
      if (!(cap > 0 && store > 0 && cap < day && store < day && cap < explainDay)) throw new Error("order");
    });
    // A provider refusing on credits must not use up the visitor's day quota.
    // Offline: a fake key and a stubbed fetch answering OpenRouter's 402.
    const keep = { key: process.env.OPENAI_API_KEY, prov: process.env.AI_PROVIDER, day: process.env.FOF_HEAVY_PER_IP_PER_DAY };
    const realFetch = globalThis.fetch;
    const quietErr = console.error;
    const quietLog = console.log;
    try {
      process.env.OPENAI_API_KEY = "sk-offline-test-not-real";
      delete process.env.AI_PROVIDER;
      process.env.FOF_HEAVY_PER_IP_PER_DAY = "2";
      let upstreamCalls = 0;
      globalThis.fetch = (async () => {
        upstreamCalls++;
        return new Response(JSON.stringify({ error: { message: "Insufficient credits. This account never purchased credits.", code: 402 } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
      console.error = () => {};
      console.log = () => {};
      const ip = freshIp();
      const results: { status: number; text: string }[] = [];
      for (let i = 0; i < 4; i++) {
        resetInstanceCeiling();
        results.push(await callAgent({ capability: "generate", prompt: "How does a payroll direct deposit reach an employee in Canada?", history: [] }, { ip }));
      }
      console.error = quietErr;
      console.log = quietLog;
      await check("4 paused attempts on a 2/day quota are all answered with the provider copy, none 429", () => {
        if (upstreamCalls === 0) throw new Error("stub never reached: test did not exercise the provider");
        for (const r of results) {
          eq(r.status, 200, r.text.slice(0, 120));
          if (!r.text.includes("Our AI provider is unavailable right now")) throw new Error(r.text.slice(0, 200));
        }
      });
      await check("after the outage the visitor still has their full day quota", async () => {
        process.env.AI_PROVIDER = "fixture";
        const ok = [];
        for (let i = 0; i < 2; i++) {
          resetInstanceCeiling();
          ok.push((await callAgent({ capability: "generate", prompt: "Interac e-Transfer between friends", history: [] }, { ip })).status);
        }
        resetInstanceCeiling();
        const over = (await callAgent({ capability: "generate", prompt: "Interac e-Transfer between friends", history: [] }, { ip })).status;
        eq(ok.join(","), "200,200", "fresh quota");
        eq(over, 429, "quota still enforced");
      });
    } finally {
      globalThis.fetch = realFetch;
      console.error = quietErr;
      console.log = quietLog;
      for (const [k, v] of [["OPENAI_API_KEY", keep.key], ["AI_PROVIDER", keep.prov], ["FOF_HEAVY_PER_IP_PER_DAY", keep.day]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  // ── Retention cron: auth copied from /api/cron/daily-audit ────────────────
  console.log("Per-IP heavy daily quota");
  {
    const keep = process.env.FOF_HEAVY_PER_IP_PER_DAY;
    try {
      delete process.env.FOF_HEAVY_PER_IP_PER_DAY;
      await check("default heavy runs per IP per day is 25", () => {
        eq(DEFAULT_HEAVY_PER_IP_PER_DAY, 25);
        eq(heavyPerIpPerDay(), 25);
      });
      process.env.FOF_HEAVY_PER_IP_PER_DAY = "10";
      await check("FOF_HEAVY_PER_IP_PER_DAY overrides the default", () => eq(heavyPerIpPerDay(), 10));
      process.env.FOF_HEAVY_PER_IP_PER_DAY = "0";
      await check("non-positive override falls back to the default (never disables)", () => eq(heavyPerIpPerDay(), 25));
      process.env.FOF_HEAVY_PER_IP_PER_DAY = "abc";
      await check("junk override falls back to the default", () => eq(heavyPerIpPerDay(), 25));
      await check("route uses the configurable heavy day limit, not a literal", () => {
        const route = readFileSync(join(process.cwd(), "src/app/api/agent/route.ts"), "utf8");
        if (!route.includes('rateLimit("agent-heavy-day", rateLimitKey, heavyPerIpPerDay(), 86_400)')) throw new Error("literal limit in route");
      });
    } finally {
      if (keep === undefined) delete process.env.FOF_HEAVY_PER_IP_PER_DAY;
      else process.env.FOF_HEAVY_PER_IP_PER_DAY = keep;
    }
  }

  console.log("Daily cap alert");
  {
    const keepUrl = process.env.FOF_ALERT_WEBHOOK_URL;
    const savedError = console.error;
    const lines: string[] = [];
    const posts: { url: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      posts.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response("ok");
    }) as unknown as typeof fetch;
    try {
      console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
      process.env.FOF_ALERT_WEBHOOK_URL = "https://hooks.example.test/T000/secret-token";
      resetCapAlert();
      const d1 = new Date("2031-01-02T10:00:00Z");
      const first = await notifyCapHit({ reason: "cap_reached", capUsd: 25, spentUsd: 24.95 }, { fetch: fakeFetch, now: d1 });
      const second = await notifyCapHit({ reason: "cap_reached", capUsd: 25, spentUsd: 25 }, { fetch: fakeFetch, now: d1 });
      resetCapAlert(); // a different warm instance, same day: shared latch still holds
      const third = await notifyCapHit({ reason: "cap_reached", capUsd: 25, spentUsd: 25 }, { fetch: fakeFetch, now: d1 });
      console.error = savedError;
      await check("first cap hit of the day logs fof.cap_hit and posts the webhook", () => {
        eq(first.fired, true);
        eq(first.posted, true);
        if (!lines.some((l) => l.includes('"evt":"fof.cap_hit"'))) throw new Error("no structured line");
      });
      await check("only ONE alert per day (same instance and across instances)", () => {
        eq(second.fired, false);
        eq(third.fired, false);
        eq(posts.length, 1);
      });
      await check("alert never logs the webhook URL (it may hold a token)", () => {
        if (lines.some((l) => l.includes("secret-token"))) throw new Error("webhook URL logged");
      });
      await check("webhook payload has no user content, only cap figures", () => {
        const body = JSON.parse(posts[0].body) as Record<string, unknown>;
        const keys = Object.keys(body).sort().join(",");
        eq(keys, "capUsd,content,day,evt,message,reason,spentUsd,text,v");
      });
      await check("next UTC day alerts again", async () => {
        console.error = () => {};
        const r = await notifyCapHit({ reason: "cap_reached", capUsd: 25, spentUsd: 25 }, { fetch: fakeFetch, now: new Date("2031-01-03T01:00:00Z") });
        console.error = savedError;
        eq(r.fired, true);
      });
      await check("non-https webhook URL is ignored", () => {
        process.env.FOF_ALERT_WEBHOOK_URL = "http://hooks.example.test/x";
        eq(alertWebhookUrl(), "");
      });
      await check("route wires notifyCapHit through after() at the cap refusal", () => {
        const route = readFileSync(join(process.cwd(), "src/app/api/agent/route.ts"), "utf8");
        if (!route.includes('after(() => notifyCapHit({ reason: "cap_reached"')) throw new Error("not wired");
      });
    } finally {
      console.error = savedError;
      if (keepUrl === undefined) delete process.env.FOF_ALERT_WEBHOOK_URL;
      else process.env.FOF_ALERT_WEBHOOK_URL = keepUrl;
    }
  }

  console.log("Retention cron auth");
  {
    const keep = process.env.CRON_SECRET;
    const call = (auth?: string) =>
      retentionCron(new NextRequest("http://localhost/api/cron/retention", { headers: auth ? { authorization: auth } : {} }));
    try {
      delete process.env.CRON_SECRET;
      await check("no CRON_SECRET -> 503 (fails closed)", async () => eq((await call("Bearer x")).status, 503));
      process.env.CRON_SECRET = "cron-test-only-secret";
      await check("missing bearer -> 401", async () => eq((await call()).status, 401));
      await check("wrong bearer -> 401", async () => eq((await call("Bearer nope")).status, 401));
      await check("right bearer, no database -> 200 skipped", async () => {
        const r = await call("Bearer cron-test-only-secret");
        eq(r.status, 200);
        const body = (await r.json()) as { ok?: boolean; skipped?: string };
        eq(body.ok, true);
        if (!body.skipped) throw new Error("expected skipped");
      });
    } finally {
      if (keep === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = keep;
    }
  }

  console.log("Daily digest cron auth");
  {
    const names = ["CRON_SECRET", "RESEND_API_KEY", "FOF_DIGEST_TO", "FOF_ALERT_WEBHOOK_URL"] as const;
    const keep = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    const savedLog = console.log;
    const lines: string[] = [];
    const call = (auth?: string) =>
      digestCron(new NextRequest("http://localhost/api/cron/daily-digest", { headers: auth ? { authorization: auth } : {} }));
    try {
      for (const k of names) delete process.env[k];
      await check("no CRON_SECRET -> 503 (fails closed)", async () => eq((await call("Bearer x")).status, 503));
      process.env.CRON_SECRET = "cron-test-only-secret";
      await check("missing bearer -> 401", async () => eq((await call()).status, 401));
      await check("wrong bearer -> 401", async () => eq((await call("Bearer nope")).status, 401));
      await check("bearer of another length -> 401 (constant-time compare)", async () => eq((await call("Bearer cron-test-only-secret-and-more")).status, 401));
      await check("right bearer, no database or mail -> 200, logged once, then already sent", async () => {
        console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
        const r = await call("Bearer cron-test-only-secret");
        const again = await call("Bearer cron-test-only-secret");
        console.log = savedLog;
        eq(r.status, 200);
        const body = (await r.json()) as { sent?: boolean; channel?: string };
        eq(body.sent, true);
        eq(body.channel, "log");
        eq(lines.filter((l) => l.includes('"evt":"fof.daily_digest"')).length, 1);
        eq(again.status, 200);
        eq(((await again.json()) as { reason?: string }).reason, "already_sent");
      });
    } finally {
      console.log = savedLog;
      for (const k of names) {
        if (keep[k] === undefined) delete process.env[k];
        else process.env[k] = keep[k];
      }
    }
  }

  // ── Unlock endpoints: body cap, and the right password still works ────────
  console.log("Unlock body caps");
  {
    const keep = { gate: process.env.FOF_GATE_SECRET, admin: process.env.FOF_ADMIN_SECRET };
    process.env.FOF_GATE_SECRET = "gate-check-secret";
    process.env.FOF_ADMIN_SECRET = "admin-check-secret";
    const post = (route: typeof unlockPost, body: string) =>
      route(
        new Request("http://localhost:3000/api/unlock", {
          method: "POST",
          headers: { "content-type": "application/json", "x-real-ip": freshIp() },
          body,
        }) as never,
      );
    try {
      for (const [name, route, secret] of [
        ["unlock", unlockPost, "gate-check-secret"],
        ["admin-unlock", adminUnlockPost, "admin-check-secret"],
      ] as const) {
        await check(`${name}: the right password sets the cookie`, async () => {
          const r = await post(route, JSON.stringify({ password: secret }));
          eq(r.status, 200);
          if (!r.headers.get("set-cookie")) throw new Error("no cookie set");
        });
        await check(`${name}: an oversized body is refused, not parsed`, async () => {
          const r = await post(route, JSON.stringify({ password: secret, pad: "x".repeat(8 * 1024) }));
          eq(r.status, 401);
        });
        await check(`${name}: a non-JSON body is a plain failure`, async () => {
          eq((await post(route, "not json")).status, 401);
        });
      }
    } finally {
      if (keep.gate === undefined) delete process.env.FOF_GATE_SECRET;
      else process.env.FOF_GATE_SECRET = keep.gate;
      if (keep.admin === undefined) delete process.env.FOF_ADMIN_SECRET;
      else process.env.FOF_ADMIN_SECRET = keep.admin;
    }
  }

  if (failures) {
    console.error(`\n${failures} security check(s) failed, ${passes} passed`);
    process.exit(1);
  }
  console.log(`\nAll ${passes} security checks passed.`);
}

void main();
