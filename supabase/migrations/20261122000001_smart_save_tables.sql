-- Phase MP13 — Smart Save database foundation.
--
-- Six tables implementing the VIRTUAL reservation model:
--   smart_save_configs      — per (user_id, currency) config, versioned via JSONB tiers
--   smart_save_pools        — per (user_id, currency) pool accounting state
--   smart_save_allocations  — per-transaction allocation record (config snapshot preserved)
--   smart_save_events       — append-only event ledger (idempotency_key unique)
--   smart_save_outbox       — async notification/processing queue
--   smart_save_exclusions   — user-specified per-transaction exclusions
--
-- Invariants enforced at DB level:
--   * One config per (user_id, currency).
--   * One pool per (user_id, currency).
--   * One allocation per source transaction.
--   * released_minor + reversed_minor never exceed captured_minor (pool never negative confirmed).
--   * pending_cc is tracked separately; it never reduces confirmed reservation.
--   * Events are append-only (no UPDATE or DELETE).
--   * No account balance mutation occurs here; this is a purely virtual reservation layer.
--
-- Serialization model:
--   Smart Save capture RPCs acquire a row-level lock (SELECT ... FOR UPDATE) on the pool
--   row before writing. This is the single serialization point for all pool writers.
--   Smart Save NEVER modifies accounts.balance_minor, so it does NOT need to coordinate
--   with Goals (SELECT FOR UPDATE on goal+account) or CC (pg_advisory_xact_lock on account).
--   Cross-service advisory lock gap (MP12 B1) does NOT apply to Smart Save.

-- ============================================================
-- smart_save_configs
-- ============================================================
create table if not exists public.smart_save_configs (
  id                        uuid          primary key default gen_random_uuid(),
  user_id                   uuid          not null references auth.users(id) on delete cascade,
  currency                  char(3)       not null check (currency ~ '^[A-Z]{3}$'),
  exclusion_threshold_minor bigint        not null check (exclusion_threshold_minor >= 0),
  tiers                     jsonb         not null,
  is_enabled                boolean       not null default true,
  created_at                timestamptz   not null default now(),
  updated_at                timestamptz   not null default now(),
  constraint smart_save_configs_user_currency_key unique (user_id, currency)
);

create index if not exists smart_save_configs_user_id_idx
  on public.smart_save_configs (user_id);

alter table public.smart_save_configs enable row level security;

create policy "Users manage own smart save configs"
  on public.smart_save_configs
  for all
  using (user_id = auth.uid());

create trigger set_updated_at
  before update on public.smart_save_configs
  for each row execute function set_updated_at();

-- ============================================================
-- smart_save_pools
-- ============================================================
create table if not exists public.smart_save_pools (
  id                     uuid        primary key default gen_random_uuid(),
  user_id                uuid        not null references auth.users(id) on delete cascade,
  currency               char(3)     not null check (currency ~ '^[A-Z]{3}$'),
  total_captured_minor   bigint      not null default 0 check (total_captured_minor >= 0),
  total_pending_cc_minor bigint      not null default 0 check (total_pending_cc_minor >= 0),
  total_released_minor   bigint      not null default 0 check (total_released_minor >= 0),
  total_reversed_minor   bigint      not null default 0 check (total_reversed_minor >= 0),
  -- confirmed reservation = captured - released - reversed; must not go negative.
  -- These two constraints together guarantee calculateConfirmedReservation() >= 0.
  constraint pool_released_le_captured
    check (total_released_minor <= total_captured_minor),
  constraint pool_reversed_le_net
    check (total_reversed_minor <= total_captured_minor - total_released_minor),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint smart_save_pools_user_currency_key unique (user_id, currency)
);

create index if not exists smart_save_pools_user_id_idx
  on public.smart_save_pools (user_id);

alter table public.smart_save_pools enable row level security;

create policy "Users manage own smart save pools"
  on public.smart_save_pools
  for all
  using (user_id = auth.uid());

create trigger set_updated_at
  before update on public.smart_save_pools
  for each row execute function set_updated_at();

-- ============================================================
-- smart_save_allocations
-- ============================================================
create table if not exists public.smart_save_allocations (
  id                    uuid        primary key default gen_random_uuid(),
  user_id               uuid        not null references auth.users(id) on delete cascade,
  currency              char(3)     not null check (currency ~ '^[A-Z]{3}$'),
  source_transaction_id uuid        not null references public.transactions(id),
  contribution_minor    bigint      not null check (contribution_minor > 0),
  config_snapshot       jsonb       not null,
  status                text        not null check (status in ('confirmed','pending_cc','released','reversed')),
  captured_at           timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  -- One allocation per source transaction — an excluded transaction must have
  -- a smart_save_exclusions row instead, not a zero-amount allocation.
  constraint smart_save_allocations_txn_key unique (source_transaction_id)
);

create index if not exists smart_save_allocations_user_id_idx
  on public.smart_save_allocations (user_id);
create index if not exists smart_save_allocations_user_currency_status_idx
  on public.smart_save_allocations (user_id, currency, status);
create index if not exists smart_save_allocations_source_txn_idx
  on public.smart_save_allocations (source_transaction_id);

alter table public.smart_save_allocations enable row level security;

create policy "Users manage own smart save allocations"
  on public.smart_save_allocations
  for all
  using (user_id = auth.uid());

-- ============================================================
-- smart_save_events  (append-only event ledger)
-- ============================================================
create table if not exists public.smart_save_events (
  id               uuid        primary key default gen_random_uuid(),
  user_id          uuid        not null references auth.users(id) on delete cascade,
  currency         char(3)     not null check (currency ~ '^[A-Z]{3}$'),
  event_type       text        not null check (event_type in (
    'captured', 'capture_pending_cc', 'capture_confirmed',
    'released', 'reversed',
    'config_created', 'config_updated'
  )),
  allocation_id    uuid        references public.smart_save_allocations(id),
  amount_minor     bigint      not null default 0 check (amount_minor >= 0),
  metadata         jsonb,
  idempotency_key  text        not null,
  created_at       timestamptz not null default now(),
  constraint smart_save_events_idempotency_key unique (idempotency_key)
);

create index if not exists smart_save_events_user_id_idx
  on public.smart_save_events (user_id, created_at desc);
create index if not exists smart_save_events_allocation_id_idx
  on public.smart_save_events (allocation_id)
  where allocation_id is not null;
create index if not exists smart_save_events_idempotency_idx
  on public.smart_save_events (idempotency_key);

-- Append-only protection: no row may be updated or deleted after insertion.
create or replace function smart_save_events_immutable()
  returns trigger language plpgsql as $$
begin
  raise exception 'smart_save_events is append-only: no updates or deletes permitted'
    using errcode = 'P0001';
end;
$$;

create trigger smart_save_events_no_update
  before update on public.smart_save_events
  for each row execute function smart_save_events_immutable();

create trigger smart_save_events_no_delete
  before delete on public.smart_save_events
  for each row execute function smart_save_events_immutable();

alter table public.smart_save_events enable row level security;

create policy "Users read own smart save events"
  on public.smart_save_events
  for select
  using (user_id = auth.uid());

-- Events are written only by SECURITY DEFINER RPCs (service-role path).
-- No direct INSERT from client; this policy intentionally allows only SELECT.

-- ============================================================
-- smart_save_outbox
-- ============================================================
create table if not exists public.smart_save_outbox (
  id                uuid        primary key default gen_random_uuid(),
  user_id           uuid        not null references auth.users(id) on delete cascade,
  event_id          uuid        not null references public.smart_save_events(id),
  status            text        not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed')),
  attempts          integer     not null default 0 check (attempts >= 0),
  last_attempted_at timestamptz,
  processed_at      timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists smart_save_outbox_pending_idx
  on public.smart_save_outbox (created_at)
  where status in ('pending', 'failed');
create index if not exists smart_save_outbox_user_id_idx
  on public.smart_save_outbox (user_id);
-- FOR UPDATE SKIP LOCKED pattern: workers claim rows ordered by created_at.
-- Stale 'processing' rows (processing > N minutes) must be reclaimed by worker.

alter table public.smart_save_outbox enable row level security;

create policy "Users read own smart save outbox"
  on public.smart_save_outbox
  for select
  using (user_id = auth.uid());

-- Outbox is written and updated only by SECURITY DEFINER RPCs.

-- ============================================================
-- smart_save_exclusions
-- ============================================================
create table if not exists public.smart_save_exclusions (
  id             uuid        primary key default gen_random_uuid(),
  user_id        uuid        not null references auth.users(id) on delete cascade,
  transaction_id uuid        not null references public.transactions(id),
  reason         text,
  created_at     timestamptz not null default now(),
  constraint smart_save_exclusions_txn_key unique (user_id, transaction_id)
);

create index if not exists smart_save_exclusions_user_id_idx
  on public.smart_save_exclusions (user_id);
create index if not exists smart_save_exclusions_txn_idx
  on public.smart_save_exclusions (transaction_id);

alter table public.smart_save_exclusions enable row level security;

create policy "Users manage own smart save exclusions"
  on public.smart_save_exclusions
  for all
  using (user_id = auth.uid());
