/**
 * Feedback loop + share attribution checks (pnpm test). Offline: no network,
 * no real database (PGlite), no AI.
 *
 *  1. Router: a question about a step ("In step 3 ... what happens, and does
 *     money actually move?") is answered (explain), not run as an edit.
 *  2. share_id (lib/share-ref): stable, content-free, never the /s/ id, and
 *     the SQL lookup in docs/analytics.md finds the same id.
 *  3. No PII in the new events: every new prop builder, fed canary prompt /
 *     comment / email text, emits none of it; and no track() call site passes
 *     a content key.
 *  4. The "Is this right?" prompt: when it shows, what it posts, the rendered
 *     component in each phase, and the /admin merge of a tap plus its note.
 *  5. Internal traffic: release-check prompts, the sticky ?internal=1 flag,
 *     the request header, and the 0007 admin stats leaving internal rows out.
 *  6. The owner webhook payload never carries the email or the prompt.
 *
 * Run: pnpm exec tsx scripts/check-feedback-attribution.ts
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";

import { inferCapability, isStepQuestion } from "../src/lib/state/store";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";
import {
  isShareId,
  shareIdFor,
  shareIdForUrl,
  shareKeyOf,
  shareLinkMethod,
  shareRefFromHref,
  withShareRef,
} from "../src/lib/share-ref";
import { sanitizeEventProps } from "../src/lib/analytics-scrub";
import { diagramRenderedProps } from "../src/lib/analytics-funnel";
import {
  FEEDBACK_COMMENT_MAX,
  cleanFeedbackEmail,
  feedbackBody,
  feedbackSubmittedProps,
  mergeFeedbackRows,
  ratingCapability,
  ratingEligible,
} from "../src/lib/feedbackPrompt";
import { internalReasonFromHeader, internalVerdict, isReleaseCheckPrompt } from "../src/lib/internalTraffic";
import { analyticsContext, internalRequestHeaders, syncInternalFromUrl } from "../src/lib/analytics-context";
import { feedbackAlertPayload, notifyFeedback } from "../src/lib/capAlert";
import { FlowRatingView, type RatingPhase } from "../src/components/FlowRating";
import type { FlowOfFunds } from "../src/lib/schema/flow";

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail?: unknown) {
  if (ok) {
    passed++;
  } else {
    failed++;
    console.log(`✗ ${name}${detail === undefined ? "" : `\n    ${JSON.stringify(detail)}`}`);
  }
}

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const seed = (id: string) => FLOW_CATALOG[id] as FlowOfFunds;

// Canary content: if any of these strings reaches an analytics payload, it leaked.
const CANARY_PROMPT = "Pay landlord 2400 CAD from account 004512345678";
const CANARY_COMMENT = "Step 3 is wrong for Kitsilano Credit Union";
const CANARY_EMAIL = "canary.person@example.com";
const leaks = (value: unknown) =>
  [CANARY_PROMPT, CANARY_COMMENT, CANARY_EMAIL, "landlord", "Kitsilano", "canary.person"].filter((c) =>
    JSON.stringify(value).includes(c),
  );

async function main() {
  // -------------------------------------------------------------------------
  // 1. Router
  // -------------------------------------------------------------------------
  {
    const visa = seed("visa-four-party");
    const et = seed("interac-etransfer");
    const explain: Array<[string, FlowOfFunds]> = [
      ["In step 3, from RBC to TD, what happens, and does money actually move?", et],
      ["In step 3, from the issuer to the acquirer, what happens, and does money actually move?", visa],
      ["Why is there a step 4 between the networks?", visa],
      ["Step 2: does the money really move here?", et],
      ["Does money actually move in step 5?", visa],
      ["In step 6 what is the interchange for?", visa],
    ];
    for (const [p, f] of explain) {
      check(`router: step question is explained: "${p}"`, inferCapability(p, f) === "explain", inferCapability(p, f));
    }
    const edits: Array<[string, FlowOfFunds]> = [
      ["What if we add a refund leg?", visa],
      ["Add a refund leg after step 3", visa],
      ["In step 3, why is it Visa? Change it to Mastercard", visa],
      ["Move step 3 before step 2", visa],
      ["Can you remove the fee leg? Why is it there", visa],
      ["Why not add a chargeback step?", visa],
      ["what if it's a debit card?", visa],
    ];
    for (const [p, f] of edits) {
      check(`router: an instruction still edits: "${p}"`, inferCapability(p, f) === "edit", inferCapability(p, f));
    }
    check(
      "router: a different payment phrased as a question still starts a new diagram",
      inferCapability("How does money move when I tap my card at a café?", et) === "generate",
    );
    check("isStepQuestion: no question, no match", !isStepQuestion("Add a step for the FX conversion"));
    check("isStepQuestion: what-if is left to the what-if rule", !isStepQuestion("What if the payment is late?"));
  }

  // -------------------------------------------------------------------------
  // 2. share_id
  // -------------------------------------------------------------------------
  {
    const shortId = "Ab3dE6gH9k";
    const a = await shareIdFor("s", shortId);
    const b = await shareIdFor("s", shortId);
    const hashKey = "N4IgLgpgbhB2IC4QCsQBoQGMD2sDOAx" + "y".repeat(120);
    const h = await shareIdFor("h", hashKey);
    check("share_id is 10 lowercase hex", isShareId(a) && isShareId(h), { a, h });
    check("share_id is stable per link", a === b);
    check("share_id differs between link kinds and keys", a !== h && a !== (await shareIdFor("s", "Ab3dE6gH9K")));
    check("share_id is not the /s/ id (the key that opens the diagram)", !a.includes(shortId.toLowerCase()) && a !== shortId);
    check("shareKeyOf reads /s/<id>", JSON.stringify(shareKeyOf(`https://flows.example/s/${shortId}?layout=v1`)) === JSON.stringify({ kind: "s", key: shortId }));
    check("shareKeyOf reads /share/<hash>", shareKeyOf(`/share/${hashKey}`)?.kind === "h");
    check("shareKeyOf rejects other paths", shareKeyOf("/studio") === null && shareKeyOf("/s/short") === null);
    check("shareIdForUrl matches shareIdFor", (await shareIdForUrl(`https://flows.example/s/${shortId}`)) === a);
    check("link method short/long", shareLinkMethod(`https://x.test/s/${shortId}`) === "short" && shareLinkMethod(`https://x.test/share/${hashKey}`) === "long");
    const href = withShareRef(`/studio#f=${hashKey}`, a);
    check("withShareRef keeps the #f= fragment last", href === `/studio?ref=${a}#f=${hashKey}`, href);
    check("withShareRef appends to an existing query", withShareRef("/studio?q=x", a) === `/studio?q=x&ref=${a}`);
    check("withShareRef ignores a malformed id", withShareRef("/studio", "not-an-id") === "/studio");
    check("shareRefFromHref round-trips", shareRefFromHref(href) === a);
    check("shareRefFromHref rejects junk", shareRefFromHref("/studio?ref=<script>") === null);

    // The docs/analytics.md lookup query computes the same id in Postgres.
    const pg = await PGlite.create();
    try {
      const r = await pg.query<{ v: string }>(
        "select left(encode(sha256(convert_to('fof-share:s:' || $1, 'UTF8')), 'hex'), 10) as v",
        [shortId],
      );
      check("the docs SQL lookup reproduces share_id", r.rows[0]?.v === a, { sql: r.rows[0]?.v, js: a });
    } finally {
      await pg.close();
    }
    const doc = read("docs/analytics.md");
    check("docs/analytics.md carries the share_id lookup query", doc.includes("encode(sha256(convert_to('fof-share:s:' || id, 'UTF8')), 'hex'), 10)"));
  }

  // -------------------------------------------------------------------------
  // 3. No PII in the new events
  // -------------------------------------------------------------------------
  {
    const flow = seed("interac-etransfer");
    const builders: Array<[string, Record<string, unknown>]> = [
      ["feedback_submitted (rating)", feedbackSubmittedProps({ rating: "up", stage: "rating" })],
      ["feedback_submitted (detail)", feedbackSubmittedProps({ rating: "down", stage: "detail", comment: CANARY_COMMENT, email: CANARY_EMAIL })],
      ["diagram_rendered (+ref_share_id)", { ...diagramRenderedProps(flow, "ai", 4200), ref_share_id: await shareIdFor("s", "Ab3dE6gH9k") }],
    ];
    for (const [name, props] of builders) {
      check(`${name}: no prompt, comment or email`, leaks(props).length === 0, leaks(props));
      check(`${name}: survives the sanitizer unchanged`, JSON.stringify(sanitizeEventProps(props)) === JSON.stringify(props), props);
      check(`${name}: flat primitives only`, Object.values(props).every((v) => ["string", "number", "boolean"].includes(typeof v)));
    }
    const detail = feedbackSubmittedProps({ rating: "down", stage: "detail", comment: CANARY_COMMENT, email: CANARY_EMAIL });
    check("feedback_submitted says a note and email were left, as booleans", detail.has_comment === true && detail.has_email === true);
    check("the sanitizer drops comment and email keys outright", !("comment" in sanitizeEventProps({ comment: "x" })) && !("email" in sanitizeEventProps({ email: "x" })));

    // Static scan: no track() call in src/ passes a content-bearing key.
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name)) files.push(full);
      }
    };
    walk(join(root, "src"));
    const CONTENT = /\b(prompt|lastPrompt|comment|email|message|text|title|label|flowTitle|description|note|q)\s*:/;
    const NEW_EVENTS = new Set([
      "share_opened", "export_png", "print", "clean_copy_requested", "shared_flow_cta_clicked", "shared_flow_loaded",
      "studio_from_share", "feedback_prompt_shown", "feedback_submitted", "feedback_prompt_dismissed",
      "flow_link_copied", "shared_flow_viewed", "shared_flow_opened", "prompt_submitted", "diagram_rendered",
    ]);
    const seen = new Set<string>();
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/(?<![\w.])track\(\s*"([a-z_]+)"/g)) {
        // The call's own argument list: up to the matching close paren.
        let depth = 0;
        let end = m.index! + m[0].length;
        for (let i = m.index! + "track".length; i < src.length; i++) {
          if (src[i] === "(") depth++;
          else if (src[i] === ")" && --depth === 0) {
            end = i;
            break;
          }
        }
        const args = src.slice(m.index!, end);
        if (NEW_EVENTS.has(m[1])) seen.add(m[1]);
        check(`${relative(root, file)}: track("${m[1]}") passes no content key`, !CONTENT.test(args), args.slice(0, 160));
      }
    }
    for (const e of ["share_opened", "export_png", "print", "shared_flow_cta_clicked", "shared_flow_loaded", "studio_from_share", "feedback_prompt_shown", "feedback_submitted", "feedback_prompt_dismissed"]) {
      check(`"${e}" has a call site`, seen.has(e));
    }
    const ac = read("src/lib/analytics-funnel.ts");
    check("diagram_rendered adds ref_share_id from the tab's share ref", /ref_share_id: ref/.test(ac) && /currentShareRef\(\)/.test(ac));
    const store = read("src/lib/state/store.ts");
    check("prompt_submitted adds from_share", /from_share: true/.test(store));
    check("share_opened fires when the Save & share menu opens", /popover === "export"[\s\S]{0,80}track\("share_opened"\)/.test(store));
    const menu = read("src/components/ShareMenu.tsx");
    check("flow_link_copied carries method and share_id", /track\("flow_link_copied", \{ method: shareLinkMethod\(url\)/.test(menu) && /share_id: shareId/.test(menu));
  }

  // -------------------------------------------------------------------------
  // 4. The "Is this right?" prompt
  // -------------------------------------------------------------------------
  {
    const ai = { ...seed("interac-etransfer"), id: "flow-ai-1", metadata: { ...seed("interac-etransfer").metadata, source: "ai-generated" as const } };
    const example = seed("visa-four-party");
    const edited = { ...example, metadata: { ...example.metadata, source: "user-edited" as const } };
    const drawn = { flowId: ai.id, capability: "generate" as const };
    check("shows right after the assistant drew the diagram", ratingEligible({ flow: ai, busy: false, lastDrawn: drawn, answered: [] }));
    check("hidden while a turn is running", !ratingEligible({ flow: ai, busy: true, lastDrawn: drawn, answered: [] }));
    check("hidden once answered or dismissed (once per diagram)", !ratingEligible({ flow: ai, busy: false, lastDrawn: drawn, answered: [ai.id] }));
    check("hidden on an unedited example", !ratingEligible({ flow: example, busy: false, lastDrawn: null, answered: [] }));
    check("shown on an example the user edited", ratingEligible({ flow: edited, busy: false, lastDrawn: null, answered: [] }));
    check("shown on an example edited through the chat", ratingEligible({ flow: example, busy: false, lastDrawn: { flowId: example.id, capability: "edit" }, answered: [] }));
    check("hidden on a restored or shared AI diagram nobody drew in this tab", !ratingEligible({ flow: ai, busy: false, lastDrawn: null, answered: [] }));
    check("capability: what drew it, else hand_edit", ratingCapability(ai.id, drawn) === "generate" && ratingCapability(edited.id, null) === "hand_edit");

    const body = feedbackBody({
      rating: "down",
      stage: "detail",
      feedbackId: "fb_test_123",
      flow: ai,
      capability: "generate",
      lastPrompt: CANARY_PROMPT,
      sessionId: "s_test",
      detail: "standard",
      path: "/studio",
      comment: `  ${"x".repeat(FEEDBACK_COMMENT_MAX + 50)}  `,
      email: `  ${CANARY_EMAIL} `,
    });
    check("feedback body: flow snapshot id, prompt, capability, rating", body.flowId === ai.id && body.lastPrompt === CANARY_PROMPT && body.capability === "generate" && body.rating === "down" && body.flow === ai);
    check("feedback body: comment capped at 500", body.comment?.length === FEEDBACK_COMMENT_MAX);
    check("feedback body: email trimmed", body.email === CANARY_EMAIL);
    check("feedback body: a rating with no note still has a message", feedbackBody({ rating: "up", stage: "rating", feedbackId: "fb_x_1234", flow: ai, capability: "generate", lastPrompt: "", sessionId: "s", detail: null, path: null }).message.startsWith("Rated"));
    check("email: malformed input is dropped", cleanFeedbackEmail("not an email") === null && cleanFeedbackEmail("a@b") === null && cleanFeedbackEmail(42) === null && cleanFeedbackEmail(`${"a".repeat(250)}@x.co`) === null);
    check("email: a normal address is kept", cleanFeedbackEmail("Tester.One+fof@Example.ca") === "Tester.One+fof@Example.ca");

    // The rendered component, phase by phase (stateless view).
    const noop = () => {};
    const render = (phase: RatingPhase, extra: Partial<{ comment: string; email: string; error: string }> = {}, variant: "bar" | "chat" | "sheet" = "bar") =>
      renderToStaticMarkup(
        createElement(FlowRatingView, {
          variant,
          phase,
          comment: extra.comment ?? "",
          email: extra.email ?? "",
          pending: false,
          error: extra.error ?? "",
          onUp: noop,
          onDown: noop,
          onDismiss: noop,
          onComment: noop,
          onEmail: noop,
          onSend: noop,
          onShare: noop,
        }),
      );
    const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&rsquo;|&#x27;/g, "’").replace(/\s+/g, " ");
    const ask = render("ask");
    check("ask: 'Is this right?' with thumbs up and down", text(ask).includes("Is this right?") && ask.includes('aria-label="Yes, it looks right"') && ask.includes('aria-label="No, something’s off"'), ask);
    check("ask: can be dismissed", ask.includes('aria-label="Dismiss"'));
    check("ask: no note field yet", !ask.includes("<input"));
    const down = render("down");
    check("thumbs down: one-line 'What's wrong?' field, max 500", text(down).includes("What’s wrong?") && /<input[^>]*type="text"[^>]*maxLength="500"/i.test(down), down);
    check("thumbs down: optional 'Email me when it's fixed' field", text(down).includes("Email me when it’s fixed") && /<input[^>]*type="email"/.test(down) && text(down).includes("Optional"));
    check("thumbs down: no email-storage notice on the form", !text(down).includes("We store your email") && !down.includes("/privacy"));
    check("thumbs down: Skip and Send", text(down).includes("Skip") && text(down).includes("Send"));
    check("thumbs down: Send is disabled until there is a note or an email", /<button[^>]*type="submit"[^>]*disabled/.test(down));
    check("thumbs down: no account warning for ordinary text", !text(render("down", { comment: "The settlement step is in the wrong order" })).includes("Leave out real account details"));
    check("thumbs down: the account-number warning is reused", text(render("down", { comment: "My account 004512345678 shows it" })).includes("Leave out real account details"));
    const up = render("thanks-up");
    check("thumbs up: 'Thanks' and 'Share it'", text(up).includes("Thanks.") && text(up).includes("Share it"));
    check("thanks after a note mentions the email only when one was left", text(render("thanks-down", { email: "a@b.co" })).includes("email you") && !text(render("thanks-down")).includes("email you"));
    check("errors are announced", render("ask", { error: "We couldn't send that." }).includes('role="alert"'));
    check("phone placements render the same prompt", text(render("ask", {}, "chat")).includes("Is this right?") && render("ask", {}, "sheet").includes('data-rating="sheet"'));
    const allCopy = [ask, down, up, render("thanks-down", { email: "a@b.co" })].map(text).join(" ");
    check("copy: no exclamation marks", !allCopy.includes("!"), allCopy);
    check("copy: no em dashes", !allCopy.includes("—"));

    // /admin: a tap and its note merge into one card.
    const rows = [
      { id: "3", payload: { feedbackId: "fb_1", rating: "down", comment: "Step 3 settles next day", email: CANARY_EMAIL, source: "inline" } },
      { id: "2", payload: { feedbackId: "fb_1", rating: "down", comment: null, email: null, lastPrompt: "p", source: "inline" } },
      { id: "1", payload: { message: "General note", sentiment: "wrong" } },
    ];
    const merged = mergeFeedbackRows(rows);
    check("admin: a rating and its note show as one card", merged.length === 2 && merged[0].payload.comment === "Step 3 settles next day" && merged[0].payload.email === CANARY_EMAIL && merged[0].payload.lastPrompt === "p", merged);
    const admin = read("src/app/admin/AdminReview.tsx");
    check("admin feedback panel shows the comment and the email", /p\.source === "inline" \? p\.comment : p\.message/.test(admin) && /Reply to: /.test(admin) && /mailto:\$\{p\.email\}/.test(admin));
    check("admin feedback panel labels thumbs up and down", admin.includes('down: "👎') && admin.includes('up: "👍'));
    const chat = read("src/components/ChatDock.tsx");
    // Phone: one prompt for the whole diagram, between the thread and the
    // composer, so it is asked after the reply is read (2026-12-06; it used to
    // sit in the chat header, above the reply). Never per message, never
    // floating over the map.
    check(
      "the old thumbs under the chat message are gone; phones rate once, after the reply",
      (chat.match(/<FlowRating\b/g) ?? []).length === 1 &&
        /\{messageList\}[\s\S]{0,400}\{isMobile && !stepsSheetOpen && <FlowRating placement="chat" \/>\}\s*\{footer\}/.test(chat),
    );
    check("no rating floats over the phone map", !read("src/components/Studio.tsx").includes('placement="float"'));
    check("the prompt sits beside the title in the top bar", /<SimplifiesPopover chrome \/>\}\s*\{\/\*[^*]*\*\/\}\s*\{flow && <FlowRating placement="bar" \/>\}/.test(read("src/components/WorkspaceToolbar.tsx")));
    const privacy = read("src/app/privacy/page.tsx");
    check("/privacy says words are taken out of the counts", /taken out of those counts/.test(privacy));
  }

  // -------------------------------------------------------------------------
  // 5. Internal traffic
  // -------------------------------------------------------------------------
  {
    for (const p of [
      "Fictional release test: pay a supplier in Mexico",
      "Release check - Interac e-Transfer",
      "live release check for wires",
      "Final release verification: ACH payroll",
      "This is a fictional payment for the release",
      "Live release check, fictional scenario: a wire from Acme to Beta Bank",
      "Final release verification, fictional scenario: ACH payroll",
      "Release check with fictional parties: Interac e-Transfer",
      "Please run a release test on a card payment",
      "Show a fictional card payment between Alpha Bank and Beta Store",
      "show a fictional wire transfer",
      "Draw a new diagram: a fictional cross-border payment",
    ]) {
      check(`release-check prompt is internal: "${p}"`, isReleaseCheckPrompt(p));
    }
    for (const p of ["Pay a supplier in Mexico", "How do I release funds held by my bank?", "A fictional character pays by card", "Show a card payment from a customer to a store", "Draw a new diagram: Interac e-Transfer", ""]) {
      check(`ordinary prompt is not internal: "${p}"`, !isReleaseCheckPrompt(p));
    }
    check("header reasons are allow-listed", internalReasonFromHeader("flag") === "flag" && internalReasonFromHeader("1") === "flag" && internalReasonFromHeader("anything") === null);
    check("verdict: header wins", internalVerdict({ header: "automation", prompt: "Pay rent" }).internalReason === "automation");
    check("verdict: release-check wording without a header", internalVerdict({ header: null, prompt: "Release check: SEPA" }).internalReason === "release_check");
    check("verdict: a real visitor", internalVerdict({ header: null, prompt: "Pay rent" }).isInternal === false);

    // Sticky flag: a fake browser with localStorage + sessionStorage.
    const mkStorage = () => {
      const m = new Map<string, string>();
      return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k) };
    };
    const g = globalThis as unknown as Record<string, unknown>;
    const local = mkStorage();
    let href = "https://flows.example/studio?internal=1&x=2";
    g.window = {
      localStorage: local,
      sessionStorage: mkStorage(),
      location: { get href() { return href; }, hostname: "flows.example" },
      history: { replaceState: (_s: unknown, _t: string, url: string) => { href = `https://flows.example${url}`; } },
    };
    const info = console.info;
    console.info = () => {};
    try {
      check("?internal=1 flags the browser", syncInternalFromUrl() === true);
      check("?internal is stripped from the address bar", href === "https://flows.example/studio?x=2", href);
      // A new tab: fresh sessionStorage, same localStorage.
      (g.window as Record<string, unknown>).sessionStorage = mkStorage();
      check("the flag sticks in a new tab (localStorage)", analyticsContext("production", undefined, false).internal_reason === "flag");
      check("internal browsers send x-fof-internal", internalRequestHeaders(analyticsContext("production", undefined, false))["x-fof-internal"] === "flag");
      href = "https://flows.example/?internal=0";
      check("?internal=0 clears it", syncInternalFromUrl() === false);
      check("a real visitor sends no internal header", Object.keys(internalRequestHeaders(analyticsContext("production", undefined, false))).length === 0);
    } finally {
      console.info = info;
      delete g.window;
    }
    const agent = read("src/app/api/agent/route.ts");
    check("agent route tags conversations isInternal", /internalVerdict\(\{ header: req\.headers\.get\(INTERNAL_HEADER\), prompt: body\.prompt \}\)/.test(agent) && /isInternal: internal\.isInternal/.test(agent));
    check("studio sends the internal header with AI requests", /\.\.\.internalRequestHeaders\(\)/.test(read("src/lib/state/store.ts")));
    check("release runbook documents ?internal=1", /\?internal=1/.test(read("docs/release-runbook.md")));

    // 0007: admin stats leave internal rows out.
    const pg = await PGlite.create();
    try {
      await pg.exec(read("db/setup.sql"));
      const secret = "engage-check-secret";
      await pg.query("update fof.admin_config set secret_sha256 = $1 where id = 1", [createHash("sha256").update(secret).digest("hex")]);
      await pg.exec(`
        insert into fof.conversations (payload) values
          ('{"outcome":"success","capability":"generate","sessionId":"s_real"}'),
          ('{"outcome":"refused","capability":"edit","sessionId":"s_real"}'),
          ('{"outcome":"success","capability":"generate","sessionId":"s_qa","isInternal":true,"internalReason":"release_check"}');
        insert into fof.events (payload) values
          ('{"event":"diagram_rendered","props":{"is_internal":false}}'),
          ('{"event":"diagram_rendered","props":{"is_internal":true}}'),
          ('{"event":"share_opened","props":{"is_internal":true}}');
        insert into fof.feedback (payload) values ('{"message":"real"}'), ('{"message":"qa","isInternal":true}');
      `);
      const stats = (await pg.query<{ v: Record<string, unknown> }>("select public.fof_admin_stats($1, null) as v", [secret])).rows[0].v;
      check("stats: total leaves internal runs out", stats.total === 2, stats);
      check("stats: says how many it left out", stats.internal_excluded === 1, stats);
      check("stats: sessions leave internal out", stats.distinct_sessions === 1, stats);
      check("stats: capability breakdown leaves internal out", JSON.stringify(stats.by_capability) === JSON.stringify({ edit: 1, generate: 1 }), stats.by_capability);
      check("stats: feedback total leaves internal out", stats.feedback_total === 1, stats);
      const events = (await pg.query<{ v: Record<string, unknown> }>("select public.fof_admin_events($1, null, null) as v", [secret])).rows[0].v;
      check("events: total leaves internal events out", events.total === 1 && events.internal_excluded === 2, events);
      check("events: by_event leaves internal out", JSON.stringify(events.by_event) === JSON.stringify({ diagram_rendered: 1 }), events.by_event);
      check("events: recent leaves internal out", Array.isArray(events.recent) && (events.recent as unknown[]).length === 1);
      const list = (await pg.query<{ v: unknown[] }>("select public.fof_admin_list($1) as v", [secret])).rows[0].v;
      check("the conversation list still shows internal rows (debuggable)", list.length === 3);
    } finally {
      await pg.close();
    }
  }

  // -------------------------------------------------------------------------
  // 6. Owner webhook
  // -------------------------------------------------------------------------
  {
    const info = { rating: "down" as const, comment: CANARY_COMMENT, capability: "generate", flowId: "flow-1", feedbackId: "fb_1", source: "inline", hasEmail: true };
    const payload = feedbackAlertPayload(info);
    const s = JSON.stringify(payload);
    check("webhook: carries rating, comment, capability and flow id", payload.rating === "down" && payload.comment === CANARY_COMMENT && payload.capability === "generate" && payload.flowId === "flow-1");
    check("webhook: never the email address or the prompt", !s.includes("@") && !s.includes("landlord") && !("email" in payload) && !("lastPrompt" in payload));
    check("webhook: says an email was left, so the owner replies from /admin", payload.hasEmail === true && /see \/admin/.test(payload.message));
    check("webhook: no exclamation marks", !payload.message.includes("!"));
    const prev = process.env.FOF_ALERT_WEBHOOK_URL;
    let body = "";
    try {
      delete process.env.FOF_ALERT_WEBHOOK_URL;
      check("webhook: no URL set, nothing posted", (await notifyFeedback(info, { fetch: (async () => { throw new Error("should not post"); }) as typeof fetch })) === false);
      process.env.FOF_ALERT_WEBHOOK_URL = "https://hooks.example.invalid/feedback";
      const posted = await notifyFeedback(info, {
        fetch: (async (_url: string, init: RequestInit) => {
          body = String(init.body);
          return new Response("ok", { status: 200 });
        }) as typeof fetch,
      });
      check("webhook: posts when the URL is set", posted === true && body.includes("fof.feedback"));
      check("webhook: posted body has no email", !body.includes(CANARY_EMAIL));
    } finally {
      if (prev === undefined) delete process.env.FOF_ALERT_WEBHOOK_URL;
      else process.env.FOF_ALERT_WEBHOOK_URL = prev;
    }
  }

  if (failed) {
    console.log(`\nEngage checks: ${failed} failed, ${passed} passed.`);
    process.exit(1);
  }
  console.log(`✓ Engage: ${passed} checks passed (step-question routing, share_id, no-PII events, feedback prompt, internal traffic, owner webhook).`);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
