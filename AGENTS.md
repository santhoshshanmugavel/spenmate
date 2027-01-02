# Spenmate (Spencare) — Codex Project Context

> **PAUSED — NOT CANCELLED:** the platform-default AI (OpenCode). Do not work on it unless the owner says to resume. BYOK is unaffected. See [docs/default-ai-paused.md](docs/default-ai-paused.md).

This file is the permanent high-level context for all Codex sessions working in this
repository. It describes what Spenmate is, how it is built, and the invariants that must be
preserved across every code change.

For OpenChamber agent work, use the session's selected model. Keep the agent
registry, agent definitions, and shared skills free of model, variant, and
fallback settings. See [the agent registry](agents/README.md).

For requested Figma work, all agents and subagents follow
[the personal-account Figma policy](agents/FIGMA.md).

For any user-facing design, UX, accessibility, responsive, or visual-quality review,
all agents should load the shared `spenmate-design-critique` skill. It is conditionally
used when the task includes design; it does not replace specialist validation.

---

## 1. What Spenmate Is

Spenmate is a personal finance management application. It helps users track spending, manage
accounts, plan budgets, progress toward savings goals, manage recurring bills, and understand
their financial picture through an AI assistant called Spensa.

Spenmate is a single-tenant app: every user manages their own financial data. There is no
shared ledger, no multi-tenant concept, and no bank sync — all data is manually recorded or
imported.

The public site is **https://spenmate.com**. One Vercel project (`spencare`) serves every
host through host-aware routing (`apps/web/lib/hosts.ts`, `apps/web/proxy.ts`):
`spenmate.com` is the marketing page plus `/privacy` and `/terms`; `www.spenmate.com`
permanently redirects to the apex; `app.spenmate.com` is the application, and its root `/`
is the application entry (a temporary redirect to `/login`, or to `/home` when a Supabase
session cookie is present) -- never the marketing page; `spencare.vercel.app` (legacy) and
Vercel previews keep serving the combined app unchanged (marketing page at `/` for signed-out
visitors). Attaching domains, DNS and Vercel settings are owner-controlled and are not changed
by code.

**Naming:** Spenmate is the product name; Spensa is the AI assistant. Technical identifiers
intentionally remain "spencare" during the rebrand: the `@spencare/*` package scope,
`SPENCARE_*` environment variables, cookies, token prefixes, the MCP server name `spencare`,
`spencare.vercel.app`, `@Spencare_bot`, and the Supabase/Vercel/GitHub project names. Do not
rename them in documentation or code without an explicit migration decision.

---

## 2. Architecture Overview

```
GitHub (santhoshshanmugavel/spencare)
    ↓ push triggers deploy
Vercel (spencare.vercel.app during migration; public site spenmate.com)
    ↓ server-side reads/writes
Supabase (wjaxxoselhlbjrtuhqlq, ap-southeast-2)
    ↓ pg_cron calls Vercel hourly
Supabase pg_cron → /api/cron/daily-summary
    ↓ notifications sent to
Telegram Bot (@Spencare_bot)          ← integration present; deferred

External AI providers (user-supplied keys):
  Google Gemini, OpenAI, Anthropic Claude
Microsoft Clarity (client-side analytics)  ← deferred
Resend (transactional email — integrated, currently disabled)
```

---

## 3. Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 16.3 (App Router, React Server Components) |
| Runtime | React 19, TypeScript 5 |
| Styling | Tailwind CSS 4 + Sera design system (shadcn primitives, custom tokens) |
| Animations | Framer Motion |
| Charts | Apache ECharts 6 |
| Forms | React Hook Form + Zod v4 |
| Build | Turborepo 2 + pnpm 10 workspaces |
| Database | Supabase (PostgreSQL 17, pgvault, pg_cron, pg_net) |
| Auth | Supabase Auth (email/password, Google OAuth, TOTP 2FA) |
| Testing | Vitest + Testing Library + jest-axe |
| Linting | ESLint (eslint-config-next) |
| Type-checking | tsc --noEmit (all packages) |
| Conformance | dependency-cruiser (enforces package boundaries) |
| Node | ≥20 (production: 22.x on Vercel) |
| Package manager | pnpm 10.20.0 |

---

## 4. Monorepo Structure

```
spencare/                       ← monorepo root (product name: Spenmate)
├── apps/
│   ├── web/                   ← Next.js app (Vercel production)
│   └── mcp-server/            ← stdio MCP server (local Codex Desktop use)
├── packages/
│   ├── ai/                    ← AI provider adapters + Spensa orchestration
│   ├── validation/            ← Zod schemas (shared across app + server)
│   ├── ui/                    ← design-system extraction target (currently unpopulated)
│   └── domain/
│       ├── core/              ← Value objects: Money, enums, pure logic
│       ├── application/       ← Commands, queries, notification composers
│       └── infra/             ← Supabase repository implementations
├── supabase/
│   ├── config.toml            ← Local dev Supabase config
│   ├── migrations/            ← All schema migrations (chronological)
│   └── tests/                 ← pgTAP database tests
├── docs/                      ← Phase reports, security docs, archived design guidance
├── Logos/                     ← Master design assets (SVGs, PNG)
├── AGENTS.md                  ← This file
├── turbo.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
└── package.json
```

---

## 5. Web Application Architecture (`apps/web`)

Next.js App Router with the following route groups:

```
app/
├── (auth)/          ← Login, signup, forgot/reset password, 2FA verify
├── (legal)/         ← Terms, Privacy policy
├── home/            ← Dashboard (Safe-to-Spend, Net Worth, accounts, upcoming bills)
├── cash-flow/       ← Transactions, budgets, bills, upcoming commitments, CSV import
├── goals/           ← Savings goals
├── plans/           ← Financial plans
├── smart-save/      ← Smart Save
├── vehicles/        ← Vehicles, maintenance, fuel, documents
├── spensa/          ← AI chat (Spensa)
├── settings/        ← Profile, AI, accounts, privacy, security, data backup,
│                       MCP, categories, notifications, Smart Save
├── onboarding/      ← First-run wizard
├── oauth/           ← MCP OAuth 2.1 authorization endpoints
├── auth/            ← Supabase auth callback
├── verify-2fa/      ← TOTP two-factor authentication gate
├── api/
│   ├── cron/        ← Vercel/pg_cron scheduled jobs
│   │   ├── commitment-automation/
│   │   ├── credit-card-statements/
│   │   ├── daily-summary/     ← Hourly daily-summary delivery (GET+POST)
│   │   ├── merchant-resolve-recovery/
│   │   ├── notifications/     ← Hourly notification checks
│   │   └── smart-save-recovery/
│   ├── spensa/      ← AI chat streaming, attachments, receipt extraction
│   ├── mcp/         ← Remote MCP endpoint (OAuth 2.1 PKCE)
│   ├── notifications/         ← Notification CRUD, preferences, channel routes
│   ├── merchants/   ← Merchant identity routes
│   ├── privacy-mode/← Privacy Mode routes
│   ├── slack/       ← Slack event routes
│   ├── mobile/      ← Mobile client auth helpers
│   ├── admin/       ← Administrative routes
│   ├── webhooks/    ← Provider webhooks (e.g. Resend)
│   └── telegram/webhook/      ← Telegram bot webhook receiver (deferred)
└── .well-known/     ← MCP OAuth discovery endpoints
```

All data mutations go through **Server Actions** or **Route Handlers**. No client-side
Supabase writes bypass RLS.

---

## 6. Domain Package Architecture

### `packages/domain/core`
Pure value objects and types. No Supabase, no Next.js, no side effects.
- `Money` — exact minor-unit arithmetic with currency precision
- Transaction/account/goal/budget/bill types and enums
- `transactionDisplay.ts` — presentation helpers (display amounts, signs)

### `packages/domain/application`
Use-case orchestration. Imports from core and infra. No framework code.
- `commands/` — write operations (createTransaction, confirmCommand…)
- `queries/` — read operations
- `notifications/messageComposer.ts` — Spensa notification message templates
- All financial calculations happen here. AI never recalculates.

### `packages/domain/infra`
Supabase repository implementations. Each repo wraps one DB table or RPC.
- Generated types: `generated/database.types.ts` — regenerate with Supabase MCP
- Repositories: accounts, transactions, goals, bills, budgets, notifications, MCP sessions, AI provider credentials

### Package boundary rules (enforced by dependency-cruiser)
- `core` → nothing (pure)
- `application` → core, infra
- `infra` → core only (no application)
- `apps/web` → all packages
- `apps/mcp-server` → all packages

---

## 7. Supabase Architecture

### Production project
- Project ref: `wjaxxoselhlbjrtuhqlq`
- Region: ap-southeast-2 (Sydney)
- PostgreSQL 17.6

### Local storage schema note
Storage API v1.11+ requires a unique partial index with `COLLATE "C"` on `storage.objects` for its
`ON CONFLICT (bucket_id, name COLLATE "C") WHERE archived_at IS NULL` upsert. If you run
`supabase db reset` and storage uploads fail with HTTP 500 / PostgreSQL 42P10, apply this once:
```sql
-- run as supabase_admin (docker exec supabase_db_spencare psql -U supabase_admin -d postgres)
CREATE UNIQUE INDEX IF NOT EXISTS idx_objects_current_version_c
  ON storage.objects (bucket_id, name COLLATE "C") WHERE archived_at IS NULL;
```
This is a local dev-only fix; production Supabase Cloud manages storage schema automatically.

### Key extensions
- `pg_cron` — hourly scheduler (primary daily-summary trigger)
- `pg_net` — HTTP calls from within PostgreSQL (pg_cron → Vercel)
- `pgvault` (Supabase Vault) — encrypted secret storage for pg_cron secrets

### Schema overview
Core tables: `profiles`, `accounts`, `transactions`, `categories`, `budgets`, `goals`,
`goal_contributions`, `bills`, `bill_payments`

Gmail tables (Gmail integration is implemented and feature-gated off in production):
`gmail_connections`, `gmail_financial_candidates`

AI tables: `ai_provider_credentials`

MCP tables: `mcp_sessions`, `mcp_oauth_clients`, `mcp_oauth_codes`, `mcp_oauth_tokens`

Notification tables: `notifications`, `notification_deliveries`, `notification_preferences`,
`channel_connections`, `telegram_link_tokens`

Security tables: `security_settings`, `pending_confirmations`, `rate_limit_requests`

### RLS (Row Level Security)
Every user-owned table has RLS enabled. Policies use `auth.uid()` to scope all reads and
writes to the authenticated user. The service-role client bypasses RLS and is used ONLY for
server-side operations that legitimately need cross-user access (admin operations, cron jobs,
notification delivery).

**Service-role must never reach the browser.** `SUPABASE_SERVICE_ROLE_KEY` has no
`NEXT_PUBLIC_` prefix and Next.js never bundles it client-side.

### Migrations
All schema changes are represented as versioned SQL files in `supabase/migrations/`.
Naming: `YYYYMMDDNNNNNN_description.sql`.
- Never edit an already-applied migration.
- New migrations are additive; destructive operations require explicit `DROP`/`ALTER` in a new file.
- Always apply locally before production.

---

## 8. Authentication

- Email/password via Supabase Auth
- Google OAuth (social login)
- TOTP 2FA (via `security_settings` table, encrypted with `TOTP_ENCRYPTION_KEY`)
- Session managed by Supabase SSR (`@supabase/ssr`) via middleware cookie refresh
- MCP sessions use their own Bearer token flow (stored in `mcp_sessions`)

---

## 9. Financial Correctness Rules

These rules are **invariants**. Every code path must preserve them.

### Transaction model
- `amount_minor` — stored as integer minor units (e.g. ₹500 = `50000`)
- `occurred_at` — the user-supplied date/time of the transaction (not created_at)
- `created_at` — when the row was inserted (different concept)
- `type` enum: `income`, `expense`, `transfer`, `goal_contribution`, `goal_withdrawal`
- `deleted_at` — soft delete; exclude with `.is("deleted_at", null)`
- `transfer_pair_id` — links the two legs of a transfer; exclude transfer legs from income/expense calculations

### What counts as income/expense
```
income:  type = 'income'  AND deleted_at IS NULL AND transfer_pair_id IS NULL
expense: type = 'expense' AND deleted_at IS NULL AND transfer_pair_id IS NULL
```
Goal contributions, goal withdrawals, and transfer legs are **never** income or expense.

### Transfers
A transfer between accounts creates **two** rows (debit + credit) linked by `transfer_pair_id`.
Transfers are neither income nor expense. Never count transfer rows in spending or income totals.
Credit-card repayments are transfers (not spending).

### Credit cards
- A credit-card purchase is an `expense` (real spending) + creates a liability
- The credit available is **not** owned money — never include in Safe-to-Spend or Net Worth assets
- Credit-card repayment: `transfer` from bank → credit card (reduces liability, not new spending)

### Safe-to-Spend
= sum of `bank` + `cash` account balances only
- Does NOT include credit available
- Does NOT include investment accounts
- Upcoming bills deduct from the display value (prediction layer)

### Net Worth
= total assets − total liabilities
- Assets: bank, cash, investment account balances
- Liabilities: outstanding credit card balances (amount owed, not limit)
- Credit **limit** is never an asset

### Goal contributions
- "Already saved" metadata (the amount field filled in at goal creation) is informational only —
  it does NOT debit any account
- Actual `goal_contribution` transactions DO debit the funding account
- Do not double-count

### Money arithmetic
- Use `Money` value object from `@spencare/domain-core` for all arithmetic
- Never use floating-point for financial sums
- Store and read as integer minor units
- Display amounts use major units (divide by 100)

### MCP PATCH semantics
When Spensa proposes an update via MCP tools, only the explicitly supplied fields change.
Unset fields must not erase existing data. Always read the current row and merge changes.

---

## 10. Spensa AI Architecture

Spensa is the AI assistant. Key design rules:

- **No platform-wide AI API key.** Every user connects their own key via Settings → AI.
  Keys are encrypted at rest with `AI_PROVIDER_ENCRYPTION_KEY` (AES-256-GCM).
- Supported providers: Google Gemini (default), OpenAI, Anthropic Claude
- The `@spencare/ai` package abstracts all providers behind `AiProviderAdapter`
- Provider selection and key retrieval happen server-side in the `/api/spensa/chat` route
- `GEMINI_MODEL` env var overrides the default Gemini model (optional)

### What Spensa does and does not do
- **Does:** explain financial data, surface insights, propose write actions (propose-only)
- **Does not:** calculate financial truth — the domain layer calculates, Spensa explains
- **Does not:** confirm pending actions through chat — the user confirms in the UI
- **Does not:** have access to data the user cannot see themselves

### Tool architecture
- Read tools: getAccount, getDashboardSummary, getSafeToSpend, getNetWorth,
  searchTransactions, getBudgetStatus, getGoalProgress, getUpcomingBills, etc.
- Write tools (propose-only): proposeAddExpense, proposeAddIncome, proposeTransfer,
  proposeUpdateTransaction, proposeCreateGoal, etc.
- Propose tools insert a `pending_confirmations` row; the user confirms via UI action
- Privacy Mode: when active, all financial figures are masked before Spensa sees them

---

## 11. MCP Architecture

Two separate MCP deployments:

### 1. Remote MCP (`apps/web/app/api/mcp/route.ts`)
- Stateless HTTP MCP endpoint at `/api/mcp`
- Authenticated via per-user Bearer token (from Settings → MCP)
- OAuth 2.1 PKCE flow for external clients (Codex Desktop, etc.)
- Token stored in `mcp_sessions` table
- Both transports serve the same tools through `createSpenmateMcpServer` (`apps/mcp-server/src/server.ts`)

### Write and consent rules (both transports)
- Every MCP write tool is `propose*`. It stores a pending proposal bound to the proposing session.
- **The write-scoped MCP session the user creates in Settings → MCP is the authorization.**
  Calling `confirmMcpAction` immediately after a proposal executes it on all transports — no
  additional elicitation prompt or web approval step is required for supported operations.
- A small set of operations (`WEB_ONLY_COMMAND_TYPES`: transfer, reverseRefund, updatePrivacyMode,
  revokeMcpSession, updateProfile) always return an approval link and require the user to visit
  `/settings/mcp/approve`. These are high-consequence or irreversible actions where explicit
  per-action web confirmation is preserved.
- Only the session that proposed an action can confirm it (`mcp_session_id` binding enforced at
  TypeScript and SQL layers). Session revocation immediately blocks all outstanding proposals.
- New operations are added to the action registry (`packages/domain/application/src/mcpActions`).
  They call the canonical application command and run only with the user's own web session
  (RLS applies), never with the service-role key.
- Every id in a proposal payload is ownership-checked (`mcpActions/ownership.ts`).
- Not exposed over MCP: Privacy Mode, security, 2FA, connected accounts, AI keys, consent,
  session management, user deletion, file uploads and loans.
- Server instructions (`apps/mcp-server/src/instructions.ts`) are the only guidance a remote
  client is sure to receive; keep them in step with the tools.
- Integration tests: `pnpm --filter @spencare/mcp-server test:integration` against a disposable
  local Supabase (`SPENMATE_IT_API_URL`, `SPENMATE_IT_ANON_KEY`, `SPENMATE_IT_SERVICE_ROLE_KEY`).

### 2. stdio MCP server (`apps/mcp-server/`)
- Standalone Node.js process for local Codex Desktop integration
- Uses its own env vars: `SPENCARE_SUPABASE_URL`, `SPENCARE_SERVICE_ROLE_KEY`, `SPENCARE_MCP_TOKEN`
- Separate from the web app (different deployment)

### `.mcp.json` (repo root)
Configures Codex's Supabase MCP integration (project-level tool access for development).
Does not contain secrets — only the Supabase project URL with features query param.

---

## 12. Gmail integration (implemented, gated off in production)

The Gmail integration is implemented on the `spenmate-gmail-integration` branch and is
feature-gated; it is **not enabled in production**. Historical context: earlier notes
described Gmail as retired and its surfaces removed — that reflected the previous
main-branch state and is superseded here.

What exists on this branch (all gated):
- OAuth 2.0 connect/callback (`apps/web/app/settings/actions.ts` `beginGmailConnectAction`,
  `apps/web/app/auth/gmail/callback/route.ts`) with `gmail.readonly`, `openid` and `email`
  scopes, a CSRF state cookie, and an AES-256-GCM encrypted refresh token.
- Settings → Integrations Gmail manager and pre-connect disclosure
  (`apps/web/app/settings/integrations/`).
- Gmail sync engine (`packages/domain/application/src/commands/gmailSync.ts`) with a
  per-user lease, bounded scans, metadata-first processing, body fetch only for matched
  financial alerts, and no attachment fetch. Sync is reachable only through the test-only
  `testSyncGmailAction` and is gated by `GMAIL_SYNC_TEST_ENABLED=true` outside production.
- Gmail review queue (`apps/web/app/cash-flow/review/`) and atomic acceptance
  (`public.accept_gmail_candidate_atomic`).
- Spensa AI consent gate for Gmail-derived aggregate figures
  (`profiles.spensa_ai_consent_at` / `_version`, `SPENSA_AI_CONSENT_VERSION_CURRENT`,
  `packages/ai/src/orchestrator.ts`). Individual Gmail-derived transaction records are
  always excluded from AI tools.

Production gates (do not enable until satisfied):
- `GMAIL_CONNECT_ENABLED` and `GMAIL_SYNC_TEST_ENABLED` are server-only flags that default
  off; `beginGmailConnectAction` and the callback also refuse production deployments.
- Production sync/cron is not enabled and no Gmail cron route exists. When that route is eventually
  built, see `docs/security/GMAIL_PARSING_REDOS_REMEDIATION.md` §7.1 for `maxDuration`, cadence, and
  fan-out-shape notes already recorded for it.
- Google OAuth verification (restricted `gmail.readonly` scope), CASA Tier 2 (if required)
  and the related privacy/consent documentation alignment remain owner/external actions.
- Privacy rules: Gmail message content is never sent to an AI provider. Aggregate figures
  that may reflect Gmail-imported transactions reach Spensa only after separate, explicit
  consent in Settings → AI (recorded with `spensa_ai_consent_version`); individual
  Gmail-derived records stay excluded from AI transaction tools. Consent can be revoked in
  Settings → AI; revocation stops future inclusion but does not delete existing Spensa
  conversation history.

Gmail tables: `gmail_connections`, `gmail_financial_candidates` (with the RLS policies and
privileges from migrations 20260904000001, 20261220*, 20261221*, 20261222*).

---

## 13. Notification Architecture

### Delivery channels
- **In-app** — always delivered (stored in `notifications` table, shown in bell icon)
- **Telegram** — opt-in (requires Telegram account connection); integration is deferred
- **Email** — integrated (Resend), currently disabled via `EMAIL_CHANNEL_ENABLED` env flag
- **Slack** — channel type defined in schema, not yet implemented

### Notification flow
1. Cron or event trigger calls `deliverNotification()` in `apps/web/lib/notifications/engine.ts`
2. Engine calls `composeNotificationMessage()` (domain/application) for Spensa-voiced text
3. Engine creates notification row (idempotent via `dedupe_key` unique index)
4. Engine checks user preferences (channel enabled, event type enabled, quiet hours)
5. Engine delivers to each enabled channel and records delivery status

### Daily summary
- pg_cron fires at top of every hour (`0 * * * *`)
- pg_cron reads `supabase_cron_secret` from Supabase Vault at runtime
- Calls `POST /api/cron/daily-summary` with `{"source":"pg_cron"}`
- Endpoint checks each user's local hour (derived from IANA timezone in `profiles`)
- Users whose local hour = 23 (23:00–23:59) receive their daily summary
- Dedupe key: `daily_summary:{userId}:{localDate}` — prevents duplicates
- Force mode: `POST` with `{"force": true, "userId": "..."}` bypasses hour check (for testing)
- Backup: Vercel daily cron at 21:00 UTC for any missed users

### Notification event types
Budget thresholds (50/80/90/100/over), balance warnings (low/zero/negative),
credit utilization (50/80/90/100), goal milestones (25/50/75/90/completed),
bill reminders (7d/3d/1d/due/overdue/changed), large/unusual transactions,
security events (password changed, new login, 2FA changed),
connection events (MCP, Gmail connect/error), daily/weekly/monthly summaries.

### Telegram bot (deferred)
- Bot: `@Spencare_bot`
- Webhook registered at startup (instrumentation.ts) — idempotent
- Users connect via Settings → Notifications → Telegram deep link
- Messages use Telegram HTML formatting (bold, links)
- `TELEGRAM_BOT_TOKEN` — server-only, never NEXT_PUBLIC_
- `TELEGRAM_WEBHOOK_SECRET` — validates incoming webhook requests

---

## 14. Privacy Mode

A per-user toggle (stored in `profiles.privacy_mode`). When active:
- All financial figures in the UI are replaced with masked values
- Spensa receives masked figures — it cannot see or reconstruct real amounts
- Privacy Mode is enforced at the data layer, not just the display layer

---

## 15. Sera UI / Design System

Spenmate uses a custom design system called Sera built on:
- Tailwind CSS 4 (CSS variables, no config file)
- shadcn/ui primitives (Button, Card, Sheet, Dialog, Form, etc.)
- Custom `components/spencare/` layer (NavigationRail, SettingsNav, DashboardSection, etc.)
- Google Sans Flex as primary typeface (loaded via Next.js font)
- `components.json` for shadcn configuration

Design tokens live in `apps/web/app/globals.css`. Never hardcode color values — always use
CSS variables. Dark mode is fully supported via `dark:` variants.

### Navigation
- `<NavigationRail>` — persistent left rail (desktop), bottom bar (mobile)
- `<SettingsNav>` — settings sub-navigation (left sidebar in settings area)
- `<SettingsShell>` — two-column settings layout wrapper

---

## 16. Microsoft Clarity

Client-side analytics via `@microsoft/clarity`. The analytics rollout is deferred, but
`<ClarityLoader>` remains in the root layout and activates only when
`NEXT_PUBLIC_CLARITY_PROJECT_ID` is set. No financial data is sent to Clarity — Privacy Mode users are not tracked. The project
ID is a public analytics identifier, safe to expose.

---

## 17. Environment Variables

### Public (safe to expose in browser)
- `NEXT_PUBLIC_SUPABASE_URL` — Supabase project URL
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase publishable key (RLS protects all data)
- `NEXT_PUBLIC_CLARITY_PROJECT_ID` — Microsoft Clarity analytics ID (analytics deferred;
  unset disables the loader)

### Server-only (NEVER expose client-side, NEVER `NEXT_PUBLIC_` prefix)
- `SUPABASE_SERVICE_ROLE_KEY` — bypasses RLS; full database compromise if leaked
- `TOTP_ENCRYPTION_KEY` — AES-256-GCM key for TOTP secrets
- `AI_PROVIDER_ENCRYPTION_KEY` — AES-256-GCM key for user AI provider keys
- `CHANNEL_ENCRYPTION_KEY` — AES-256-GCM key for Telegram/Slack channel credentials
- `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` / `_SECRET` — Google Sign-In (read by Supabase CLI)
- `CRON_SECRET` — Bearer token for Vercel cron authentication
- `SUPABASE_CRON_SECRET` — Bearer token for pg_cron → Vercel authentication
- `TELEGRAM_BOT_TOKEN` — BotFather token; never log, never print, never expose
- `TELEGRAM_BOT_USERNAME` — Bot username (without @)
- `TELEGRAM_WEBHOOK_SECRET` — Validates incoming Telegram webhook requests
- `RESEND_API_KEY` — Email delivery (currently disabled)
- `NOTIFICATION_FROM_EMAIL` / `NOTIFICATION_FROM_NAME` — Email sender identity
- `GEMINI_MODEL` — Optional Gemini model override

### Security rules
- Never put a secret behind `NEXT_PUBLIC_` prefix
- Never commit `.env.local` or `.env.*.local` files
- Use `pbpaste | npx vercel env add VAR_NAME production --scope spencare` to add secrets
- Never ask the user to paste secrets into chat
- Never print secret values in terminal output
- All secrets live in Vercel encrypted environment (production) and `.env.local` (local dev)
- The `apps/web/.env.example` is the only env file tracked in git — it contains placeholder
  values only, never real secrets

---

## 18. Vercel Deployment

- Production deployment: `https://spencare.vercel.app` (legacy host, kept during the domain migration)
- Public site: `https://spenmate.com` (the apex and `www` must be attached to this project by the owner)
- App host: `https://app.spenmate.com` (must also be attached to this project; its root `/` redirects
  to `/login` or `/home` and is never the marketing page, see section 1)
- Project: `spencare` (org: `team_jtUoAnluAWbgpixV99c18iwc`, ID: `prj_FT209JrlvoguUsfRLR4k655pWFiQ`)
- Root directory: `apps/web`
- Framework: Next.js (auto-detected)
- Node: 22.x
- Build command: `next build` (from `apps/web/`)
- Cron jobs configured in `apps/web/vercel.json` (backup; pg_cron is primary scheduler)
- GitHub integration: connect via Vercel dashboard → Project Settings → Git
  After connecting, every push to `main` triggers an automatic deploy

### Deploy command (CLI, from monorepo root)
```bash
cd /path/to/spencare && npx vercel deploy --prod --yes --scope spenmate --project spenmate
```

### `.vercel/project.json`
Tracked in git. Contains project ref IDs (not secrets). Required for `vercel` CLI to link
this directory to the correct Vercel project without re-running `vercel link`.

---

## 19. Testing Conventions

- **Framework:** Vitest + Testing Library (`@testing-library/react`)
- **Accessibility:** jest-axe (every UI component must pass `axe()`)
- **Location:** co-located with source (`component.test.tsx` next to `component.tsx`)
- **Run:** `pnpm test` from repo root (runs all packages via Turborepo)
- **Brand guard:** `pnpm brand:check` scans tracked text for the capitalized "Spencare" display name. Every remaining reference must match `tools/brand-reference-allowlist.json`, which documents retained technical identifiers.
- **Target:** all tests must pass before any GitHub push
- **Coverage:** not enforced by CI currently, but meaningful tests are expected for all new features
- **DB tests:** pgTAP tests in `supabase/tests/`

### Test conventions
- Never mock Supabase at the module level — test components in isolation with mock props
- Use `@testing-library/user-event` for interaction tests
- Timezone-sensitive logic must have explicit tests for IST, EDT, EST, BST, SGT, AEST, AEDT
- Domain logic tests (pure functions) require no mocking

---

## 20. Git Workflow

- **Branch:** `main` (single branch, no feature branches currently)
- **Remote:** `origin → https://github.com/santhoshshanmugavel/spencare`
- **Commit style:** `feat:`, `fix:`, `docs:`, `build:`, `security:` prefixes
- **Never commit:** `.env.local`, `.vercel/.env.*`, `supabase/.temp/`, `supabase/.branches/`
- **Never commit real secrets** in any file, comment, or documentation
- **Do not run:** `git push --force` on `main`
- **Attribution footer:** every Codex-authored commit ends with:
  `Co-Authored-By: Codex Sonnet 4.6 <noreply@anthropic.com>`

### Git identity — MANDATORY

Every commit in this repository must use the following author and committer identity:

- **Name:** `Santhosh`
- **Email:** `hello@santhoshdesign.com`

This email is verified on the GitHub repository owner's account (`santhoshshanmugavel`) and is
required for Vercel Hobby plan deployments to be accepted.

The repository-local config enforces this:
```bash
git config --local user.name "Santhosh"
git config --local user.email "hello@santhoshdesign.com"
```

**Rules:**
- Never commit as `heymesanthosh-rgb`, `hey.me.santhosh@gmail.com`, or any other identity.
- Before every commit, verify: `git config --local --get user.name` and `git config --local --get user.email`.
- Do not amend or rewrite existing commits to change their identity.

---

## 21. Migration Rules

1. Every schema change gets its own migration file
2. File naming: `YYYYMMDDNNNNNN_description.sql` (chronological, sequential within a day)
3. Migrations are append-only — never edit an applied migration
4. Test locally before applying to production
5. Apply via Supabase MCP `apply_migration` tool or `supabase db push`
6. Never embed real secrets in migration SQL — use `vault.decrypted_secrets` lookups at runtime
7. Include rollback comments where practical

---

## 22. Cloud Development Goal

The intended permanent architecture:

```
GitHub (permanent source of truth)
    ↓ auto-deploy on push to main
Vercel (production hosting, no laptop dependency)
    ↓ reads/writes
Supabase (production DB/auth/backend)

Codex (cloud development environment)
    ↓ commits to
GitHub
```

The office laptop is a temporary workstation only. Development should be fully possible from
any Codex cloud session with GitHub repository access and Vercel/Supabase credentials
configured in the development environment.

---

## 23. Key Decisions and Invariants

- **AI does not calculate financial truth.** The domain layer calculates; AI explains.
- **Propose, never confirm.** Spensa can only propose write actions; the user confirms in UI.
- **Service-role is server-only.** Never let service-role credentials reach client code.
- **Ownership checks are required** wherever Security Definer functions or service-role bypass RLS.
- **No platform AI key.** Users supply their own AI provider keys.
- **Transfers excluded from income/expense.** Always filter by type AND transfer_pair_id.
- **Soft-delete aware.** Always filter `deleted_at IS NULL` in user-facing queries.
- **Minor units always.** All monetary storage and arithmetic in integer minor units.
- **occurred_at vs created_at.** `occurred_at` is the financial event date (user-supplied);
  `created_at` is when the database row was inserted. Never confuse them.
- **No hardcoded secrets.** All secrets from environment; all pg_cron secrets from Supabase Vault.
- **Spenmate is the product name; Spensa is the assistant.** Technical identifiers
  (`@spencare/*`, `SPENCARE_*` env names, cookies, token prefixes, MCP server name `spencare`,
  `spencare.vercel.app`, `@Spencare_bot`, Supabase/Vercel/GitHub project names) intentionally
  remain "spencare" during the rebrand. Rename them only through an explicit migration.
- **spencare.vercel.app** is hardcoded in many places (about 105 occurrences across `apps/web`,
  the notification message composer in `packages/domain/application`, Supabase migrations,
  tests, and environment examples). It remains the deployment URL during the domain migration.
  `NEXT_PUBLIC_APP_URL` is the runtime override for much of the web app, but Telegram message
  templates and pg_cron migrations still embed the literal URL. If the host changes, search the
  whole repository (`rg "spencare\.vercel\.app"`) instead of updating a fixed list.

---

## 24. Mobile Design System (archived)

The `apps/mobile` application is not part of the current repository, so no mobile build or
test workflow applies here. The reference material remains in `docs/mobile-design-system/`
for historical context and for any future mobile work; treat it as archived guidance, not as
instructions for the web application.

Current implementation work is scoped to the web application and responsive web layouts.
