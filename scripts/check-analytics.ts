/**
 * Analytics contract checks (pnpm test / pnpm check:analytics). Offline: no
 * GA or /api/event traffic. fetch is stubbed to fail the run if
 * anything tries the network.
 *
 *  1. Scrubbers strip content: content-bearing keys (prompt, label, title, ...),
 *     over-long strings, nested objects, URL query strings and fragments, and
 *     share-link hashes / short-link ids.
 *  2. Every track("...") call site in src/ names an event in the typed
 *     dictionary (src/lib/analytics-events.ts), and every track( call uses a
 *     literal name, so this grep can see it.
 *  3. The dictionary has no duplicates and every event is documented in
 *     docs/analytics.md.
 *  4. environment / is_internal resolution.
 *  5. diagram_rendered props are content-free and carry the trap count.
 *  6. GA4 is env-gated, with analytics storage granted and ads denied, manual
 *     sanitized page_view, and enhanced measurement left on. Vercel Web
 *     Analytics is mounted cookieless with beforeSend -> redactUrl. PostHog
 *     and Speed Insights stay removed.
 *  7. Exclusions (localhost, *.vercel.app, webdriver, ?notrack) send nothing.
 *     On a production host, diagram events still reach /api/event, outbound
 *     clicks use enums only, and ?src= becomes a stripped landing_src slug.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { runInNewContext } from "node:vm";

import { ANALYTICS_EVENTS } from "../src/lib/analytics-events";
import { VERCEL_EVENTS, vercelEventProps } from "../src/lib/analytics-vercel-events";
import {
  CONTENT_KEYS,
  MAX_PROP_STRING,
  analyticsPageLocation,
  analyticsPageTitle,
  redactUrl,
  sanitizeEventProps,
} from "../src/lib/analytics-scrub";
import { analyticsContext, isTrackingExcluded, LANDING_SRC_KEY, resolveEnvironment, syncLandingSrcFromUrl } from "../src/lib/analytics-context";
import { diagramRenderedProps, latencyBucket, trackDiagramRendered, trackFirstEdit } from "../src/lib/analytics-funnel";
import { track, trackOutbound } from "../src/lib/analytics";
import { landingSrcSlug, outboundDestination, outboundPlacement } from "../src/lib/analytics-tags";
import { vercelBeforeSend } from "../src/lib/analytics-vercel";
import { gaDisableBootstrap, isOptedOut } from "../src/lib/analytics-optout";
import { FLOW_CATALOG } from "../src/lib/flows/catalog";

// No network in this check: any fetch (GA, /api/event) is counted and fails.
let networkCalls = 0;
globalThis.fetch = (async () => {
  networkCalls++;
  throw new Error("network disabled in check-analytics");
}) as typeof fetch;

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
  } else {
    failed++;
    console.log(`✗ ${name}${detail === undefined ? "" : `\n    ${JSON.stringify(detail)}`}`);
  }
}

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ---------------------------------------------------------------------------
// 1. Scrubbers
// ---------------------------------------------------------------------------
{
  const PROMPT = "Pay my landlord 2400 CAD from RBC to TD via Interac e-Transfer";
  const dirty = {
    prompt: PROMPT,
    Label: "Acme Payroll Ltd",
    title: "My secret program",
    text: "hello",
    note: "the deal terms",
    capability: "generate",
    nodes: 7,
    ok: true,
    long: "x".repeat(MAX_PROP_STRING + 1),
    nested: { label: "leak" } as unknown as string,
    nan: Number.NaN,
  };
  const clean = sanitizeEventProps(dirty);
  check("sanitizeEventProps drops every content key", !("prompt" in clean) && !("Label" in clean) && !("title" in clean) && !("text" in clean) && !("note" in clean), clean);
  check("sanitizeEventProps drops over-long strings", !("long" in clean), clean);
  check("sanitizeEventProps drops nested objects and NaN", !("nested" in clean) && !("nan" in clean), clean);
  check("sanitizeEventProps keeps enums, counts, booleans", clean.capability === "generate" && clean.nodes === 7 && clean.ok === true, clean);
  check("sanitizeEventProps output never contains the prompt", !JSON.stringify(clean).includes("landlord"));

  for (const k of ["prompt", "label", "title", "text", "description", "narrative", "note", "q"]) {
    check(`CONTENT_KEYS covers "${k}"`, CONTENT_KEYS.has(k));
  }

  // /share/<hash>: the hash IS the diagram (compressed, labels and all).
  const shareHash = "N4IgLgpgbhB2IC4QCsQBoQGMD2sDOA" + "x".repeat(200);
  check("redactUrl collapses /share/<hash>", redactUrl(`https://flowoffunds.ca/share/${shareHash}?utm=x`) === "https://flowoffunds.ca/share/[hash]");
  check("redactUrl collapses a bare /share/<hash> path", redactUrl(`/share/${shareHash}`) === "/share/[hash]");
  check("redactUrl collapses /s/<id> short links", redactUrl("https://flowoffunds.ca/s/abc123XYZ?utm=x") === "https://flowoffunds.ca/s/[id]");
  check("redactUrl leaves ordinary paths alone", redactUrl("https://flowoffunds.ca/examples#ach") === "https://flowoffunds.ca/examples");

  // analyticsPageLocation: the GA page_location.
  const loc = (u: string) => analyticsPageLocation(u);
  check("page_location strips ?q=", loc("https://flowoffunds.ca/studio?q=Pay%20my%20landlord") === "https://flowoffunds.ca/studio", loc("https://flowoffunds.ca/studio?q=x"));
  check("page_location strips ?d= and ?seed=", loc("https://flowoffunds.ca/studio?d=abc&seed=wire-transfer") === "https://flowoffunds.ca/studio");
  check("page_location strips #f=", loc("https://flowoffunds.ca/studio#f=N4Ig" + "y".repeat(80)) === "https://flowoffunds.ca/studio");
  check("page_location strips query + fragment together", loc("https://flowoffunds.ca/?q=a#f=b") === "https://flowoffunds.ca/");
  check("page_location collapses /share/<hash>", loc(`https://flowoffunds.ca/share/${shareHash}?utm=x#f=z`) === "https://flowoffunds.ca/share/[hash]");
  check("page_location keeps ordinary paths", loc("https://flowoffunds.ca/examples/ach") === "https://flowoffunds.ca/examples/ach");
  check("page_location rejects non-URLs", loc("/studio?q=x") === undefined && loc("javascript:alert(1)") === undefined);
  check("page_location never contains the prompt", !String(loc(`https://flowoffunds.ca/studio?q=${encodeURIComponent(PROMPT)}`)).toLowerCase().includes("landlord"));
  check("page_title on /share/* is fixed (doc title is the diagram title)", analyticsPageTitle(`/share/${shareHash}`, "Acme payroll secret · Flow of Funds") === "Shared flow");
  check("page_title elsewhere is the document title", analyticsPageTitle("/studio", "Studio · Flow of Funds") === "Studio · Flow of Funds");

  check("page_title on /s/* is fixed", analyticsPageTitle("/s/abc123", "Acme payroll secret · Flow of Funds") === "Shared flow");
}

// ---------------------------------------------------------------------------
// 2. Every track("...") call site names a dictionary event
// ---------------------------------------------------------------------------
const known = new Set<string>(ANALYTICS_EVENTS);
{
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name)) files.push(full);
    }
  };
  walk(join(root, "src"));

  const used = new Set<string>();
  for (const file of files) {
    const rel = relative(root, file);
    const src = readFileSync(file, "utf8")
      // Drop comments so prose like "track() bridge" is not read as a call.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const m of src.matchAll(/(?<![\w.])track\(\s*(["'`])([^"'`]+)\1/g)) {
      used.add(m[2]);
      check(`${rel}: track("${m[2]}") is in ANALYTICS_EVENTS`, known.has(m[2]));
    }
    // Every other track( must be the definition itself; a dynamic name would
    // dodge this check (and the type system, via a cast).
    for (const m of src.matchAll(/(?<![\w.])track\(\s*([^"'`\s)])/g)) {
      const line = src.slice(0, m.index).split("\n").length;
      const isDefinition = /function track\($/.test(src.slice(Math.max(0, (m.index ?? 0) - 15), (m.index ?? 0) + 6));
      check(`${rel}:${line}: track() is called with a literal event name`, isDefinition, src.split("\n")[line - 1].trim());
    }
  }
  check("found the core funnel call sites", ["prompt_submitted", "layer_changed", "what_this_simplifies_opened", "diagram_rendered", "first_edit", "first_flow_rendered", "outbound_click", "booking_click"].every((e) => used.has(e)), [...used]);
  // diagram_rendered / first_edit fire inside the funnel helpers; check the
  // helpers are actually called from the store:
  const store = read("src/lib/state/store.ts");
  check("store fires diagram_rendered for AI renders", /trackDiagramRendered\(.*"ai"/.test(store));
  check("store fires first_edit from the edit actions", (store.match(/trackFirstEdit\(/g) ?? []).length >= 7);
}

// ---------------------------------------------------------------------------
// 3. Dictionary hygiene + documentation coverage
// ---------------------------------------------------------------------------
{
  check("ANALYTICS_EVENTS has no duplicates", known.size === ANALYTICS_EVENTS.length);
  check("event names are snake_case", ANALYTICS_EVENTS.every((e) => /^[a-z][a-z0-9_]*$/.test(e)));
  const doc = read("docs/analytics.md");
  for (const e of ANALYTICS_EVENTS) {
    check(`docs/analytics.md documents "${e}"`, doc.includes(`\`${e}\``));
  }
}

// ---------------------------------------------------------------------------
// 4. environment / is_internal
// ---------------------------------------------------------------------------
{
  check("VERCEL_ENV production → production", resolveEnvironment({ NEXT_PUBLIC_VERCEL_ENV: "production", NODE_ENV: "production" }, "flowoffunds.ca") === "production");
  check("VERCEL_ENV preview → preview", resolveEnvironment({ NEXT_PUBLIC_VERCEL_ENV: "preview", NODE_ENV: "production" }, "x.vercel.app") === "preview");
  check("next dev → development", resolveEnvironment({ NODE_ENV: "development" }, "127.0.0.1") === "development");
  check("local prod build on localhost → development", resolveEnvironment({ NODE_ENV: "production" }, "localhost") === "development");
  check("prod build off Vercel on a real host → production", resolveEnvironment({ NODE_ENV: "production" }, "flowoffunds.ca") === "production");

  const real = analyticsContext("production", false, false);
  check("production, no flag, no automation → is_internal false", real.is_internal === false && !("internal_reason" in real), real);
  check("?internal=1 flag → is_internal (flag)", analyticsContext("production", true, false).internal_reason === "flag");
  check("preview deploy → is_internal (environment)", analyticsContext("preview", false, false).internal_reason === "environment");
  check("development → is_internal (environment)", analyticsContext("development", false, false).is_internal === true);
  check("webdriver automation → is_internal (automation)", analyticsContext("production", false, true).internal_reason === "automation");
}

// ---------------------------------------------------------------------------
// 5. diagram_rendered props
// ---------------------------------------------------------------------------
{
  check("latency buckets", latencyBucket(200) === "lt_1s" && latencyBucket(2500) === "1_3s" && latencyBucket(9000) === "3_10s" && latencyBucket(12_000) === "10_30s" && latencyBucket(45_000) === "30_60s" && latencyBucket(90_000) === "gte_60s" && latencyBucket(Number.NaN) === "lt_1s");
  const [id, flow] = Object.entries(FLOW_CATALOG)[0];
  const props = diagramRenderedProps(flow, "seed", 1500);
  check("diagram_rendered carries origin, bucket, counts, trap_violations", props.origin === "seed" && props.latency_bucket === "1_3s" && props.nodes === flow.nodes.length && props.edges === flow.edges.length && typeof props.trap_violations === "number", props);
  check(`diagram_rendered: reviewed seed "${id}" has 0 trap violations`, props.trap_violations === 0, props);
  const serialized = JSON.stringify(props);
  const leaks = [flow.metadata.title, ...flow.nodes.map((n) => n.label)].filter((s) => s && s.length > 3 && serialized.includes(s));
  check("diagram_rendered props contain no title or node labels", leaks.length === 0, leaks);
  check("diagram_rendered props survive the sanitizer unchanged", JSON.stringify(sanitizeEventProps(props)) === serialized);

  // Server-side / Node: every helper is a silent no-op with no network.
  track("prompt_submitted", { capability: "generate" });
  trackDiagramRendered(flow, "ai", 100);
  trackFirstEdit("drag");
  check("track() and funnel helpers make no network calls outside a browser", networkCalls === 0, networkCalls);
}

// ---------------------------------------------------------------------------
// 6. Privacy posture of the SDK config
// ---------------------------------------------------------------------------
{
  const a = read("src/lib/analytics.ts");
  check("track() sanitizes props and stamps context", /sanitizeEventProps\(props\)/.test(a) && /analyticsContext\(\)/.test(a));
  check("track() skips excluded browsers", /isTrackingExcluded\(\)/.test(a));
  // GA4: env-gated, analytics storage granted, ads denied, manual sanitized page_view.
  const layout = read("src/app/layout.tsx");
  check("GA script is env-gated in the root layout", /gaMeasurementId \? \(/.test(layout) && /process\.env\.NEXT_PUBLIC_GA_MEASUREMENT_ID/.test(layout));
  check("GA script loads afterInteractive", /strategy="afterInteractive"[\s\S]{0,120}googletagmanager\.com\/gtag\/js/.test(layout));
  const consentAt = a.indexOf('window.gtag("consent", "default"');
  const configAt = a.indexOf('window.gtag("config"');
  check("GA consent default is queued before config", consentAt > 0 && configAt > consentAt);
  const consent = a.slice(consentAt, a.indexOf("});", consentAt));
  check("GA consent grants analytics_storage", /analytics_storage:\s*"granted"/.test(consent));
  check("GA consent does not deny analytics_storage", !/analytics_storage:\s*"denied"/.test(a));
  for (const k of ["ad_storage", "ad_user_data", "ad_personalization"]) {
    check(`GA consent default denies ${k}`, new RegExp(`${k}:\\s*"denied"`).test(consent));
  }
  check("GA automatic page_view is off", /send_page_view:\s*false/.test(a));
  check("enhanced measurement is not disabled in code", !/enhanced_measurement\s*:/.test(a));
  check("GA Google signals off", /allow_google_signals:\s*false/.test(a));
  check("GA ad personalization signals off", /allow_ad_personalization_signals:\s*false/.test(a));
  check("GA page_location goes through analyticsPageLocation", /page_location:\s*analyticsPageLocation\(/.test(a) && /analyticsPageLocation\(url\)/.test(a));
  check("track() forwards to gtag only with the sanitized payload", /window\.gtag\("event", event, payload\)/.test(a));
  const guard = gaDisableBootstrap("G-WBF92QHYK3");
  check("GA kill switch is queued before the library", guard !== null && layout.includes("fof-ga-guard") && layout.includes("{gaGuard}"));
  check("GA kill switch covers localhost, vercel.app, webdriver and notrack", !!guard && /vercel\.app/.test(guard) && /webdriver/.test(guard) && /fof-native-notrack/.test(guard));
  check("GA kill switch stores ?notrack before the library loads", !!guard && /URLSearchParams\(location\.search\)/.test(guard) && /setItem/.test(guard));
  check("GA kill switch refuses a non-GA id", gaDisableBootstrap("not-an-id") === null);
  {
    const store = new Map<string, string>();
    const sandbox: Record<string, unknown> = {
      URLSearchParams,
      location: { hostname: "flows.fintechnorth.ca", search: "?notrack=1" },
      localStorage: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
      },
      navigator: { webdriver: false },
      window: {} as Record<string, boolean>,
    };
    runInNewContext(guard!, sandbox);
    const win = sandbox.window as Record<string, boolean>;
    check("bootstrap remembers ?notrack=1 and disables GA before React", store.get("fof-native-notrack") === "1" && win["ga-disable-G-WBF92QHYK3"] === true);
  }
  for (const [label, navigator] of [
    ["Global Privacy Control", { webdriver: false, globalPrivacyControl: true }],
    ["Do Not Track", { webdriver: false, doNotTrack: "1" }],
  ] as const) {
    const sandbox: Record<string, unknown> = {
      URLSearchParams,
      location: { hostname: "flows.fintechnorth.ca", search: "" },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      navigator,
      window: {} as Record<string, boolean>,
    };
    runInNewContext(guard!, sandbox);
    check(`bootstrap disables GA before React under ${label}`, (sandbox.window as Record<string, boolean>)["ga-disable-G-WBF92QHYK3"] === true);
  }
  {
    const sandbox: Record<string, unknown> = {
      URLSearchParams,
      location: { hostname: "flows.fintechnorth.ca", search: "" },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      navigator: { webdriver: false, doNotTrack: "0" },
      window: {} as Record<string, boolean>,
    };
    runInNewContext(guard!, sandbox);
    check("bootstrap leaves GA on without a privacy signal", (sandbox.window as Record<string, boolean>)["ga-disable-G-WBF92QHYK3"] !== true);
  }
  // Vercel Web Analytics is back (owner, 2026-10-05), cookieless, redacted.
  // Speed Insights stay removed.
  const vercel = read("src/components/VercelWebAnalytics.tsx");
  check("Vercel Web Analytics is mounted from the root layout", layout.includes("VercelWebAnalytics") && /beforeSend=\{vercelBeforeSend\}/.test(vercel));
  check("Vercel beforeSend uses redactUrl", /redactUrl\(event\.url\)/.test(read("src/lib/analytics-vercel.ts")));
  const pkg = read("package.json");
  check("Vercel Web Analytics is a dependency", /"@vercel\/analytics"/.test(pkg));
  check("Speed Insights stay removed", !/"@vercel\/speed-insights"/.test(pkg) && !/SpeedInsights|@vercel\/speed-insights/.test(layout + vercel));
  // Product events mirrored to Vercel (owner brief, 2026-10-17): a short
  // allowlist, enum props only, at most two per event, nothing free-text.
  {
    const names = Object.keys(VERCEL_EVENTS);
    check("Vercel mirror only names known events", names.every((n) => (ANALYTICS_EVENTS as readonly string[]).includes(n)));
    check("Vercel mirror sends at most two props per event", Object.values(VERCEL_EVENTS).every((keys) => (keys ?? []).length <= 2));
    const leaked = vercelEventProps("agent_turn", { outcome: "paused", capability: "draw", prompt: "PRIVATE", email: "a@b.co" });
    check("Vercel mirror drops everything off the allowlist", JSON.stringify(leaked) === JSON.stringify({ outcome: "paused", capability: "draw" }));
    const freeText = vercelEventProps("first_edit", { surface: "Jane Doe <jane@x.co>" });
    check("Vercel mirror drops non-enum values", JSON.stringify(freeText) === "{}");
    check("Vercel mirror ignores unlisted events", vercelEventProps("feedback_sent", { rating: "up" }) === null);
    check("track() forwards to the Vercel mirror", /forwardToVercel\(event, payload\)/.test(read("src/lib/analytics.ts")));
  }
  const csp = read("next.config.ts");
  check("CSP allows the Vercel Web Analytics script host", /va\.vercel-scripts\.com/.test(csp));
  // PostHog was removed (owner decision, 2026-09-25). Nothing may bring it back.
  check("no posthog-js dependency", !/posthog/i.test(pkg));
  const posthogFiles: string[] = [];
  const scan = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) scan(full);
      else if (/\.(ts|tsx|js|mjs)$/.test(name) && /posthog/i.test(readFileSync(full, "utf8"))) posthogFiles.push(relative(root, full));
    }
  };
  scan(join(root, "src"));
  check("no PostHog reference anywhere in src/", posthogFiles.length === 0, posthogFiles);
  check("no PostHog host in the CSP", !/posthog/i.test(csp));
  check("no NEXT_PUBLIC_POSTHOG_* in .env.example", !/POSTHOG/.test(read(".env.example")));
  const privacy = read("src/app/privacy/page.tsx");
  check("privacy page names Google Analytics and Vercel Analytics", /Google Analytics/.test(privacy) && /Vercel Analytics/.test(privacy));
  check("privacy page says what is counted and why", /pages people open/.test(privacy) && /what\s+they click/.test(privacy) && /features get used/.test(privacy) && /device and the\s+country/.test(privacy) && /make the tool better/.test(privacy));
  check("privacy page says what is left out", /taken out of those counts/.test(privacy) && /don&apos;t collect names/.test(privacy) && /don&apos;t show\s+ads/.test(privacy) && /don&apos;t sell/.test(privacy));
  check("privacy page explains GPC/DNT and ?notrack=1", /Global Privacy Control or Do Not Track/.test(privacy) && /we count nothing/.test(privacy) && /\?notrack=1/.test(privacy) && /This browser remembers/.test(privacy));
}

// ---------------------------------------------------------------------------
// 7. Exclusions, landing_src, outbound clicks, diagram events still fire
// ---------------------------------------------------------------------------
{
  const page = "flows.fintechnorth.ca";
  check("landing_src slug: lowercase, hyphens, max 32", landingSrcSlug("LinkedIn") === "linkedin" && landingSrcSlug("money-2020") === "money-2020");
  check("landing_src slug rejects prose, symbols and over-long values", landingSrcSlug("Pay my landlord") === undefined && landingSrcSlug("ok_no") === undefined && landingSrcSlug("-bad") === undefined && landingSrcSlug("a".repeat(33)) === undefined && landingSrcSlug("") === undefined);

  check("outbound: linkedin, cal, luma, whatsapp, money2020, other", outboundDestination("https://www.linkedin.com/in/tariquekhan1/", page) === "linkedin" && outboundDestination("https://cal.com/tarique/intro", page) === "cal" && outboundDestination("https://lu.ma/fintech", page) === "luma" && outboundDestination("https://luma.com/fintech", page) === "luma" && outboundDestination("https://wa.me/15551212", page) === "whatsapp" && outboundDestination("https://www.money2020.com/usa", page) === "money2020" && outboundDestination("https://fintechnorth.ca/", page) === "other" && outboundDestination("https://tariquekhan.ca/", page) === "other");
  check("outbound: same-host, relative and mailto are not events", outboundDestination("https://flows.fintechnorth.ca/about", page) === null && outboundDestination("/about", page) === null && outboundDestination("mailto:hello@fintechnorth.ca", page) === null);
  check("outbound placement: footer, header, section id, else page", outboundPlacement({ getAttribute: () => null, closest: (sel) => (sel === "footer" ? {} : null) }) === "footer" && outboundPlacement({ getAttribute: () => "header", closest: () => null }) === "header" && outboundPlacement({ getAttribute: () => null, closest: (sel) => (sel === "section[id]" ? { id: "contact" } : null) }) === "contact" && outboundPlacement({ getAttribute: () => null, closest: () => null }) === "page");

  check("excluded: localhost", isTrackingExcluded("production", "localhost", false, false) === true);
  check("excluded: 127.0.0.1", isTrackingExcluded("production", "127.0.0.1", false, false) === true);
  check("excluded: vercel.app preview host even if env says production", isTrackingExcluded("production", "fof-native-abc.vercel.app", false, false) === true);
  check("excluded: preview environment", isTrackingExcluded("preview", "preview.example.com", false, false) === true);
  check("excluded: development", isTrackingExcluded("development", "flows.fintechnorth.ca", false, false) === true);
  check("excluded: webdriver", isTrackingExcluded("production", "flows.fintechnorth.ca", true, false) === true);
  check("excluded: opted out", isTrackingExcluded("production", "flows.fintechnorth.ca", false, true) === true);
  check("not excluded: production visitor", isTrackingExcluded("production", "flows.fintechnorth.ca", false, false) === false);

  const prevNode = process.env.NODE_ENV;
  const prevVercel = process.env.NEXT_PUBLIC_VERCEL_ENV;
  const prevFetch = globalThis.fetch;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevSession = (globalThis as { sessionStorage?: unknown }).sessionStorage;
  const prevLocal = (globalThis as { localStorage?: unknown }).localStorage;

  type Mem = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
  function memory(): { mem: Mem; map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
      map,
      mem: {
        getItem: (k) => (map.has(k) ? map.get(k)! : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: (k) => { map.delete(k); },
      },
    };
  }

  function install(href: string, webdriver = false) {
    const url = new URL(href);
    const local = memory();
    const session = memory();
    const location = {
      href,
      hostname: url.hostname,
      pathname: url.pathname,
      hash: url.hash,
    };
    const w = {
      location,
      localStorage: local.mem,
      sessionStorage: session.mem,
      history: {
        replaceState(_s: unknown, _t: string, next: string) {
          const u = new URL(next, url.origin);
          location.href = u.toString();
          location.hostname = u.hostname;
          location.pathname = u.pathname;
          location.hash = u.hash;
        },
      },
    };
    (globalThis as { window?: unknown }).window = w;
    (globalThis as { document?: unknown }).document = { title: "Studio", referrer: "" };
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { webdriver } });
    (globalThis as { sessionStorage?: Mem }).sessionStorage = session.mem;
    (globalThis as { localStorage?: Mem }).localStorage = local.mem;
    return { location, session: session.map, local: local.map };
  }

  function restore() {
    (process.env as { NODE_ENV?: string }).NODE_ENV = prevNode;
    if (prevVercel === undefined) delete process.env.NEXT_PUBLIC_VERCEL_ENV;
    else process.env.NEXT_PUBLIC_VERCEL_ENV = prevVercel;
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevSession === undefined) delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    else (globalThis as { sessionStorage?: unknown }).sessionStorage = prevSession;
    if (prevLocal === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = prevLocal;
  }

  const calls: string[] = [];
  globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
    calls.push(typeof init?.body === "string" ? init.body : "");
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    (process.env as { NODE_ENV?: string }).NODE_ENV = "production";
    process.env.NEXT_PUBLIC_VERCEL_ENV = "production";
    const prod = install("https://flows.fintechnorth.ca/?src=LinkedIn&q=Pay%20my%20landlord");
    const src = syncLandingSrcFromUrl();
    check("?src=LinkedIn is stored as the slug linkedin", src === "linkedin" && prod.session.get(LANDING_SRC_KEY) === "linkedin");
    check("?src= is stripped and the prompt query is left for the other sanitizer", !prod.location.href.includes("src=") && prod.location.href.includes("q="), prod.location.href);
    calls.length = 0;
    track("prompt_submitted", { capability: "generate", has_flow: false, prompt: "Pay my landlord 2400 CAD" });
    track("first_flow_rendered");
    const [, flow] = Object.entries(FLOW_CATALOG)[0];
    trackDiagramRendered(flow, "ai", 1500);
    trackOutbound("https://www.linkedin.com/in/tariquekhan1/", "page");
    trackOutbound("https://cal.com/tarique/intro", "footer");
    trackOutbound("/studio", "page");
    const names = calls.map((body) => {
      try { return JSON.parse(body).event as string; } catch { return ""; }
    });
    check("production host fires prompt_submitted, first_flow_rendered and diagram_rendered", ["prompt_submitted", "first_flow_rendered", "diagram_rendered"].every((e) => names.includes(e)), names);
    check("diagram_rendered payload has no prompt or node label", calls.some((body) => body.includes("diagram_rendered")) && !calls.join("").toLowerCase().includes("landlord") && !calls.join("").includes(flow.nodes[0]?.label ?? "___"));
    const first = JSON.parse(calls[0]) as { event?: string; props?: Record<string, unknown> };
    check("prompt_submitted carries landing_src and drops the prompt", first.event === "prompt_submitted" && first.props?.landing_src === "linkedin" && !("prompt" in (first.props ?? {})));
    check("linkedin click is outbound_click only", names.filter((n) => n === "outbound_click").length === 2 && names.includes("booking_click"));
    const cal = calls.map((body) => { try { return JSON.parse(body) as { event?: string; props?: { destination?: string; placement?: string } }; } catch { return {}; } }).find((e) => e.event === "booking_click");
    check("cal.com also fires booking_click with placement only", cal?.props?.placement === "footer" && !("destination" in (cal?.props ?? {})) && !calls.join("").includes("cal.com"), cal);
    const linked = calls.map((body) => { try { return JSON.parse(body) as { event?: string; props?: { destination?: string; placement?: string } }; } catch { return {}; } }).find((e) => e.event === "outbound_click");
    check("outbound_click destination is the linkedin enum", linked?.props?.destination === "linkedin" && linked?.props?.placement === "page");

    const bad = install("https://flows.fintechnorth.ca/studio?src=Pay%20my%20landlord");
    bad.session.set(LANDING_SRC_KEY, "newsletter");
    syncLandingSrcFromUrl();
    check("an invalid ?src= is stripped and does not replace a stored slug", !bad.location.href.includes("src=") && bad.session.get(LANDING_SRC_KEY) === "newsletter", bad.location.href);

    calls.length = 0;
    install("http://localhost:3000/studio");
    process.env.NEXT_PUBLIC_VERCEL_ENV = "production";
    track("diagram_rendered", { origin: "ai", latency_bucket: "1_3s", nodes: 2, edges: 1, trap_violations: 0 });
    install("https://fof-native-abc.vercel.app/studio");
    track("diagram_rendered", { origin: "ai" });
    install("https://flows.fintechnorth.ca/studio", true);
    process.env.NEXT_PUBLIC_VERCEL_ENV = "production";
    track("diagram_rendered", { origin: "ai" });
    const opted = install("https://flows.fintechnorth.ca/studio");
    opted.local.set("fof-native-notrack", "1");
    track("diagram_rendered", { origin: "ai" });
    install("https://flows.fintechnorth.ca/studio?notrack=1");
    check("?notrack=1 opts out before localStorage is written", isOptedOut() === true);
    track("diagram_rendered", { origin: "ai" });
    for (const [label, nav] of [
      ["Global Privacy Control", { webdriver: false, globalPrivacyControl: true }],
      ["Do Not Track", { webdriver: false, doNotTrack: "1" }],
    ] as const) {
      install("https://flows.fintechnorth.ca/studio?notrack=0");
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: nav });
      check(`${label} opts out and ?notrack=0 cannot override it`, isOptedOut() === true);
      track("diagram_rendered", { origin: "ai" });
    }
    check(
      "Vercel beforeSend drops the first ?notrack=1 page view",
      vercelBeforeSend({ type: "pageview", url: "https://flows.fintechnorth.ca/studio?notrack=1" }) === null,
    );
    check("localhost, vercel.app, webdriver, GPC/DNT and ?notrack send no events", calls.length === 0, calls);

    process.env.NEXT_PUBLIC_VERCEL_ENV = "production";
    install("https://flows.fintechnorth.ca/share/N4IgSecretHash?q=Pay");
    const sent = vercelBeforeSend({ type: "pageview", url: "https://flows.fintechnorth.ca/share/N4IgSecretHash?q=Pay%20my%20landlord#f=abc" });
    check("Vercel beforeSend redacts the share hash and the query", sent?.url === "https://flows.fintechnorth.ca/share/[hash]", sent);
    install("http://127.0.0.1:3000/");
    check("Vercel beforeSend drops localhost", vercelBeforeSend({ type: "pageview", url: "http://127.0.0.1:3000/?q=secret" }) === null);
  } finally {
    restore();
  }
}

if (failed) {
  console.log(`\nAnalytics checks: ${failed} failed, ${passed} passed.`);
  process.exit(1);
}
console.log(`✓ Analytics: ${passed} checks passed (scrubber, event dictionary, context, funnel props, GA measurement, Vercel Web Analytics, exclusions).`);
