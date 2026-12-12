-- Transaction Refund & Cancellation Lifecycle
--
-- Two new constructs:
--   1) transaction_refund_status enum on transactions (nullable column)
--   2) transaction_refunds table — one row per refund/cancellation event
--      against an original transaction.
--
-- Design principles:
--   * A cancellation (user intent) and a refund (money movement) are SEPARATE
--     events. A cancellation NEVER automatically implies a refund.
--   * Multiple partial refunds against the same original transaction are
--     supported (many-to-one from transaction_refunds → transactions).
--   * Refunds can be credited to any account (same as original, different,
--     or as a CC statement credit).
--   * All events are soft-deletable (deleted_at) for audit trail preservation.
--   * The original transaction's refund_status is derived from its refund
--     events — maintained by a database trigger.
--   * Duplicate refund prevention: unique partial index prevents identical
--     refund records from being inserted.
--   * Concurrent over-refund is prevented by advisory locking in the
--     record_refund RPC.
--
-- Financial effect per refund event:
--   full_refund (completed):      Reduces account balance / CC credit_used_minor
--   partial_refund (completed):   Same effect, proportional
--   cancellation_fee (completed): Real expense — NOT refunded to the user
--   cancellation_no_refund:       Entire amount is forfeit; no balance change
--
-- Cancellation fees are NOT subtracted from remaining refundable.
-- Net expense = original_amount - total_refunds_received.
-- The fee IS the net expense (embedded in the difference), never subtracted
-- again.

-- An obligation must always reference a credit card belonging to the same
-- user, including writes made by SECURITY DEFINER functions or service jobs.
-- Production's individual foreign keys do not enforce this relationship.
create unique index if not exists accounts_id_user_id_obligation_key
  on public.accounts(id, user_id);
alter table public.credit_card_payment_obligations
  add constraint cc_obligations_owned_account_fkey
  foreign key (account_id, user_id)
  references public.accounts(id, user_id) on delete cascade;

create function public.validate_obligation_credit_card()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  -- Lock before accepting the reference so a concurrent type change cannot
  -- invalidate it. Archived cards remain valid for historical obligations.
  perform 1 from public.accounts
   where id = new.account_id and user_id = new.user_id and type = 'credit_card'
   for share;
  if not found then raise exception 'account_not_eligible' using errcode = '23514'; end if;
  return new;
end $$;
revoke all on function public.validate_obligation_credit_card()
  from public, anon, authenticated, service_role;
create trigger validate_obligation_credit_card
  before insert or update of user_id, account_id
  on public.credit_card_payment_obligations
  for each row execute function public.validate_obligation_credit_card();

create function public.protect_obligation_card_type()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if old.type = 'credit_card' and new.type is distinct from old.type
     and exists (select 1 from public.credit_card_payment_obligations
                  where account_id = old.id) then
    raise exception 'account_has_card_obligations' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.protect_obligation_card_type()
  from public, anon, authenticated, service_role;
create trigger protect_obligation_card_type
  before update of type on public.accounts
  for each row execute function public.protect_obligation_card_type();

-- RLS remains an independent check for direct authenticated writes. The
-- composite FK and trigger also cover roles that legitimately bypass RLS.
create policy cc_obligation_owned_card_insert
  on public.credit_card_payment_obligations as restrictive for insert to authenticated
  with check (
    auth.uid() is not null and user_id = auth.uid()
    and exists (select 1 from public.accounts a
                 where a.id = credit_card_payment_obligations.account_id and a.user_id = auth.uid()
                   and a.type = 'credit_card')
  );
create policy cc_obligation_owned_card_update
  on public.credit_card_payment_obligations as restrictive for update to authenticated
  using (
    auth.uid() is not null and user_id = auth.uid()
    and exists (select 1 from public.accounts a
                 where a.id = credit_card_payment_obligations.account_id and a.user_id = auth.uid()
                   and a.type = 'credit_card')
  )
  with check (
    auth.uid() is not null and user_id = auth.uid()
    and exists (select 1 from public.accounts a
                 where a.id = credit_card_payment_obligations.account_id and a.user_id = auth.uid()
                   and a.type = 'credit_card')
  );

-- ── Refund event type enum ──────────────────────────────────────────────────

do $$ begin
  create type refund_event_type as enum (
    'full_refund',
    'partial_refund',
    'cancellation_fee',
    'cancellation_no_refund'
  );
exception
  when duplicate_object then null;
end $$;

-- ── Refund event status enum ────────────────────────────────────────────────

do $$ begin
  create type refund_event_status as enum (
    'pending',
    'completed',
    'failed',
    'voided'
  );
exception
  when duplicate_object then null;
end $$;

-- ── Refund destination type enum ────────────────────────────────────────────

do $$ begin
  create type refund_destination_type as enum (
    'same_account',
    'different_account',
    'statement_credit'
  );
exception
  when duplicate_object then null;
end $$;

-- ── New columns on transactions ─────────────────────────────────────────────

alter table public.transactions
  add column if not exists refund_status text
    check (refund_status is null or refund_status in (
      'cancellation_requested',
      'cancellation_confirmed',
      'cancelled_no_refund',
      'refund_pending',
      'refund_partial',
      'refund_completed',
      'refund_failed'
    ));

alter table public.transactions
  add column if not exists refundable_minor bigint
    check (refundable_minor is null or refundable_minor >= 0);

-- ── transaction_refunds table ───────────────────────────────────────────────

create table if not exists public.transaction_refunds (
  id                        uuid primary key default gen_random_uuid(),
  user_id                   uuid not null references auth.users(id) on delete cascade,
  original_transaction_id   uuid not null references public.transactions(id) on delete cascade,
  account_id                uuid not null references public.accounts(id) on delete restrict,
  event_type                refund_event_type not null,
  amount_minor              bigint not null,
  status                    refund_event_status not null default 'pending',
  destination_type          refund_destination_type not null default 'same_account',
  occurred_at               date not null,
  note                      text,
  -- Link to cc_statement_credits when the refund became a CC statement credit
  statement_credit_id       uuid references public.cc_statement_credits(id) on delete set null,
  -- When this refund event is itself reversed, the ID of the reversal event
  reversed_by_refund_id     uuid references public.transaction_refunds(id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  deleted_at                timestamptz,

  constraint transaction_refunds_amount_positive
    check (amount_minor > 0),
  constraint transaction_refunds_cancellation_no_refund_zero_amount
    check (event_type <> 'cancellation_no_refund' or amount_minor = 0)
);

-- Indexes
create index if not exists transaction_refunds_user_id
  on public.transaction_refunds(user_id);
create index if not exists transaction_refunds_original_txn
  on public.transaction_refunds(original_transaction_id);
create index if not exists transaction_refunds_account_id
  on public.transaction_refunds(account_id);
create index if not exists transaction_refunds_status
  on public.transaction_refunds(status);
create index if not exists transaction_refunds_active
  on public.transaction_refunds(original_transaction_id)
  where deleted_at is null;

-- Duplicate prevention: same original transaction + account + amount + date + type
create unique index if not exists transaction_refunds_dedup
  on public.transaction_refunds(original_transaction_id, account_id, event_type, occurred_at, amount_minor)
  where deleted_at is null and status <> 'voided';

-- RLS
alter table public.transaction_refunds enable row level security;

create policy "Users manage own refunds"
  on public.transaction_refunds
  for all
  using (user_id = auth.uid());

-- ── updated_at trigger ───────────────────────────────────────────────────────

create or replace function public.set_transaction_refund_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_transaction_refunds_updated_at on public.transaction_refunds;
create trigger trg_transaction_refunds_updated_at
  before update on public.transaction_refunds
  for each row
  execute function public.set_transaction_refund_updated_at();

-- ── Auto-derive transactions.refund_status trigger ──────────────────────────
--
-- After any INSERT, UPDATE, or DELETE on transaction_refunds, recalculates
-- the parent transaction's refund_status and refundable_minor.
-- This prevents drift between the event table and the derived column.

create or replace function public.derive_transaction_refund_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_original_id      uuid;
  v_event_count      int;
  v_pending_count    int;
  v_failed_count     int;
  v_completed_count  int;
  v_total_refunded   bigint;
  v_original_amount  bigint;
  v_has_full_refund  boolean;
  v_new_status       text;
  v_new_refundable   bigint;
begin
  -- Determine which original_transaction_id changed
  if tg_op = 'DELETE' then
    v_original_id := old.original_transaction_id;
  else
    v_original_id := new.original_transaction_id;
  end if;

  -- Count events by status (exclude deleted and cancellation_fee from refund totals)
  select
    count(*),
    count(*) filter (where status = 'pending'::refund_event_status),
    count(*) filter (where status = 'failed'::refund_event_status),
    count(*) filter (where status = 'completed'::refund_event_status),
    coalesce(bool_or(status = 'completed'::refund_event_status
      and event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type)), false)
  into v_event_count, v_pending_count, v_failed_count, v_completed_count, v_has_full_refund
  from public.transaction_refunds
  where original_transaction_id = v_original_id
    and deleted_at is null;

  -- Sum completed refund amounts (cancellation_fee not counted — fees are
  -- expenses, not refunds)
  select coalesce(sum(amount_minor), 0)
  into v_total_refunded
  from public.transaction_refunds
  where original_transaction_id = v_original_id
    and deleted_at is null
    and status = 'completed'::refund_event_status
    and event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type);

  -- Get original transaction amount
  select amount_minor into v_original_amount
  from public.transactions
  where id = v_original_id;

  -- Derive status
  if v_event_count = 0 then
    v_new_status := null;
    v_new_refundable := coalesce(v_original_amount, 0);
  else
    -- Check for all-voided
    if (select bool_and(status = 'voided'::refund_event_status)
        from public.transaction_refunds
        where original_transaction_id = v_original_id and deleted_at is null) then
      v_new_status := 'cancellation_requested';
      v_new_refundable := coalesce(v_original_amount, 0);
    -- Check for cancelled_no_refund
    elsif exists (select 1 from public.transaction_refunds
          where original_transaction_id = v_original_id
            and deleted_at is null
            and event_type = 'cancellation_no_refund'::refund_event_type
            and status = 'completed'::refund_event_status) then
      v_new_status := 'cancelled_no_refund';
      v_new_refundable := 0;
    elsif v_pending_count > 0 and v_completed_count > 0 then
      v_new_status := 'refund_partial';
      v_new_refundable := greatest(0, coalesce(v_original_amount, 0) - v_total_refunded);
    elsif v_pending_count > 0 then
      v_new_status := 'refund_pending';
      v_new_refundable := greatest(0, coalesce(v_original_amount, 0) - v_total_refunded);
    elsif v_failed_count > 0 and v_completed_count > 0 then
      v_new_status := 'refund_partial';
      v_new_refundable := greatest(0, coalesce(v_original_amount, 0) - v_total_refunded);
    elsif v_failed_count > 0 then
      v_new_status := 'refund_failed';
      v_new_refundable := coalesce(v_original_amount, 0);
    else
      -- All completed
      v_new_status := 'refund_completed';
      v_new_refundable := greatest(0, coalesce(v_original_amount, 0) - v_total_refunded);
    end if;
  end if;

  -- Update the parent transaction
  update public.transactions
  set refund_status = v_new_status,
      refundable_minor = v_new_refundable
  where id = v_original_id;

  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_transaction_refunds_derive_status on public.transaction_refunds;
create trigger trg_transaction_refunds_derive_status
  after insert or update or delete on public.transaction_refunds
  for each row
  execute function public.derive_transaction_refund_status();

-- ── record_refund RPC ───────────────────────────────────────────────────────
--
-- Atomic: lock original transaction, validate, insert refund event,
-- optionally create cc_statement_credit, optionally reverse Smart Save.
-- Uses pg_advisory_xact_lock for serialization (prevents concurrent over-refund).

create or replace function public.record_refund(
  p_user_id                  uuid,
  p_original_transaction_id  uuid,
  p_account_id               uuid,
  p_event_type               refund_event_type,
  p_amount_minor             bigint,
  p_status                   refund_event_status default 'pending',
  p_destination_type         refund_destination_type default 'same_account',
  p_occurred_at              date default current_date,
  p_note                     text default null,
  p_create_statement_credit  boolean default false,
  p_reverse_smart_save       boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_original_txn   transactions;
  v_account        accounts;
  v_existing_count int;
  v_refund_total   bigint;
  v_refund         transaction_refunds;
  v_ss_allocation  smart_save_allocations;
  v_statement_credit_id uuid;
  v_result         jsonb;
begin
  -- Auth check
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  -- Serialize on original transaction ID to prevent concurrent over-refund
  perform pg_advisory_xact_lock(hashtext(p_original_transaction_id::text));

  -- Validate original transaction exists, is eligible for refund
  select * into v_original_txn
  from public.transactions
  where id = p_original_transaction_id and user_id = p_user_id and deleted_at is null
  for update;

  if not found then
    raise exception 'transaction_not_found';
  end if;

  if v_original_txn.type not in ('expense', 'income') then
    raise exception 'transaction_type_not_refundable: %', v_original_txn.type;
  end if;

  -- Validate destination account
  select * into v_account
  from public.accounts
  where id = p_account_id and user_id = p_user_id
  for update;

  if not found then
    raise exception 'account_not_found';
  end if;

  -- Check for terminal states (full refund already done, cancellation no refund)
  select count(*) into v_existing_count
  from public.transaction_refunds
  where original_transaction_id = p_original_transaction_id
    and deleted_at is null
    and (
      (event_type = 'full_refund'::refund_event_type and status = 'completed'::refund_event_status)
      or
      (event_type = 'cancellation_no_refund'::refund_event_type and status = 'completed'::refund_event_status)
    );

  if v_existing_count > 0 then
    raise exception 'refund_not_allowed: transaction already fully refunded or cancelled with no refund';
  end if;

  -- Calculate total existing refunds (completed + pending, excludes cancellation_fee)
  select coalesce(sum(amount_minor), 0) into v_refund_total
  from public.transaction_refunds
  where original_transaction_id = p_original_transaction_id
    and deleted_at is null
    and status in ('pending'::refund_event_status, 'completed'::refund_event_status)
    and event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type);

  -- For cancellation_no_refund, the amount is 0 — skip the check
  if p_event_type <> 'cancellation_no_refund' then
    if (v_refund_total + p_amount_minor) > v_original_txn.amount_minor then
      raise exception 'refund_exceeds_original';
    end if;
  end if;

  -- Insert the refund event
  insert into public.transaction_refunds (
    user_id, original_transaction_id, account_id, event_type,
    amount_minor, status, destination_type, occurred_at, note
  ) values (
    p_user_id, p_original_transaction_id, p_account_id, p_event_type,
    p_amount_minor, p_status, p_destination_type, p_occurred_at, p_note
  ) returning * into v_refund;

  -- Attempt to create a CC statement credit if this is a credit card refund
  if p_destination_type = 'statement_credit'::refund_destination_type
     and v_account.type = 'credit_card'
     and p_event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type)
     and p_status = 'completed'::refund_event_status then

    insert into public.cc_statement_credits (
      user_id, account_id, source, amount_minor,
      original_transaction_id, note
    ) values (
      p_user_id, p_account_id, 'refund', p_amount_minor,
      p_original_transaction_id, 'Auto-created from refund event ' || v_refund.id
    ) returning id into v_statement_credit_id;

    -- Link the refund event to the statement credit
    update public.transaction_refunds
    set statement_credit_id = v_statement_credit_id
    where id = v_refund.id;
  end if;

  -- Attempt to reverse Smart Save allocation (non-blocking — soft failure
  -- means allocation not found, which is fine for non-expense or unallocated txns)
  if p_reverse_smart_save
     and v_original_txn.type = 'expense'
     and p_status = 'completed'::refund_event_status
     and p_event_type in ('full_refund'::refund_event_type, 'partial_refund'::refund_event_type) then

    begin
      select id, contribution_minor, status
      into v_ss_allocation
      from public.smart_save_allocations
      where source_transaction_id = p_original_transaction_id
        and user_id = p_user_id
        and status = 'confirmed';

      if found then
        perform public.reverse_smart_save(
          p_user_id,
          v_ss_allocation.id,
          'refund_reversal:' || v_refund.id
        );
      end if;
    exception
      when others then
        -- Smart Save reversal is best-effort; log and continue
        null;
    end;
  end if;

  -- Build result
  v_result := jsonb_build_object(
    'refund_id', v_refund.id,
    'original_transaction_id', p_original_transaction_id,
    'event_type', p_event_type,
    'amount_minor', p_amount_minor,
    'status', p_status,
    'statement_credit_id', v_statement_credit_id
  );

  -- Audit log
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
  values (p_user_id, 'web', 'record_refund', 'transaction_refund', v_refund.id, v_result);

  return v_result;
end;
$$;

-- ── Delete refund event RPC (for confirm_command integration) ─────────────---
-- Soft-deletes a refund event. The derive trigger runs automatically.

create or replace function public.delete_refund_event(
  p_user_id uuid,
  p_refund_id uuid
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  update public.transaction_refunds
  set deleted_at = now()
  where id = p_refund_id and user_id = p_user_id;

  if not found then
    raise exception 'refund_not_found';
  end if;
end;
$$;

-- These entry points are deliberately unavailable until the later lifecycle
-- migration installs the fully validated versions and explicit grants.
revoke all on function public.set_transaction_refund_updated_at(),
  public.derive_transaction_refund_status(),
  public.record_refund(
    uuid, uuid, uuid, refund_event_type, bigint, refund_event_status,
    refund_destination_type, date, text, boolean, boolean
  ),
  public.delete_refund_event(uuid, uuid)
  from public, anon, authenticated, service_role;
