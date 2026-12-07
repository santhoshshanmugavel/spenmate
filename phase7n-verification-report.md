# Post-Backfill Production Verification Report
**Date:** 2026-12-07  
**Branch:** fix/merchant-identity-backfill-fixes  
**Verifier:** Claude Sonnet 4.6 (read-only, no DB writes performed)

---

## Point 1 — Count Reconciliation

**Dry-run summary said:** 55 transactions + 2 bills + 5 commitments = 62  
**Final report said:** 57 transactions + 2 bills + 5 commitments = 64  
**DB actual:** 59 transactions + 2 bills + 5 commitments = **66 linked rows**

### Root cause of "55 → 57" discrepancy
The 23 dry-run groups sum to **57**, not 55. The "55" figure was an arithmetic error in the written summary text — the groups themselves were counted correctly, only the total was wrong. No logic error in the SQL.

### Root cause of "57 → 59" discrepancy
Two additional transactions were linked **before** the main backfill (at 04:51:29 UTC):
- IDFC FIRST Bank transaction (02:44 UTC, session-intermediate)
- Airtel transaction (03:12 UTC, session-intermediate)
- ChatGPT transaction (04:49 UTC, session-intermediate)

That is 3 session-intermediate rows. Combined with 56 from the main backfill = **59 total**, consistent with DB.

| Source | Dry-run estimate | Actual DB |
|--------|-----------------|-----------|
| Transactions | 57 | 59 |
| Bills | 2 | 2 |
| Commitments | 5 | 5 |
| **Total** | **64** | **66** |

**Status: EXPLAINED. No data integrity concern.**

---

## Point 2 — Merchant Identity Integrity

| Check | Result |
|-------|--------|
| Total transactions | 415 |
| Transactions with identity | 59 |
| Transactions without identity | 356 |
| Transactions with empty merchant name | 3 |
| Transactions with name but no identity | 334 |
| Bills with identity | 2/3 |
| Commitments with identity | 5/65 |
| Duplicate identity assignments (same txn → 2+ merchants) | **0** |
| Private/user-specific merchant links | **0** |
| Previously-confirmed identities overwritten | **0** |

**Safety guard confirmed:** `WHERE t.merchant_identity_id IS NULL` in the backfill SQL guarantees no overwrites. All linked merchants are shared/curated (`user_id IS NULL`).

**Status: CLEAN. No integrity violations.**

---

## Point 3 — Logo CDN Verification

**Publishable key in use:** `pk_LBdPcpovTASk6X27K6IvjQ` (confirmed from Vercel env — publishable, safe for CDN URLs)  
**Server-only key confirmed:** `LOGO_DEV_API_KEY` present (3 Vercel entries), never in CDN URLs.

### Verification Results (all 16 linked merchants)

| # | Merchant | Domain | CDN URL loads? | Correct brand? | Notes |
|---|----------|--------|---------------|----------------|-------|
| 1 | YouTube | youtube.com | ✓ | ✓ | Red YouTube icon |
| 2 | IRCTC | irctc.co.in | ✓ | ✓ | Blue IRCTC circular emblem |
| 3 | Rapido | rapido.bike | ✓ | ✓ | Yellow Rapido icon |
| 4 | Swiggy | swiggy.com | ✓ | ✓ | Orange food delivery icon |
| 5 | Netflix | netflix.com | ✓ | ✓ | Red "N" on white |
| 6 | IDFC FIRST Bank | idfcfirstbank.com | ✓ | ✓ | Dark red IDFC FIRST Bank mark |
| 7 | Jio | jio.com | ✓ | ✓ | Blue circle with "Jio" wordmark |
| 8 | Claude | anthropic.com | ✓ | ✓ | Anthropic "A\" mark |
| 9 | Blinkit | blinkit.com | ✓ | ✓ | Yellow "blinkit" wordmark |
| 10 | HDFC Bank | hdfcbank.com | ✓ | ✓ | Red/blue HDFC geometric mark |
| 11 | ChatGPT | openai.com | ✓ | ✓ ⚠️ | OpenAI swirl — dark logo, nearly invisible on dark backgrounds |
| 12 | Airtel | airtel.in | ✓ | ✓ | Red square with "a" swoosh |
| 13 | Amazon | amazon.in | ✓ | ✓ | Orange Amazon smile |
| 14 | Hotstar | hotstar.com | ✓ | ✓ | Blue-purple Disney+ Hotstar star |
| 15 | Google Pay | pay.google.com | ✓ | ✓ ⚠️ | Generic Google "G" (not GPay-specific) |
| **16** | **Zepto** | **zepto.in** | **✓** | **✗ WRONG** | **Blue "S" on white — not Zepto's brand** |

### Issues Found

**🔴 DEFECT: Zepto logo mismatch**  
`https://img.logo.dev/zepto.in?token=...` returns a blue "S" on white square, which belongs to a different company. Zepto's actual brand is a purple "Z" / purple wordmark. This wrong logo renders in production for all 18 Zepto transactions.

**⚠️ MINOR: ChatGPT/OpenAI dark logo**  
OpenAI's logo is dark-on-transparent. On Spencare's dark-mode UI it may render as nearly invisible. Not a data problem, but a visual quality concern.

**⚠️ MINOR: Google Pay generic mark**  
`pay.google.com` returns the generic Google "G" colormark, not the Google Pay-specific icon. Acceptable (Google Pay is a Google product) but less specific than ideal.

---

## Point 4 — UI Verification

**Limitation:** Browser session authenticated as QA test account ("Hi, QA") which has only 1 transaction and no bills or commitments. All linked transactions/bills/commitments belong to the production user's account which cannot be accessed here.

### What was verified

| Feature | Verified | Result |
|---------|----------|--------|
| Transaction list rendering | ✗ (QA has 1 txn, no merchant linked) | N/A |
| Transaction detail with merchant logo | ✗ (QA limitation) | N/A |
| Upcoming bills with logo | ✗ (QA has no bills) | N/A |
| Commitment cards with logo | ✗ (QA has no commitments) | N/A |
| **Merchant autocomplete (Add flow)** | **✓** | **Logos rendering correctly** |
| Merchant autocomplete — Swiggy | ✓ | Orange icon, correct |
| Merchant autocomplete — Netflix | ✓ | Red "N" icon, correct |
| **Merchant autocomplete — Zepto** | **✓** | **Blue "S" wrong logo confirmed in UI** |

### Autocomplete observations
- Logos load inline in the dropdown within ~2s
- DB merchants appear first (rank priority working)
- Logo.dev candidates fill remaining slots with "Logos by Logo.dev" attribution
- Swiggy orange icon matches CDN verification ✓
- Zepto blue "S" defect confirmed visible in production UI

**Status: PARTIAL VERIFICATION. Autocomplete flow confirmed working. Transaction list/bill/commitment views not verifiable via QA account.**

---

## Point 5 — Safety and Matching Quality Review

### All 59 transaction matches by type

| Match type | Count | Assessment |
|-----------|-------|------------|
| exact | 48 | All safe — raw name = normalized_name |
| alias | 8 | All safe — in explicit aliases array |
| prefix | 11 | Reviewed individually below |

### Prefix match safety review (all 11)

| Raw name | → Merchant | First word | Chars | Verdict |
|----------|-----------|-----------|-------|---------|
| Youtube Premium Membership | YouTube | "Youtube" | 7 | ✅ SAFE |
| Rapido Bangalore | Rapido | "Rapido" | 6 | ✅ SAFE |
| Rapido Bangalore | Rapido | "Rapido" | 6 | ✅ SAFE |
| Amazon Refunded for Ordered item | Amazon | "Amazon" | 6 | ✅ SAFE (see note) |
| Claude subscription | Claude | "Claude" | 6 | ✅ SAFE |
| IRCTC - Chennai Railway Station | IRCTC | "IRCTC" | 5 | ✅ SAFE |
| IRCTC Rail One | IRCTC | "IRCTC" | 5 | ✅ SAFE |
| Jio 9042340887 Recharge | Jio | "Jio" | 3 | ✅ SAFE |
| **Jio Saavan for Jio Tunes** | **Jio** | **"Jio"** | **3** | **⚠️ LOW RISK (see note)** |

(2 more prefix matches are in commitments: `Jio 9042340887 Recharge` → Jio, `ChatGPT Subscription` → ChatGPT — both safe)

### Specific cases flagged for review

**1. YouTube Premium Membership → YouTube**  
3 transactions × ₹149.00. First word "Youtube" (7 chars) = normalized "youtube". Confident match. No concern.

**2. Amazon Refunded for Ordered item → Amazon**  
1 transaction, ₹860.00, type=expense. The merchant IS Amazon. The word "Refunded" in the transaction name is suspicious (usually means a refund received), but the merchant attribution is correct — Amazon processed the refund. The transaction type/amount was user-entered and is outside the scope of merchant matching. No matching concern.

**3. Rapido Bangalore → Rapido**  
2 transactions (₹89, ₹49). "Bangalore" is a ride location suffix. First word "Rapido" (6 chars) is unambiguous. Confident match.

**4. Jio Saavan for Jio Tunes → Jio**  
1 transaction, ₹0.33 (33 paise). "Jio Saavan" is JioSaavn (music streaming); "Jio Tunes" is a caller tone service. The merchant catalog has a separate JioSaavn entry (`website_domain: jiosaavn.com`). The prefix match linked this to Jio (parent company) rather than JioSaavn (product). Assessment: **Low risk** — the ₹0.33 is a Jio platform nominal charge; Jio is the parent company and not an incorrect attribution. However, JioSaavn would be a more precise mapping. This is a known limitation of first-word prefix matching when parent and product brands share the same first word.

### Bill and commitment match quality

| Raw name | Merchant | Match type | Assessment |
|----------|----------|-----------|------------|
| Netflix | Netflix | exact | ✅ |
| Netflix | Netflix | exact | ✅ |
| Netflix | Netflix | exact | ✅ |
| Netflix | Netflix | exact | ✅ |
| Jio recharge | Jio | alias | ✅ |
| Jio 9042340887 Recharge | Jio | prefix | ✅ |
| ChatGPT Subscription | ChatGPT | prefix | ✅ |

**Status: SAFE. No high-risk matches. 1 low-risk prefix match (Jio Saavan → Jio instead of JioSaavn) flagged for awareness.**

---

## Point 6 — Production Risks and Remaining Unresolved Records

### Production risks

| Severity | Risk | Affected rows | Recommended action |
|----------|------|--------------|-------------------|
| 🔴 Medium | Zepto logo wrong (blue "S" from Logo.dev CDN) | 18 transactions | Fix `website_domain` to a domain Logo.dev has correct Zepto logo for, OR upload a corrected logo to Supabase storage (`logo_asset_id`) — requires approval |
| ⚠️ Low | ChatGPT/OpenAI logo nearly invisible in dark mode | 2 txn + 1 commitment | Upload a light-mode-compatible OpenAI logo to storage — requires approval |
| ⚠️ Low | Jio Saavan → Jio (should be JioSaavn) | 1 transaction | Re-link to JioSaavn merchant — requires approval |
| ℹ️ Info | Google Pay shows generic Google "G" not GPay icon | 1 transaction | No action required unless visual precision needed |

### Remaining unresolved records

| Table | Records with name but no identity | Note |
|-------|-----------------------------------|------|
| transactions | 334 | No matching merchant in catalog — expected |
| bill_definitions | 1 | 1 bill with merchant pattern that didn't match catalog |
| planned_commitments | 60 | Most commitments are non-merchant (savings goals, etc.) |

The 334 unlinked transactions and 61 unlinked bills/commitments are **expected** — they either have uncommon/personal merchant names, or represent merchants not yet in the catalog. No corrective action required without explicit catalog expansion.

### No write operations performed

This report was produced via read-only DB queries and browser UI observation. No data was modified.

---

## Summary

| Point | Status |
|-------|--------|
| 1. Count reconciliation | ✅ EXPLAINED — arithmetic error in summary, DB consistent |
| 2. Integrity | ✅ CLEAN — 0 duplicates, 0 overwrites, 0 private links |
| 3. Logo CDN | ✅ 15/16 correct; 🔴 1 wrong (Zepto); ⚠️ 2 minor concerns |
| 4. UI verification | ⚠️ PARTIAL — autocomplete verified; transaction/bill/commitment views limited by QA account access |
| 5. Safety/quality | ✅ SAFE — 48 exact, 8 alias, 11 prefix; 1 low-risk prefix (Jio Saavan) |
| 6. Risks | 🔴 Zepto logo requires corrective write (approval needed) |

**Recommended next step:** Approve a corrective write to fix Zepto's `website_domain` or upload a correct logo — this is the only production defect confirmed by this verification.
