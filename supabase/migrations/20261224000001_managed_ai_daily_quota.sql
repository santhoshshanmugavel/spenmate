-- Managed AI daily quota: per-user, per-calendar-day usage tracking.
--
-- Design rationale:
--   The existing rate_limit_buckets / check_and_increment_rate_limit system
--   uses fixed UTC 86400-second windows that reset at UTC midnight, not at
--   the user's local calendar-day boundary. This new table uses an explicit
--   period_date (the local date in the user's saved IANA timezone, computed
--   server-side), making timezone-aware reset correct by design. It also
--   exposes a richer status (used_count, quota response) instead of just a
--   boolean, so the product UI can display accurate usage information.
--
-- Security posture:
--   RLS enabled with no permissive DML policies for authenticated/anon.
--   All writes go through reserve_managed_ai_quota (SECURITY DEFINER,
--   service-role only). Reads for the user-facing status endpoint go
--   through get_managed_ai_quota_status (SECURITY DEFINER, authenticated).
--
--   reserve_managed_ai_quota is called exclusively from server-side
--   application code that derives user_id from the authenticated JWT. The
--   service-role key never reaches the browser. This is the same posture
--   used by check_and_increment_rate_limit for auth-related rate limiting.
--
-- Concurrency:
--   Two concurrent requests at the quota boundary are handled correctly.
--   The INSERT ... ON CONFLICT DO NOTHING creates the row if absent, then
--   the conditional UPDATE atomically increments only if used_count < limit.
--   PostgreSQL row-level locking ensures at most one UPDATE succeeds per
--   slot, so the final used_count never exceeds the limit.

create table managed_ai_daily_quota (
  user_id     uuid    not null references auth.users(id) on delete cascade,
  period_date date    not null,
  used_count  integer not null default 0 check (used_count >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, period_date)
);

alter table managed_ai_daily_quota enable row level security;

-- No DML policies for authenticated or anon: all writes go via SECURITY
-- DEFINER RPCs below. Direct table access is fully blocked by RLS.

create index managed_ai_daily_quota_user_idx on managed_ai_daily_quota (user_id);

-- ---------------------------------------------------------------------------
-- reserve_managed_ai_quota
--   Called from server-side application code (service-role client) before
--   each managed Gemini provider call.
--
--   Returns:
--     allowed      true if the reservation succeeded (used_count was < limit)
--     new_used     the used_count value after this call
--
--   Concurrency contract:
--     Row is created if absent, then updated conditionally in separate
--     statements. The UPDATE is a single atomic operation under row-level
--     locking; two concurrent requests at the boundary can each attempt the
--     UPDATE, but only the one(s) that see used_count < limit will succeed.
--     The second request at the final slot will see used_count == limit and
--     receive allowed=false with no increment.
-- ---------------------------------------------------------------------------
create function reserve_managed_ai_quota(
  p_user_id    uuid,
  p_period_date date,
  p_limit      integer
) returns table (allowed boolean, new_used integer)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_new_count integer;
begin
  -- Ensure the row exists for today (DO NOTHING avoids a race between two
  -- concurrent first-requests on the same day).
  insert into managed_ai_daily_quota (user_id, period_date, used_count)
  values (p_user_id, p_period_date, 0)
  on conflict (user_id, period_date) do nothing;

  -- Conditionally increment: only if still under the limit.
  update managed_ai_daily_quota
  set
    used_count = used_count + 1,
    updated_at = now()
  where user_id    = p_user_id
    and period_date = p_period_date
    and used_count  < p_limit
  returning used_count into v_new_count;

  if v_new_count is null then
    -- WHERE clause was false (already at or over limit). Read current count.
    select used_count
    into   v_new_count
    from   managed_ai_daily_quota
    where  user_id    = p_user_id
      and  period_date = p_period_date;

    return query select false, coalesce(v_new_count, p_limit);
  else
    return query select true, v_new_count;
  end if;
end;
$$;

revoke execute on function reserve_managed_ai_quota(uuid, date, integer) from public, anon, authenticated;
-- Only service-role (server-side) calls this function.
-- Supabase ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public issues
-- direct individual grants to anon, authenticated, and service_role for every
-- new function. REVOKE FROM public alone is a no-op against those grants.
-- Explicit REVOKE FROM anon and authenticated removes the individual entries
-- from pg_proc.proacl, closing the PostgREST exposure that would allow any
-- caller to supply an arbitrary p_user_id and exhaust another user's quota.

-- ---------------------------------------------------------------------------
-- get_managed_ai_quota_status
--   Read-only. Called by the GET /api/spensa/quota route with the user's
--   own authenticated session client (so auth.uid() is set). The auth.uid()
--   check is the authorization boundary: a user can only read their own row.
-- ---------------------------------------------------------------------------
create function get_managed_ai_quota_status(
  p_user_id    uuid,
  p_period_date date
) returns table (used_count integer)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Authorization: authenticated users may only read their own quota.
  if auth.uid() is distinct from p_user_id then
    raise exception 'unauthorized';
  end if;

  return query
    select coalesce(q.used_count, 0)
    from (select 0 as dummy) base
    left join managed_ai_daily_quota q
           on q.user_id    = p_user_id
          and q.period_date = p_period_date;
end;
$$;

revoke execute on function get_managed_ai_quota_status(uuid, date) from public, anon;
grant execute on function get_managed_ai_quota_status(uuid, date) to authenticated;

-- Cleanup: old quota rows from previous days are small (one row/user/day) but
-- grow over time. A periodic cleanup can be added in a later maintenance
-- migration. No scheduler is wired here; the table uses minimal space.
