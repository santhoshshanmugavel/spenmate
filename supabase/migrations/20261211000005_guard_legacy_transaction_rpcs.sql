-- Preserve the legacy RPC behavior for ordinary transactions, but prevent
-- callers from bypassing the item/refund-aware atomic RPCs. The original
-- implementations remain private and are invoked only by these wrappers.
alter function public.update_transaction(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor)
  rename to update_transaction_legacy_itemized_guarded;
alter function public.delete_transaction(uuid, uuid, audit_actor)
  rename to delete_transaction_legacy_itemized_guarded;

revoke all on function public.update_transaction_legacy_itemized_guarded(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor)
  from public, anon, authenticated, service_role;
revoke all on function public.delete_transaction_legacy_itemized_guarded(uuid, uuid, audit_actor)
  from public, anon, authenticated, service_role;

create function public.update_transaction(
  p_user_id uuid, p_transaction_id uuid, p_account_id uuid, p_amount_minor bigint,
  p_category_id uuid, p_occurred_at timestamptz, p_item_name text default null,
  p_merchant text default null, p_description text default null,
  p_actor audit_actor default 'web'
) returns public.transactions
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_txn public.transactions;
begin
  if auth.uid() is distinct from p_user_id and current_setting('role', true) <> 'service_role' then
    raise exception 'not_authorized';
  end if;
  select * into v_txn from public.transactions
    where id = p_transaction_id and user_id = p_user_id and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  if v_txn.is_itemized or v_txn.refund_of_item_id is not null then
    raise exception 'itemized_transaction_requires_specialized_rpc';
  end if;
  return public.update_transaction_legacy_itemized_guarded(
    p_user_id, p_transaction_id, p_account_id, p_amount_minor, p_category_id,
    p_occurred_at, p_item_name, p_merchant, p_description, p_actor
  );
end;
$$;

create function public.delete_transaction(
  p_user_id uuid, p_transaction_id uuid, p_actor audit_actor default 'web'
) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_txn public.transactions;
begin
  if auth.uid() is distinct from p_user_id and current_setting('role', true) <> 'service_role' then
    raise exception 'not_authorized';
  end if;
  select * into v_txn from public.transactions
    where id = p_transaction_id and user_id = p_user_id and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  if v_txn.is_itemized or v_txn.refund_of_item_id is not null then
    raise exception 'itemized_transaction_requires_specialized_rpc';
  end if;
  perform public.delete_transaction_legacy_itemized_guarded(p_user_id, p_transaction_id, p_actor);
end;
$$;

revoke execute on function public.update_transaction(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor) from public, anon;
grant execute on function public.update_transaction(uuid, uuid, uuid, bigint, uuid, timestamptz, text, text, text, audit_actor) to authenticated, service_role;
revoke execute on function public.delete_transaction(uuid, uuid, audit_actor) from public, anon;
grant execute on function public.delete_transaction(uuid, uuid, audit_actor) to authenticated, service_role;
