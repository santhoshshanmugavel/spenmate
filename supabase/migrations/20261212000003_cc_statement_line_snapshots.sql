-- Persist the transaction membership of each statement. The parent row is
-- present even for a zero-transaction statement, making empty snapshots
-- immutable too. A SECURITY DEFINER routine reads only the account and ledger
-- rows owned by the statement's user.
create table public.credit_card_statement_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  obligation_id uuid not null unique references public.credit_card_payment_obligations(id) on delete cascade,
  transaction_count integer not null default 0 check (transaction_count >= 0),
  generated_at timestamptz not null default now(),
  constraint cc_statement_snapshots_obligation_user_unique unique (obligation_id, user_id)
);

create table public.credit_card_statement_line_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  snapshot_id uuid not null references public.credit_card_statement_snapshots(id) on delete cascade,
  transaction_id uuid not null,
  merchant text,
  item_name text,
  amount_minor bigint not null,
  occurred_at date not null,
  category_id uuid,
  created_at timestamptz not null default now(),
  constraint cc_statement_line_items_snapshot_transaction_unique unique (snapshot_id, transaction_id)
);

alter table public.credit_card_statement_snapshots enable row level security;
alter table public.credit_card_statement_line_items enable row level security;

create policy "Users read own credit card statement snapshots"
  on public.credit_card_statement_snapshots for select using (user_id = auth.uid());
create policy "Users read own credit card statement lines"
  on public.credit_card_statement_line_items for select using (user_id = auth.uid());

grant select on public.credit_card_statement_snapshots,
  public.credit_card_statement_line_items to authenticated, service_role;

create index credit_card_statement_snapshots_user_account_idx
  on public.credit_card_statement_snapshots(user_id, account_id, generated_at desc);
create index credit_card_statement_line_items_snapshot_idx
  on public.credit_card_statement_line_items(snapshot_id, occurred_at desc);

create or replace function public.snapshot_credit_card_statement(
  p_user_id uuid,
  p_obligation_id uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_obligation public.credit_card_payment_obligations;
  v_snapshot_id uuid;
  v_count integer;
begin
  if auth.role() is distinct from 'service_role'
     and (auth.uid() is null or p_user_id is distinct from auth.uid()) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  select * into v_obligation
    from public.credit_card_payment_obligations
   where id = p_obligation_id
     and user_id = p_user_id
   for share;
  if not found then raise exception 'obligation_not_found' using errcode = 'P0002'; end if;

  perform 1 from public.accounts
   where id = v_obligation.account_id
     and user_id = p_user_id
     and type = 'credit_card'
   for share;
  if not found then raise exception 'account_not_eligible' using errcode = '42501'; end if;

  insert into public.credit_card_statement_snapshots(user_id, account_id, obligation_id)
  values (p_user_id, v_obligation.account_id, v_obligation.id)
  on conflict (obligation_id) do nothing
  returning id into v_snapshot_id;

  if v_snapshot_id is null then
    select id, transaction_count into v_snapshot_id, v_count
      from public.credit_card_statement_snapshots
     where obligation_id = v_obligation.id
       and user_id = p_user_id;
    return json_build_object('snapshot_id', v_snapshot_id, 'transaction_count', v_count, 'created', false);
  end if;

  insert into public.credit_card_statement_line_items(
    user_id, snapshot_id, transaction_id, merchant, item_name,
    amount_minor, occurred_at, category_id
  )
  select
    p_user_id,
    v_snapshot_id,
    t.id,
    t.merchant,
    t.item_name,
    abs(t.amount_minor),
    (t.occurred_at at time zone 'Asia/Kolkata')::date,
    t.category_id
  from public.transactions t
  where t.user_id = p_user_id
    and t.account_id = v_obligation.account_id
    and t.type = 'expense'
    and t.refund_event_id is null
    and t.deleted_at is null
    and (t.occurred_at at time zone 'Asia/Kolkata')::date >= v_obligation.period_start
    and (t.occurred_at at time zone 'Asia/Kolkata')::date <= v_obligation.period_end
  order by t.occurred_at desc, t.id;

  get diagnostics v_count = row_count;
  update public.credit_card_statement_snapshots
     set transaction_count = v_count
   where id = v_snapshot_id;

  return json_build_object('snapshot_id', v_snapshot_id, 'transaction_count', v_count, 'created', true);
end;
$$;

revoke all on function public.snapshot_credit_card_statement(uuid, uuid) from public, anon;
grant execute on function public.snapshot_credit_card_statement(uuid, uuid) to authenticated, service_role;

comment on table public.credit_card_statement_snapshots is
  'Write-once per-obligation marker for the immutable set of statement transaction lines, including empty statements.';
comment on table public.credit_card_statement_line_items is
  'Immutable transaction presentation snapshot; source rows may later be edited or deleted without changing statement history.';

-- Rollback note: dropping these tables discards saved statement membership.
