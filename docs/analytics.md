# Analytics: launch funnel, event dictionary, owner setup

Goal: answer "what did real people do?" after launch. Tests, bots, preview
deploys, localhost and the owner's opted-out browsers send nothing. Typed
prompt text is never sent to analytics, and there are no session recordings.
The short `/privacy` page says this in plain words: what is counted (pages, clicks, features, a rough device and country), why (to make the tool better), what is left out (typed words, names, ads, selling), and how to stop it (the browser's privacy setting, plus `?notrack=1` for this site's own count). One line names Google Analytics and Vercel Analytics.

Enforced by `pnpm check:analytics` (part of `pnpm test`): the scrubber, the
event dictionary, the context flags, and the SDK settings.

## 1. Where events go

| Sink | What it gets | Where it's wired |
|---|---|---|
| **Google Analytics 4** (usage statistics) | Sanitized `page_view` on every route change + the same named domain events. Measurement cookies are on, so returning visits and sessions can be counted. Ads storage stays off. | `initGa` / `captureGaPageview` / `track` in `src/lib/analytics.ts`; gtag.js loaded in `src/app/layout.tsx` |
| **Vercel Web Analytics** | Page views, cookieless. URLs pass through `redactUrl` in `beforeSend`. | `VercelWebAnalytics` in `src/app/layout.tsx` |
| **First-party store** (`/api/event` → Neon Postgres, shown in `/admin`) | Same named events + per-tab session id | `logEventToStore` in `src/lib/analytics.ts` |

Google Analytics 4 is a no-op until `NEXT_PUBLIC_GA_MEASUREMENT_ID` is set; with no
measurement ID there is no GA script at all. PostHog was removed on 2026-09-25.
Vercel Speed Insights stay removed (`pnpm check:analytics` fails if they come
back). Vercel Web Analytics was removed the same day and put back on 2026-10-05.
There is no third-party error reporter: runtime errors are logged to the
browser console and Vercel runtime logs by the error boundaries
(`src/app/error.tsx`, `src/app/global-error.tsx`).

**GA4 key event:** `first_flow_rendered` is the product goal and is marked as a
key event in the GA4 property (Admin > Events). That is GA configuration, not
code; the app just sends the event.

### Privacy posture (keep these true)

- **No content.** Events carry enums, counts, booleans and timings. The
  scrubbers in `src/lib/analytics-scrub.ts` back that up:
  - `sanitizeEventProps` (in `track()`, every sink): drops content-bearing keys
    (`prompt`, `text`, `label`, `title`, `description`, `narrative`, `note`,
    `q`, ...), strings over 64 chars, and nested objects.
  - `redactUrl` / `analyticsPageLocation` (every URL sent to GA): removes query
    strings and fragments (`?q=`, `?d=`, `#f=`) and collapses `/share/<hash>`
    to `/share/[hash]` and `/s/<id>` to `/s/[id]`, because the hash **is** the
    whole shared diagram and the id is the key that opens it.
- **GA4 measurement.** Consent Mode v2 defaults are queued before `config`:
  `analytics_storage` granted, and `ad_storage`, `ad_user_data` and
  `ad_personalization` denied. GA may set its measurement cookies so the same
  browser can be recognized across visits. `allow_google_signals` and
  `allow_ad_personalization_signals` are false. Enhanced measurement stays at
  the GA4 property default; this repo does not turn it off. `send_page_view`
  is false so the automatic page view cannot leak a query string; pageviews
  are sent manually with `page_location` = `analyticsPageLocation(url)`
  (origin + `redactUrl(path)`, so no `?q=`/`?d=`/`?seed=`/`?src=`, no `#f=`,
  `/share/[hash]`), set via `gtag('set')` so domain events inherit it.
  `/share/*` pages report `page_title: "Shared flow"` (their document title is
  the diagram title).
- **Vercel Web Analytics, cookieless.** `beforeSend` returns null when tracking
  is excluded, and otherwise replaces `url` with `redactUrl(url)`.
  A short allowlist of product events is mirrored to it as Vercel custom
  events (`src/lib/analytics-vercel-events.ts`): `landing_submit`,
  `agent_turn`, `diagram_rendered`, `first_edit`, `share_opened`,
  `flow_link_copied` and the three exports. At most two enum props each,
  never text. Everything else stays in GA and the store.
- **No session replay.** There is no session-replay tool.
- **Opt-out:** `?notrack=1` on any page stops every sink for that browser
  (localStorage, persists). `?notrack=0` turns it back on. A browser privacy
  setting that blocks cookies and trackers can stop the outside tools on its
  own. It does not stop the first-party store, which is why the page also
  explains `?notrack=1`. Global Privacy Control and Do Not Track are
  treated as an opt-out (`src/lib/analytics-optout.ts`).

## 2. Filtering out tests, bots, previews and yourself

Every event carries two context properties (`src/lib/analytics-context.ts`),
also set on the GA `config` call so `page_view` gets them too:

| Property | Values | Source |
|---|---|---|
| `environment` | `production` / `preview` / `development` | `NEXT_PUBLIC_VERCEL_ENV` (Vercel sets it automatically for Next.js). Off Vercel: `development` for `next dev` or a localhost host, else `production`. |
| `is_internal` | `true` / `false` | `true` if the browser has the `?internal=1` flag, **or** environment is not production, **or** the browser is automation-driven (`navigator.webdriver`: Playwright, Puppeteer, Selenium). |
| `internal_reason` | `flag` / `environment` / `automation` | Only present when `is_internal` is true. |
| `landing_src` | a slug, max 32 characters | Only when this tab arrived with a valid `?src=` (for example `?src=linkedin`). Stored in sessionStorage for the tab. |

**What actually gets sent.** `isTrackingExcluded()` drops every sink when any of
these is true: `?notrack=1`, `navigator.webdriver`, a localhost / loopback /
`*.local` host, a `*.vercel.app` host, or `environment` is not `production`.
Preview deploys and local dev therefore do not show up in GA, Vercel Web
Analytics or `/admin`. `?internal=1` on the production host still sends, labelled.

**"Real people" = `environment = production` AND `is_internal = false`.**

`?src=` is checked as a slug (`a-z`, `0-9`, single hyphens, 1 to 32 characters,
lowercased). Anything else is ignored. Valid or not, the parameter is removed
from the address bar so it is not copied into a share link.

Two owner switches, for different jobs:

- `?internal=1`: you still want to **see** your events arrive (testing the
  funnel on production), but labelled so you can filter them out. Stored in
  localStorage, so it **sticks for that browser** (every tab, every visit)
  until you visit any page with `?internal=0`. The param is stripped from the
  address bar so it never ends up in a shared link. The same browser also
  tags its AI conversations and feedback (`x-fof-internal` header, stored as
  `isInternal` in the row), and the server tags release-check prompts on its
  own (`src/lib/internalTraffic.ts`: prompts opening with "Fictional release
  test", "Release check", "Live release check" or "Final release
  verification", or mentioning both "fictional" and "release"). The `/admin`
  stats and Clicks figures leave internal rows out (db migration 0007) and say
  how many they left out; the conversation and feedback lists still show them,
  tagged.
- `?notrack=1`: your everyday browsers and phone. Sends **nothing**, anywhere.
  Set it once per device/browser.

Bots: GA4 excludes known bot and spider traffic automatically; headless
test runners are tagged `internal_reason = automation`; the first-party store
also records `visitor.isBot` server-side.

## 3. Launch funnel

| # | Funnel step | Event(s) | Notes |
|---|---|---|---|
| 1 | Landing seen | `landing_view` | Fired once per landing mount (landing-owned). Visitors entering straight at `/studio` or a share link skip this; use `studio_entered` as an alternate step 1. |
| 2 | Asked for a diagram | `prompt_submitted` **or** `seed_deeplink` | `prompt_submitted` covers typed prompts, including the landing's `?q=` handoff. `seed_deeplink` marks an old example link that redirected to the studio with its prompt prefilled (it no longer draws until Send). |
| 3 | Diagram rendered | `diagram_rendered` | Break down by `origin` (`seed` / `ai`) and `latency_bucket`. `trap_violations` is the generation-quality signal. |
| 4 | First edit | `first_edit` | Once per tab session. `surface` says how. |
| 5 | Changed layer | `layer_changed` | `lens` = the layer picked. |
| 6 | Read the caveats | `what_this_simplifies_opened` | |
| 7 | Exported or shared | `export_exhibit` / `export_pdf` / `export_mermaid` / `export_json` / `flow_link_copied` / `flow_email_started` | `flow_link_copied` records a copied link; `flow_email_started` records opening an email draft, not a sent message. |
| 8 | Gave feedback | `feedback_sent` / `flow_rated` | |
| 9 | Came back | GA4 users and sessions | `analytics_storage` is granted, so the same browser can be counted again. `landing_view.returning` is still sent as well. |

### Return visits

GA4 measurement cookies are on, so Reports can show returning users and
sessions for browsers that were not excluded. Google signals stay off, so this
is the same browser, not a Google account matched across devices.

`landing_view.returning` (boolean) is unchanged: the landing keeps a random id
in localStorage (`fof-visitor-v1`) and reports only whether it was already
there. The id itself is never sent.

## 4. Event dictionary

Source of truth: `src/lib/analytics-events.ts` (`ANALYTICS_EVENTS`). The
`/api/event` allow-list derives from it; `pnpm check:analytics` fails if a
`track("...")` call names an event not in it, or if an event is missing here.
Every event also carries `environment`, `is_internal` (and `internal_reason`).

### Launch funnel events (added for launch)

| Event | Fired when | Props | Call site |
|---|---|---|---|
| `prompt_submitted` | A prompt is sent from the studio composer, a follow-up chip, or the landing `?q=` handoff | `capability` (generate/edit/critique/explain), `has_flow` | `send()` in `src/lib/state/store.ts` |
| `diagram_rendered` | A diagram has finished drawing and is on the canvas | `origin` (seed/ai), `latency_bucket` (lt_1s, 1_3s, 3_10s, 10_30s, 30_60s, gte_60s), `ms_total`, `nodes`, `edges`, `trap_violations` (count from `checkTraps`; -1 if the check threw) | `loadSeed()` and `send()` (successful generate) in the store, via `trackDiagramRendered` |
| `first_edit` | First hand edit in this tab session | `surface`: editor_node, editor_edge, drag, title, add_party, connect, remove, chat | Store edit actions and successful chat edit turns, via `trackFirstEdit` |
| `layer_changed` | Payment-layer lens changes | `lens`, `from` (all, money, message, exception, custody, settlement, ledger) | `setLens()` in the store (all three pickers route through it) |
| `what_this_simplifies_opened` | "What this simplifies" is expanded | `cards` (count), `source` (seed/ai-generated/user-edited) | `src/components/TitleChip.tsx` |
| `example_chip_clicked` | Landing example chip clicked. Dormant since the playground landing (no chips); kept in the allow-list for historical data | see section 6 | none today |
| `worked_example_opened` | Dormant since the example library was retired (2026-10-02); kept in the allow-list for historical data | see section 6 (`placement`: `examples`, `example_page`, `landing`, all historical) | none today |

### Existing events

| Event | Fired when | Props |
|---|---|---|
| `landing_view` | Landing mounted (once) | `region` (coarse enum), `reduced_motion`, `returning` |
| `landing_submit` | Visitor left the landing for the studio | `source`: input, prefill, starter (a landing starter was tapped; the sentence is ours and is never sent) (chip, orbit, 42 are historical) |
| `studio_entered` | Studio mounted | none |
| `seed_deeplink` | Studio opened from an old example link (`/examples/<id>`, `/studio?seed=<id>`, `/?seed=<id>`), which now 308s to `/studio?q=<prompt>` and prefills the composer (no draw until the visitor presses Send; since Nov 2026). Fired when the arriving `?q` is one of the fixed prompts in `src/lib/flows/legacyLinks.ts` | `seedId`, `via: "redirect"` (`hasSel` is historical) |
| `first_flow_rendered` | First node of the first flow appears on the canvas (once per page load) | none |
| `agent_turn` | An AI turn finished (any outcome) | `capability`, `ok`, `usedTools`, `attempts`, `outcome` (success/refused/error/paused/stopped/stalled/skipped), `retryable`, `ms_total`, `thinking_lines` (count of waiting asides shown during the turn) |
| `provenance_opened` | Provenance row or Sources tab opened | `surface`, `kind`, `tier` |
| `trust_receipt_opened` | Trust receipt expanded | `source_kind`, `support_tier`, `has_assumptions`, `human_reviewed` |
| `flow_qa_started` | Post-generation self-check run | `needsReview` (count) |
| `export_exhibit` | PNG exhibit exported | `detail` |
| `export_pdf` | PDF exhibit exported | none |
| `export_mermaid` | Mermaid copied | none |
| `export_json` | JSON exported | none |
| `flow_link_copied` | Share link copied (the "share link created" step) | `method`, `share_id` |
| `flow_email_started` | Email draft opened with a share link; delivery is not known | `method`, `share_id` |
| `shared_flow_viewed` | A `/share/[hash]` page was viewed | `valid` |
| `shared_flow_opened` | "Open the interactive flow" clicked on a share page | none |
| `flow_saved` | Flow saved to My flows | `slots` |
| `flows_cleared` | My flows cleared | none |
| `flow_rated` | Thumbs up/down on a flow | `sentiment` |
| `flow_rated_note` | A note added to a rating (the note text is **not** sent) | `sentiment` |
| `feedback_sent` | Feedback form sent (the message is **not** sent to analytics) | `sentiment` |
| `admin_viewed`, `analytics_filter_changed`, `analytics_refreshed` | Owner's `/admin` usage | `tab` / `preset`, `since`, `event` |

### Retired events

`walkthrough_started`, `view_mode_changed` and `detail_changed` stopped firing on 2026-09-24. Their only call sites lived in a second ControlCluster toolbar (Walk through button, Map / Parties / Timing reveal, Simple / Standard / Full detail dial) that no longer rendered anywhere and was deleted; the owner chose not to bring the detail dial back. They were removed from `ANALYTICS_EVENTS`, so `/api/event` now rejects them. Rows recorded before that date remain in `fof.events`, so a gap after 2026-09-24 is a retired control, not lost data. Walk through is still reachable from Diagram options and the chat, without an event.

### Defined but not currently fired

`flow_completed`, `first_post_flow_action`, `reader_mode_changed`,
`analytics_export_csv`, `analytics_export_json`. Kept in the dictionary so older
stored rows stay valid in `/admin`. `diagram_rendered` supersedes
`flow_completed` for the funnel.

### Share attribution and one-tap feedback (added 2026-10-01)

Goal: know whether shares bring new people, and hear when a diagram is wrong.

**share_id.** Every share event carries `share_id`: 10 lowercase hex
characters, the first 5 bytes of SHA-256 over `fof-share:s:<short id>` for a
`/s/<id>` link, or `fof-share:h:<hash>` for a `/share/<hash>` link
(`src/lib/share-ref.ts`). It is stable per link and content-free, and it is
deliberately **not** the raw `/s/` id: that id opens the stored diagram, which
is why `redactUrl` keeps it out of page paths. To find the link behind a
share_id, run in Neon:
`select id from fof.shared_flows where left(encode(sha256(convert_to('fof-share:s:' || id, 'UTF8')), 'hex'), 10) = '<share_id>';`

The share page hands the id to the studio as `?ref=<share_id>`; the studio
strips it from the address bar and keeps it in sessionStorage for the tab.

| Event | Fired when | Props |
|---|---|---|
| `share_opened` | The Save & share menu opened (Share button or overflow menu) | none |
| `flow_link_copied` | A share link was copied (now with props) | `method` (short/long), `share_id` |
| `export_png` | 16:9 PNG exhibit downloaded (was `export_exhibit`, kept in the allow-list for older rows) | `detail` |
| `export_pdf` | PDF exhibit downloaded (fired by the PDF export, PR #148) | none |
| `flow_email_started` | Email draft opened with a share link; delivery is not known (PR #148) | `method` (short/long), `share_id` |
| `clean_copy_requested` | A "request a clean copy" mailto link was clicked (Save & share menu or share page) | `surface` (studio/share_page), `share_id` on a share page |
| `print` | The browser print dialog opened | `surface` (studio/share_page), `share_id` on a share page |
| `shared_flow_viewed` | A share page (`/s/<id>` or `/share/<hash>`) was viewed (now with share_id) | `valid`, `share_id` |
| `shared_flow_opened` | "Open in the studio" clicked on a share page (now with share_id) | `share_id` |
| `shared_flow_cta_clicked` | Any share page call to action | `cta` (open_in_studio/walk_through/describe_your_own), `share_id` |
| `studio_from_share` | The studio opened with `?ref=` from a share page | `share_id`, `via` (open_in_studio/describe_your_own/other) |
| `shared_flow_loaded` | The studio decoded a shared diagram from `#f=` onto the canvas | `share_id` |
| `prompt_submitted` | (existing) now adds `from_share: true` when the tab came from a share | as above |
| `diagram_rendered` | (existing) now adds `ref_share_id` when the tab came from a share | as above |
| `feedback_prompt_shown` | "Is this right?" appeared beside a finished diagram | `capability` (generate/edit/hand_edit) |
| `feedback_submitted` | A rating or note from that prompt was stored | `rating` (up/down), `has_comment`, `has_email`, `stage` (rating/detail), `surface` |
| `feedback_prompt_dismissed` | The prompt was closed without a rating, or the note was skipped | `phase` (ask/detail) |
| `outbound_click` | A click on an http(s) link that leaves this host | `destination` (`cal`, `linkedin`, `luma`, `whatsapp`, `money2020`, `other`), `placement` (`header`, `footer`, `menu`, `page`, or a section id) |
| `booking_click` | The same click, when the host is Cal.com | `placement` (same enum as `outbound_click`) |
| `kb_search_finding` | Server-written only (the agent route; `/api/event` refuses it from a browser). A gated web search returned official-source results. Stored in `fof.events` so the owner can review before promoting a fact into the KB. Read with `pnpm search:findings`. Contains NO user text | `rail` and `query` (the model's sanitised fields), `hosts`, `results` (host, title, scrubbed snippet), `cached`, `day`, `is_internal` |

| `cap_hit` | Server-written only (the agent route; `/api/event` refuses it from a browser). One request was refused because the daily AI spend cap was reached. Counted by the daily digest | `reason` (`cap_reached` / `run_would_exceed_cap`), `is_internal` |

Counting: ratings are `feedback_submitted` with `stage = rating`; notes are
`stage = detail` (a thumbs-down tap is stored at once, and a note sent after it
shares the same `feedbackId` in `fof.feedback`, so `/admin` shows one card).
New diagrams started from a share: `diagram_rendered` with `ref_share_id`
set. Share-led activation: `studio_from_share` followed by
`prompt_submitted` with `from_share = true` in the same session.

`flow_rated` and `flow_rated_note` (the old thumbs under the last chat
message) are no longer fired; they stay in the dictionary for older rows.

No event carries prompt text, comments, emails, titles or labels; the
check script (`scripts/check-feedback-attribution.ts`) asserts this for every new prop
builder, and `sanitizeEventProps` drops `comment`, `email` and friends anyway.

### Daily digest

`/api/cron/daily-digest` (Vercel Cron, 13:07 UTC) emails the owner what real
visitors did on the previous UTC day: sessions, AI conversations by outcome and
capability, diagrams generated, edits, shares, exports, thumbs up and down,
top countries and catalogue rails, errors, timeouts, fallbacks (including
`dropped`), latency p50/p90, cap hits, web searches and their dollars, AI spend
against the daily cap, the OpenRouter balance, and how many conversations are
waiting in `/admin`. The figures come from `fof_admin_digest` (db migration
0008), which leaves internal traffic out with the same predicates as the
`/admin` stats (0007), and the email keeps only known enums, ISO country codes
and `KNOWN_RAILS` names (`src/lib/digestMail.ts`): no prompt text, comments,
emails, titles, labels or IP addresses. Conversations, notes and replies are
read in `/admin`, behind its login. A day with no activity still sends one
"quiet day" line, so a missing email means something is broken. At most one
send per report day (the same shared-store latch as the cap alert); a failed
send frees the day for a manual re-run. Delivery: Resend when `RESEND_API_KEY`
and `FOF_DIGEST_TO` are set, else the `FOF_ALERT_WEBHOOK_URL` webhook, else one
`fof.daily_digest` log line.

## 5. Owner setup, step by step

### 5a. Vercel environment variable

Vercel → the project → Settings → Environment Variables:

| Name | Value | Environments |
|---|---|---|
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | `G-WBF92QHYK3` | Production |

- `NEXT_PUBLIC_*` values are baked in at build time: **redeploy** after
  changing it.
- Leave "Automatically expose System Environment Variables" on (the default).
  That is what provides `NEXT_PUBLIC_VERCEL_ENV`.
- The old `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` and
  `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` are no longer read and can be deleted.

### 5b. GA4 property settings

1. Admin → Events: mark `first_flow_rendered` as a **key event**.
2. Admin → Custom definitions: register `environment`, `is_internal`,
   `internal_reason`, `landing_src`, `origin` and `latency_bucket` as
   event-scoped custom dimensions, so reports can filter and break down by them.
3. Admin → Data settings → Data collection: leave Google signals **off**.
   Leave enhanced measurement **on**.
4. Vercel → the project → Analytics: Web Analytics enabled. No new environment
   variable. Speed Insights stay off. This repo does not change that toggle.

### 5c. Build the "Launch funnel" exploration

Explore → Funnel exploration, steps in order: `landing_view`; "Started a
diagram" (`prompt_submitted` OR `seed_deeplink`);
`diagram_rendered`; `first_edit`; `layer_changed`;
`what_this_simplifies_opened`; "Exported or shared" (`export_exhibit` OR
`export_pdf` OR `export_mermaid` OR `export_json` OR `flow_link_copied` OR
`flow_email_started`); "Gave feedback"
(`feedback_sent` OR `flow_rated`). Add the segment `environment = production`
AND `is_internal = false`. GA can now follow a browser across page loads.
The first-party store in `/admin` (per-tab session id) is still the exact view
of one visit, and it does not include localhost, preview or webdriver traffic.

### 5d. Check it works

1. Open production with `?internal=1`, draw a diagram, open "What this
   simplifies", change a layer.
2. GA4 → Reports → Realtime (or Admin → DebugView): events arrive with
   `is_internal = true`, `internal_reason = flag`.
3. `/admin` shows the same events in the first-party store.

## 6. Events the landing owner should fire

The landing (`src/components/Landing.tsx`) is owned by the landing agent.
Import once: `import { track } from "@/lib/analytics";`. The names are already
in the dictionary, so these calls type-check today.

| Event | Status | Exact call |
|---|---|---|
| `landing_view` | **Already fired**, keep as is | `track("landing_view", { region: region.region, reduced_motion: reduce, returning });` |
| `example_chip_clicked` | **To add**, in `ExampleChips` `onClick`, before the handoff | `track("example_chip_clicked", { slot: index, kind: seed ? "seed" : "prompt" });` (use the `map` index; never send `label`) |
| `worked_example_opened` | **To add**, on any landing link or card that opens a worked example | `track("worked_example_opened", { seedId, placement: "landing" });` (`seedId` = catalog key; `placement` = a short enum such as `landing`, `hero`, `gallery`) |
| `prompt_submitted` | **Do not fire on the landing** | Already covered: the landing fires `track("landing_submit", { source: "input" })` and the studio fires `prompt_submitted` when the `?q=` handoff is sent. Firing it on the landing too would count every landing prompt twice. |

Rules for any new landing event: add the name to `ANALYTICS_EVENTS` first; props
are enums, counts or booleans only (no `label`, `title`, `text`, `prompt`, `q`;
the scrubber drops them anyway); and add a row to section 4 of this doc, or
`pnpm check:analytics` fails.
