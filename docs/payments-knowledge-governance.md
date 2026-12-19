# Payments knowledge governance

Flow of Funds does not claim to contain every global payment system. It ships
scheme-by-scheme coverage, and every public claim must resolve to one of three
states in `src/lib/kb/coverage.ts`:

- `kb-backed` — the agent receives a compact mechanics document with named
  operator, regulator, central-bank, or standards sources.
- `reviewed-template-only` — a fixed diagram has been reviewed, but the rail is
  not available for open-ended grounded generation.
- `planned` — a maintainer backlog item. It must never be presented to users as
  supported.

## Evidence record

Every knowledge document should record:

1. Rail, jurisdiction, use case, currency, and participant scope.
2. Operator and settlement venue. These are separate fields even when one
   institution performs both roles.
3. Message or instruction path, principal-money path, fee path, settlement
   asset, timing, finality, returns, disputes, reversals, and operating windows.
4. Primary sources with publisher, title, URL, publication/version date when
   available, retrieval date, and the exact claims each source supports.
5. A reviewer, review date, and next-review trigger.
6. Known assumptions, product-level variations, and facts intentionally not
   generalized.

Primary/operator material should support mechanics. Secondary sources may help
explain a concept, but cannot be the only support for a consequential rail,
timing, finality, or compliance claim.

## Claim rules

- Never transfer a fact from one scheme to another because they look similar.
- Never use a credit-card source to vouch for debit, or one network's rules to
  vouch for another network.
- Distinguish authorization, clearing, settlement, posting, and funds
  availability.
- Distinguish a message leg from movement of principal money.
- Treat fees and interchange as separate money legs, not proof that principal
  moved.
- Name material uncertainty in the diagram instead of silently choosing a
  country, rail, settlement venue, or timetable.
- Planned or pre-launch infrastructure must be labelled with its current
  operating status and an as-of date.

## Release gate for a new rail

A rail can move to `kb-backed` only when all of the following pass:

1. At least one primary authority source is attached.
2. A payments reviewer confirms the participant, message, money, settlement,
   timing, and exception paths.
3. A reviewed golden flow passes schema and evidence checks.
4. An exception case and an ambiguous-prompt case have been tested.
5. Public copy and the coverage manifest use the same support status.

## Golden QA suite

Each supported rail needs five tests:

1. **Happy path:** the ordinary end-to-end payment.
2. **Settlement path:** where and in what asset obligations settle.
3. **Failure path:** reject, return, reversal, dispute, or timeout.
4. **Ambiguity:** a prompt missing a material country, corridor, or product
   detail must disclose its assumption or ask a useful follow-up.
5. **Source mismatch:** a nearby but unsupported product must remain inferred,
   not inherit the supported rail's evidence badge.

The automated suite validates structure and manifest integrity. It does not
certify payment accuracy. Accuracy sign-off remains a human payments-review
gate, with the exact reviewed flow and sources recorded.

## Current priority backlog

The highest-value gaps are standalone primary-source packs for Fedwire; Lynx;
Mastercard credit and debit; Visa debit; SWIFT/ISO 20022; SEPA Credit Transfer
and Direct Debit; Bacs and CHAPS; Australia's NPP/PayID/PayTo; and broader Indian
rails. Add depth to these before adding more lightly sourced geographies.

## Revised stance (2026-09-23): illustrative by default

The owner revised the tenet below the same day. The product explains how payments
**typically** work, simplified, and says so on the canvas and every export. Nuance is
handled by honest scoping rather than exhaustive evidence:

- A scope line on every diagram and export ("Typical flow, simplified...").
- A curated, human-approved "What this simplifies" note per rail.
- Per-element confidence (verified template / KB-grounded / AI-inferred), already shipped.
- Opt-in depth: element detail, lenses, map-your-setup.
- Automated checks for the core accuracy traps; these are non-negotiable.

The claim-level evidence registry and runtime enforcement described below are
**parked**, not abandoned: they are the path for a future "verified" tier on selected
scenarios. They are no longer a release gate.

## Founding tenet: authoritative, scoped and uncertainty-aware (parked; see revised stance above)

Accepted 2026-09-23. The tool must explain only what the available evidence can
support and make material unknowns visible. It must not promise to account for
every nuance in every payment system. Depth and applicability take priority over
breadth of coverage.

### Approved evidence boundary

- Production payment-mechanics claims use a curated, versioned source registry:
  scheme/operator rules and technical documents, central banks, regulators,
  legislation and standards bodies, each within its actual authority.
- Provider documentation can establish that provider's implementation only; it
  cannot establish a universal scheme rule. User-supplied arrangements are
  labelled user-provided and are not promoted to independently verified facts.
- Search engines, blogs and AI output are not evidence authorities. Research may
  discover candidate primary sources, but candidates require review before
  entering the production corpus. Runtime retrieval, if added, is limited to
  approved documents/endpoints and revalidates redirects and document identity.
- Approval applies to a document/version and claim scope, not every page on an
  approved domain. Store exact supporting sections/excerpts, effective and review
  dates, applicable jurisdiction, scheme, product and participant role.
- A source link, reachable URL, model confidence score or matching rail label
  never establishes that a specific claim is supported.

### Nuance contract

Ask only questions whose answers materially change the flow. For a relevant
scenario, resolve or explicitly leave unknown:

- Jurisdiction/corridor, currency, scheme, product and operating date.
- Legal participant roles versus service providers; direct versus indirect access.
- Account ownership, custody and beneficial entitlement, where applicable.
- Instruction, authorization, clearing, ledger posting, funds availability,
  settlement asset/venue and finality as separate concepts.
- Gross/net obligations, prefunding or credit arrangements, fees and FX.
- Cutoffs, business/calendar days, processing windows and conditional timings.
- Relevant rejects, returns, reversals, disputes and reconciliation behavior.

These are conditional dimensions, not a mandatory questionnaire for every user.
A generic diagram may illustrate a named assumption; a specific program's
custody, liability or finality must not be invented to complete the picture.
Where multiple arrangements are supported, preserve the alternatives until the
user chooses or supplies the necessary context.

### Runtime enforcement acceptance criteria

These are required implementation targets, not a statement that the current
runtime already enforces them:

1. Select evidence by scenario scope. Validate structured claim references against
   approved document IDs, versions and supported claim IDs server-side; reject
   invented citations and mismatched scope. This proves a valid mapping, not
   semantic truth by itself; reviewed claim records supply the factual content.
2. Unsupported consequential claims about custody, settlement, finality, liability
   or timing are withheld or marked unknown, with a targeted clarification.
   General model recall cannot silently substitute for missing evidence.
3. Expired review status, inaccessible required evidence or conflicting rules
   cannot silently fall back to an older/default fact. Retain a labelled historical
   view where appropriate and require resolution for current claims.
4. Keep source-supported statements, user inputs, illustrative assumptions,
   inferences and unknowns separate. Direct edits invalidate affected claim
   support until rechecked, without incorrectly relabelling every untouched fact.
5. Sources, dates, assumptions and unresolved material questions survive save,
   share and export. Use concise on-canvas indicators and contextual detail so
   evidence depth does not make the default workspace busy.
6. Test absent sources, invented citations, wrong network/product/jurisdiction,
   conflicting dates, unknown provider arrangements, material ambiguity and edits
   that invalidate prior evidence. A human payments review remains necessary.

### First release boundary

Apply this contract first to the selected end-to-end demonstration scenario.
Audit its existing knowledge text, including cross-network generalizations and
program-specific account assumptions, against exact primary-source passages.
Do not expand the rail catalog while this evidence gate is incomplete. Then
reuse the reviewed claim structure and tests for further scenarios.


## Provider-independent reasoning contract

Accepted 2026-09-23. The runtime LLM is supplied through an API and must be
replaceable independently of the product's payment knowledge and safety policy.
Development-agent model selection is unrelated to runtime provider selection.

The application owns the sequence: resolve scenario scope, select approved
knowledge, construct a bounded reasoning request, call a provider adapter,
validate the structured result and evidence references, then apply/display the
accepted result. Model output is a proposal, never authority to override policy.
Provider-specific wire formats must not leak into the canonical payment model.

- Keep credentials server-side. Configure provider, endpoint and model separately.
- Adapters normalize structured outputs/tool calls, streaming, usage, stop reasons,
  errors and cancellation into the application contract.
- OpenRouter or another compatible gateway is an integration option, not proof
  that every routed model supports the required behavior. Qualify each selected
  model for schema/tool support, context capacity, streaming and evidence rules.
- Prompts carry the same scope, evidence and uncertainty contract across adapters.
  Server-side claim and edit validation is mandatory even when a model promises
  to obey it. Do not render unchecked consequential claims as accepted facts.
- Fallback is explicit and limited to qualified models with the same evidence
  policy. Do not silently change model mid-edit after partial changes are applied.
- Use bounded repair/retry budgets; on exhaustion preserve the last valid flow and
  explain the unresolved issue. Never truncate material steps to fake completion.
- Validate real generation, a compound edit, material ambiguity, unsupported claims,
  evidence preservation, timeout and partial-stream recovery per provider/model.
  A compatible API shape or a successful health check is insufficient.

### Depth without visual overload

A short screen is not the same as a shallow answer. Use a compact overview plus
inspectable step explanations: why each leg exists, its applicable conditions,
relevant timing/account implications and supporting evidence. Preserve material
nuance in the model and exported/shared artifacts. Use explicit missing-detail
states when evidence or output budgets are insufficient; do not silently omit
parties, steps or uncertainty. Clarification from the product owner: the prior complaint was generation latency
(up to a minute), not insufficient explanation length. Preserve this information
design principle, but do not add verbosity or extra model passes in response to
that complaint.

### Current implementation boundary

The code already exposes an OpenAI-compatible base URL and a separate Anthropic
path. This is a useful adapter foundation, not verified interchangeability with
OpenRouter or arbitrary models. The claim-level enforcement gaps identified in
the consolidation audit remain open and must be closed across every live path.


## Responsiveness is a release requirement

The product owner reports generation sometimes taking up to a minute. Treat this
as an end-to-end latency issue, not a request for shorter or less nuanced answers.
No current stage-level measurements establish the cause.

Instrument request start, evidence selection, each model call, first provider
chunk, first useful validated output, last provider output, validation/repair and
final diagram render. Record elapsed time, model/provider, input/output token
counts, cache information when available, retry counts and outcome without
logging credentials or sensitive prompt content. Report p50/p95 and sample size
separately for generation and edits, warm/cold runs and each provider/model.

Owner clarification: a reasonable wait for careful reasoning is acceptable.
The previously suggested five/fifteen/thirty-second thresholds are exploratory
benchmark goals, not agreed release deadlines. Acknowledge promptly, communicate
real progress and measure delays before choosing scenario-specific targets. A
spinner or unvalidated draft is not useful validated content. Quality/evidence
checks remain release gates.

Optimize in this order:

1. Measure the current path with a fixed, reviewed scenario and compound edit.
2. Remove unnecessary sequential model passes and repeated input. Select compact
   approved evidence by scenario scope; keep stable instructions/cacheable content
   stable where the provider supports it. Compare against the full-evidence
   baseline so retrieval does not silently lose material nuance.
3. Use a qualified faster model with the lowest reasoning setting that passes the
   same payment/evidence suite. Escalation to a deeper model must be justified by
   ambiguity or failure, bounded and visible in latency accounting.
4. Apply direct/manual edits deterministically; use validated deltas for chat edits
   rather than regenerating unchanged flows. Revalidate affected evidence.
5. Stream useful validated information when dependencies permit, without displaying
   unsupported money paths as settled facts. Progressive rendering improves the
   wait but does not replace reducing total latency.
6. Bound retries and timeouts. Preserve the last valid flow on failure and provide
   a clear recovery action. Do not silently trigger costly parallel provider races.

Do not promise provider-independent latency: qualify each model/gateway against
the same accuracy and timing scenarios. Do not buy speed by inventing missing
facts, omitting material steps or bypassing evidence checks.


### Waiting experience: useful cues, restrained personality

Accepted 2026-09-23. A thoughtful wait may include occasional Fintech North humour.
Use one quiet status area rather than extra cards, alerts or an endless joke feed.

- Progress labels describe actual application events, not fabricated reasoning or
  a simulated chain of thought. Examples: "Preparing your payment scenario",
  "Building the flow", "Checking the diagram". Use each only when the matching
  stage exists and is active. Do not claim source review while merely waiting for
  the model, or call a schema check verification of payment accuracy.
- If no finer stage event is available, say "Still working on your flow". Never
  advance stages on a timer or invent a completion percentage/remaining time.
- An occasional prewritten aside may sit beneath the real status, for example
  "Payments: where 'instant' sometimes needs a footnote." Humour is clearly an
  aside, never an explanation of the user's actual payment or a substitute for
  status. Keep it infrequent; no AI call solely to generate waiting jokes.
- Avoid jokes about lost money, compliance breaches or failed payments. Longer
  waits and errors need a plain explanation and a usable cancel/retry action.
- Preserve the last valid diagram while a change is pending. Partial content must
  be labelled provisional and must not imply accepted or verified payment facts.
- Respect reduced motion. Announce meaningful status changes accessibly without
  repeatedly announcing decorative jokes.

Implemented 2026-10-01 (owner: "give people clues that it's working and
thinking it through"): the status line is narration built only from the stream's
own events (`src/lib/thinking/narration.ts`): the parties that actually arrived,
the legs drawn and their type or message standard, the server's repair round.
Asides appear only after ~8s with no new op, rotate every ~7s, are topic-aware,
never repeat within a run, and stay static under reduced motion. All copy lives in
`src/content/thinking-lines.ts`; `pnpm test` (`scripts/check-thinking.ts`) checks
that narration never names a party, leg or phase the stream did not produce.
