-- Production-only hotfix: intermediate confirm_command update that briefly used
-- event_type/payload columns. Reverted to action/entity_type in 20261130164436.
-- 20261128000003 already installs the correct final confirm_command locally.
select 1;
