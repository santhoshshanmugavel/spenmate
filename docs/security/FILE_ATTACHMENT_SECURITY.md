# File Attachment Security

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## Attachment Endpoints

### 1. Spensa Chat Attachments — `/api/spensa/attachments`

**File:** `apps/web/app/api/spensa/attachments/route.ts`

#### Validation

| Check | Implementation | Status |
|-------|---------------|--------|
| Auth required | `supabase.auth.getUser()` → 401 if missing | ✅ |
| File size limit | 10 MB (`file.size > 10 * 1024 * 1024`) | ✅ |
| Empty file check | `file.size === 0` → 400 | ✅ |
| MIME allowlist | `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/pdf`, `text/csv` | ✅ |
| MIME from browser | Uses `file.type` (client-supplied) | ⚠️ P3 |
| Filename sanitisation | `file.name` used verbatim in storage path | ⚠️ P3 |

#### Storage Path

```
${user.id}/${conversationId}/${attachmentId}/${file.name}
```

The `user.id` prefix scopes the path to the authenticated user. Supabase Storage RLS policies enforce that each user can only read/write their own prefix. Even if a filename contains path traversal characters (`../`), Supabase Storage normalises paths and the user-id prefix prevents cross-user access.

#### MIME Validation Gap (P3)

`file.type` is set by the browser and is untrusted. A malicious client could claim `text/csv` for an executable file. However, this is low risk because:

1. The file is stored in private Supabase Storage (not publicly accessible)  
2. The file is served back only to the same user  
3. The file is never executed server-side — only passed to an AI model as context  
4. The AI model processes text content, not binary execution  

**Recommendation:** Use magic-byte validation (read first 8 bytes) for a defence-in-depth approach. Not required for the current threat model.

### 2. Receipt Extraction — `/api/spensa/extract-receipt`

**File:** `apps/web/app/api/spensa/extract-receipt/route.ts`

#### Validation

| Check | Implementation | Status |
|-------|---------------|--------|
| Auth required | `supabase.auth.getUser()` → 401 if missing | ✅ |
| Ownership check | `.eq("user_id", user.id)` on attachment record | ✅ |
| Image-only MIME | Only `image/*` MIME types accepted | ✅ |

The ownership check ensures a user can only extract from their own attachments. A user cannot trigger extraction on another user's file by guessing the `attachmentId`.

---

## Gmail Ingestion Attachments

Gmail sync (`/api/cron/gmail-sync`) processes email text bodies for financial data. It does not download or process email attachments — only email text/HTML content is passed to the AI model.

**Status:** ✅ No attachment processing risk

---

## Security Properties Summary

| Property | Status |
|----------|--------|
| Files stored per-user in isolated storage paths | ✅ |
| File size limit (10 MB) | ✅ |
| MIME allowlist enforced | ✅ (client-supplied type — P3 gap) |
| Ownership enforced before extraction | ✅ |
| No server-side file execution | ✅ |
| Files not publicly accessible | ✅ |
| Filename path traversal mitigation | ⚠️ (user-id prefix mitigates; sanitisation recommended) |
