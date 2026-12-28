-- Spenmate -- Gmail sync per-message attempt tracking (liveness hardening).
--
-- ROOT CAUSE (AppSec finding, confirmed by Data Engineer as a liveness bug,
-- not a data-corruption risk): syncGmailMessages() computes the scan result
-- (including the history cursor to persist) BEFORE running the extraction
-- pass, and only persists that cursor in finish(), which runs AFTER the
-- extraction pass returns. The extraction pass processes up to 200 message
-- ids in one loop; each iteration's try/catch only catches THROWN
-- exceptions. A message that merely stalls (never throws, never resolves --
-- e.g. a synchronous catastrophic-backtracking regex, or any other future
-- slow-path cause) is never caught. If the hosting platform's hard
-- execution-duration limit kills the whole invocation while stuck on that
-- one message, finish() never runs, the cursor never advances, and the next
-- scheduled sync re-lists and re-hits the exact same message -- indefinitely,
-- until a human intervenes. This table is the durable, per-message
-- checkpoint that breaks that self-perpetuating loop WITHOUT depending on
-- the batch's finish() ever succeeding.
--
-- DESIGN:
--  - `attempts` is incremented and written BEFORE each attempt begins (see
--    gmailSyncMessageAttemptsRepo.ts beginGmailSyncMessageAttempt), not only
--    after an outcome is known. A silent hang that gets killed mid-attempt
--    still durably consumes one attempt, so after GMAIL_SYNC_MESSAGE_MAX_
--    ATTEMPTS (3, application-layer constant in gmailSync.ts) such kills,
--    the NEXT run detects the exhausted budget (status still 'in_progress'
--    or 'failed' at the cap) and quarantines the message WITHOUT attempting
--    it again -- this is what restores liveness even for a cause that never
--    throws.
--  - A row only exists while a message has failed/stalled at least once. A
--    message that succeeds (or is correctly skipped as non-financial) never
--    gets a row, or has its row deleted on success -- this table is not a
--    full processing log, only a retry/quarantine ledger.
--  - `consecutive_rate_limit_aborts` is a second, independent counter added
--    after this table's initial design, once AppSec and QA confirmed a
--    persistently rate-limited (or auth-revoked) message could otherwise
--    abort-and-revert forever with zero resolution path, permanently
--    blocking every message listed after it in the same batch. See the
--    column comment below and gmailSync.ts's per-message catch block.
--  - Does NOT change the cursor-correctness invariants documented at the top
--    of gmailSync.ts: "a cursor never advances past data that was not fully
--    enumerated." This table advances independently of the cursor and of
--    finish(); it does not move the cursor itself. A fully history-based
--    per-message cursor was considered and rejected: Gmail's history API
--    cursor is a single linear position, not a per-message pointer, so
--    advancing it past an individual still-processing message id would mean
--    advancing it past data that was not (yet) fully enumerated, directly
--    violating the documented invariant. This table is the alternative
--    durable-checkpoint mechanism that invariant's own comment anticipates.
--
-- Single-writer-per-user (serialized by the existing gmail_connections sync
-- lease, acquireGmailSyncLock), so -- like the sync lease columns themselves
-- (20261220000008_gmail_sync_lease.sql) -- plain service-role-scoped
-- UPDATE/INSERT/DELETE is sufficient; no SKIP LOCKED/claim-token worker
-- protocol is needed here (unlike the cross-user smart_save_outbox queue).
--
-- Privacy (mirrors gmail_financial_candidates' own stated guarantees, see
-- gmailCandidates.ts and packages/domain/core/src/gmailEmail): this table
-- NEVER stores raw email body/subject content, OTPs or full card numbers.
-- `sender_domain` is domain-only (e.g. "hdfcbank.com"), exactly like
-- gmail_financial_candidates.sender. `last_error_detail` is deliberately
-- never the thrown error's raw message -- extraction-stage errors are
-- raised from code that closes over the raw message body, so an error
-- string could inadvertently embed a body fragment; only a closed-set
-- category and the error's constructor name (e.g. "TypeError") are kept.
--
-- Created with RLS enabled and NO policies (default-deny for every role),
-- plus an explicit privilege revoke, from day one -- avoiding the follow-up
-- grants-fix migrations gmail_connections and gmail_financial_candidates
-- each needed after 20260825043727_role_grants.sql's default-privilege
-- grant to `authenticated` silently applied to them too.
--
-- Also redefines delete_own_account() (see the dedicated section at the end
-- of this file) to delete from this table before `delete from auth.users` --
-- its user_id FK below has no ON DELETE action (Postgres default NO ACTION),
-- the same gap already fixed twice before for other tables
-- (20261128000001, 20261130000004). Closing it in this same migration means
-- the table is never deployed in a state that could break account deletion,
-- rather than waiting to rediscover the bug a third time after Gmail sync
-- is enabled.
--
-- Rollback: drop table if exists public.gmail_sync_message_attempts;
--           alter table gmail_connections drop column if exists messages_quarantined_last_sync;
--           -- restore delete_own_account() to the body in
--           -- 20261130000004_smart_save_account_lifecycle.sql (re-run that
--           -- file's CREATE OR REPLACE FUNCTION statement unchanged).
--
-- NOT APPLIED as part of this change -- Docker/local Supabase was
-- unresponsive for the entirety of this engagement, so this migration has
-- been written carefully by inspection against the existing schema and
-- grant patterns, but has not been run against any database, local or
-- production. Apply and verify locally (including regenerating
-- packages/domain/infra/src/generated/database.types.ts from the real
-- schema) before relying on it.

create table if not exists public.gmail_sync_message_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  gmail_message_id text not null,
  -- Provenance only, never body/subject content -- see comment above.
  gmail_thread_id text,
  sender_domain text,
  -- Incremented BEFORE each attempt begins (durable pre-commit). Never
  -- decremented except by revertGmailSyncMessageAttemptBegin() undoing a
  -- pre-commit for an attempt that failed for an environmental reason
  -- (a Gmail connection-level auth failure mid-run) rather than a property
  -- of this message.
  attempts integer not null default 0,
  -- Separate, independent counter/cap from `attempts` (AppSec Bug A fix):
  -- a Gmail rate limit is environmental, so it never spends `attempts`
  -- budget either (see recordGmailSyncMessageRateLimitAbort) -- but without
  -- its own bound, a message that is ALWAYS the first to hit a 429 (either
  -- genuine persistent rate limiting or a future bug misclassifying some
  -- other error as GmailRateLimitError) could revert-and-abort forever with
  -- zero resolution path, permanently blocking every message listed after
  -- it. Reset to 0 on any non-rate-limit outcome (success deletes the row
  -- entirely; an ordinary failure resets it via recordGmailSyncMessageAttemptFailure)
  -- so it only ever counts truly CONSECUTIVE rate-limit aborts.
  consecutive_rate_limit_aborts integer not null default 0,
  status text not null default 'in_progress'
    check (status in ('in_progress', 'failed', 'quarantined')),
  -- Closed set, e.g. 'metadata_fetch_error' | 'body_fetch_error' |
  -- 'extraction_error' | 'attempt_budget_exhausted_without_result'.
  last_error_category text,
  -- The failed attempt's error constructor name only (e.g. "TypeError").
  -- Deliberately never the raw error message -- see comment above.
  last_error_detail text,
  first_attempt_at timestamptz not null default now(),
  last_attempt_at timestamptz not null default now(),
  -- Set only when status = 'quarantined'. Drives the "N messages
  -- quarantined" visibility distinct from "N candidates found".
  quarantined_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint gmail_sync_message_attempts_user_message_key unique (user_id, gmail_message_id)
);

-- `quarantined_at desc` is part of the index (not just `(user_id, status)`)
-- because listQuarantinedGmailSyncMessageAttempts filters on both columns
-- AND orders by quarantined_at desc -- without it Postgres would still
-- need a separate sort step after the index scan. Low-traffic ops path
-- (dormant feature, manual-inspection-only), but free to get right now.
create index if not exists gmail_sync_message_attempts_user_status_idx
  on public.gmail_sync_message_attempts (user_id, status, quarantined_at desc);

create trigger set_updated_at before update on public.gmail_sync_message_attempts
  for each row execute function set_updated_at();

alter table public.gmail_sync_message_attempts enable row level security;
-- No policies for any role: this is an internal retry/quarantine ledger,
-- never read or written by the authenticated client. Service-role bypasses
-- RLS for the sync executor and for the documented manual
-- replay/inspection path (listQuarantinedGmailSyncMessageAttempts,
-- requeueGmailSyncMessageAttempt in gmailSyncMessageAttemptsRepo.ts).

revoke all on table public.gmail_sync_message_attempts from public, anon, authenticated;

comment on table public.gmail_sync_message_attempts is
  'Durable per-message retry/quarantine ledger for Gmail sync extraction (dormant feature, not wired into any route/cron). Service-role only; no authenticated access. Never stores raw email body/subject content.';

-- ============================================================
-- gmail_connections.messages_quarantined_last_sync
-- ============================================================
-- Mirrors candidates_found_last_sync (20260904000001_gmail_ingestion.sql):
-- same sync-run visibility pattern, written by the same finish()/
-- releaseGmailSyncLock() call, distinct from candidatesFound per the
-- requirement that quarantine counts never be buried in a log line only.
alter table public.gmail_connections
  add column if not exists messages_quarantined_last_sync integer;

comment on column public.gmail_connections.messages_quarantined_last_sync is
  'Count of messages quarantined (dead-lettered after repeated failed/stalled attempts) in the most recent sync run. Distinct from candidates_found_last_sync.';

grant select (
  messages_quarantined_last_sync
) on public.gmail_connections to authenticated;

-- ============================================================
-- delete_own_account() -- close the NO ACTION FK gap for this table
-- ============================================================
-- gmail_sync_message_attempts.user_id above is `references auth.users(id)`
-- with no ON DELETE action (Postgres default NO ACTION, same as
-- gmail_financial_candidates and gmail_connections). Left unaddressed, the
-- first user who both (a) has a row here -- only possible once Gmail sync
-- is enabled -- and (b) calls deleteAccountAction would hit an unhandled
-- foreign_key_violation on this function's `delete from auth.users`,
-- surfacing only as "Couldn't delete your account. Try again or contact
-- support." This is the exact bug class already fixed twice before for
-- earlier tables (20261128000001_fix_account_deletion_smart_save.sql,
-- then 20261130000004_smart_save_account_lifecycle.sql for
-- smart_save_config_accounts) -- bundled into this migration (matching
-- the precedent both of those set: one file, one coherent root cause)
-- rather than a separate migration, so the table can never reach any
-- database in a state that could break account deletion.
--
-- Body below is 20261130000004_smart_save_account_lifecycle.sql's
-- delete_own_account() verbatim (the current definition -- no later
-- migration redefines it) plus exactly one new DELETE, placed next to
-- gmail_connections since both are gated by the same single-writer sync
-- lease. Kept in that migration's own formatting/casing rather than
-- reformatting to this file's lowercase style, to minimize transcription
-- risk in a SECURITY DEFINER function this engagement cannot execute to
-- verify (Docker/local Supabase unresponsive throughout).
CREATE OR REPLACE FUNCTION public.delete_own_account(p_user_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  -- Activate account-deletion gate so smart_save_events_immutable allows DELETE.
  PERFORM set_config('spencare.account_deletion', 'true', true);

  -- 1. ai_messages must precede ai_conversations
  DELETE FROM ai_messages
    WHERE conversation_id IN (
      SELECT id FROM ai_conversations WHERE user_id = p_user_id
    );

  -- 2. Break the circular FK pair so both sides can be deleted independently
  UPDATE transactions     SET bill_prediction_id      = null WHERE user_id = p_user_id;
  UPDATE bill_predictions SET matched_transaction_id  = null WHERE user_id = p_user_id;

  -- 3. planned_commitment_occurrences refs transactions.id (NO ACTION)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'planned_commitment_occurrences'
  ) THEN
    DELETE FROM planned_commitment_occurrences WHERE user_id = p_user_id;
  END IF;

  -- 4. Smart Save tables -- local-only; guarded for production
  --    Order: config_accounts (explicit, before CASCADE fires) → outbox → events
  --           → allocations/exclusions → configs → pools
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'smart_save_outbox'
  ) THEN
    -- smart_save_config_accounts: explicit delete before configs CASCADE fires.
    IF EXISTS (
      SELECT FROM pg_tables
      WHERE schemaname = 'public' AND tablename = 'smart_save_config_accounts'
    ) THEN
      DELETE FROM smart_save_config_accounts
       WHERE config_id IN (
         SELECT id FROM smart_save_configs WHERE user_id = p_user_id
       );
    END IF;

    DELETE FROM smart_save_outbox      WHERE user_id = p_user_id;
    DELETE FROM smart_save_events      WHERE user_id = p_user_id;
    DELETE FROM smart_save_allocations WHERE user_id = p_user_id;
    DELETE FROM smart_save_exclusions  WHERE user_id = p_user_id;
    DELETE FROM smart_save_configs     WHERE user_id = p_user_id;
    DELETE FROM smart_save_pools       WHERE user_id = p_user_id;
  END IF;

  -- 5. Standard Phase 20 tables
  DELETE FROM bill_predictions           WHERE user_id = p_user_id;
  DELETE FROM import_staged_transactions WHERE user_id = p_user_id;
  DELETE FROM gmail_financial_candidates WHERE user_id = p_user_id;
  DELETE FROM transactions               WHERE user_id = p_user_id;

  -- 6. EPFO tables (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'epfo_reconciliation_matches'
  ) THEN
    DELETE FROM epfo_reconciliation_matches WHERE user_id = p_user_id;
    DELETE FROM epfo_withdrawal_plans       WHERE user_id = p_user_id;
    DELETE FROM epfo_ledger_entries         WHERE user_id = p_user_id;
    DELETE FROM epfo_employments            WHERE user_id = p_user_id;
    DELETE FROM epfo_contribution_profiles  WHERE user_id = p_user_id;
  END IF;

  -- 7. ai_conversations, import_batches
  DELETE FROM ai_conversations WHERE user_id = p_user_id;
  DELETE FROM import_batches   WHERE user_id = p_user_id;

  -- 8. financial_plan_* (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'financial_plan_items'
  ) THEN
    DELETE FROM financial_plan_items       WHERE user_id = p_user_id;
    DELETE FROM financial_plan_goals       WHERE user_id = p_user_id;
    DELETE FROM financial_plan_commitments WHERE user_id = p_user_id;
    DELETE FROM financial_plan_accounts    WHERE user_id = p_user_id;
    DELETE FROM financial_plans            WHERE user_id = p_user_id;
  END IF;

  -- 9. planned_commitments (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'planned_commitments'
  ) THEN
    DELETE FROM planned_commitments WHERE user_id = p_user_id;
  END IF;

  -- 10. loans (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'loans'
  ) THEN
    DELETE FROM loans WHERE user_id = p_user_id;
  END IF;

  -- 11. oauth_authorization_codes (production-only)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'oauth_authorization_codes'
  ) THEN
    DELETE FROM oauth_authorization_codes WHERE user_id = p_user_id;
  END IF;

  -- 12. credit_card_payment_sources (production-only) -- RESTRICT on accounts(id)
  IF EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public' AND tablename = 'credit_card_payment_sources'
  ) THEN
    DELETE FROM credit_card_payment_sources
      WHERE payment_account_id IN (
        SELECT id FROM accounts WHERE user_id = p_user_id
      );
  END IF;

  -- 13. Phase 20 remainder
  DELETE FROM bill_definitions           WHERE user_id = p_user_id;
  DELETE FROM goals                      WHERE user_id = p_user_id;
  DELETE FROM budgets                    WHERE user_id = p_user_id;
  DELETE FROM mcp_sessions               WHERE user_id = p_user_id;
  DELETE FROM pending_confirmations      WHERE user_id = p_user_id;
  DELETE FROM ai_provider_credentials   WHERE user_id = p_user_id;
  -- gmail_sync_message_attempts: new in this migration. Shares its
  -- single-writer sync lease with gmail_connections (see this file's own
  -- header comment), so deleted alongside it.
  DELETE FROM gmail_sync_message_attempts WHERE user_id = p_user_id;
  DELETE FROM gmail_connections          WHERE user_id = p_user_id;
  DELETE FROM notifications              WHERE user_id = p_user_id;
  DELETE FROM audit_log                  WHERE user_id = p_user_id;
  DELETE FROM accounts                   WHERE user_id = p_user_id;
  DELETE FROM categories                 WHERE user_id = p_user_id;
  DELETE FROM security_settings          WHERE user_id = p_user_id;
  DELETE FROM profiles                   WHERE user_id = p_user_id;

  -- 14. Cascade-delete auth.users row (invalidates sessions; CASCADE tables auto-cleaned).
  DELETE FROM auth.users WHERE id = p_user_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_own_account(uuid) FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.delete_own_account(uuid) TO authenticated;
