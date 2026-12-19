# Security

Flow of Funds is a small public preview, but it touches payments concepts and
runs a metered AI backend, so it is built defensively.

## Reporting a vulnerability

Please report security issues privately to **hello@fintechnorth.ca** rather than
opening a public issue. Include steps to reproduce and the impact you observed.
There is no bug-bounty program; this is a community project, but reports are
genuinely appreciated and will be acknowledged.

## What is (and isn't) sensitive here

- **No credentials are committed.** Secrets are provided only via environment
  variables (`.env.local`, which is gitignored). `.env.example` is a blank
  template. The repository and its full git history contain no live keys.
- **Narrow database surface.** The app touches Postgres (Neon) only through
  13 `public.fof_*` functions with parameterized SQL (`src/lib/db.ts`); the
  tables sit in an RLS-locked `fof` schema and admin reads are gated in-database
  on `sha256(FOF_ADMIN_SECRET)`. The Vercel integration's `DATABASE_URL` is the
  database owner by default; `db/migrations/0003` documents an optional
  EXECUTE-only role.
- **The share format is content, not a session.** A share link is a short
  `/s/<id>` link to a validated copy of the diagram stored for 90 days
  (`src/lib/sharedFlows.ts`), with no prompt, chat or identity attached. If short
  links are unavailable, it falls back to a self-contained `/share/<hash>` link
  that encodes the diagram in the URL (`src/lib/share.ts`) and is not stored.

## Backend safety posture

- Same-origin / origin guards on the generate endpoint.
- Per-IP rate limiting (Postgres or Upstash, with an in-memory fallback): 20 requests a
  minute, 12 heavy runs per 5 minutes and 25 heavy runs a day per IP
  (`FOF_HEAVY_PER_IP_PER_DAY`), plus global per-minute heavy ceilings.
- A global daily spend kill-switch that fails safe (no keys or budget exhausted
  degrades to the zero-cost fixture provider).
- Optional Cloudflare Turnstile bot gate (verified before any paid generation).

## Note for anyone forking

Bring your own keys and your own admin secret, rotate them, and set a provider
spend cap. Do not reuse the Fintech North brand assets (see `NOTICE`).
