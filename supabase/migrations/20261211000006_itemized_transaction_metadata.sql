-- Explicit Data API grants for installations with automatic exposure disabled.
grant select on public.transaction_items to authenticated, service_role;

-- Keep existing Plan assignment and merchant linking usable for purchases.
-- Only metadata may change through the authenticated table interface.
create policy "update own itemized transaction metadata" on public.transactions
  for update to authenticated
  using (user_id = auth.uid() and is_itemized and deleted_at is null)
  with check (
    user_id = auth.uid() and is_itemized and deleted_at is null
    and (plan_id is null or exists (
      select 1 from public.financial_plans p where p.id = plan_id and p.user_id = auth.uid()
    ))
    and (plan_item_id is null or exists (
      select 1 from public.financial_plan_items pi where pi.id = plan_item_id and pi.user_id = auth.uid()
    ))
    and (merchant_identity_id is null or exists (
      select 1 from public.merchants m where m.id = merchant_identity_id
        and (m.user_id is null or m.user_id = auth.uid())
    ))
  );

create function public.guard_itemized_transaction_metadata()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated' and old.is_itemized
    and (to_jsonb(old) - array['plan_id', 'plan_item_id', 'merchant_identity_id', 'updated_at'])
      is distinct from (to_jsonb(new) - array['plan_id', 'plan_item_id', 'merchant_identity_id', 'updated_at'])
  then
    raise insufficient_privilege using message = 'itemized_transaction_requires_specialized_rpc';
  end if;
  return new;
end;
$$;

create trigger guard_itemized_transaction_metadata
  before update on public.transactions
  for each row execute function public.guard_itemized_transaction_metadata();
