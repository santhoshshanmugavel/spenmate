-- Gmail candidate lifecycle — PostgREST client roles lose direct write access
-- to public.gmail_financial_candidates.
--
-- The table was created (20260904000001_gmail_ingestion.sql) under Supabase's
-- default table privileges, which grant ALL to anon, authenticated and
-- service_role. RLS only scopes ROWS by user_id = auth.uid(); it does not limit
-- which COLUMNS a row owner may change, and it does not apply to TRUNCATE.
-- With those privileges a signed-in user could write their own candidate
-- directly through PostgREST and:
--
--   * set review_status = 'accepted' without calling accept_gmail_candidate_atomic
--     (and without a transaction),
--   * set created_transaction_id to any transaction id,
--   * reset an accepted candidate to 'pending' and have the acceptance RPC
--     create a SECOND transaction for the same candidate,
--   * edit direction, normalized_amount_minor, currency, date, merchant,
--     account/category suggestions after extraction,
--   * reopen a rejected candidate,
--   * INSERT a fabricated 'accepted' candidate,
--   * TRUNCATE the whole table (RLS does not apply to TRUNCATE).
--
-- No legitimate application write uses the authenticated role. Every candidate
-- write runs server-side with the service-role client:
--   insertGmailCandidateIfAbsent / updatePendingGmailCandidate /
--   resolvePendingGmailCandidate (packages/domain/infra/src/gmailFinancialCandidatesRepo.ts),
--   purgePendingGmailCandidates (gmailConnectionsRepo.ts),
-- or inside the SECURITY DEFINER function public.accept_gmail_candidate_atomic()
-- (EXECUTE for authenticated + service_role; owner postgres).
--
-- Authenticated users only READ their own candidates under RLS (for example
-- listGmailDerivedTransactionIds uses the RLS-scoped client).
--
-- Change: remove every table privilege from PUBLIC, anon and authenticated, and
-- grant back only SELECT to authenticated. service_role keeps its privileges
-- (server only; never exposed to the browser). RLS policies stay unchanged as
-- defence in depth; with no UPDATE/INSERT grant on authenticated they are inert
-- for those commands.
--
-- Rollback: `grant all on table public.gmail_financial_candidates to anon, authenticated;`
-- — NOT recommended: it restores direct lifecycle forgery.

revoke all on table public.gmail_financial_candidates from public, anon, authenticated;

grant select on table public.gmail_financial_candidates to authenticated;

comment on table public.gmail_financial_candidates is
  'Gmail-extracted financial candidates. Rows are written only by the service-role server path (sync/review/purge) and accept_gmail_candidate_atomic(); authenticated users have SELECT on their own RLS-scoped rows only.';
