# Flow of Funds

Describe a payment in plain words and get a flow-of-funds diagram you can edit,
question and share: who is involved, who holds the money, and when it settles.
Live at [flows.fintechnorth.ca](https://flows.fintechnorth.ca). Built by
[Tarique](https://tariquekhan.ca), a [Fintech North](https://fintechnorth.ca) project.

## How it works

- The model emits a stream of small, schema-checked operations (`add_node`,
  `add_edge`, `update_node`, …) as tool calls; the canvas applies them live.
  Edits are surgical patches, so ids and layout survive.
- Answers come from a curated payments knowledge base (`src/lib/kb/`), then
  official sources searched live only for countries or rails it doesn't cover,
  then labelled best guesses. Accuracy traps and deterministic fixes catch the
  classic mistakes (money through a messaging network, wrong gross/net, etc.).
- AI runs through OpenRouter with `data_collection: "deny"`. Production uses
  Claude Sonnet 5.5 (since 2026-11-14), set by `OPENAI_MODEL` in Vercel. The
  code default is `openai/gpt-6-luna` with a Haiku fallback. Spend is capped
  per day and per visitor.

## Take it and run with it

This is a community learning tool built by Tarique Khan, a payments practitioner
learning by building. Please fork it, improve it, put your own brand on it, and
share it. Accuracy corrections, simpler explanations, new scenarios and
engineering improvements are all welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md).

The source code is licensed under **Apache-2.0**. Keep the required license and
attribution notices, and replace the Fintech North names and brand assets with
your own before distributing a branded version; see [LICENSE](LICENSE) and
[NOTICE](NOTICE). To host your own copy, start with [`DEPLOY.md`](DEPLOY.md).

## Status and limits

This is v1 of an educational exploration tool. It does not move money or
replace implementation, compliance or security review, and a payments review of
the concepts does not validate each AI output. Check material claims against
the relevant rail documentation.

This repository is a public source snapshot of v1, refreshed in December 2026.
The hosted site may change independently. No hosted-service credentials or
private development history are included. Bring your own keys if you enable
live AI; the default local fixture mode needs no API key.

Product rules: [`PRODUCT.md`](PRODUCT.md). Look and feel: [`DESIGN.md`](DESIGN.md).
Voice: [`docs/voice.md`](docs/voice.md).

## Run

```bash
pnpm install
pnpm dev          # http://127.0.0.1:3000 (offline composer without an AI key)
pnpm test         # unit and offline checks
pnpm eval         # offline eval of curated flows and the op round-trip
pnpm lint
pnpm build
pnpm behaviour    # live signature-behaviour check (real spend, ~5 cents)
pnpm eval:live    # live accuracy benchmark (real spend; needs OPENAI_API_KEY)
```

## Measured quality

Last live runs: **2026-11-11**, `openai/gpt-6-luna`, 29 probes and 120 golden
checks (`pnpm eval:live`). These predate the switch to Claude Sonnet 5.5 and
have not been re-run on it yet. Average of three full runs on the same code:

- 23 of 29 probes passed every check (range 22 to 25); 26 of 29 produced a
  valid diagram with no dropped ops or traps.
- 117 of 120 accuracy checks passed (97%).
- About 7 of the 8 refusal and off-KB probes were honest. Uncovered rails
  (Mexico SPEI, Singapore PayNow) are drawn from official sources with the
  AI-inferred caveat when live search is on, by design.
- Median about 25 s, 90th percentile about 33 s.
- A single run varies by a few probes either way, so use the average.

A diagram is
analysis that needs checking against the cited sources, not proof of how a
payment system operates. Update this section whenever the live eval is re-run.

## Release and operations

- Releasing a change: [`docs/release-runbook.md`](docs/release-runbook.md).
- Production setup, limits, environment and database:
  [`docs/operations.md`](docs/operations.md).
- Security: [`SECURITY.md`](SECURITY.md).
