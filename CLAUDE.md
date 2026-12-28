# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Fairsplit is a household expense splitting app that calculates fair shares based on income ratios. It's a **pnpm monorepo** with:

- `apps/web` — Next.js 15 frontend (App Router)
- `apps/api` — Express.js backend API
- `packages/db` — Prisma ORM + PostgreSQL schema
- `packages/shared` — Settlement algorithm, Zod validation schemas, installment math
- `packages/logging` — Pino-based logging utility

## Commands

```bash
# Development (run all services)
pnpm dev

# Build everything
pnpm build

# Run all tests
pnpm test

# Lint / format
pnpm lint
pnpm format

# Database
pnpm db:generate               # Regenerate Prisma client
pnpm db:new-migration <name>   # Author a migration from schema.prisma
pnpm db:verify                 # Check schema.prisma matches the migration history
pnpm db:reset-test             # Rebuild the local test database

# Migrations reach production by merging to main; the Supabase GitHub
# integration deploys them. No command applies them to production.

# Run API tests only (Vitest integration tests)
cd apps/api && pnpm test

# Run a single test file
cd apps/api && pnpm vitest run src/path/to/test.test.ts
```

Requires Docker for PostgreSQL — start it with `docker-compose up -d` before running locally.

## Architecture

### API (`apps/api/src/app.ts`)
Almost all route handlers live in a single large `app.ts` file. Authentication middleware verifies Supabase JWTs (HS256 or Supabase user endpoint as fallback) and attaches user context. All routes require both a session cookie (`x-fairsplit-session`) and CSRF token.

### Frontend (`apps/web`)
Uses Next.js App Router. `middleware.ts` guards all protected routes, checking session validity and redirecting to login or onboarding as needed. API calls go through `lib/api.ts` (typed fetch client) and `lib/server-api.ts` (server-side). Next.js API routes in `app/api/` act as proxies to the backend.

### Authentication Flow
1. Supabase magic link email → callback route sets session cookie
2. Middleware validates session on each request
3. Backend verifies Supabase JWT on every API call

### Household Onboarding
`POST /api/auth/link` creates a new user with `householdId: null` and
`onboardingHouseholdDecisionAt: null` on purpose. Those two nulls are what
`needsHouseholdSetup` means, and they route the user to
`/onboarding/household`, where they either redeem an invite code
(`join-with-code`) or take a household of their own (`skip-setup`).

Do not give a new user a household at link time. It decides for them, and the
page leads with "Create my household" precisely so that choosing is one click.

`join-with-code` also accepts a caller who already has a household, provided they
are its only member and it holds no expenses, income or templates. Both partners
signing up separately before either sent a code is the ordinary way a couple
arrives here; refusing it made invite codes usable only in the window before the
second person's first sign-in. `/settings` offers the same thing, shown only
while nobody else is in the household.

Joining that way deletes the household left behind, and it must delete the
dependent rows first. Every `householdId` is NOT NULL behind an
`ON DELETE SET NULL` foreign key, so deleting a household that still owns rows
raises a not-null violation — except `SuperCategory`, whose column *is* nullable,
where it would instead null the owner and silently promote a private super
category to a global one.

Whether setup is needed is also written into the session token, and only the
device that completes it gets a new one. `POST /api/auth/session/refresh` lets
another signed-in device catch up; `/onboarding/household` calls it on load and
after a 409.

`requireUserContext` tolerates a user without a household;
`requireAuthContext` 403s. Data endpoints use the latter.

Passkeys (WebAuthn) are a secondary sign-in method, implemented with
`@simplewebauthn/*` and no Supabase involvement: a verified assertion is traded
for the same app-issued session token the magic-link flow produces. Enrolment
happens in `/settings` and requires an existing session; sign-in is usernameless
(discoverable credentials, no `allowCredentials`). Challenges live in
`WebAuthnChallenge` and are deleted on consumption so they are single-use.
Requires `FAIRSPLIT_WEBAUTHN_RP_ID` and `FAIRSPLIT_WEBAUTHN_ORIGINS` — the RP ID
scopes credentials, so changing it invalidates every registered passkey.

### Session Revocation
Session tokens carry a `sid` (claims version 2). Logout revokes only the calling
session by inserting a `RevokedSession` row; other devices stay signed in.
`User.sessionRevokedAt` is the account-wide escape hatch behind "log out
everywhere" (`POST /api/auth/logout-all`), invalidating every token issued at or
before it. Integration (MCP) tokens are not sessions and survive it, unless the
request sends `revokeIntegrationTokens: true`, which the confirmation dialog in
`/settings` offers unchecked. The web middleware validates only the cookie's signature and expiry,
so a revoked session still reaches a page: SSR reads that get a 401 redirect to
`/session-expired`, which clears the cookies and returns to `/login`. Client
fetches do the same via `ApiError` in `lib/api.ts`.

### Database
Prisma with PostgreSQL. Key models: `User`, `Household`, `MonthlyIncome`, `Expense`, `ExpenseTemplate` (recurring), `Category`/`SuperCategory`, `MonthlyExchangeRate`. The `packages/db` singleton pattern ensures a single Prisma client instance in development.

### Migrations
`supabase/migrations` is the only migration history, and merging to `main` is the
only thing that applies it — the Supabase GitHub integration deploys on merge.
Nothing in this repo applies migrations to production, and `prisma migrate
deploy` is no longer wired up anywhere. Prisma's job is the typed client
(`prisma generate`) and being the authoring surface.

To change the schema: edit `schema.prisma`, then

```bash
pnpm db:new-migration add_something   # diffs the schema, writes the SQL
pnpm db:generate                      # refresh the client
```

`db:new-migration` builds a shadow database from the existing history, diffs
`schema.prisma` against it, and writes only the gap — then applies it and
re-diffs to prove it lands. Read what it generated and add a comment saying
why before committing.

For a change `schema.prisma` cannot express — RLS, a partial index, a data
backfill, dropping something Prisma never knew about — write the SQL by hand:

```bash
supabase migration new describe_the_change   # timestamped empty file
# write the SQL, then check it replays and changes nothing unexpected
pnpm db:reset-test && pnpm db:verify
```

Make hand-written migrations idempotent (`IF EXISTS`, `IF NOT EXISTS`) where the
statement might meet a database that has already diverged.

`pnpm db:verify` fails if `schema.prisma` and the history disagree. The
exceptions live in `packages/db/prisma/known-drift.sql`, one entry, for a partial
index Prisma cannot express. Add to that file only when Prisma genuinely cannot
say the thing — not when the schema is merely out of date.

Never change the schema outside a migration. Every drift this repo has had came
from a hand-run script: `harden-household-auth-link.sql` set `householdId` NOT
NULL across seven tables, was deleted from the repo, and silently broke both
global system super categories and household onboarding for five months (0018,
0019). Neither was caught, because the test database had never received the
script and so did not match production.

`.github/workflows/ci.yml` runs `db:verify`, `db:reset-test`, lint, an API
typecheck and the suite on every PR, against a throwaway Postgres. It sets only
`TEST_DATABASE_URL` and deliberately leaves `DATABASE_URL` unset, so nothing in
CI can reach production. The web build is not duplicated there — Vercel already
builds every PR.

Local development must use the Docker Postgres: `DATABASE_URL` names the local
`fairsplit` application database and `TEST_DATABASE_URL` names the separate
local `fairsplit_test` database. Non-production application processes refuse
remote database hosts at startup. `pnpm db:reset-test` rebuilds the test database
from the migration history and refuses any non-local URL and any database whose
name does not end in `_test`. Production receives
its managed database URL only with `NODE_ENV=production`; migrations still reach
it exclusively through the Supabase GitHub integration.

`SuperCategory.householdId IS NULL` means "global, available to every
household" — it is a value with meaning, not a missing value. Do not make that
column NOT NULL.

### Settlement Algorithm (`packages/shared/src/settlement.ts`)
Calculates each user's fair share of expenses based on their proportion of total household income for a given month. Expenses are normalized to ARS using `MonthlyExchangeRate` before calculation.

Households can have any number of members. `transfers` settles all of them; `transfer`
is only its first entry, kept for older clients. With three or more members the fair
shares are rounded together so that they add up to the total. In a custom split, a member
who joined after the percentages were saved has no `HouseholdSplitShare` row and counts as
0%; the API reports them so that the web can say so. A saved 0% has a row.

### Shared Package (`packages/shared`)
Contains Zod schemas used by both frontend (form validation) and backend (request validation). Import as `@fairsplit/shared`.

## Key Patterns

- **Money precision**: Uses `Decimal.js` throughout — never plain JS floats for monetary values.
- **TypeScript path aliases**: `@fairsplit/db`, `@fairsplit/shared`, `@fairsplit/logging` resolve via `tsconfig.base.json`.
- **Expense types**: One-time, recurring (via `ExpenseTemplate` with optional skip months), and installment-based expenses are all distinct flows.
- **Moved recurring occurrences**: an occurrence belongs to the month it was charged for. While it is in another month, `RecurringExpenseMove` remembers that month and a `RecurringExpenseSkipMonth` keeps it empty. Anything that writes occurrences or their template calls `lockTemplates` first.
- **Installments**: every row of a series is written when it is created, and `installmentSource = 'scheduled'` marks a complete one. A missing month therefore means it was deleted, so never regenerate it. Series from before that marker are completed once, on their first materialize, edit or delete.
- **Installment rates**: an installment uses the configured rate of its own month. Until that month has one it carries an estimate: the rate the series started with, or the one entered in a later edit. Saving a month's rate, always through `lib/month-rates.ts`, rewrites that month's installments in the same transaction; one-time and recurring rows keep the rate they were recorded with. Rows that predate this keep their old rate until their month's rate is saved again or their currency or rate is edited, because their months may be settled. Anything that writes installments calls `lockRatesForInstallments` before taking any other lock.
- **Currency**: Multi-currency support with per-month FX rates; ARS is the base currency for settlement calculations.

## Design Context

### Users
Fairsplit is primarily for couples who share household expenses and want a fair, low-friction way to manage shared money. Their main job is to track expenses during the month and quickly understand the current accumulated total without needing spreadsheet-style effort or repeated money conversations.

### Brand Personality
The product should feel calm and in control. The brand personality is: spend, fair, clear. The interface should reduce friction and ambiguity around shared finances while staying grounded, trustworthy, and practical.

### Aesthetic Direction
The visual direction should remain light-mode first. Existing soft surfaces, rounded shapes, and calm blue-led accents are aligned with the intended tone, but future work should avoid generic "vibecoded app" patterns. The UI should feel deliberate and product-specific rather than trendy, over-ornamented, or interchangeable with other AI-generated SaaS dashboards.

### Design Principles
- Optimize first for couples tracking month-to-date shared expenses and understanding where they stand now.
- Preserve a calm, controlled tone by favoring clear hierarchy, readable totals, and low-friction flows over visual noise.
- Make fairness legible: important numbers, contributions, and monthly accumulation should be obvious at a glance.
- Keep the interface product-specific and intentional; avoid generic, over-stylized, or obviously AI-generated design patterns.
- Stay light-mode first unless a future product decision explicitly broadens the visual system.
