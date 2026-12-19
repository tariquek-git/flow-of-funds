# Release runbook

Production setup, limits and environment: [`operations.md`](operations.md).

How a commit on `main` becomes what `flows.fintechnorth.ca` serves, and how to
undo it. A green CI run or a built deployment is not a release on its own; the
release is the promote, and it is done only after the checks below.

Record only deployment IDs/URLs, commit SHAs, non-secret `/api/health` output,
smoke summaries, timestamps and the operator. Never print or store env values.

## What a merge does

Merging a PR to `main`:

1. runs the GitHub `CI` workflow (type-check, lint, `pnpm test`, offline eval,
   build, public smoke, gated smoke), and
2. makes Vercel build a **production-target deployment** of the merge commit.
   It uses Production configuration but is **not assigned to the domain**, so
   the live site does not change. (Vercel, Settings, Environments, Production:
   Auto-assign Custom Production Domains must stay OFF.)

Nothing reaches users until that deployment is promoted.

## Release

```bash
export SHA="$(git rev-parse origin/main)"     # the merge commit
gh run list --workflow CI --commit "$SHA" --limit 3   # must be success for $SHA
```

1. **Wait for READY.** Find the production-target deployment for `$SHA` (Vercel
   dashboard, `vercel ls --prod`, or the Vercel MCP `list_deployments`) and wait
   until its state is `READY`. Note its deployment ID and immutable URL.
2. **Check it before promoting.**
   ```bash
   export CANDIDATE_URL="https://<immutable-deployment-host>"
   curl -fsS "$CANDIDATE_URL/api/health" | jq -e --arg sha "$SHA" \
     '.ok == true and .buildSha == $sha and .hasAiKey == true and
      .hasDistributedStore == true and .hasCronSecret == true'
   FOF_SMOKE_EXPECT_SHA="$SHA" FOF_SMOKE_REQUIRE_LIVE=1 pnpm smoke:public "$CANDIDATE_URL"
   ```
   Then open `$CANDIDATE_URL/?internal=1` and try one live prompt (worded as
   a release check, see below).
3. **Record the rollback target.** Before promoting, note the deployment ID
   currently serving production (Vercel dashboard, or `vercel inspect
   https://flows.fintechnorth.ca`) and its `buildSha` from
   `https://flows.fintechnorth.ca/api/health`.
4. **Promote that exact deployment.** Vercel MCP `request_promote` with the
   deployment ID, or:
   ```bash
   vercel promote <deployment-id>
   ```
5. **Wait for the domain to switch.** Poll until production reports the new SHA:
   ```bash
   until curl -fsS https://flows.fintechnorth.ca/api/health \
     | jq -e --arg sha "$SHA" '.buildSha == $sha' >/dev/null; do sleep 10; done
   ```
6. **Smoke production.** Open `https://flows.fintechnorth.ca/?internal=1`, then
   the studio and `/admin` (check the System tab: spend, store, and OpenRouter
   credit). Optionally:
   ```bash
   FOF_SMOKE_EXPECT_SHA="$SHA" FOF_SMOKE_REQUIRE_LIVE=1 \
     pnpm smoke:public https://flows.fintechnorth.ca
   ```

If any check fails before step 4, do not promote; fix forward with a new PR.

## Fastest stop

If AI spend or abuse needs to stop right now, disable the key in the OpenRouter
dashboard: it takes effect immediately. `FOF_AI_GENERATION_ENABLED=0` also
works but only on a new deployment (build and promote it), so it is the slower
route. Point a free uptime monitor (for example UptimeRobot) at
`/api/health`: it returns 503 when production has lost its shared store or AI
key.

## Rollback

Promote the previous deployment ID recorded in step 3 (`request_promote` or
`vercel promote <previous-deployment-id>`), then poll `/api/health` until
`buildSha` equals the previous SHA and repeat the step 6 smoke. Record the
reason, time, both deployment IDs and both SHAs.

## Keep release checks out of /admin

Release checks are real requests. Two things keep them out of the `/admin`
figures (db migration 0007):

- **Open every QA browser with `?internal=1` once**, for example
  `$CANDIDATE_URL/?internal=1` or `https://flows.fintechnorth.ca/studio?internal=1`.
  The flag sticks in that browser (localStorage) until `?internal=0`, so its
  analytics events, AI conversations and feedback are tagged internal.
  Playwright and other automation are tagged `automation` anyway.
- **Word live checks as release checks.** Start the prompt with "Fictional
  release test", "Release check", "Live release check" or "Final release
  verification" (or include both "fictional" and "release"). The server tags
  those conversations internal even from a fresh browser.

Tagged rows still show in Conversations and Feedback (marked Internal); the
Overview and Clicks figures leave them out. Owner alerts
(`FOF_ALERT_WEBHOOK_URL`) are not sent for internal feedback.

## Authenticated checks (optional, owner only)

These need secrets the owner types into a trusted shell; they are not CI checks.

```bash
read -rs "FOF_ADMIN_SECRET?FOF_ADMIN_SECRET: "; export FOF_ADMIN_SECRET
pnpm admin:smoke "$CANDIDATE_URL"; unset FOF_ADMIN_SECRET
read -rs "CRON_SECRET?CRON_SECRET: "; export CRON_SECRET
pnpm cron:smoke "$CANDIDATE_URL"; unset CRON_SECRET
```
