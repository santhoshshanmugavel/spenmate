-- A planned_commitment_occurrence must belong to the same user as its commitment.
--
-- Gap found in the Prompt 6 audit: the only guarantee was RLS (user_id = auth.uid()) on
-- the occurrence row, which never looks at the parent. A user could insert an
-- occurrence for ANOTHER user's commitment_id, and nothing in the schema tied
-- occurrence.user_id to commitment.user_id. Reservation sums are scoped by user_id
-- on both sides, so this did not leak money across users, but it let a forged
-- row hang off someone else's commitment (and break the "one owner" assumption the
-- reservation guard relies on).
--
-- Fix: composite foreign key (user_id, commitment_id) -> planned_commitments
-- (user_id, id). Same technique as 20261222000013: enforced for every role, race-free,
-- MATCH SIMPLE (nothing nullable here). Added NOT VALID, then VALIDATE is attempted;
-- if legacy rows violate it the constraint stays NOT VALID (enforced for new/changed
-- rows) and a NOTICE is raised instead of failing the migration. The original
-- single-column FK is untouched. Legacy finder:
--   select o.id from planned_commitment_occurrences o
--     join planned_commitments c on c.id = o.commitment_id where c.user_id <> o.user_id;
--
-- Locks: ShareLock on planned_commitments (unique index) and ShareRowExclusive on both
-- tables for the length of the migration transaction; tables are small. Apply in a quiet window.
--
-- Rollback: alter table public.planned_commitment_occurrences drop constraint
--   planned_commitment_occurrences_user_commitment_fkey; drop index
--   public.planned_commitments_user_id_id_key;
-- Idempotent.

create unique index if not exists planned_commitments_user_id_id_key
  on public.planned_commitments (user_id, id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.planned_commitment_occurrences'::regclass
       and conname = 'planned_commitment_occurrences_user_commitment_fkey'
  ) then
    alter table public.planned_commitment_occurrences
      add constraint planned_commitment_occurrences_user_commitment_fkey
      foreign key (user_id, commitment_id)
      references public.planned_commitments (user_id, id) not valid;
  end if;

  begin
    alter table public.planned_commitment_occurrences
      validate constraint planned_commitment_occurrences_user_commitment_fkey;
  exception when foreign_key_violation then
    raise notice 'constraint planned_commitment_occurrences_user_commitment_fkey left NOT VALID: legacy occurrences reference another user''s commitment (enforced for new/changed rows)';
  end;
end $$;
