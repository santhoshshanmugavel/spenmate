-- Keep direct authenticated writes from stripping itemization/refund markers
-- or deleting these financial events without their balance-aware RPCs.
-- Legacy transaction policies retain their existing behavior.
drop policy "update own transactions" on public.transactions;
create policy "update own transactions" on public.transactions for update
  using (
    user_id = auth.uid()
    and not is_itemized
    and refund_of_item_id is null
  )
  with check (
    user_id = auth.uid()
    and not is_itemized
    and refund_of_item_id is null
    and (plan_id is null or exists (
      select 1 from public.financial_plans p where p.id = plan_id and p.user_id = auth.uid()
    ))
    and (plan_item_id is null or exists (
      select 1 from public.financial_plan_items pi where pi.id = plan_item_id and pi.user_id = auth.uid()
    ))
  );

drop policy "delete own transactions" on public.transactions;
create policy "delete own transactions" on public.transactions for delete
  using (
    user_id = auth.uid()
    and not is_itemized
    and refund_of_item_id is null
  );
