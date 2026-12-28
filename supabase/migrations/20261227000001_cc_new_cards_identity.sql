-- Add per-card institution/last4 identity validation and storage to
-- create_cc_relationship_with_new_cards(), ahead of the (separately
-- tracked, currently unapplied) enforce_account_identity_contract trigger
-- from 20261226000001. Once that trigger is applied, every INSERT into
-- public.accounts for a bank/credit_card row must carry a valid
-- institution/last4 or the row is rejected -- including every card this
-- RPC creates. Today the RPC never reads or stores either column, so every
-- call would start failing 100% of the time the moment that trigger goes
-- live. This migration is a precondition for that trigger ever being safe
-- to apply; it does not itself apply or depend on that trigger existing.
--
-- Validation rule (byte-for-byte the same rule already enforced by
-- enforce_account_identity_contract() and confirm_command_pre_refund's
-- createAccount branch in 20261226000001, and by institutionSchema /
-- last4Schema in packages/validation/src/accounts.ts):
--   institution: not null, btrim length between 1 and 100 (stored exactly
--     as supplied -- not trimmed -- matching confirm_command_pre_refund's
--     own convention of validating trimmed length while storing the raw
--     value).
--   last4: not null, matches ^[0-9]{4}$ (exactly 4 ASCII digits, no
--     leading/trailing whitespace, no coercion to a number -- leading
--     zeroes such as '0012' are preserved as text).
-- Distinct error codes per field (invalid_card_institution /
-- invalid_card_last4) so the server action can map each to a specific
-- user-facing message, matching the existing per-card error convention
-- (invalid_card_name / invalid_outstanding / invalid_statement_day /
-- invalid_due_day / invalid_due_relationship).
--
-- TS-side contract (coordinated with the parallel Backend Engineer task
-- adding these fields to the p_cards array): each card element gains
-- camelCase `institution: string` / `last4: string`, the same convention
-- as the existing `outstandingMinor` / `statementCloseDay` fields.
--
-- Placement and atomicity: both checks are added inside the existing
-- per-card loop, immediately after the existing name-trim/validation
-- block and before the outstandingMinor check, using the exact same
-- `raise exception` pattern already used for every other per-card check.
-- The function has no exception handling anywhere, so any raise inside the
-- loop still rolls back the entire call -- the relationship row, every
-- card already inserted earlier in the same loop iteration, and every
-- membership row. No SAVEPOINT or other transaction-control change is
-- added; none is needed. This is exercised by
-- supabase/tests/cc_new_cards_identity.sql (test I6) and remains exercised
-- by the existing NEW3/NEW5f/T13/T14 assertions in
-- cc_shared_limit_ownership.sql, which this migration does not touch.
--
-- Ownership check order: create_cc_relationship_with_new_cards's existing
-- `auth.uid() is distinct from p_user_id ... raise exception
-- 'not_authorized'` check runs unconditionally before the per-card loop --
-- i.e. strictly before, and independent of, the new institution/last4
-- validation. A cross-user call is rejected on that check alone even when
-- every card carries fully valid institution/last4 (test I7); neither
-- check can be used to bypass the other.
--
-- Everything else in the function -- the relationship name/limit/currency
-- checks, the optional payment-source ownership/type/currency validation,
-- the outstandingMinor/statement/due-day/due-relationship checks, the
-- two-card minimum, and the audit_log insert -- is untouched by this
-- migration; it is not reproduced or re-typed here. Verification method:
-- fail-closed string surgery against the live function body
-- (pg_get_functiondef), following the exact technique already used by
-- 20261220000004_cc_new_cards_outstanding_bounds.sql -- each of the three
-- edits below asserts it finds EXACTLY ONE match of the reviewed source
-- snippet in the current live definition before replacing it, and raises
-- (aborting the migration) otherwise. This was chosen over a full
-- hand-reconstructed CREATE OR REPLACE because Docker/local Supabase was
-- unreachable while authoring this migration (confirmed by one health
-- check; see the engagement notes), so pg_get_functiondef could not be run
-- to verify a hand-typed full body is byte-accurate. String surgery
-- instead verifies itself against whatever the live body actually is at
-- apply time, so an incorrect reconstruction aborts the migration instead
-- of silently installing a wrong body. The three snippets below were
-- reconstructed by layering 20261215000006 (original body) with
-- 20261220000004's own documented before/after snippet -- the only prior
-- change to this function's body; 20261220000002 changed only EXECUTE
-- grants, not the body.
--
-- Grants: this migration does not touch EXECUTE privileges. The function's
-- signature (uuid,text,bigint,text,jsonb,uuid) is unchanged -- CREATE OR
-- REPLACE FUNCTION preserves the existing ACL when the signature does not
-- change, so the authenticated/service_role EXECUTE grants from
-- 20261220000002 continue to apply unchanged, and PUBLIC/anon remain
-- revoked. There is no other layer between a direct authenticated rpc()
-- call and this function, so the two checks added here are the actual
-- security boundary against a malformed or malicious direct call, not a
-- defense-in-depth nicety.
--
-- Rollback: restore create_cc_relationship_with_new_cards from the
-- 20261220000004 lineage (drop the institution/last4 reads, the two new
-- validation blocks and the two new insert columns/values). Postgres does
-- not version function bodies, so the prior definition must be restored
-- from source control, not from this comment.

do $migration$
declare
  v_def text;
  v_count int;

  v_snippet_decl text := '  v_source public.accounts;
begin';
  v_repl_decl text := '  v_source public.accounts;
  v_institution text;
  v_last4       text;
begin';

  v_snippet_name text := '    v_name := trim(coalesce(v_card->>''name'', ''''));
    if v_name = '''' or length(v_name) > 80 then
      raise exception ''invalid_card_name'';
    end if;';
  v_repl_name text := '    v_name := trim(coalesce(v_card->>''name'', ''''));
    if v_name = '''' or length(v_name) > 80 then
      raise exception ''invalid_card_name'';
    end if;
    v_institution := v_card->>''institution'';
    if v_institution is null
       or length(btrim(v_institution)) = 0
       or length(btrim(v_institution)) > 100
    then
      raise exception ''invalid_card_institution'';
    end if;
    v_last4 := v_card->>''last4'';
    if v_last4 is null or v_last4 !~ ''^[0-9]{4}$'' then
      raise exception ''invalid_card_last4'';
    end if;';

  v_snippet_insert text := '    insert into public.accounts (
      user_id, type, name, currency, balance_minor,
      credit_limit_minor, credit_used_minor,
      statement_close_day, payment_due_day, due_date_relationship
    ) values (
      p_user_id, ''credit_card'', v_name, upper(trim(p_currency)), 0,
      null, v_out,
      v_close, v_due, v_reln
    ) returning id into v_acc;';
  v_repl_insert text := '    insert into public.accounts (
      user_id, type, name, currency, balance_minor,
      credit_limit_minor, credit_used_minor,
      statement_close_day, payment_due_day, due_date_relationship,
      institution, last4
    ) values (
      p_user_id, ''credit_card'', v_name, upper(trim(p_currency)), 0,
      null, v_out,
      v_close, v_due, v_reln,
      v_institution, v_last4
    ) returning id into v_acc;';
begin
  v_def := pg_get_functiondef('public.create_cc_relationship_with_new_cards(uuid,text,bigint,text,jsonb,uuid)'::regprocedure);

  v_count := (length(v_def) - length(replace(v_def, v_snippet_decl, ''))) / length(v_snippet_decl);
  if v_count <> 1 then
    raise exception 'create_cc_relationship_with_new_cards: expected exactly 1 declare-block anchor, found %', v_count;
  end if;
  v_def := replace(v_def, v_snippet_decl, v_repl_decl);

  v_count := (length(v_def) - length(replace(v_def, v_snippet_name, ''))) / length(v_snippet_name);
  if v_count <> 1 then
    raise exception 'create_cc_relationship_with_new_cards: expected exactly 1 card-name validation block, found %', v_count;
  end if;
  v_def := replace(v_def, v_snippet_name, v_repl_name);

  v_count := (length(v_def) - length(replace(v_def, v_snippet_insert, ''))) / length(v_snippet_insert);
  if v_count <> 1 then
    raise exception 'create_cc_relationship_with_new_cards: expected exactly 1 accounts insert statement, found %', v_count;
  end if;
  v_def := replace(v_def, v_snippet_insert, v_repl_insert);

  execute v_def;
end $migration$;
