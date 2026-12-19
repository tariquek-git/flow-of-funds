# Contributing

Flow of Funds is a hobby project, built nights and weekends. Issues, ideas, and
pull requests are genuinely welcome - but fair warning: response time is
irregular. If something's on fire or you need a timely conversation, email
hello@fintechnorth.ca.

## What's helpful

- **Bug reports** with the exact prompt, expected diagram, and what you got
  instead. Screenshots help.
- **Payments accuracy fixes** - if a rail, jurisdiction, or settlement mechanic
  is wrong in a seed or the knowledge base, that's the most valuable thing you
  can flag. The project's integrity depends on every diagram being grounded in
  real mechanics, and no single person gets every rail right.
- **Missing rails or regions** - see `src/lib/kb/knowledge.ts` (the knowledge base) for the
  full research catalog. If a rail there is flagged `authoritative` and we
  don't draw it yet, a seeded flow + sourced KB doc is a great PR.
- **Documentation improvements** - `/learn` glossary entries, guide copy,
  README clarifications, or corrections.
- **Accessibility fixes** - the canvas has known gaps (keyboard navigation,
  screen reader support) that are genuinely hard to get right.

## What to avoid

- Feature requests that turn this into a product rather than a community tool
  (accounts, billing, enterprise SSO, team workspaces).
- Brand or design changes that drift from the Fintech North visual system
  (warm palette, banker-grade, no dark mode/gamer aesthetic).

## Before opening a PR

1. Run `pnpm eval` - it validates all seeds and op round-trips. Must pass.
2. Run `pnpm lint` and `pnpm build` - both clean.
3. For AI-accuracy changes: add or update a seed flow in `src/lib/flows/catalog.ts`.
4. For new regions: also add a sourced KB doc in `src/lib/kb/knowledge.ts` and
   read `docs/nuances-and-edge-cases.md` first for the recurring traps.
5. Payments accuracy is the sacred invariant. If you're unsure of a mechanic,
   flag it in the PR description rather than guessing. A cautious diagram is
   better than a confident wrong one.
6. Branches from `main`, PRs target `main`.

## Working agreement (people and AI sessions)

These keep the repo from sprawling again. They apply to every contributor,
including AI sessions working in parallel.

- **One writer at a time** on `src/lib/agent/` and `src/lib/kb/`. Parallel
  sessions are fine on disjoint directories.
- **At most three open PRs.** Close anything older than seven days; the branch
  stays, so it can be reopened. Merge `main` in before asking for review.
- **No new work while a prompt or KB PR is open.** A prompt or KB change moves
  the cache prefix and what the AI says.
- **Say what a bug fix changes:** the prompt, a KB fact, or a deterministic fix
  in code. A new regex-style fix needs a failing probe or check first.
- **Checks go in the file for their subject.** Do not add a `check-*.ts` named
  after a QA round or a date, and do not add tests that read source text. New
  unit checks go in the matching module under `scripts/tests/`.
- **Comments say why, once.** History belongs in git, not in dated comments.
- **No new doc files.** Update `README.md`, `PRODUCT.md`, `DESIGN.md`,
  `CONTRIBUTING.md` or the files in `docs/`.
- **Prompt, KB or agent changes** re-run `pnpm eval:live -- --smoke` where a
  provider key is available, and post the pass rate in the PR.
- **The prompt-cache fingerprint** is `GOLDEN_BASE` in
  `scripts/check-latency.ts` (tools plus base prompt). KB-only edits never
  change it. Update it deliberately, with a dated note, when the prompt or
  tool schemas change.

## Code of conduct

Be excellent to one another. This is a community project about teaching
payments, not a competition. See `CODE_OF_CONDUCT.md`.

## Licensing

By contributing, you agree that your contributions are licensed under
Apache-2.0 (see `LICENSE`). The Fintech North brand assets and product names
are not licensed for reuse - see `NOTICE`.
