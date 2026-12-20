-- C5 remediation: restrict correct_account_balance to bank and cash accounts only.
--
-- Problem: the RPC currently allows the 'epfo' type, writing directly to
-- accounts.balance_minor. EPFO Net Worth is ledger-derived
-- (get_credit_card_accounting reads epfo_ledger_entries via getEpfoBalance).
-- Using the generic correction on an EPFO account updates balance_minor
-- but not the ledger, creating a silent divergence between the displayed
-- balance and the Net Worth figure.
--
-- Fix: remove 'epfo' from the type allowlist. EPFO corrections must go
-- through correct_epfo_balance, which writes an ADJUSTMENT entry to
-- epfo_ledger_entries — the authoritative source for EPFO Net Worth.
--
-- Bank and cash accounts are unaffected; they remain eligible.
-- Investment, credit_card, and epfo accounts all have dedicated RPCs.
--
-- Fail-closed surgery: asserts exactly one match of the reviewed source.
--
-- Rollback: restore correct_account_balance from 20261215000002.

do $migration$
declare
  v_def      text;
  v_old_type text := $s$  IF v_account.type NOT IN ('bank', 'cash', 'epfo') THEN
    RAISE EXCEPTION 'account_type_not_eligible — balance correction is only valid for bank, cash, and epfo accounts';$s$;
  v_new_type text := $s$  IF v_account.type NOT IN ('bank', 'cash') THEN
    RAISE EXCEPTION 'account_type_not_eligible — balance correction is only valid for bank and cash accounts';$s$;
  v_count    int;
begin
  v_def := pg_get_functiondef('public.correct_account_balance(uuid,uuid,bigint,audit_actor)'::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_old_type, ''))) / length(v_old_type);
  if v_count <> 1 then
    raise exception 'correct_account_balance: expected exactly 1 epfo allowlist source, found %', v_count;
  end if;
  execute replace(v_def, v_old_type, v_new_type);
end $migration$;
