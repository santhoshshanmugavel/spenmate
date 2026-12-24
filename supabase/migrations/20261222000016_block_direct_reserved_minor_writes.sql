-- Direct writes of reserved_minor by API roles are rejected.
--
-- After 20261222000014 every reservation INCREASE is guarded, but the API roles
-- (anon, authenticated, service_role) could still set reserved_minor directly with a
-- table PATCH/INSERT, bypassing the intended entry points (reserve / unprotect RPCs,
-- auto_protect, confirm_command) and their status, clamp, audit and lock semantics.
-- RLS cannot express this (it sees rows, not which column changed), and revoking a
-- column privilege would need an ever-growing column list; a trigger on the column
-- value is both exact and future-proof.
--
-- The trigger function is SECURITY INVOKER on purpose: current_user is the role that
-- is actually executing. A direct PostgREST write runs as authenticated/service_role;
-- the same UPDATE issued inside a SECURITY DEFINER RPC runs as the function owner
-- (postgres) and passes. (A definer trigger or current_setting('role') cannot tell
-- the two apart: the role GUC still says "authenticated" inside a definer RPC.)
--
-- Blocked:  INSERT with reserved_minor <> 0, and UPDATE that changes reserved_minor,
--           when current_user is anon / authenticated / service_role.
-- Allowed:  everything else, including status-only updates, creating occurrences with
--           reserved_minor = 0 (next-occurrence creation in pay_commitment_occurrence_atomic),
--           and every definer function (still subject to the guard in ...000014).
--
-- ROLLOUT ORDER: apply only AFTER the web deployment that creates commitments with
-- reserved_minor = 0 + reserve RPC and unprotects through unprotect_commitment_occurrence.
-- The previous deployment (direct INSERT with reserved_minor / direct UPDATE on
-- unprotect) is rejected by this file.
--
-- Rollback: drop trigger occurrence_reservation_1_write_path ...; drop the function.
-- Idempotent. Name sorts before ..._2_guard so a direct write gets the clearer error.

create or replace function public.enforce_reserved_minor_write_path()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    if (tg_op = 'INSERT' and new.reserved_minor <> 0)
       or (tg_op = 'UPDATE' and new.reserved_minor is distinct from old.reserved_minor) then
      raise exception 'reserved_minor can only be changed through the reservation functions'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_reserved_minor_write_path() from public, anon, authenticated, service_role;

drop trigger if exists occurrence_reservation_1_write_path on public.planned_commitment_occurrences;
create trigger occurrence_reservation_1_write_path
  before insert or update on public.planned_commitment_occurrences
  for each row execute function public.enforce_reserved_minor_write_path();
