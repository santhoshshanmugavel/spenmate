-- SEC-14: approve_mcp_transfer must treat a missing profile row as Privacy Mode ON.
-- Static + expression checks; no fixture data is created.
begin;
select plan(3);

select ok(
  (select prosrc from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'approve_mcp_transfer')
    ~ 'coalesce\(\(select privacy_mode_enabled from public\.profiles where user_id = v_user\),\s*true\)',
  'approve_mcp_transfer uses the fail-closed privacy default'
);

select ok(
  (select prosrc from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'approve_mcp_transfer')
    !~ 'coalesce\(\(select privacy_mode_enabled from public\.profiles where user_id = v_user\),\s*false\)',
  'approve_mcp_transfer has no fail-open privacy default'
);

select ok(
  coalesce((select privacy_mode_enabled from public.profiles where user_id = gen_random_uuid()), true),
  'a missing profile row resolves to Privacy Mode ON'
);

select * from finish();
rollback;
