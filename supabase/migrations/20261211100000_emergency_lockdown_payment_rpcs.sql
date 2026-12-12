-- Emergency forward-only lockdown for the eight payment SECURITY DEFINER RPCs
-- found executable by anon in the existing production project.
--
-- No backfill or financial-row DML. Existing data is validated before adding
-- the ownership FK. A failure rolls this migration transaction back; inspect
-- the failure and fix forward rather than marking the version applied.
--
-- Operational order: apply this migration alone first, verify the ACL/guards,
-- then re-run the separately reviewed feature-batch dry-run.

-- Bind obligation account ownership in the schema. The trigger below adds
-- account-type validation. Existing violations intentionally stop this DDL.
create unique index if not exists accounts_id_user_id_emergency_key
  on public.accounts(id, user_id);
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname='cc_obligations_owned_account_emergency_fkey'
      and conrelid='public.credit_card_payment_obligations'::regclass
  ) then
alter table public.credit_card_payment_obligations
  add constraint cc_obligations_owned_account_emergency_fkey
  foreign key (account_id, user_id)
  references public.accounts(id, user_id) on delete cascade;
  end if;
end $$;

create function public.validate_obligation_owned_credit_card()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  perform 1 from public.accounts
   where id = new.account_id and user_id = new.user_id and type = 'credit_card'
   for share;
  if not found then raise exception 'account_not_eligible' using errcode = '23514'; end if;
  return new;
end $$;
revoke all on function public.validate_obligation_owned_credit_card()
  from public, anon, authenticated, service_role;
create trigger validate_obligation_owned_credit_card
  before insert or update of user_id, account_id
  on public.credit_card_payment_obligations
  for each row execute function public.validate_obligation_owned_credit_card();

create function public.prevent_obligation_card_type_change()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if old.type = 'credit_card' and new.type is distinct from old.type
     and exists (select 1 from public.credit_card_payment_obligations where account_id = old.id) then
    raise exception 'account_has_card_obligations' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.prevent_obligation_card_type_change()
  from public, anon, authenticated, service_role;
create trigger prevent_obligation_card_type_change
  before update of type on public.accounts
  for each row execute function public.prevent_obligation_card_type_change();

create policy cc_obligation_owner_insert_emergency
  on public.credit_card_payment_obligations as restrictive for insert to authenticated
  with check (
    auth.uid() is not null and user_id = auth.uid()
    and exists (select 1 from public.accounts a
      where a.id = credit_card_payment_obligations.account_id
        and a.user_id = auth.uid() and a.type = 'credit_card')
  );
create policy cc_obligation_owner_update_emergency
  on public.credit_card_payment_obligations as restrictive for update to authenticated
  using (
    auth.uid() is not null and user_id = auth.uid()
    and exists (select 1 from public.accounts a
      where a.id = credit_card_payment_obligations.account_id
        and a.user_id = auth.uid() and a.type = 'credit_card')
  )
  with check (
    auth.uid() is not null and user_id = auth.uid()
    and exists (select 1 from public.accounts a
      where a.id = credit_card_payment_obligations.account_id
        and a.user_id = auth.uid() and a.type = 'credit_card')
  );

-- Keep the legacy public function name/signature for authenticated app calls,
-- but remove anonymous and PUBLIC execution. The internal allocation body is
-- renamed so only the guarded transfer wrapper can call it.
alter function public.allocate_cc_transfer(p_user_id uuid, p_transaction_id uuid) rename to allocate_cc_transfer_emergency_impl;
alter function public.allocate_cc_transfer_emergency_impl(p_user_id uuid, p_transaction_id uuid)
  set search_path = public, pg_temp;
revoke all on function public.allocate_cc_transfer_emergency_impl(p_user_id uuid, p_transaction_id uuid)
  from public, anon, authenticated, service_role;
create function public.allocate_cc_transfer(p_user_id uuid, p_transaction_id uuid)
returns json language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  return public.allocate_cc_transfer_internal(p_user_id, p_transaction_id);
end $$;

-- Replace the internal drain helper with an owner-checked implementation.
-- It is callable by another SECURITY DEFINER function as its owner only.
create or replace function public.drain_advance_pool_to_obligation(
  p_user_id uuid, p_account_id uuid, p_obligation_id uuid
) returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_obligation public.credit_card_payment_obligations;
  v_pool record;
  v_drain bigint;
  v_total bigint := 0;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  perform 1 from public.accounts
   where id=p_account_id and user_id=p_user_id and type='credit_card' for share;
  if not found then raise exception 'account_not_eligible'; end if;
  select * into v_obligation from public.credit_card_payment_obligations
   where id=p_obligation_id and user_id=p_user_id and account_id=p_account_id for update;
  if not found then return 0; end if;
  for v_pool in select * from public.cc_advance_pool
    where user_id=p_user_id and account_id=p_account_id and status='available' and remaining_minor>0
    order by created_at for update
  loop
    v_drain := least(v_pool.remaining_minor,
      public.statement_remaining_payable_minor(v_obligation.id)-v_total);
    if v_drain <= 0 then exit; end if;
    insert into public.credit_card_payment_links
      (user_id,obligation_id,transaction_id,amount_applied_minor,pool_id,source)
    values (p_user_id,p_obligation_id,v_pool.transaction_id,v_drain,v_pool.id,'advance_pool');
    update public.cc_advance_pool set remaining_minor=remaining_minor-v_drain,
      status=case when remaining_minor-v_drain=0 then 'fully_allocated' else 'available' end,
      updated_at=now() where id=v_pool.id;
    v_total := v_total+v_drain;
  end loop;
  if v_total>0 then
    update public.credit_card_payment_obligations
       set paid_minor=paid_minor+v_total,
           status=case when public.statement_remaining_payable_minor(id,paid_minor+v_total)=0
             then 'paid' else 'partial' end,
           updated_at=now()
     where id=p_obligation_id;
  end if;
  return v_total;
end $$;

create or replace function public.mark_obligation_paid_externally(
  p_user_id uuid, p_obligation_id uuid, p_note text default 'Marked paid externally by user'
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_obligation public.credit_card_payment_obligations;
  v_remaining bigint;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  select * into v_obligation from public.credit_card_payment_obligations
   where id=p_obligation_id and user_id=p_user_id for update;
  if not found then return jsonb_build_object('ok',false,'reason','Obligation not found.'); end if;
  v_remaining:=public.statement_remaining_payable_minor(v_obligation.id);
  if v_remaining<=0 then return jsonb_build_object('ok',true); end if;
  insert into public.cc_reconciliation_adjustments(
    user_id,account_id,obligation_id,amount_minor,adjustment_type,source_evidence,note
  ) values(
    p_user_id,v_obligation.account_id,p_obligation_id,v_remaining,
    'balance_correction','user_confirmed',p_note
  ) on conflict (obligation_id) where source_evidence='user_confirmed' do nothing;
  return jsonb_build_object('ok',true);
end $$;

-- Revoke inherited/default grants first. Grant only authenticated user
-- commands; service_role gets no direct access to these seven RPCs.
revoke all on function public.allocate_cc_transfer(p_user_id uuid, p_transaction_id uuid),
  public.apply_payment_to_obligation(uuid,uuid,uuid),
  public.drain_advance_pool_to_obligation(uuid,uuid,uuid),
  public.mark_obligation_paid_externally(uuid,uuid,text),
  public.pay_specific_obligation(uuid,uuid,uuid),
  public.reverse_payment_allocation(uuid,uuid),
  public.reverse_payment_allocation_v2(uuid,uuid),
  public.upsert_cc_obligation(uuid,uuid,date,date,date,bigint,date)
  from public,anon,authenticated,service_role;
grant execute on function public.allocate_cc_transfer(p_user_id uuid, p_transaction_id uuid),
  public.apply_payment_to_obligation(uuid,uuid,uuid),
  public.mark_obligation_paid_externally(uuid,uuid,text),
  public.pay_specific_obligation(uuid,uuid,uuid),
  public.reverse_payment_allocation(uuid,uuid),
  public.reverse_payment_allocation_v2(uuid,uuid),
  public.upsert_cc_obligation(uuid,uuid,date,date,date,bigint,date)
  to authenticated;

-- Service-role webhooks/cron use this wrapper only for already owner-scoped
-- deletion work. MCP confirmation runs transfer within its approved atomic RPC.
alter function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor)
  rename to transfer_emergency_impl;
alter function public.transfer_emergency_impl(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor)
  set search_path=public,pg_temp;
revoke all on function public.transfer_emergency_impl(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor)
  from public,anon,authenticated,service_role;
create function public.transfer(
  p_user_id uuid,p_from_account_id uuid,p_to_account_id uuid,p_amount_minor bigint,
  p_occurred_at timestamptz,p_description text default null,p_actor audit_actor default 'web'
) returns table(from_leg transactions,to_leg transactions)
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_result record;
begin
  if p_user_id is null then raise exception 'not_authorized'; end if;
  if auth.uid() is not null and p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  begin
    select * into strict v_result from public.transfer_emergency_impl(
      p_user_id,p_from_account_id,p_to_account_id,p_amount_minor,p_occurred_at,p_description,p_actor
    );
    perform public.allocate_cc_transfer_emergency_impl(p_user_id,(v_result.to_leg).id);
  exception when others then
    raise;
  end;
  return query select v_result.from_leg,v_result.to_leg;
end $$;

-- Deletion reversal remains atomic. Service role may invoke this only with an
-- explicit owner id; the wrapped pre-existing deleter rechecks it from rows.
alter function public.delete_transaction(uuid,uuid,audit_actor)
  rename to delete_transaction_emergency_impl;
alter function public.delete_transaction_emergency_impl(uuid,uuid,audit_actor)
  set search_path=public,pg_temp;
revoke all on function public.delete_transaction_emergency_impl(uuid,uuid,audit_actor)
  from public,anon,authenticated,service_role;
create function public.delete_transaction(
  p_user_id uuid,p_transaction_id uuid,p_actor audit_actor default 'web'
) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if p_user_id is null then raise exception 'not_authorized'; end if;
  if auth.uid() is not null and p_user_id is distinct from auth.uid() then raise exception 'not_authorized'; end if;
  if auth.uid() is null then
    if current_setting('role',true) is distinct from 'service_role' then
      raise exception 'not_authorized';
    end if;
    -- Trusted service-role caller supplied an explicit owner id; scope the
    -- transaction-local identity to that owner so callee ownership guards hold.
    perform set_config('request.jwt.claim.sub',p_user_id::text,true);
  end if;
  perform public.delete_transaction_emergency_impl(p_user_id,p_transaction_id,p_actor);
  if current_setting('role',true)='service_role' then
    perform set_config('request.jwt.claim.sub','',true);
  end if;
end $$;

revoke all on function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor),
  public.delete_transaction(uuid,uuid,audit_actor) from public,anon,authenticated,service_role;
grant execute on function public.transfer(uuid,uuid,uuid,bigint,timestamptz,text,audit_actor),
  public.delete_transaction(uuid,uuid,audit_actor) to authenticated,service_role;
