# Spencare — PII & Privacy Audit

**Date:** 2026-11-03  
**Branch:** `claude/bold-goodall-y9bza8`

---

## PII Inventory

### User Identity Data
| Field | Location | Exposure | Status |
|-------|----------|----------|--------|
| `email` | `auth.users`, `profiles` | Server-side only; never logged in plaintext | PASS |
| `full_name` | `profiles` | RLS-scoped; only in server responses to owner | PASS |
| `avatar_url` | `profiles` | RLS-scoped | PASS |
| TOTP secret | `security_settings.totp_secret_encrypted` | AES-256-GCM encrypted at rest | PASS |

### Financial Data
| Field | Location | Exposure | Status |
|-------|----------|----------|--------|
| `amount_minor` | `transactions` | RLS-scoped; Privacy Mode zeroes in all API responses | PASS |
| `balance_minor` | `accounts` | RLS-scoped; Privacy Mode zeroes in mobile API | PASS |
| `merchant_name` | `transactions` | RLS-scoped | PASS |
| `notes` | `transactions` | RLS-scoped; not forwarded to AI in Privacy Mode | PASS |
| Budget amounts | `budgets` | RLS-scoped | PASS |
| Goal amounts | `goals` | RLS-scoped; Privacy Mode zeroes in mobile API | PASS |

### External Credentials
| Secret | Storage | Encryption | Exposure |
|--------|---------|------------|----------|
| AI provider API keys | `ai_provider_credentials` | AES-256-GCM (`AI_PROVIDER_ENCRYPTION_KEY`) | Server-side only |
| Gmail OAuth tokens | `gmail_connections` | AES-256-GCM (`GMAIL_TOKEN_ENCRYPTION_KEY`) | Server-side only |
| Telegram chat ID | `channel_connections` | AES-256-GCM (`CHANNEL_ENCRYPTION_KEY`) | Server-side only |
| MCP Bearer tokens | `mcp_sessions.token_hash` | SHA-256 hash only | Server-side only |

---

## Data Layer Analysis

### Log PII Findings

| File | Before | After | Status |
|------|--------|-------|--------|
| `apps/web/app/api/notifications/email/test/route.ts` | `console.log(email)` — full email | `console.log(maskedEmail)` → `a***@domain.com` | FIXED |
| `apps/web/app/oauth/register/route.ts` | `keyVal.slice(-6)` in error log | Removed | FIXED |
| `apps/web/app/api/spensa/chat/route.ts` | `err.message` forwarded | Only known-safe strings | FIXED |

No other plaintext PII found in log statements across the codebase (verified via `grep -r "console.log.*email\|console.log.*amount\|console.log.*token" apps/`).

### Privacy Mode Enforcement

Privacy Mode (`profiles.privacy_mode`) is enforced at the server (data) layer:

| Endpoint | Enforced? | Fields Masked |
|----------|-----------|---------------|
| `GET /api/mobile/transactions` | ✓ | `amount_minor` |
| `GET /api/mobile/accounts` | ✓ | `balance_minor`, `credit_used_minor`, `market_value_minor` |
| `GET /api/mobile/goals` | ✓ | `target_amount_minor`, `saved_amount_minor` |
| `GET /api/mobile/dashboard` | ✓ | All monetary fields (safeToSpend, accounts, cashFlow, netWorth, goals, upcomingBills, topCategories, cashFlowTrend) |
| Spensa AI context | ✓ | Figures masked before AI sees them (enforced in `buildSpensaContext`) |
| Web app RSC routes | ✓ | Enforced via server-side Privacy Mode check in each page |

### AI Context and PII

- Spensa AI receives data via `buildSpensaContext` — when Privacy Mode is on, amounts are replaced with masked values before being passed to the AI provider.
- User email is never sent to AI providers.
- Transaction merchant names and notes: sent to AI in non-privacy mode (user data used for personalized financial advice — disclosed in privacy policy).
- AI API keys are user-supplied; no platform AI key exists.

---

## Residual PII Risks

1. **Gmail candidate text**: Extracted email bodies stored in `gmail_financial_candidates.raw_email_text`. This may contain PII beyond financial data. Mitigation: only accept candidates in Settings, never auto-import; table RLS-scoped.

2. **Telegram message content**: AI-generated notification messages sent via Telegram Bot API may include financial summary text. Mitigation: users explicitly opt-in; Telegram privacy policy applies.

3. **AI provider telemetry**: User financial descriptions sent to third-party AI providers (Gemini/OpenAI/Claude) may be retained per each provider's data policy. Mitigation: users supply their own API keys and accept provider terms.
