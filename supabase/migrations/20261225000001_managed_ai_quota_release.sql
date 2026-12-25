-- release_managed_ai_quota: returns one reserved unit to the daily quota.
--
-- Called from server-side application code when a managed Gemini provider
-- call fails (403 billing, 401 auth, 5xx outage, timeout, aborted request)
-- before a successful customer-visible response was delivered.
--
-- The reservation was optimistically incremented by reserve_managed_ai_quota
-- before the provider call. When the call fails, this function undoes that
-- increment so the customer is not charged for a response they never received.
--
-- Design rules:
--   - Minimum floor of 0: used_count never goes negative.
--   - Idempotent: a double-release (caused by a retry or callback race) cannot
--     produce a negative value. The WHERE used_count > 0 guard prevents that.
--   - Only decrements the row that exists for the given (user_id, period_date).
--     If no row exists the UPDATE is a silent no-op — structurally unreachable
--     because a release can only follow a reservation, but safe regardless.
--   - Service-role only: same access posture as reserve_managed_ai_quota.
--     Callers supply user_id from the authenticated JWT, never from client input.
--
-- Rollback: DROP FUNCTION release_managed_ai_quota(uuid, date);

create function release_managed_ai_quota(
  p_user_id    uuid,
  p_period_date date
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update managed_ai_daily_quota
  set
    used_count = greatest(0, used_count - 1),
    updated_at = now()
  where user_id     = p_user_id
    and period_date = p_period_date
    and used_count  > 0;
end;
$$;

revoke execute on function release_managed_ai_quota(uuid, date) from public, anon, authenticated;
-- Only service-role (server-side) calls this function. Same posture as
-- reserve_managed_ai_quota: explicit REVOKE closes the PostgREST exposure.
