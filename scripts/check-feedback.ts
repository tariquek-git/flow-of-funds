/** Exercise the real feedback route -> Neon SQL -> isolated Postgres -> owner
 * feed. Only the HTTP transport is substituted; no live DB or secrets used. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";
import { NextRequest } from "next/server";
import { POST } from "../src/app/api/feedback/route";
import { fofRpc } from "../src/lib/db";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";

async function main() {
  const pg = await PGlite.create();
  const originalUrl = process.env.DATABASE_URL;
  const originalFetch = neonConfig.fetchFunction;
  const originalLog = console.log;
  let refuseWrite = false;
  try {
    await pg.exec(readFileSync("db/setup.sql", "utf8"));
    const secret = "isolated-feedback-test-only";
    await pg.query("update fof.admin_config set secret_sha256 = $1 where id = 1", [createHash("sha256").update(secret).digest("hex")]);
    process.env.DATABASE_URL = "postgresql://test:test@feedback.invalid/test";
    neonConfig.fetchFunction = async (_url: string, init: RequestInit) => {
      const { query, params } = JSON.parse(String(init.body)) as { query: string; params: unknown[] };
      if (refuseWrite && query.includes("fof_feedback_add")) return new Response("unavailable", { status: 503 });
      const result = await pg.query<Record<string, unknown>>(query, params);
      return Response.json({
        fields: [{ name: "v", dataTypeID: 3802 }],
        rows: result.rows.map((r) => [r.v === null ? null : JSON.stringify(r.v)]),
        command: "SELECT", rowCount: result.rows.length,
      });
    };
    const flow = FLOW_CATALOG["interac-etransfer"];
    const send = (message: string, sentiment = "down") => POST(new NextRequest("https://feedback.test/api/feedback", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://feedback.test", host: "feedback.test", "x-forwarded-for": "192.0.2.45" },
      body: JSON.stringify({ message, sentiment, flow, flowId: flow.id, flowTitle: flow.metadata.title, sessionId: "feedback-contract-session", lastPrompt: "Fictional QA payment", path: "/studio" }),
    }));
    console.log = () => {}; // The real route's backup log contains our fixture.
    assert.equal((await send("Rated down" )).status, 200);
    assert.equal((await send("Settlement timing is unclear")).status, 200);
    const rows = await fofRpc<Array<{ payload: Record<string, unknown> }>>("fof_admin_feedback", { p_secret: secret });
    assert.equal(rows?.length, 2);
    assert.equal(rows?.[0].payload.message, "Settlement timing is unclear");
    assert.equal(rows?.[0].payload.sessionId, "feedback-contract-session");
    assert.equal(rows?.[0].payload.lastPrompt, "Fictional QA payment");
    assert.deepEqual(rows?.[0].payload.flow, JSON.parse(JSON.stringify(flow)));
    assert.deepEqual(await fofRpc("fof_admin_feedback", { p_secret: "wrong" }), []);
    refuseWrite = true;
    const failed = await send("Keep this draft");
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error, /couldn't save/);
    refuseWrite = false;
    assert.equal((await send("Keep this draft")).status, 200);
    assert.equal((await send("Last allowed request")).status, 200);
    const limited = await send("Beyond rate limit");
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));
    const count = await pg.query<{ n: number }>("select count(*)::int as n from fof.feedback");
    assert.equal(count.rows[0].n, 4); // failed + limited requests stored nothing

    // The "Is this right?" prompt: rating, comment, optional email, capability
    // and a feedbackId that ties the tap to its note. A different client IP so
    // the rate limit above does not apply.
    const logged: string[] = [];
    console.log = (line: unknown) => void logged.push(String(line));
    const webhookBodies: string[] = [];
    const originalWebhook = process.env.FOF_ALERT_WEBHOOK_URL;
    const originalGlobalFetch = globalThis.fetch;
    process.env.FOF_ALERT_WEBHOOK_URL = "https://hooks.example.invalid/fof";
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).startsWith("https://hooks.example.invalid/")) {
        webhookBodies.push(String(init?.body ?? ""));
        return new Response("ok");
      }
      return originalGlobalFetch(url, init);
    }) as typeof fetch;
    try {
      const inline = (body: Record<string, unknown>, ip: string, headers: Record<string, string> = {}) =>
        POST(new NextRequest("https://feedback.test/api/feedback", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://feedback.test", host: "feedback.test", "x-forwarded-for": ip, ...headers },
          body: JSON.stringify({ flow, flowId: flow.id, flowTitle: flow.metadata.title, sessionId: "inline-session", lastPrompt: "Fictional inline prompt", path: "/studio", source: "inline", capability: "generate", ...body }),
        }));
      assert.equal((await inline({ feedbackId: "fb_inline_01", rating: "down", sentiment: "down", message: "Rated 👎 · looks off" }, "192.0.2.60")).status, 200);
      assert.equal((await inline({ feedbackId: "fb_inline_01", rating: "down", sentiment: "down", message: "Step 3 settles next day", comment: "Step 3 settles next day", email: " tester@example.ca " }, "192.0.2.60")).status, 200);
      assert.equal((await inline({ feedbackId: "fb_inline_02", rating: "up", sentiment: "up", message: "Rated 👍 · looks right", email: "not-an-email" }, "192.0.2.61")).status, 200);
      assert.equal((await inline({ feedbackId: "fb_inline_03", rating: "up", sentiment: "up", message: "Rated 👍 · looks right" }, "192.0.2.62", { "x-fof-internal": "flag" })).status, 200);
      await new Promise((r) => setTimeout(r, 20)); // let the fire-and-forget webhook land
      const feed = await fofRpc<Array<{ payload: Record<string, unknown> }>>("fof_admin_feedback", { p_secret: secret });
      const note = feed?.find((r) => r.payload.comment === "Step 3 settles next day")?.payload;
      assert.ok(note, "inline note stored");
      assert.equal(note.email, "tester@example.ca");
      assert.equal(note.rating, "down");
      assert.equal(note.capability, "generate");
      assert.equal(note.feedbackId, "fb_inline_01");
      assert.equal(note.flowId, flow.id);
      assert.equal(note.lastPrompt, "Fictional inline prompt");
      assert.equal(note.isInternal, false);
      const up = feed?.find((r) => r.payload.feedbackId === "fb_inline_02")?.payload;
      assert.equal(up?.email, null, "a malformed email is dropped, not stored");
      const qa = feed?.find((r) => r.payload.feedbackId === "fb_inline_03")?.payload;
      assert.equal(qa?.isInternal, true);
      assert.equal(qa?.internalReason, "flag");
      // The runtime backup log never carries the email.
      assert.ok(logged.length >= 4);
      assert.ok(logged.every((l) => !l.includes("tester@example.ca")), "email kept out of runtime logs");
      assert.ok(logged.some((l) => l.includes('"hasEmail":true')));
      // Owner webhook: every non-internal rating or note, never the email or prompt.
      assert.equal(webhookBodies.length, 3, "three non-internal entries alerted, the internal one not");
      assert.ok(webhookBodies.some((b) => b.includes("Step 3 settles next day")));
      assert.ok(webhookBodies.every((b) => !b.includes("tester@example.ca") && !b.includes("Fictional inline prompt")));
    } finally {
      globalThis.fetch = originalGlobalFetch;
      if (originalWebhook === undefined) delete process.env.FOF_ALERT_WEBHOOK_URL;
      else process.env.FOF_ALERT_WEBHOOK_URL = originalWebhook;
    }
    originalLog("feedback: route, exact context, owner read, auth refusal, storage failure, retry and rate limit passed (isolated Postgres)");
    originalLog("feedback: inline rating + note + optional email stored, email kept out of logs and webhook, internal tagged and not alerted");
  } finally {
    console.log = originalLog;
    neonConfig.fetchFunction = originalFetch;
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
    await pg.close();
  }
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
