# SPENMATE — MERCHANT IDENTITY & VISUAL CONSISTENCY ENGINE
### Specification v1.3 — Scope change: Web + PWA only (native mobile removed) 2026-12-05

---

## §1 Purpose & Scope

This specification defines the Merchant Identity & Visual Consistency Engine for Spenmate/Spencare. The goal is a single canonical merchant registry that every product surface — web (including PWA and mobile browser), MCP, Spensa Brain, Gmail ingestion, capture, import — routes through. Users enter transactions their way. Spenmate figures out the merchant.

**User-facing surface:** `apps/web` only, delivered as a responsive web application and PWA. All merchant identity UI is built in Next.js; the same pages serve desktop, tablet, and mobile browsers. No separate Expo/React Native implementation.

**Golden principle:** One shared backend resolver. No duplicate merchant logic in web, Android capture, Spensa Brain, or MCP.

---

## §2 Definitions

| Term | Definition |
|---|---|
| **Merchant identity** | A canonical record representing a biller, payee, institution, or person |
| **Canonical name** | The definitive display name for a merchant (e.g. "Swiggy", "HDFC Bank") |
| **Normalized name** | Lowercased, punctuation-stripped form used for fuzzy matching and search |
| **Alias** | Alternative text strings that resolve to the same canonical identity |
| **Logo asset** | A cached copy of a merchant's visual identifier, stored in Supabase Storage |
| **Resolution** | The process of mapping raw transaction text to a canonical merchant identity |
| **User-confirmed** | A merchant association explicitly approved by the user — never auto-overwritten |
| **Shared merchant** | `user_id = NULL` — curated, globally visible, not tied to one user |
| **Private merchant** | `user_id = <uuid>` — user-scoped, not globally discoverable |
| **Autocomplete** | Real-time suggestion UI that searches the shared and private merchant catalogs as the user types |

---

## §3 Architecture Constraints

**Do not:**
- Create a second transaction service when an existing domain service can be extended
- Implement separate merchant matching logic in web, Spensa Brain, and MCP
- Create separate Expo/React Native merchant components for this feature
- Modify `apps/mobile` or `apps/android` for this feature
- Fetch logos every time a component renders
- Fetch logos via CDN scraping (`img.logo.dev`) — use the Logo.dev API for caching (see §9)
- Store merchant logos as arbitrary duplicated strings across unrelated tables
- Automatically overwrite a merchant manually confirmed by a user
- Silently assign an uncertain merchant based only on a weak name match
- Infer a merchant merely because a product name or note contains a brand name
- Expose sensitive financial information to external logo providers
- Introduce paid services as mandatory dependencies
- Perform broad unrelated refactors
- Deploy without explicit approval

---

## §4 Codebase Context

| App | Type | Merchant role |
|---|---|---|
| `apps/web` | Next.js — **sole user-facing surface for this feature** | All create/edit/display surfaces; responsive layout serves desktop, tablet, and mobile browsers; PWA |
| `apps/android` | Kotlin — notification capture only | No merchant changes; extraction happens server-side after the event is ingested |
| `apps/mobile` | Expo/React Native — **not modified by this feature** | Existing functionality preserved; no SPENMATE components added |
| `apps/mcp-server` | stdio MCP server | Read + propose-only write tools |

The Android app (`apps/android`) reads bank notifications from the device notification shade and queues `CaptureEvent` payloads. `NotificationParser.kt` explicitly defers all financial extraction to the server: *"Any financial extraction (amounts, merchants) happens on the server, not here."* No merchant changes are needed in `apps/android`.

The `apps/mobile` Expo app is **not modified by this feature**. No new native UI components, screens, or hooks are added to `apps/mobile`. The app routes through `apps/web/app/api/mobile/` endpoints; however, those endpoints do not call `resolveMerchant()` during Phase 1 — merchant resolution integration with the mobile API is a Phase 2+ concern. The native app will not display enriched merchant identities or logos until that work is explicitly scoped and implemented.

---

## §5 Merchant Entity Model

```sql
-- Shared curated merchants: user_id = NULL
-- Private user merchants: user_id = <uuid>
CREATE TABLE merchants (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid REFERENCES auth.users,          -- NULL = shared/curated
  canonical_name       text NOT NULL,
  normalized_name      text NOT NULL,                       -- lowercase, stripped punctuation
  entity_type          text NOT NULL DEFAULT 'business',    -- business|person|government|utility
  aliases              text[] NOT NULL DEFAULT '{}',
  website_domain       text,
  verification_status  text NOT NULL DEFAULT 'unverified',
    -- unverified | user_confirmed | curated
  identity_source      text NOT NULL DEFAULT 'inferred',
    -- inferred | user_manual | import | receipt | gmail | backfill
  logo_asset_id        uuid,                                -- FK → merchant_assets, nullable
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Search indexes (required for autocomplete performance)
CREATE INDEX merchants_normalized_name_idx ON merchants (normalized_name);
CREATE INDEX merchants_user_id_idx ON merchants (user_id) WHERE user_id IS NOT NULL;
-- GIN index for alias array search
CREATE INDEX merchants_aliases_gin_idx ON merchants USING GIN (aliases);

CREATE TABLE merchant_assets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid REFERENCES merchants NOT NULL,
  provider      text NOT NULL DEFAULT 'logo_dev',
  provider_ref  text NOT NULL,                              -- domain key sent to provider
  storage_path  text,                                       -- path in merchant-logos bucket
  mime_type     text,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,                                -- NULL = no forced expiry
  UNIQUE (merchant_id, provider)
);
```

**Two-tier registry:**
1. **Shared tier** (`user_id = NULL`) — curated well-known merchants (Swiggy, Netflix, Zomato, Amazon, HDFC Bank, etc.). One logo asset per domain. Globally readable, never user-writable directly.
2. **Private tier** (`user_id = <uuid>`) — user-created identities for local merchants, employers, individuals. Scoped to that user. Not globally discoverable.

**Resolution and visibility policy:**
- Any user can read shared merchants
- Private merchants are visible only to their `user_id`
- A private merchant can be promoted to shared only through a manual curation process (future, not in this spec)
- RLS on `merchants` enforces: `user_id IS NULL OR user_id = auth.uid()`

---

## §6 Merchant Detection Engine

### 7-tier signal ranking (highest stops the chain)

| Tier | Signal | Confidence |
|---|---|---|
| 1 | Existing `merchant_identity_id` on this transaction with `verification_status = user_confirmed` | high |
| 2 | User-confirmed identity on a prior transaction from the same account with identical `normalized_name` | high |
| 3 | Bill/commitment `merchant_identity_id` lookup — bill definition whose `merchant_identity_id` matches a known pattern | medium-high |
| 4 | Import/statement `merchant_identity_id` from same institution | medium |
| 5 | Receipt extraction `merchantName` (Claude Haiku) with `confidence = "high"` | medium |
| 6 | Fuzzy `normalized_name` match against existing registry (Levenshtein ≤ 2) | low |
| 7 | Domain/keyword inference from description or notes | low |

### Confidence outcomes

| Outcome | Action |
|---|---|
| **high** | Associate canonical identity automatically; reuse verified logo |
| **medium** | Store as suggestion; do not silently finalize; expose for user review |
| **low** | Keep unresolved; preserve original text; use initials fallback |
| **conflict** | Multiple signals disagree; preserve original; require user correction |
| **no-match** | No resolution; preserve original; use neutral fallback avatar |

---

## §7 Shared Backend Service

Single entry point. All surfaces route through this service — no per-surface resolver.

```
packages/domain/application/src/services/merchantResolver.ts

  resolveMerchant(ctx, input: ResolveMerchantInput): Promise<MerchantResolution>
  searchMerchants(ctx, query: string, limit?: number): Promise<MerchantRow[]>
    -- searches normalized_name, aliases GIN, canonical_name via indexed query
    -- returns shared merchants + user's private merchants, ordered by match quality
  createMerchant(ctx, input: CreateMerchantInput): Promise<MerchantRow>
  getMerchant(ctx, id: string): Promise<MerchantRow | null>
  confirmMerchant(ctx, transactionId, merchantId): Promise<void>
  updateMerchant(ctx, id, patch): Promise<MerchantRow>
  getMerchantAsset(ctx, merchantId): Promise<string | null>  // returns signed URL
  resolveMerchantBatch(ctx, transactionIds): Promise<Map<string, MerchantResolution>>

packages/domain/infra/src/merchantsRepo.ts
  createMerchant, getMerchant, updateMerchant
  searchMerchantsIndexed(supabase, userId, query, limit)
    -- uses normalized_name index + GIN aliases index
    -- shared (user_id IS NULL) UNION user-private (user_id = userId)
  upsertMerchantByNormalizedName    -- dedup during resolution

packages/domain/infra/src/merchantAssetsRepo.ts
  getAsset, upsertAsset, pruneExpiredAssets

packages/domain/infra/src/logoProviderAdapter.ts
  fetchLogoViaApi(domain): Promise<LogoResult>
    -- fetches through the Logo.dev API (not CDN scraping)
    -- downloads the file bytes and stores them in merchant-logos bucket
    -- see §9 for verified commercial terms

packages/domain/core/src/merchantNormalizer.ts
  normalizeMerchantName(raw): string   -- pure function, no I/O
  extractDomainHint(text): string | null
```

**Search performance requirement:** `searchMerchantsIndexed` must respond in under 100ms for a query against up to 50,000 shared merchants + a user's private merchants. Use indexed queries only — no full-table scans. See §5 for required indexes.

---

## §8 Merchant & Company-Name Autocomplete

Autocomplete is a **core feature**, not an optional enhancement. It must be present on every applicable merchant/company-name input in `apps/web`, and must work correctly across desktop, tablet, and mobile browsers (including touch devices).

### Expected behavior

1. Start suggesting matching companies and brands as the user types (after 1–2 characters, debounced 250ms).
2. Search the shared merchant catalog and the user's private merchant records simultaneously.
3. Match canonical names, aliases, common abbreviations, and known variations.
4. Display a verified merchant logo alongside the suggestion when available.
5. Display the canonical company name as the primary label; show category or type as secondary label when useful.
6. Selecting a suggestion links the transaction to its canonical merchant identity (`merchant_identity_id` + `verification_status = user_confirmed`).
7. Support keyboard navigation (↑ ↓ Enter Escape), touch selection, loading state, empty-results state, and error state.
8. Debounce requests (250ms) and avoid unnecessary network calls on every keystroke.
9. Allow users to continue with an unlisted merchant without forcing a selection — the field accepts free text and creates a private merchant on save if the user typed a name but made no selection.
10. Never silently assign an uncertain merchant based only on a weak name match.

### Integration requirements

- Reuse the shared `searchMerchants` service from §7 — no per-surface search implementations.
- Suggestions must respect user-level privacy and RLS (shared visible to all; private visible only to owner).
- Search must be fast — responses under 100ms (see §7 performance requirement and §5 indexes).
- New merchant creation triggered from autocomplete must follow the approved shared/private registry rules (private by default; `user_id = auth.uid()`).
- User-confirmed merchant identities must not be silently overwritten by a later autocomplete selection.

### Web: `<MerchantIdentityField>` component spec

```tsx
interface MerchantIdentityFieldProps {
  value: { merchantId: string | null; rawText: string }
  onChange: (v: { merchantId: string | null; rawText: string }) => void
  placeholder?: string
  disabled?: boolean
  error?: string
}
```

**Autocomplete dropdown behavior:**
- Renders in a Popover (shadcn) anchored below the input
- Each suggestion row: `[Logo 24px] [Canonical name — bold] [entity_type — muted]`
- Loading spinner on first keystroke before first result
- "No results" state: show "Create '…'" option to create a private merchant inline
- Keyboard: ↑ ↓ to move, Enter to select, Escape to close, Tab to dismiss and keep text
- Logo images: rendered as `<img>` from signed Storage URL (1h TTL); initials fallback if null

**11 interaction states** (see §8a below)

### Web PWA and mobile-browser requirements

The web component must work on touch devices without a native app:

- Touch targets on suggestion rows: minimum 44×44 CSS pixels (maps to ~44pt on retina)
- Suggestion dropdown: `position: fixed` with correct `z-index` above fixed-position navigation bars and bottom safe-area inset on iOS Safari
- Keyboard avoidance: input scrolls into view when the on-screen keyboard appears (`scroll-margin-bottom` or `scrollIntoView`)
- Logo images: `loading="lazy"` with `decoding="async"`; initials fallback as CSS — no broken images on slow connections
- Responsive width: full-width input on viewports < 640px; inline on larger

### §8a — 11 Interaction States

| State | Trigger | Behavior |
|---|---|---|
| 1. Empty | No text entered | Placeholder shown; no dropdown |
| 2. Typing — loading | 1+ chars typed, request in-flight | Spinner; no dropdown yet |
| 3. Suggestions shown | Results returned | Dropdown with logo + canonical name + type |
| 4. Suggestion accepted | User selects a row | Input shows canonical name; `merchantId` set; `verification_status = user_confirmed`; dropdown closes |
| 5. No match | Query returned empty | "Create '…'" option shown; free text accepted |
| 6. New merchant created | User picks "Create '…'" | Private merchant created; linked immediately |
| 7. Conflict | (From resolver, not autocomplete) Multiple low-confidence candidates | Picker shown for disambiguation |
| 8. Override | User edits after selection | Re-opens autocomplete; prior user-confirmed not auto-replaced until new selection confirmed |
| 9. Clear | User clears field | `merchantId = null`; raw text cleared; resets to state 1 |
| 10. Privacy mode | `privacy_mode = true` | Input rendered normally; list display of merchant name masked |
| 11. Logo loading / fallback | Signed URL being fetched or missing | Initials avatar shown; replaced by logo on load |

---

## §9 Logo Intelligence

### Provider: Logo.dev

**Verified commercial terms (fetched 2026-12-05):**

| Plan | Monthly cost | CDN requests/month | API credits/month | API req/min | Commercial attribution |
|---|---|---|---|---|---|
| Community | Free | 500,000 | $5 | 100 | Required (see below) |
| Startup | $50 | 1,000,000 | $15 | 100 | Not required |
| Pro | $180 | 5,000,000 | $150 | 500 | Not required |

**Credit costs per API call:**
| Endpoint | Cost per call |
|---|---|
| Brand | $0.05 (5 credits) — repeat within 24h = free |
| Logo | $0.02 |
| Brandmark | $0.03 |
| Search | ~$0.00001 (essentially free) |

**Rate limits (Community plan):**
- CDN requests: 500/min per account, 100/min per IP
- API requests: 100/min
- Search: 500/min
- Concurrent requests: 5

**Caching and storage permissions (verified):**
> "On every plan, you can store anything the Logo.dev API returns, logo files included, and serve it from your own servers or CDN."

Storing logo files in Supabase Storage and serving signed URLs is **explicitly permitted** on all plans. Download files via the API (not by scraping `img.logo.dev`). Browser caching of CDN images is also allowed and does not count as new requests.

**Attribution requirement (Community plan + commercial use):**
A visible attribution link is required on the production site for commercial use under the Community plan:
```html
<a href="https://logo.dev">Logos provided by Logo.dev</a>
```
Paid plans (Startup and above) do not require attribution. **This link must be present in the Spencare production footer or settings page until the plan is upgraded.**

**When credits run out:** The API returns HTTP 402. Overage is billed only on Pay-as-you-go. Under Community plan, logo fetch requests stop until next month or upgrade.

**Logo.dev MCP server:**
The official MCP server is available at `https://mcp.logo.dev/mcp` using OAuth sign-in.

**Pre-Phase-5 gate:** Before implementing the logo pipeline, connect the Logo.dev MCP server:
```bash
claude mcp add --scope user --transport http logo-dev https://mcp.logo.dev/mcp
```
Use the MCP to inspect the available Brand, Logo, Brandmark, and Search capabilities, verify that pricing matches the figures above, and confirm that the API endpoints and response shapes match what this spec assumes. Do not make the production application dependent on an active MCP session.

### How logos are fetched and cached

1. When a merchant with a `website_domain` is created or first resolved, the logo pipeline fires **once**, asynchronously.
2. `logoProviderAdapter.fetchLogoViaApi(domain)` calls the Logo.dev API (not CDN scraping), downloads the file bytes, and writes them to the `merchant-logos` Supabase Storage bucket at path `{merchant_id}/{provider}.png`.
3. `merchant_assets.storage_path` is set; `merchant_assets.fetched_at` recorded.
4. `getMerchantAsset()` returns a 1-hour signed URL from Storage. The component renders the signed URL — zero logo provider calls on render.
5. For **shared merchants** (`user_id = NULL`), one asset is shared by all users (fetched once globally).
6. For **private merchants**, one asset per user-domain pair.

### Budget analysis (Community plan)

| Event | Cost | With caching |
|---|---|---|
| Fetch logo for a new shared merchant | $0.02 (Logo) | Once globally per domain, ever |
| Autocomplete search | ~$0 | No caching needed |
| Re-fetch on user request or expiry | $0.02 | Rare |
| **Monthly worst case** (50 new shared brands/month) | ~$1.00 | Well within $5 credit budget |

### Storage bucket
- Name: `merchant-logos`
- Path pattern: `{merchant_id}/{provider}.png`
- Private bucket; service-role writes; per-user read via signed URL (1h TTL)
- Pattern mirrors `avatarStorageRepo.ts`

### Rate limit safety
- Shared tier: at most one API call per unique domain, ever (until expiry or manual refresh)
- Private tier: at most one call per user-domain pair
- No calls on render, on transaction list fetch, or on autocomplete search
- Logo pipeline must handle HTTP 402 (credits exhausted) gracefully: log, skip, serve initials fallback

### Fallback
Initials-based avatar when logo is unavailable, failed to fetch, or has not been fetched yet. Never show a blank or broken image.

---

## §10 Risks, Decisions & Mandatory Implementation Requirements

> These decisions are **approved product direction**. Claude Code should implement them without
> repeatedly asking for approval, unless an actual architectural conflict or material
> cost/security issue is discovered.

### R1 — Shared and private merchant registry

**Decision: Two-tier registry.**

1. Shared curated merchant identities (`user_id = NULL`).
2. Private user-created merchant identities associated with their owner.
3. Clear resolution and visibility policy between the two (see §5).

Well-known merchants such as Netflix, Swiggy, Amazon, Starbucks, and HDFC Bank must not be duplicated independently for every customer. Private merchants must not become globally discoverable without an explicit approved publishing process. Enforce access through database policies and backend authorization.

---

### R2 — Logo retrieval and quota management

**Decision: Shared logo asset retrieval and caching.**

- A verified shared merchant has one reusable logo asset.
- Resolve and cache the asset centrally via the Logo.dev API.
- Reuse it across customers and screens.
- Do not perform logo provider requests per transaction or per user.
- Use Logo.dev Community as the initial preferred provider; verified terms in §9.
- Never make a paid provider a mandatory dependency.
- Use initials-based fallbacks when an actual logo is unavailable.
- Add required Community plan attribution link to the production site footer.

The logo pipeline must be safe under provider outages and rate limits (HTTP 402 graceful degradation).

---

### R3 — Historical transaction identity and logo backfill

**Decision: Mandatory historical backfill for all existing customers before feature rollout.**

This is a **release requirement**, not an optional future enhancement. Every eligible existing transaction must be processed through the shared merchant resolution engine.

#### Backfill requirements

1. Read all existing eligible transaction records, including historical records.
2. Preserve existing merchant text, item names, descriptions, and financial values.
3. Normalize merchant text and known payment descriptors.
4. Resolve aliases against the shared merchant registry.
5. Create or associate user-scoped identities for appropriate private/local merchants.
6. Attach canonical identity IDs where the evidence is sufficient.
7. Retrieve or reuse verified logo assets for resolved identities.
8. Make logo assets available to every applicable product surface.
9. Preserve unresolved transactions and render consistent fallback avatars.
10. Never overwrite a user-confirmed merchant.
11. Never assign an incorrect merchant just to increase logo coverage.

#### Backfill confidence policy

**High confidence:** Automatically associate the canonical identity; reuse its verified logo; record resolution provenance.

**Medium confidence:** Store a candidate suggestion; do not silently finalize; expose for user review. If not confirmed, retain the fallback visual.

**Low confidence:** Keep unresolved; preserve original text; use initials or a neutral fallback.

**Conflicting evidence:** Do not select a candidate arbitrarily; preserve the original data; provide a correction or confirmation path.

#### Historical coverage requirements

- Existing expenses and income records where a payer or institution identity is meaningful
- Transactions from manual entry, import, capture, Gmail, receipt extraction
- Transactions linked to commitments or bills

The implementation must verify actual database relationships and avoid processing the same transaction twice.

#### Operational requirements

Build a resumable, idempotent background backfill process supporting:
- Batch processing, pagination, retry after transient failures
- Rate-limit handling (Logo.dev HTTP 402 → pause, resume next period)
- Progress tracking (per-user and global), error reporting
- Dry-run mode (mandatory first pass), safe restart, duplicate prevention
- Auditable resolution outcomes

Do not execute a large production backfill automatically during deployment. First run a dry-run against representative data, review matching quality, then execute with explicit production approval.

#### Backfill completion gate

Before enabling the merchant identity feature for all users:
1. Dry-run must complete successfully against production data with matching quality review
2. High-confidence backfill executed and verified
3. Medium-confidence candidates surfaced for review
4. Logo assets fetched and cached for all curated shared merchants
5. Every transaction on every surface has a visual identity outcome (logo or fallback)

---

## §11 Product-wide Touchpoint Inventory

### 11.1 Manual expense creation — web (`apps/web`)
- `add-transaction-sheet.tsx` — replace plain `<Input>` with `<MerchantIdentityField>` (§8)
- `createTransaction` command → `resolveMerchant()` after validation

### 11.2 Manual expense creation — mobile browser / PWA
- Same `apps/web` transaction forms, rendered in a mobile browser or as an installed PWA
- Responsive layout and touch-friendly autocomplete (see §8 PWA/mobile-browser requirements)
- No new code in `apps/mobile` — the app routes through the same `apps/web/app/api/mobile/` endpoints, but those endpoints do not call `resolveMerchant()` in Phase 1; merchant resolution is wired into those paths in Phase 2+

### 11.3 Manual expense creation — MCP (`apps/mcp-server`)
- `proposeAddExpense` / `proposeAddIncome` → `resolveMerchant()` before proposal text
- Display canonical name in the proposal preview

### 11.4 Capture candidate review (`captureReview.ts`)
- `acceptCaptureCandidate` → `resolveMerchant()` on candidate's merchant text
- Show resolved identity in capture inbox review UI

### 11.5 Gmail candidate acceptance (`gmailCandidates.ts`)
- Acceptance path → `resolveMerchant()` on `normalizedMerchant`
- Same confirm/override step as manual entry

### 11.6 CSV/bank import staging (`imports.ts`)
- Staging step → `resolveMerchant()` on `normalized_merchant`
- Staged candidates shown with merchant suggestion

### 11.7 Receipt scan via Spensa Brain (`receiptExtraction.ts`)
- Post-extraction: async `resolveMerchant()` fired after transaction saves (fire-and-forget, same pattern as Smart Save)

### 11.8 Bill create/display (`bills.ts`, bill UI)
- `merchant_identity_id` FK on `bill_definitions`
- Bill display shows logo + canonical name

### 11.9 Planned commitment display (`plans.ts`, commitment UI)
- `merchant_identity_id` FK on `planned_commitments`
- First merchant field on this table

### 11.10 Transaction list display (web / PWA)
- `<MerchantIdentity>` component: logo + canonical name, initials fallback
- Replaces all plain `{transaction.merchant}` text renders in `apps/web`

### 11.11 Transaction detail view
- Same `<MerchantIdentity>` component
- Edit path → `confirmMerchant` or `overrideMerchant` available

### 11.12 Notification messages (`messageComposer.ts`)
- Use `canonical_name` from resolved identity when available
- Fall back to raw `merchant` text if not resolved

### 11.13 MCP read tools
- New `searchMerchants` read tool (returns canonical name, logo URL, entity type, verification status)

### 11.14 MCP write tools
- New `proposeConfirmMerchant` — user locks a merchant association
- New `proposeOverrideMerchant` — user replaces an auto-resolved identity

### 11.15 Historical backfill engine
- Background job covering all touchpoints above for existing transaction data
- Resumable, idempotent, dry-run capable

---

## §12 Database Migration Strategy

**Principle:** All new FKs are nullable. Existing rows remain valid. The existing
`merchant: string | null` text columns remain in place as fallback through Phase 7.

### Phase 1 migrations (prerequisite)

```sql
-- migration 1: Core registry
CREATE TABLE merchants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users,
  canonical_name text NOT NULL,
  normalized_name text NOT NULL,
  entity_type text NOT NULL DEFAULT 'business',
  aliases text[] NOT NULL DEFAULT '{}',
  website_domain text,
  verification_status text NOT NULL DEFAULT 'unverified',
  identity_source text NOT NULL DEFAULT 'inferred',
  logo_asset_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Search indexes (required for autocomplete performance)
CREATE INDEX merchants_normalized_name_idx ON merchants (normalized_name);
CREATE INDEX merchants_user_id_idx ON merchants (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX merchants_aliases_gin_idx ON merchants USING GIN (aliases);
-- RLS
ALTER TABLE merchants ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read shared and own merchants" ON merchants
  FOR SELECT USING (user_id IS NULL OR user_id = auth.uid());
CREATE POLICY "insert own private merchants" ON merchants
  FOR INSERT WITH CHECK (user_id = auth.uid());
CREATE POLICY "update own private merchants" ON merchants
  FOR UPDATE USING (user_id = auth.uid());

-- migration 2: Asset cache
CREATE TABLE merchant_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid REFERENCES merchants NOT NULL,
  provider text NOT NULL DEFAULT 'logo_dev',
  provider_ref text NOT NULL,
  storage_path text,
  mime_type text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  UNIQUE (merchant_id, provider)
);

-- migration 3: Back-patch FK
ALTER TABLE merchants ADD CONSTRAINT merchants_logo_asset_id_fkey
  FOREIGN KEY (logo_asset_id) REFERENCES merchant_assets;

-- migration 4: Primary touchpoint FKs
ALTER TABLE transactions ADD COLUMN merchant_identity_id uuid REFERENCES merchants;
ALTER TABLE capture_candidates ADD COLUMN merchant_identity_id uuid REFERENCES merchants;
```

### Phase 4 migrations (ingestion touchpoints)

```sql
ALTER TABLE bill_definitions ADD COLUMN merchant_identity_id uuid REFERENCES merchants;
ALTER TABLE planned_commitments ADD COLUMN merchant_identity_id uuid REFERENCES merchants;
ALTER TABLE gmail_financial_candidates ADD COLUMN merchant_identity_id uuid REFERENCES merchants;
ALTER TABLE import_staged_transactions ADD COLUMN merchant_identity_id uuid REFERENCES merchants;
```

### Phase 7 backfill tracking

```sql
CREATE TABLE merchant_backfill_progress (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES auth.users NOT NULL,
  table_name      text NOT NULL,
  last_processed_id uuid,
  total_processed integer NOT NULL DEFAULT 0,
  high_confidence integer NOT NULL DEFAULT 0,
  medium_confidence integer NOT NULL DEFAULT 0,
  low_confidence  integer NOT NULL DEFAULT 0,
  unresolved      integer NOT NULL DEFAULT 0,
  errors          integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'pending',
  dry_run         boolean NOT NULL DEFAULT true,
  started_at      timestamptz,
  completed_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, table_name, dry_run)
);
```

---

## §13 Dependency-Ordered Implementation Phases

```
Phase 1 — Identity Foundation          (prerequisite for all phases)
  1a. Migrations: merchants + merchant_assets tables + all indexes + RLS
  1b. Migrations: merchant_identity_id FK on transactions, capture_candidates
  1c. packages/domain/infra/src/merchantsRepo.ts
      createMerchant, getMerchant, updateMerchant
      searchMerchantsIndexed (normalized_name + GIN aliases + user scope)
      upsertMerchantByNormalizedName
  1d. packages/domain/infra/src/merchantAssetsRepo.ts
  1e. packages/domain/core/src/merchantNormalizer.ts (pure, no I/O)
  1f. Seed curated shared merchants (Swiggy, Netflix, Zomato, Amazon, HDFC Bank, etc.)
  1g. Regenerate TypeScript types

Phase 2 — Resolver Intelligence        (depends on Phase 1)
  2a. packages/domain/application/src/services/merchantResolver.ts
      resolveMerchant() with all 7 signal tiers
  2b. resolveMerchantBatch() (batch variant used by backfill)
  2c. Unit tests for each signal tier and each confidence outcome

Phase 3 — Autocomplete & Manual UX     (depends on Phase 2)
  3a. API endpoint: GET /api/merchants/search?q=...&limit=10
      — calls searchMerchantsIndexed; respects RLS; returns id, canonical_name,
        entity_type, verification_status, logo_url (signed, pre-fetched)
      — debounce enforced client-side (250ms); server enforces max 10 results
  3b. Web: <MerchantIdentityField> autocomplete component
      — Popover + CommandInput pattern (shadcn)
      — logo + canonical name + entity type per row
      — 11 interaction states (§8a)
      — "Create new" inline flow for unlisted merchants
      — keyboard navigation (↑↓ Enter Escape Tab)
      — touch-friendly and PWA/mobile-browser compliant (§8 PWA requirements)
  3c. Web: Wire into add-transaction-sheet.tsx
  3d. Web: Wire into bill create/edit
  3e. Web: Wire into planned commitment create/edit
  3f. <MerchantIdentity> display component (read-only: logo + name + fallback)
      — responsive; works on all viewport sizes; initials CSS fallback
  3g. Web: Replace all plain {transaction.merchant} text renders with <MerchantIdentity>

Phase 4 — Ingestion Integration        (depends on Phase 2)
  4a. Migrations: remaining 4 nullable FKs
  4b. captureReview.ts → acceptCaptureCandidate calls resolveMerchant()
  4c. gmailCandidates.ts acceptance path
  4d. receiptExtraction.ts post-extraction async resolution hook
  4e. imports.ts staging resolution

Phase 5 — Logo Pipeline                (depends on Phase 1)
  5a. PRE-GATE: Connect Logo.dev MCP server, inspect capabilities, verify terms match §9
      claude mcp add --scope user --transport http logo-dev https://mcp.logo.dev/mcp
  5b. Create merchant-logos Supabase Storage bucket + RLS policy
  5c. logoProviderAdapter.ts
      — fetchLogoViaApi(domain): calls Logo.dev API, downloads bytes, uploads to Storage
      — HTTP 402 handling: log, return null, serve fallback
      — HTTP 429 handling: exponential backoff
  5d. getMerchantAsset() in resolver — cache-first, signed URL return
  5e. Seed logo assets for all Phase 1 curated merchants (dry-run first)
  5f. Add Logo.dev attribution link to production site footer (Community plan requirement)

Phase 6 — Product-wide Display         (depends on Phases 3, 5)
  6a. <MerchantIdentity> display component fully connected to signed logo URLs
  6b. Verify all 14 touchpoints render logo or initials fallback correctly
  6c. MCP: searchMerchants read tool
  6d. MCP: proposeConfirmMerchant + proposeOverrideMerchant write tools
  6e. messageComposer.ts — use canonical_name when available

Phase 7 — Historical Backfill & Release Quality  (depends on Phase 6)
  7a. merchant_backfill_progress tracking table (migration)
  7b. resolveMerchantBatch() backfill engine
      Resumable, idempotent, paginated, per-user progress tracking
      Dry-run mode; rate-limit handling (HTTP 402 pause/resume);
      error reporting; auditable resolution outcomes; duplicate prevention
  7c. /api/cron/merchant-backfill — background job endpoint (manual trigger only)
  7d. Backfill dry-run → review matching quality → explicit production approval
  7e. Production backfill (high-confidence auto-applies; medium surfaces for review)
  7f. E2E test matrix per §18
  7g. Definition of Done gate per §19
```

---

## §14 Privacy Constraints (Mandatory)

- Do not send financial amounts to logo providers
- Do not send account IDs or account names to logo providers
- Do not send raw notes or receipt content to logo providers
- Keep private merchant identities user-scoped
- Enforce authorization for merchant and asset access via RLS
- Shared merchant logos use signed Storage URLs (never public URLs exposed client-side)
- Autocomplete search must enforce RLS: shared merchants visible to all; private visible only to owner

---

## §15 Performance Requirements

| Operation | Target | Implementation |
|---|---|---|
| Autocomplete search response | < 100ms | Indexed `normalized_name` + GIN `aliases` query |
| Transaction list render (logos) | Zero additional network calls | Signed URLs pre-fetched, served from Storage |
| Logo fetch (new merchant) | Background, non-blocking | Fire-and-forget async after merchant creation |
| `resolveMerchant()` | < 50ms (tiers 1–5) | DB index hits only; no AI call in resolver critical path |
| Backfill batch | 100 transactions / batch | Paginated, resumable |
| Autocomplete debounce | 250ms | Client-side; server enforces max 10 results |

---

## §16 Accessibility Requirements

**Web (desktop and mobile browser / PWA):**
- `<MerchantIdentityField>` autocomplete: `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant` on input
- Each suggestion row: `role="option"`, `aria-selected`
- Logo images: `alt="[canonical_name] logo"` or `alt=""` for decorative fallback
- Error state: `aria-describedby` pointing to error message
- Keyboard navigation fully operable without mouse
- Focus management: Escape returns focus to input
- Touch: minimum 44×44 CSS pixel tap targets on all suggestion rows
- Screen reader announces suggestion count when dropdown opens (`aria-live="polite"` or equivalent)

---

## §17 MCP Tool Additions

### New read tool: `searchMerchants`
```typescript
// Input
{ query: string; limit?: number }  // limit default 10, max 20
// Output
{ merchants: Array<{ id, canonical_name, entity_type, verification_status, logo_url }> }
```
`logo_url` is a signed Storage URL (1h TTL), `null` if no asset.

### New write tools (propose→confirm pattern)
```typescript
// proposeConfirmMerchant — lock a resolution the user approves
{ transactionId: string; merchantId: string }

// proposeOverrideMerchant — replace an auto-resolved identity
{ transactionId: string; merchantId: string; reason?: string }
```

---

## §18 Spensa Brain Integration

`receiptExtraction.ts` already returns `merchantName: string | null` with `confidence: "high" | "medium" | "low"`. After the transaction saves:

1. If `confidence === "high"`: call `resolveMerchant()` async (fire-and-forget, same pattern as Smart Save)
2. If `confidence === "medium"`: store as a suggestion for user review
3. If `confidence === "low"` or `null`: leave unresolved, use fallback avatar

Receipt extraction latency is preserved — user gets their transaction immediately.

---

## §19 Test Matrix

| Layer | Test type | Required cases |
|---|---|---|
| `merchantNormalizer.ts` | Unit | 20+ raw strings → normalized forms; UPI descriptors; bank names; special chars |
| `resolveMerchant()` tier 1–7 | Unit | Each tier independently; confidence outcomes; conflict detection; no-match |
| `resolveMerchantBatch()` | Unit | Empty input; single; batch of 100; partial failures |
| `searchMerchantsIndexed` | Unit | Shared-only results; private-only results; combined; RLS isolation between users; empty query; exact match; fuzzy match; alias match; >50ms is a failure |
| `merchantsRepo` | Unit | CRUD; upsertByNormalizedName dedup; two-tier visibility |
| `merchantAssetsRepo` | Unit | Cache hit/miss; expiry; provider fallback |
| `logoProviderAdapter` | Unit (mocked HTTP) | Success; 404; rate-limit (429) with backoff; HTTP 402 (credits exhausted) graceful degradation; timeout; non-logo content type |
| Backfill engine | Unit | Resumable state; idempotency; dry-run vs. live; pagination; per-user progress; duplicate prevention |
| `confirmMerchant` | Unit | user_confirmed not auto-overwritten; prior confirmed survives re-resolution; autocomplete override requires explicit user action |
| `<MerchantIdentityField>` web | Component (axe) | All 11 states; keyboard navigation; ARIA attributes; logo with fallback; create-new flow; free-text accepted; touch target ≥ 44px |
| `<MerchantIdentityField>` responsive | Component | Renders correctly at 375px viewport (mobile browser); dropdown does not overflow viewport; input scrolls into view |
| `<MerchantIdentity>` display | Component (axe) | Logo loaded; initials fallback; no identity; privacy mode; loading state |
| Autocomplete API endpoint | Integration | Returns ≤ 10 results; response < 100ms; RLS: shared visible to all, private scoped to owner; empty query returns empty |
| MCP `searchMerchants` | Integration | Returns correct fields; RLS enforcement; logo_url is signed URL |
| MCP write confirm/override | Integration | Proposal created; confirmPendingAction executes; user_confirmed preserved |
| Backfill dry-run | Integration | No DB writes; correct progress counts; matching quality output |
| E2E | Playwright | Add expense with autocomplete → logo visible in transaction list; capture → accept → logo shown; free-text merchant creates private identity; override auto-resolved identity; mobile viewport (375px) end-to-end flow |
| Attribution | Manual | Logo.dev attribution link present in production footer (Community plan requirement) |

---

## §20 Definition of Done

Before the merchant identity feature is considered complete and can be enabled for all users:

1. **Phase 1–6:** All implementation phases pass their test suites with no regressions
2. **Autocomplete:** Present on every applicable merchant input field in `apps/web`, with all 11 interaction states working correctly on desktop and mobile browsers (including touch and PWA)
3. **Search performance:** Autocomplete responses consistently under 100ms, verified by integration tests
4. **Logo.dev MCP verified:** Capabilities inspected via MCP before Phase 5 implementation; terms confirmed to match §9
5. **Attribution link:** Logo.dev Community plan attribution link present in production site footer
6. **Backfill dry-run:** Completed against production data; matching quality reviewed and approved
7. **Production backfill:** High-confidence matches applied; medium-confidence candidates surfaced for review; every transaction has a visual identity outcome (logo or initials fallback)
8. **Logo coverage:** All curated shared merchants have fetched and cached logo assets
9. **User-confirmed preservation:** Zero cases where a user-confirmed merchant was silently overwritten
10. **Privacy compliance:** No amount, account ID, note, or non-domain data sent to logo provider
11. **Render performance:** Transaction list renders with zero logo provider network calls (all logos from signed Storage URLs)
12. **Accessibility:** All autocomplete interactions pass axe audit; keyboard navigation fully operable
13. **Type-check:** `pnpm tsc --noEmit` passes across all packages
14. **Tests:** `pnpm test` passes with no failures
15. **Explicit deployment approval** given before production deploy

---

## §21 Per-Phase Report Format

Each implementation phase must end with a report covering:
1. What was built
2. What was not built (deferred, descoped, or blocked)
3. Test results (pass/fail counts, any skipped)
4. Any deviation from this spec and the reason
5. What requires product-owner review before the next phase starts
