# Managed AI operations (SubQ)

Status: prepared 20 Dec 2026 on branch `a2-mcp-approval`. Read-only preparation:
nothing here was promoted, merged or deployed.

## Activation requirements

- `SUBQ_API_KEY` (server-only, sensitive) is the **sole** activation gate for
  Managed AI. Present in Production, Preview and Development.
- `SPENCARE_MANAGED_AI_PROVIDER` is optional. Only `subq` is accepted; any
  other value is a typed configuration failure (`unsupported_provider`),
  never a silent adapter switch.
- `SUBQ_MODEL` is optional; defaults to `subq-savant-1.4`.
- The user's persisted preference (`profiles.ai_provider_preference`) selects
  the source. Default is `managed`.

There is no `MANAGED_AI_ENABLED` flag. `SUBQ_API_KEY` presence is the gate.

## Disabling Managed AI without disrupting BYOK

BYOK never reads `SUBQ_API_KEY`; disabling managed does not affect users who
prefer their own stored key.

1. **Per user (immediate):** switch the preference to "Bring Your Own Key" in
   Settings → AI. Managed-preference users get an explicit unavailable state;
   they are never silently switched.
2. **Operator (credential):** revoke or rotate the SubQ key in the SubQ console
   and remove `SUBQ_API_KEY` from the Vercel project, then redeploy. New
   managed requests fail closed with a typed error.
3. **Operator (deployment):** Vercel Instant Rollback to the last known-good
   deployment.

**Why no separate kill-switch flag:** a Vercel environment change requires a
redeploy before an existing deployment sees it, so a flag is not faster or
more independent than removing the key. Adding one would be extra
configuration without extra control. This is the documented decision for
Task 3.

## Request timeout

No explicit SubQ request timeout is set. No other adapter sets one, the chat
route declares no `maxDuration`, and a guessed value could truncate long
streamed answers. The OpenAI SDK default applies; timeout/connection failures
map to `ProviderOutageError` through the shared taxonomy. Revisit once the
deployment's function duration is pinned.

## Production promotion checklist

1. Written Subquadratic authorization for financial data on file (DPA §3.3).
2. Owner authorization for the production change.
3. Owner parity check of `NEXT_PUBLIC_*` values between Preview and
   Production (never paste values into chat).
4. Preview smoke test: login, Spensa chat (managed + BYOK), Settings → AI,
   Privacy Mode masking, MCP approval, notifications.
5. Record the rollback target deployment ID.
6. Promote the verified preview (Vercel → Deployments → Promote to
   Production), or fast-forward `main` and deploy from `main`.
7. Verify aliases (`spenmate.com`, `www`, `app`), then watch logs for 30–60
   minutes and the next hourly cron.
8. Reconcile `main` afterwards; confirm the auto-deploy setting first.

## Rollback

- Vercel Instant Rollback to the recorded deployment (aliases move back, no
  rebuild).
- If `main` was fast-forwarded, revert with a normal commit; never force-push
  `main`.
- No schema rollback is required for Release C (no migrations in the delta).
