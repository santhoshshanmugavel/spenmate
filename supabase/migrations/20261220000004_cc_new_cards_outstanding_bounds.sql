-- C4 remediation: bound the user-asserted opening outstanding when a shared
-- facility is created with new physical cards.
--
-- The opening outstanding is a user assertion (entered in the wizard), not
-- bank-verified, ledger-derived or statement-reconciled evidence. It is stored
-- in accounts.credit_used_minor, which get_credit_card_accounting reads as card
-- debt and utilization (Net Worth liability). A bigint column accepts values a
-- JavaScript caller cannot represent exactly, so the database boundary must
-- enforce the same safe-integer bound as the application.
--
-- Enforced per card:
--   * digits only (rejects fractions, signs, exponents and whitespace cleanly
--     instead of a cast error),
--   * 0 <= value <= 9007199254740991 (2^53-1, Number.MAX_SAFE_INTEGER).
--
-- No clamping: an outstanding greater than the shared credit limit is a valid
-- debt position and is preserved in full. The accounting already reports the
-- full debt, zero available credit and utilization capped at 100 for the
-- relationship; the UI warns explicitly.
--
-- Fail-closed string surgery: asserts exactly one match of the reviewed source.
--
-- Rollback: restore create_cc_relationship_with_new_cards from 20261215000006.

do $migration$
declare
  v_def text;
  v_snippet text := 'v_out := coalesce((v_card->>''outstandingMinor'')::bigint, 0);
    if v_out < 0 then
      raise exception ''invalid_outstanding'';
    end if;';
  v_repl text := 'if (v_card->>''outstandingMinor'') is not null
       and (v_card->>''outstandingMinor'') !~ ''^[0-9]+$'' then
      raise exception ''invalid_outstanding'';
    end if;
    v_out := coalesce((v_card->>''outstandingMinor'')::bigint, 0);
    if v_out < 0 or v_out > 9007199254740991 then
      raise exception ''invalid_outstanding'';
    end if;';
  v_count int;
begin
  v_def := pg_get_functiondef('public.create_cc_relationship_with_new_cards(uuid,text,bigint,text,jsonb,uuid)'::regprocedure);
  v_count := (length(v_def) - length(replace(v_def, v_snippet, ''))) / length(v_snippet);
  if v_count <> 1 then
    raise exception 'create_cc_relationship_with_new_cards: expected exactly 1 outstanding source, found %', v_count;
  end if;
  execute replace(v_def, v_snippet, v_repl);
end $migration$;
