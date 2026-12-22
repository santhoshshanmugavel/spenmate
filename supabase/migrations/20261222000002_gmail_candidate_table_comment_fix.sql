-- Follow-up to 20261222000001 — correct the gmail_financial_candidates table
-- comment (comment only; no privilege or behaviour change).
--
-- The 000001 comment said rows are written "only" by the service-role server
-- path and accept_gmail_candidate_atomic(). Two other SECURITY DEFINER routines
-- also touch rows:
--   * delete_own_account() (EXECUTE authenticated, service_role) deletes the
--     user's candidates when the user deletes their account — intended;
--   * the legacy confirm_command_pre_refund() helper (reached from
--     confirm_command via confirm_command_pre_settlement) still contains an
--     'acceptGmailCandidate' branch, but it references columns that no longer
--     exist on this table (status, reviewed_at, parsed_amount, email_date,
--     merchant_name) and fails with SQLSTATE 42703 before writing anything.
--     Verified in a rolled-back transaction as authenticated: the candidate
--     stayed pending and no transaction was created.
--
-- Corrected comment only; privileges remain as revoked/granted by 000001.

comment on table public.gmail_financial_candidates is
  'Gmail-extracted financial candidates. Rows are written (insert/update/delete) by the server-only service-role client (sync, review transitions, disconnect purge) and by SECURITY DEFINER routines: accept_gmail_candidate_atomic() for acceptance, delete_own_account() for account deletion, and the legacy confirm_command_pre_refund() branch, which fails with 42703 before writing because it references removed columns. authenticated users have SELECT on their own RLS-scoped rows only.';
