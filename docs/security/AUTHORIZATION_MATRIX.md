# Spencare — Authorization Matrix

**Date:** 2026-11-03

---

## Principal Types

| Principal | Authentication | Trust Level |
|-----------|---------------|-------------|
| Authenticated user (web) | Supabase session cookie | Full owner access to own data |
| Authenticated user (mobile) | Bearer token (Supabase JWT) | Full owner access to own data |
| MCP client (Claude Desktop) | MCP Bearer token | Read and/or write scopes per token |
| Telegram bot | Webhook secret | Notification delivery only |
| pg_cron / Vercel cron | `CRON_SECRET` / `SUPABASE_CRON_SECRET` | Cron job execution only |
| Unauthenticated | None | No data access |

---

## Web App Authorization

| Resource | Unauthenticated | Authenticated User | Other User's Data |
|----------|-----------------|-------------------|-------------------|
| Login/signup | ✓ | Redirect → home | N/A |
| Dashboard | ✗ (→ login) | Own data only | No (RLS) |
| Transactions | ✗ | Own data only | No (RLS) |
| Accounts | ✗ | Own data only | No (RLS) |
| Goals | ✗ | Own data only | No (RLS) |
| Budgets | ✗ | Own data only | No (RLS) |
| Bills | ✗ | Own data only | No (RLS) |
| Settings | ✗ | Own settings only | No (RLS) |
| Spensa AI | ✗ | Own AI key only | No (isolated) |

---

## Mobile API Authorization

| Endpoint | No Token | Valid Token | Rate Limited | Cross-User Resource |
|----------|----------|-------------|--------------|---------------------|
| `GET /api/mobile/accounts` | 401 | 200 (own data, privacy-masked if needed) | 429 | 200 (empty list — RLS filtered) |
| `GET /api/mobile/transactions` | 401 | 200 (own data) | 429 | 200 (empty list) |
| `GET /api/mobile/goals` | 401 | 200 (own data) | 429 | 200 (empty list) |
| `GET /api/mobile/budgets` | 401 | 200 (own data) | 429 | 200 (empty list) |
| `GET /api/mobile/bills` | 401 | 200 (own data) | 429 | 200 (empty list) |
| `GET /api/mobile/dashboard` | 401 | 200 (privacy-masked) | 429 | N/A |
| `PATCH /api/mobile/transactions` | 401 | 200 (own) / 404 (other user's) | 429 | 404 |
| `DELETE /api/mobile/transactions` | 401 | 200 (own) / 404 (other user's) | 429 | 404 |
| `PATCH /api/mobile/accounts` | 401 | 200 (own) / 404 (other user's) | 429 | 404 |
| `PATCH /api/mobile/goals` | 401 | 200 (own) / 404 (other user's) | 429 | 404 |
| `PATCH /api/mobile/budgets` | 401 | 200 (own) / 404 (other user's) | 429 | 404 |
| `POST /api/mobile/spensa` | 401 | Streamed AI response | 429 (SPENSA_CHAT) | N/A |

---

## MCP Tool Authorization

| Tool Category | Required Scope | Missing Scope Result |
|---------------|----------------|---------------------|
| Read tools (get*, search*, list*) | `read` | McpScopeError → error response |
| Write/propose tools (propose*) | `write` | McpScopeError + audit log → error response |
| Confirm tools | `write` | McpScopeError → error response |

---

## Cron Endpoint Authorization

| Endpoint | Method | Auth | Notes |
|----------|--------|------|-------|
| `/api/cron/daily-summary` | GET | `CRON_SECRET` Bearer | Vercel cron backup |
| `/api/cron/daily-summary` | POST | `SUPABASE_CRON_SECRET` Bearer | pg_cron primary |
| `/api/cron/gmail-sync` | GET/POST | `CRON_SECRET` Bearer | Daily Gmail sync |
| `/api/cron/notifications` | GET/POST | `CRON_SECRET` Bearer | Hourly notification check |

---

## Admin / Debug Endpoints

| Endpoint | Auth | Notes |
|----------|------|-------|
| `/api/notifications/email/test` | Session (authenticated user) | Sends test email to own address only |
| `/api/telegram/webhook` | `TELEGRAM_WEBHOOK_SECRET` | Webhook from Telegram servers only |
