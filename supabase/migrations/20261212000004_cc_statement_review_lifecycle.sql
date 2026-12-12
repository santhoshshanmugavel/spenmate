-- Draft/review/confirm lifecycle for statement membership.
-- Existing obligations remain confirmed historical statements; new automatic
-- generation creates drafts and only a user confirmation creates an obligation.

alter table public.credit_card_statement_line_items
  alter column occurred_at type timestamptz
  using (occurred_at::timestamp at time zone 'Asia/Kolkata');

create table public.credit_card_statement_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  statement_date date not null,
  period_start date not null,
  period_end date not null,
  due_date date not null,
  next_statement_date date not null,
  status text not null default 'draft' check (status in ('draft', 'review', 'confirmed')),
  obligation_id uuid references public.credit_card_payment_obligations(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_at timestamptz,
  unique (account_id, statement_date)
);

create table public.credit_card_statement_draft_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  draft_id uuid not null references public.credit_card_statement_drafts(id) on delete cascade,
  transaction_id uuid not null,
  merchant text,
  item_name text,
  amount_minor bigint not null,
  occurred_at timestamptz not null,
  category_id uuid,
  review_required boolean not null default false,
  is_billed boolean not null default true,
  carried_forward boolean not null default false,
  created_at timestamptz not null default now(),
  unique (draft_id, transaction_id)
);

create table public.credit_card_statement_classifications (
  transaction_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  merchant text,
  item_name text,
  amount_minor bigint not null,
  occurred_at timestamptz not null,
  category_id uuid,
  status text not null check (status in ('unbilled', 'billed')),
  next_statement_date date,
  assigned_statement_date date,
  obligation_id uuid references public.credit_card_payment_obligations(id),
  updated_at timestamptz not null default now(),
  check (
    (status = 'unbilled' and next_statement_date is not null and assigned_statement_date is null and obligation_id is null)
    or
    (status = 'billed' and next_statement_date is null and assigned_statement_date is not null and obligation_id is not null)
  )
);

alter table public.credit_card_statement_drafts enable row level security;
alter table public.credit_card_statement_draft_items enable row level security;
alter table public.credit_card_statement_classifications enable row level security;

create policy "Users read own credit card statement drafts"
  on public.credit_card_statement_drafts for select using (user_id = auth.uid());
create policy "Users read own credit card statement draft items"
  on public.credit_card_statement_draft_items for select using (user_id = auth.uid());
create policy "Users read own credit card statement classifications"
  on public.credit_card_statement_classifications for select using (user_id = auth.uid());

grant select on public.credit_card_statement_drafts,
  public.credit_card_statement_draft_items,
  public.credit_card_statement_classifications to authenticated, service_role;

create index credit_card_statement_drafts_user_account_date_idx
  on public.credit_card_statement_drafts(user_id, account_id, statement_date desc);
create index credit_card_statement_draft_items_review_idx
  on public.credit_card_statement_draft_items(draft_id, review_required, occurred_at);
create index credit_card_statement_classifications_carry_idx
  on public.credit_card_statement_classifications(user_id, account_id, status, next_statement_date);

create or replace function public.prepare_credit_card_statement(
  p_user_id uuid,
  p_account_id uuid,
  p_statement_date date,
  p_period_start date,
  p_period_end date,
  p_due_date date,
  p_next_statement_date date,
  p_due_review_dates date[] default '{}'
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_draft public.credit_card_statement_drafts;
  v_created boolean := false;
begin
  if auth.role() is distinct from 'service_role'
     and (auth.uid() is null or auth.uid() is distinct from p_user_id) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  perform 1 from public.accounts
   where id = p_account_id and user_id = p_user_id and type = 'credit_card'
   for share;
  if not found then raise exception 'account_not_eligible' using errcode = '42501'; end if;

  -- Do not create a review draft for a statement already represented by the
  -- existing immutable accounting obligation (legacy or previously finalized).
  if exists (
    select 1 from public.credit_card_payment_obligations
     where user_id = p_user_id and account_id = p_account_id
       and statement_date = p_statement_date
  ) then
    return json_build_object('status', 'confirmed', 'created', false);
  end if;

  insert into public.credit_card_statement_drafts(
    user_id, account_id, statement_date, period_start, period_end,
    due_date, next_statement_date
  ) values (
    p_user_id, p_account_id, p_statement_date, p_period_start, p_period_end,
    p_due_date, p_next_statement_date
  )
  on conflict (account_id, statement_date) do nothing
  returning * into v_draft;

  if v_draft.id is not null then
    v_created := true;
  else
    select * into v_draft
      from public.credit_card_statement_drafts
     where account_id = p_account_id
       and statement_date = p_statement_date
       and user_id = p_user_id
     for update;
  end if;

  if v_draft.status = 'confirmed' then
    return json_build_object('draft_id', v_draft.id, 'status', v_draft.status, 'created', false);
  end if;

  -- Transactions before/on the statement date enter review (on-date items are
  -- individually selectable and default Billed). Transactions after it but
  -- before the next cutoff are persisted as Unbilled carry-forward candidates.
  -- Payment due dates never act as an additional statement cutoff.
  insert into public.credit_card_statement_draft_items(
    user_id, draft_id, transaction_id, merchant, item_name, amount_minor,
    occurred_at, category_id, review_required, is_billed, carried_forward
  )
  select p_user_id, v_draft.id, t.id, t.merchant, t.item_name, abs(t.amount_minor),
         t.occurred_at, t.category_id,
         ((t.occurred_at at time zone 'Asia/Kolkata')::date = p_statement_date
           or (t.occurred_at at time zone 'Asia/Kolkata')::date = any(coalesce(p_due_review_dates, '{}'::date[]))),
         ((t.occurred_at at time zone 'Asia/Kolkata')::date <= p_statement_date), false
    from public.transactions t
   where t.user_id = p_user_id
     and t.account_id = p_account_id
     and t.type = 'expense'
     and t.refund_event_id is null
     and t.deleted_at is null
     and (t.occurred_at at time zone 'Asia/Kolkata')::date >= p_period_start
     and (t.occurred_at at time zone 'Asia/Kolkata')::date < p_next_statement_date
     and not exists (
       select 1 from public.credit_card_statement_classifications c
        where c.transaction_id = t.id and c.user_id = p_user_id and c.status = 'billed'
     )
   on conflict (draft_id, transaction_id) do nothing;

  -- Explicitly carried unbilled items are included in the next eligible
  -- statement even if their source date is outside its ordinary cycle range.
  insert into public.credit_card_statement_draft_items(
    user_id, draft_id, transaction_id, merchant, item_name, amount_minor,
    occurred_at, category_id, review_required, is_billed, carried_forward
  )
  select p_user_id, v_draft.id, c.transaction_id, c.merchant, c.item_name,
         c.amount_minor, c.occurred_at, c.category_id, false, true, true
    from public.credit_card_statement_classifications c
   where c.user_id = p_user_id
     and c.account_id = p_account_id
     and c.status = 'unbilled'
     and c.next_statement_date <= p_statement_date
    -- The ordinary-cycle insert above already defaults this line to Billed.
    -- Never update a conflicting draft item here: the user may have changed
    -- its statement-date selection since the previous cron preparation.
    on conflict (draft_id, transaction_id) do nothing;

  update public.credit_card_statement_drafts
     set status = case when status = 'draft' then 'review' else status end,
         updated_at = now()
   where id = v_draft.id;

  return json_build_object(
    'draft_id', v_draft.id,
    'status', 'review',
    'created', v_created
  );
end;
$$;

create or replace function public.update_credit_card_statement_review(
  p_user_id uuid,
  p_draft_id uuid,
  p_selections jsonb
) returns integer
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_draft public.credit_card_statement_drafts;
  v_updated integer;
  v_requested integer;
begin
  if auth.uid() is null or auth.uid() is distinct from p_user_id then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  select * into v_draft
    from public.credit_card_statement_drafts
   where id = p_draft_id and user_id = p_user_id
   for update;
  if not found then raise exception 'draft_not_found' using errcode = 'P0002'; end if;
  if v_draft.status = 'confirmed' then raise exception 'statement_already_confirmed' using errcode = '55000'; end if;

  select count(*) into v_requested from jsonb_array_elements(p_selections);
  update public.credit_card_statement_draft_items i
     set is_billed = (s.value->>'isBilled')::boolean
    from jsonb_array_elements(p_selections) s(value)
   where i.id = (s.value->>'itemId')::uuid
     and i.draft_id = p_draft_id
     and i.user_id = p_user_id
     and i.review_required;
  get diagnostics v_updated = row_count;
  if v_updated <> v_requested then raise exception 'invalid_statement_review_selection' using errcode = '22023'; end if;

  update public.credit_card_statement_drafts
     set status = 'review', updated_at = now()
   where id = p_draft_id and status = 'draft';
  return v_updated;
end;
$$;

create or replace function public.finalize_credit_card_statement(
  p_user_id uuid,
  p_draft_id uuid
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_draft public.credit_card_statement_drafts;
  v_obligation json;
  v_obligation_id uuid;
  v_snapshot_id uuid;
  v_total bigint;
  v_count integer;
begin
  if auth.uid() is null or auth.uid() is distinct from p_user_id then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  select * into v_draft
    from public.credit_card_statement_drafts
   where id = p_draft_id and user_id = p_user_id
   for update;
  if not found then raise exception 'draft_not_found' using errcode = 'P0002'; end if;
  if v_draft.status = 'confirmed' then
    return json_build_object('obligation_id', v_draft.obligation_id, 'status', 'confirmed', 'duplicate', true);
  end if;
  if v_draft.status <> 'review' then raise exception 'statement_not_in_review' using errcode = '55000'; end if;

  -- Serialize membership checks with every other statement finalizer and card
  -- transfer allocator. upsert_cc_obligation uses this same lock; taking it
  -- before checking classifications prevents two overlapping drafts from
  -- both billing the same transaction after racing through the check.
  perform pg_advisory_xact_lock(hashtext(v_draft.account_id::text));

  if exists (
    select 1 from public.credit_card_statement_draft_items i
    join public.credit_card_statement_classifications c on c.transaction_id = i.transaction_id
    where i.draft_id = p_draft_id and i.is_billed and c.user_id = p_user_id and c.status = 'billed'
  ) then raise exception 'transaction_already_billed' using errcode = '23505'; end if;

  select coalesce(sum(i.amount_minor), 0), count(*)
    into v_total, v_count
    from public.credit_card_statement_draft_items i
   where i.draft_id = p_draft_id and i.is_billed;

  v_obligation := public.upsert_cc_obligation(
    p_user_id, v_draft.account_id, v_draft.statement_date,
    v_draft.period_start, v_draft.period_end, v_total, v_draft.due_date
  );
  -- Preparation refuses already-existing obligations. If another path races
  -- between prepare and confirm, the frozen obligation must not be paired
  -- with this draft's potentially different transaction snapshot.
  if coalesce((v_obligation->>'is_new')::boolean, false) is not true then
    raise exception 'statement_obligation_already_exists' using errcode = '23505';
  end if;
  if (v_obligation->>'statement_balance_minor')::bigint is distinct from v_total then
    raise exception 'statement_obligation_amount_mismatch' using errcode = '23514';
  end if;
  v_obligation_id := (v_obligation->>'id')::uuid;

  insert into public.credit_card_statement_snapshots(user_id, account_id, obligation_id, transaction_count)
  values (p_user_id, v_draft.account_id, v_obligation_id, v_count)
  on conflict (obligation_id) do nothing
  returning id into v_snapshot_id;

  if v_snapshot_id is null then
    select id into v_snapshot_id from public.credit_card_statement_snapshots
     where obligation_id = v_obligation_id and user_id = p_user_id;
  else
    insert into public.credit_card_statement_line_items(
      user_id, snapshot_id, transaction_id, merchant, item_name,
      amount_minor, occurred_at, category_id
    )
    select p_user_id, v_snapshot_id, i.transaction_id, i.merchant, i.item_name,
           i.amount_minor, i.occurred_at, i.category_id
      from public.credit_card_statement_draft_items i
     where i.draft_id = p_draft_id and i.is_billed
     order by i.occurred_at, i.transaction_id;
  end if;

  insert into public.credit_card_statement_classifications(
    transaction_id, user_id, account_id, merchant, item_name, amount_minor,
    occurred_at, category_id, status, assigned_statement_date, obligation_id
  )
  select i.transaction_id, p_user_id, v_draft.account_id, i.merchant, i.item_name,
         i.amount_minor, i.occurred_at, i.category_id, 'billed',
         v_draft.statement_date, v_obligation_id
    from public.credit_card_statement_draft_items i
   where i.draft_id = p_draft_id and i.is_billed
  on conflict (transaction_id) do update
    set status = 'billed', next_statement_date = null,
        assigned_statement_date = excluded.assigned_statement_date,
        obligation_id = excluded.obligation_id, updated_at = now()
  where credit_card_statement_classifications.user_id = p_user_id
    and credit_card_statement_classifications.status = 'unbilled';

  -- A later cycle may already have been prepared by cron. Carry explicit
  -- Unbilled choices into its earliest still-editable draft immediately.
  insert into public.credit_card_statement_draft_items(
    user_id, draft_id, transaction_id, merchant, item_name, amount_minor,
    occurred_at, category_id, review_required, is_billed, carried_forward
  )
  select p_user_id, next_draft.id, i.transaction_id, i.merchant, i.item_name,
         i.amount_minor, i.occurred_at, i.category_id, false, true, true
    from public.credit_card_statement_draft_items i
    cross join lateral (
      select d.id
        from public.credit_card_statement_drafts d
       where d.user_id = p_user_id and d.account_id = v_draft.account_id
         and d.status <> 'confirmed'
         and d.statement_date >= v_draft.next_statement_date
       order by d.statement_date
       limit 1
    ) next_draft
   where i.draft_id = p_draft_id and not i.is_billed
  -- A draft may already contain this transaction and a saved review choice.
  -- Preserve it; newly inserted carry-forward rows default to Billed.
  on conflict (draft_id, transaction_id) do nothing;

  insert into public.credit_card_statement_classifications(
    transaction_id, user_id, account_id, merchant, item_name, amount_minor,
    occurred_at, category_id, status, next_statement_date
  )
  select i.transaction_id, p_user_id, v_draft.account_id, i.merchant, i.item_name,
         i.amount_minor, i.occurred_at, i.category_id, 'unbilled',
         v_draft.next_statement_date
    from public.credit_card_statement_draft_items i
   where i.draft_id = p_draft_id and not i.is_billed
  on conflict (transaction_id) do update
    set status = 'unbilled', next_statement_date = excluded.next_statement_date,
        assigned_statement_date = null, obligation_id = null, updated_at = now()
  where credit_card_statement_classifications.user_id = p_user_id
    and credit_card_statement_classifications.status = 'unbilled';

  update public.credit_card_statement_drafts
     set status = 'confirmed', obligation_id = v_obligation_id,
         confirmed_at = now(), updated_at = now()
   where id = p_draft_id;

  return json_build_object(
    'obligation_id', v_obligation_id, 'snapshot_id', v_snapshot_id,
    'status', 'confirmed', 'duplicate', false, 'statement_balance_minor', v_total
  );
end;
$$;

revoke all on function public.prepare_credit_card_statement(uuid, uuid, date, date, date, date, date, date[]) from public, anon;
revoke all on function public.update_credit_card_statement_review(uuid, uuid, jsonb) from public, anon;
revoke all on function public.finalize_credit_card_statement(uuid, uuid) from public, anon;
grant execute on function public.prepare_credit_card_statement(uuid, uuid, date, date, date, date, date, date[]) to authenticated, service_role;
grant execute on function public.update_credit_card_statement_review(uuid, uuid, jsonb) to authenticated;
grant execute on function public.finalize_credit_card_statement(uuid, uuid) to authenticated;

comment on table public.credit_card_statement_drafts is
  'User-reviewable Draft -> Review -> Confirmed statement lifecycle; cron preparation is idempotent.';
comment on table public.credit_card_statement_classifications is
  'One durable Billed/Unbilled classification per transaction, including carry-forward destination.';

-- Rollback note: dropping review tables loses unconfirmed choices and carry-forward state.
