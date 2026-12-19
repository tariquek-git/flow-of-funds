# Product

## Register

Independent project, public preview. The landing carries the byline "Built by Tarique" under the subcopy and a footer reading "A Fintech North project"; the studio menu says "An independent project from Fintech North, shared as a public preview." Every export and share page carries the colophon (`src/lib/colophon.ts`, strings in `src/lib/site.ts`). Confident but honest register; never "free"/"free tool"/product-launch language.

## Users

The Canadian fintech community, beginner to expert: people learning how payments actually work, operators and compliance folks who need to see a specific corridor, and experts checking edge cases. Tarique (fintech business development) built it and uses it too — but the audience is the community, not a client boardroom. Context: curiosity, desk work, a link shared in a Slack. People describe their own payment and the tool draws it. The result is an editable payment diagram; specialists can reveal layers and attributes.

**No library or templates** (owner, 2026-10-02): the tool draws every flow. There is no example gallery, example picker, "audited version" chip or quick-start diagram. The curated flows in `src/lib/flows/catalog.ts` remain internal accuracy references (tests, eval, trap checks), never a user-facing menu. The landing's three starter sentences (`LANDING_STARTERS`, from real usage) are prompts, not examples: a tap sends the text like a typed prompt and the diagram is drawn live. Old example links (`/examples`, `/examples/<id>`, `?seed=<id>`) 308 to `/studio` with a plain prompt for that payment, drawn live (`src/lib/flows/legacyLinks.ts`). Saved flows (My flows) and share links (`/s/<id>`, `/share/<hash>`, `#f=`) are user data and work unchanged.

## Purpose

A conversation that builds an editable explanation of a payment or an operator's own setup. The diagram is the main deliverable. From the first view, show the customer's money path plus the one mechanism that matters most and that the knowledge base states as certain (a remittance's prefunded float and its top-up, the banks settling e-Transfers net over Lynx, card net settlement, ACH batch settlement at the Fed), and who certainly holds the money (owner, 2026-10-06). Deeper layers (more settlement legs, liquidity, overnight custody), messages, ledger postings and exceptions are offered as follow-ups and revealed when asked: the more we draw, the more we can get wrong. Preserve country, currency, timing, assumptions and source limits. Approval, funds availability and institutional settlement must remain distinct. Success: a new user can describe a payment, understand its main path, edit a party or connection, and inspect a nuance without confronting a control panel.

## Brand Personality

Banker-grade, precise, calm. The same information design as Tarique's hand-built whiteboard exhibits: a white studio on a cool grey canvas in the light theme (the default for everyone), an opt-in dark theme behind the sun/moon toggle, ink text, colour-coded party roles, and ONE crimson accent (the North Star, Share, exceptions). No warm beige or cream surfaces (cream is dark-theme ink only), no navy or blue "tech" surfaces. The tool should feel like a sharp analyst, not a tech demo. `DESIGN.md` is canonical for palette, themes and type (Outfit throughout, tabular numerals for figures; mono only for key caps and code).

## Brand Architecture

- **Fintech North** is the parent and trust source.
- **Flow of Funds** is the product name and must appear in the primary lockup and share assets.
- **The constellation** is the parent brand mark. On the landing it is the hero: the Fintech North mark with one cobalt coin (the settlement colour, as on the favicon and share cards) moving between its stars. It is the product's one motif: the same component (`src/components/MoneyConstellation.tsx`) heads the empty studio, the coin breathes on the NorthMark while a diagram is drawn, and the share cards' lockup carries the mark with its coin. Its stars carry six small generic role labels ("payer", "payer bank", "network", "payee bank", "payee" and "settles" at the North Star), so it reads as a money path from the person paying to the person paid. The labels stay generic: no rail, brand, country or timing, so the mark never makes a claim about how a specific payment works. It must not grow into a detailed pseudo payment diagram, and it must not compete with the prompt.
- **Polaris the raccoon is retired.** There is no mascot, guide or persona in the product; the product speaks as "we". (The Polaris North Star in the constellation mark is unaffected.)

## Voice

See [`docs/voice.md`](docs/voice.md): plain, calm, Canadian spelling, "we", "examples" not "templates", humour only in the generation wait.

## Anti-references

- Dark neon "AI tool" dashboards; gamer aesthetics; glassmorphism.
- Toy-like chatbot demos where the diagram is an afterthought.
- Generic SaaS landing-page styling leaking into a working tool.

## Design Principles

1. **One prompt, one diagram.** No setup wizard or separate default brief surface.
2. **Progressive disclosure.** A new diagram opens on All, so its key mechanism and each holder's "Holds" line show at once; the Money, Messages and Settlement lenses narrow it, and deeper layers come as follow-up chips. Other layers, label density, layout, suggestions and sources are available on demand.
3. **Messages are not money.** Approval, availability and settlement are separate. Missing ledger postings are not inferred from transfer arrows.
4. **Honest evidence.** Curated example, AI draft and Edited flow describe origin (a "Curated example" can still arrive in an older saved flow, share link or JSON import). Source matching does not establish claim verification or human review. Where answers come from is fixed (see "Where answers come from" below).
5. **Two ways to edit the same model.** Conversation and direct manipulation preserve party IDs, undo, saved positions and manual-edit provenance.
6. **Illustrative by default, never wrong on the basics.** A diagram shows how a payment *typically* works, simplified, and says so in the chat footer, the "What this simplifies" popover and every export (the studio top bar carries no AI pill: one hedge, said once). It does not certify any specific institution's program. "What this simplifies" shows at most three notes (`src/lib/flows/notes.ts`): the flow's own assumptions and warnings about this ask first, then its other notes, then curated per-rail bullets (`src/lib/flows/simplifies.ts`, human-written, never generated) only if room is left. The AI-inferred caveat and the "Sources checked" line sit on the popover's closing lines and never take one of the three places. Hedging never excuses core-mechanics errors: the accuracy traps in `docs/nuances-and-edge-cases.md` (money never moves *through* a messaging network, correct gross/net settlement per rail, distinct authorization/clearing/settlement, issuer of record, availability vs finality) are enforced by automated checks.
7. **Depth is opt-in.** The default view stays readable (one box per institution, one line per holder), with the mechanism on the canvas. People who want more pull it: element detail ("what varies here"), the settlement/exception/custody lenses, and map-your-setup, where user-supplied arrangements are labelled user-provided. Per-element confidence (curated example, KB-grounded, AI-inferred) is one click away in the element editor, not at rest. Do not promise exhaustive global coverage.
8. **Replaceable models, stable product rules.** Live reasoning is supplied through a server-side provider adapter, including compatible gateways where validated. The application owns evidence selection, scenario state, claim checks, edit validation and disclosures. Switching the provider or model must not weaken them.
9. **Concise interface, complete explanation.** Progressive disclosure reduces visual clutter, not factual completeness. Preserve material parties, steps, conditions and uncertainties; expose a structured explanation and step detail without forcing a long chat transcript onto the canvas.
10. **Responsiveness is part of usefulness.** Measure time to useful validated output and completed diagram, including API calls, reasoning and retries. Improve model routing, evidence selection and edit execution before sacrificing payment detail. A reasonable wait is acceptable when progress is honest and the result warrants it. Use one quiet status area and occasional prewritten Fintech North humour; never fabricate thinking stages or verification. A loading animation alone is not a latency fix.
11. **Finish the complete loop.** Generate, edit, inspect a layer, save/share and export must be verified. Passing fixture tests is not live-AI validation.


## Design partner behaviour

The reader is a practitioner checking our work. Eleven principles, each with its reason, live in the system prompt (`src/lib/agent/prompt.ts`); rail-specific facts live in the knowledge-base docs' Draw / Don't draw lines (`src/lib/kb/knowledge.ts`), loaded per request. `src/lib/agent/premise.ts` adds one line of evidence to the runtime user turn where it matters (a caught premise, a named rail, a card ask with no network). In order:

1. **Acknowledge what they asked**, in their words ("You asked for an e-Transfer to Bangladesh.").
2. **Correct firmly only when certain** (a domestic rail's reach, a rule in the knowledge base). Otherwise "If you mean X, ..." and draw X. Never draw the impossible version, never fix a premise silently. A domestic rail sent abroad becomes a remittance: the rail funds a transfer service, which pays out locally.
3. **Draw the typical path.** Draw first; a reply that only asks is a failure, with one exception: **ask before drawing only when the request is too open to pick a structure** ("send money abroad"). Then one sentence on why, one question, 2 or 3 option chips, nothing drawn, at most once per conversation.
4. **Reason it through, as a design partner.** A generate says what we drew and what it is based on, walks through it in up to four numbered lines (the key mechanism one of them), and closes on one question that checks our reading with them ("Does that match how your provider pays out?"). An edit is one sentence, no list.
5. **End with one question** about the open choice that would most change the diagram or the answer for this person, its two options as the first two chips. Never internal plumbing (which ACH operator, master account vs agent) unless they asked about plumbing. Never "let us know".
6. **A named rail or place decides the country**; the viewer's region only breaks ties when nothing in the request pins it ("ACH payroll" from Canada is US ACH; "a QRIS code at a Jakarta merchant" is Indonesia). The reply never names the viewer's country unless they did (`reply.ts` drops the clause), no chip offers the viewer's version or a card-network version of a non-card flow (`premise.ts` finalFollowups), and a domestic flow's party tags follow its rails and currency (`flowFixes.ts` fixDomesticCountry).
7. **Hand edits are facts.** Their names and changes stay; we acknowledge once and say in one sentence if an edit contradicts the rail.
8. **Draw the one mechanism that matters, offer the rest** (principle 11, 2026-10-06): the customer leg plus the one certain mechanism (a remittance draws the transfer service's periodic prefunding of its payout partner's float, labelled "Periodic, not per transfer"), custody only where certain, and the next layer offered as a chip ("Show the settlement between the banks"). A flow grows by one or two boxes at most.

When the model writes no prose, `src/lib/agent/reply.ts` says what we drew (or leads with the caught premise) and asks the question from the first two chips; it also strips narration, filler and internal words. `pnpm behaviour` checks these live (real spend, not in CI).

## Where answers come from

1. **The curated knowledge base** (`src/lib/kb/`), owned and reviewed by Tarique. It is the product's credibility, and a fact in it is stated flatly.
2. **Official sources, checked live**, only when the request names a country or rail the knowledge base does not cover (`src/lib/agent/webSearch.ts`). An allowlist of central banks, payment operators and regulators, enforced in code; at most 2 searches of 3 results a run; a "Sources checked: ..." line in the notes and one clause in the reply. A covered rail or country never searches. What the sources do not confirm is drawn as the usual structure with an assumption, never declined: the search exists to lift declines. `FOF_AGENTIC_SEARCH=1` is an experiment and is off by default: when set, it offers the tool on every build and lets the model decide when to search (gate reason `agentic`, recorded on each finding); same caps and allowlist.
3. **Labelled best guesses** for anything else: the AI-inferred caveat in the notes, and "our best guess" said once, about one named choice.

Growth loop: a fact that searches keep finding is promoted into the knowledge base only after owner review. Search results are never written back on their own. Each search that returns results is logged (no user text) as a `kb_search_finding` event; review them with `pnpm search:findings`.

## Guardrails

- **Spend:** $20/day AI cap (`src/lib/budget.ts`, `FOF_DAILY_USD_CAP`), $5/day web search cap inside it (`FOF_WEB_SEARCH_DAILY_USD`), per-visitor quota (25 heavy runs a day per IP by default, plus burst limits). When the cap is hit, new diagrams pause; saved flows, editing, export and sharing keep working.
- **Data:** OpenRouter requests send `data_collection: "deny"` (see `/privacy`).
- **Analytics:** GA4 (measurement cookies on, ads off, Consent Mode defaults set in code, no consent banner), Vercel Web Analytics (cookieless) and first-party events in `fof.events`, as described on `/privacy` and in `docs/operations.md`. Typed prompts and share hashes are stripped from what is sent. `?notrack=1` opts a browser out; Global Privacy Control and Do Not Track are honoured (`src/lib/analytics-optout.ts`).
- **No third-party logos**, anywhere, without exception: trademark risk, clutter, and a logo makes a guess look official. Networks are named in plain text (`src/lib/diagram/brands.ts` holds names only; no logo package).
- **Identity:** byline "Built by Tarique"; contact hello@fintechnorth.ca; no mascot.

## Accessibility & Inclusion

WCAG AA contrast (≥4.5:1 body text). Edge meaning is never carried by color alone (type labels + sequence numbers accompany color). Reduced-motion users get instant diagram assembly instead of staged animation.
