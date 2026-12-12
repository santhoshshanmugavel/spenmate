-- Stage 2.4: expose one RLS-scoped projection for signed legacy card
-- positions. The ledger column remains compatible with historical rows:
--   credit_used_minor > 0 = debt
--   credit_used_minor < 0 = net issuer credit
-- The advance pool is separate provenance; the residual negative position is
-- therefore refund-derived issuer credit.
create or replace function public.get_credit_card_accounting(p_user_id uuid, p_account_id uuid)
returns table(
  account_id uuid,
  credit_used_signed_minor bigint,
  credit_limit_minor bigint,
  cash_advance_pool_minor bigint,
  card_debt_minor bigint,
  issuer_credit_balance_minor bigint,
  available_credit_minor bigint,
  utilization_percent numeric
)
language sql stable security definer set search_path = public, pg_temp as $$
  with account_row as (
    select id, credit_used_minor, credit_limit_minor
      from accounts
     where id = p_account_id
       and user_id = p_user_id
       and (auth.uid() = p_user_id or auth.role() = 'service_role')
       and type = 'credit_card'
  ),
  advance as (
    select coalesce(sum(remaining_minor), 0)::bigint as amount
      from cc_advance_pool
     where account_id = p_account_id
       and user_id = p_user_id
       and status = 'available'
       and remaining_minor > 0
  )
  select
    a.id,
    coalesce(a.credit_used_minor, 0),
    coalesce(a.credit_limit_minor, 0),
    v.amount,
    greatest(0::bigint, coalesce(a.credit_used_minor, 0)),
    greatest(0::bigint, -coalesce(a.credit_used_minor, 0) - v.amount),
    greatest(0::bigint, coalesce(a.credit_limit_minor, 0) - greatest(0::bigint, coalesce(a.credit_used_minor, 0))),
    case
      when coalesce(a.credit_limit_minor, 0) <= 0 then 0::numeric
      else least(
        100::numeric,
        greatest(
          0::numeric,
          100::numeric * greatest(0::bigint, coalesce(a.credit_used_minor, 0))
            / a.credit_limit_minor
        )
      )
    end
  from account_row a cross join advance v
$$;

revoke all on function public.get_credit_card_accounting(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_credit_card_accounting(uuid, uuid)
  to authenticated, service_role;
