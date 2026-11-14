-- Phase 7D.6: Deprecate force_mark_cc_obligation_paid at the DB layer.
--
-- forceMarkCreditCardObligationPaid bypassed the allocation engine by setting
-- paid_minor = statement_balance_minor without a cc_payment_links row.
-- This breaks the reversal cascade, audit trail, and remaining_due formula.
--
-- New path: create a cc_reconciliation_adjustment with
--   source_evidence = 'user_confirmed'
-- which is included in remaining_due via the application query layer.
--
-- This function raises an error so any caller that wasn't updated to
-- use the new path fails loudly instead of silently corrupting the ledger.

create or replace function force_mark_cc_obligation_paid(
  p_user_id       uuid,
  p_obligation_id uuid
) returns json
language plpgsql security definer
set search_path = public
as $$
begin
  raise exception
    'force_mark_cc_obligation_paid is deprecated. '
    'Use cc_reconciliation_adjustments with source_evidence=''user_confirmed'' instead. '
    'See Phase 7D.6 migration notes.';
end;
$$;

-- If the old function had a different signature, cover the common overloads.
-- The TypeScript caller passes (user_id, obligation_id) so one signature is enough.

grant execute on function force_mark_cc_obligation_paid(uuid, uuid) to authenticated;
