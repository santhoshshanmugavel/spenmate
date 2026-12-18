-- A2b1 follow-up: prove every mintable command executes through
-- execute_mcp_approval, one fixture per allowlisted command type.
-- Disposable local database only; everything runs in one rolled-back transaction.
--
--   docker exec -i supabase_db_spencare psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
--     < supabase/tests/mcp_command_execution.sql
--
-- Each type is recorded as PASS / FAIL(reason) / UNSUPPORTED(reason).
-- A fixture is never weakened to manufacture a pass: verification queries
-- assert the exact domain state the command is supposed to produce.
--
-- Negative matrix (wrong user, wrong session, expired approval, Privacy Mode,
-- reused approval, malformed/missing stored result, concurrent execution) is
-- covered by mcp_approval_hardening.sql and mcp_approval_concurrency.mjs; this
-- file additionally re-verifies idempotent re-execution for every PASS.
\set ON_ERROR_STOP on
begin;

-- ============================================================
-- Shared fixtures
-- ============================================================
insert into auth.users (id) values ('11111111-1111-1111-1111-111111111111');
insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes, expires_at) values
  ('a0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
   'QA execution', 'qa-exec-hash', array['read','write'], now() + interval '1 day');
update public.profiles set privacy_mode_enabled = false
 where user_id = '11111111-1111-1111-1111-111111111111';

create temp table qa_results (
  command_type text,
  outcome text,
  detail text
);

create function pg_temp.qa_account(
  p_id uuid, p_type account_type default 'bank', p_balance bigint default 100000
) returns void language sql as $$
  insert into public.accounts
    (id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor)
  values
    (p_id, '11111111-1111-1111-1111-111111111111', p_type, 'QA ' || p_type || ' ' || p_id,
     'INR', p_balance,
     case when p_type = 'credit_card' then 1000000 end,
     case when p_type = 'credit_card' then 0 end);
$$;

create function pg_temp.qa_category(p_id uuid) returns void language sql as $$
  insert into public.categories (id, user_id, name, is_system)
  values (p_id, '11111111-1111-1111-1111-111111111111', 'QA category ' || p_id, false);
$$;

create function pg_temp.qa_goal(p_id uuid, p_account uuid, p_target bigint default 100000, p_saved bigint default 0)
returns void language sql as $$
  insert into public.goals
    (id, user_id, name, target_amount_minor, funding_account_id, saved_amount_minor)
  values (p_id, '11111111-1111-1111-1111-111111111111', 'QA goal ' || p_id,
          p_target, p_account, p_saved);
$$;

-- Runs one command end to end: propose -> mint -> execute -> verify ->
-- idempotent re-execution -> verify again. Records the outcome.
create function pg_temp.qa_run(
  p_type text,
  p_payload jsonb,
  p_setup text default null,
  p_verify text default null,
  p_expect text default 'ok'
) returns void
language plpgsql
as $$
declare
  v_id uuid;
  v_ts timestamptz;
  v_result jsonb;
  v_again jsonb;
  v_error text;
  v_ok boolean;
begin
  if p_setup is not null then execute p_setup; end if;
  insert into public.pending_confirmations
    (user_id, source, command_type, payload, preview, status, expires_at, session_id)
  values
    ('11111111-1111-1111-1111-111111111111', 'mcp', p_type, p_payload, '{}', 'pending',
     now() + interval '1 hour', 'a0000000-0000-0000-0000-000000000001')
  returning id into v_id;

  begin
    perform set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
    perform set_config('request.jwt.claim.role', '', true);
    execute 'set local role authenticated';
    v_ts := public.mint_mcp_approval(v_id, p_payload);
    execute 'reset role';
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', 'service_role', true);
    execute 'set local role service_role';
    v_result := public.execute_mcp_approval(v_id);
    execute 'reset role';
  exception when others then
    v_error := sqlerrm;
    execute 'reset role';
  end;

  if p_expect = 'unsupported' then
    -- Every unsupported type is removed from the allowlist, so mint must
    -- reject it. A type that is allowlisted without an executor branch would
    -- reach execute_mcp_approval and raise unsupported_command_type: FAIL.
    if v_error = 'command_type_not_approvable' then
      insert into qa_results values (p_type, 'UNSUPPORTED', v_error);
    else
      insert into qa_results values
        (p_type, 'FAIL', 'expected mint allowlist rejection, got ' || coalesce(v_error, 'success'));
    end if;
    return;
  end if;
  if v_error is not null then
    insert into qa_results values (p_type, 'FAIL', 'executor error: ' || v_error);
    return;
  end if;
  if (select status from public.pending_confirmations where id = v_id) <> 'confirmed' then
    insert into qa_results values (p_type, 'FAIL', 'proposal not confirmed');
    return;
  end if;
  if (select used_at from public.mcp_approvals where confirmation_id = v_id) is null then
    insert into qa_results values (p_type, 'FAIL', 'approval not marked used');
    return;
  end if;
  if (select result from public.mcp_approvals where confirmation_id = v_id) is distinct from v_result then
    insert into qa_results values (p_type, 'FAIL', 'approval result not persisted');
    return;
  end if;
  if p_verify is not null then
    execute 'select (' || p_verify || ')' into v_ok;
    if v_ok is not true then
      insert into qa_results values (p_type, 'FAIL', 'domain verification failed');
      return;
    end if;
  end if;

  begin
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', 'service_role', true);
    execute 'set local role service_role';
    v_again := public.execute_mcp_approval(v_id);
    execute 'reset role';
  exception when others then
    v_error := sqlerrm;
    execute 'reset role';
  end;
  if v_error is not null then
    insert into qa_results values (p_type, 'FAIL', 're-execution error: ' || v_error);
    return;
  end if;
  if v_again is distinct from v_result then
    insert into qa_results values (p_type, 'FAIL', 're-execution returned a different result');
    return;
  end if;
  if p_verify is not null then
    execute 'select (' || p_verify || ')' into v_ok;
    if v_ok is not true then
      insert into qa_results values (p_type, 'FAIL', 'domain state changed on re-execution');
      return;
    end if;
  end if;
  insert into qa_results values (p_type, 'PASS', '');
end $$;

-- ============================================================
-- Shared fixtures for the per-type batch
-- ============================================================
select pg_temp.qa_account('b0000000-0000-0000-0000-000000000001', 'bank', 1000000);
select pg_temp.qa_account('b0000000-0000-0000-0000-000000000002', 'credit_card', 0);
select pg_temp.qa_category('c0000000-0000-0000-0000-000000000001');

-- ============================================================
-- Batch 1
-- ============================================================
select pg_temp.qa_run(
  'createTransaction',
  '{"accountId":"b0000000-0000-0000-0000-000000000101","type":"expense","amountMinor":1234,"categoryId":"c0000000-0000-0000-0000-000000000101","occurredAt":"2026-12-17T10:00:00+05:30","merchant":"QA","description":"QA exec createTransaction"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000101', 'bank', 100000);
          select pg_temp.qa_category('c0000000-0000-0000-0000-000000000101');$setup$,
  $verify$(select count(*) from public.transactions
            where user_id = '11111111-1111-1111-1111-111111111111'
              and description = 'QA exec createTransaction'
              and amount_minor = 1234 and deleted_at is null) = 1
       and (select balance_minor from public.accounts
             where id = 'b0000000-0000-0000-0000-000000000101') = 100000 - 1234$verify$
);

select pg_temp.qa_run(
  'createAccount',
  '{"name":"QA exec account","type":"cash","currency":"INR","balanceMinor":777}',
  null,
  $verify$(select count(*) from public.accounts
            where user_id = '11111111-1111-1111-1111-111111111111'
              and name = 'QA exec account' and type = 'cash' and balance_minor = 777) = 1$verify$
);

select pg_temp.qa_run(
  'createCategory',
  '{"name":"QA exec category","icon":"star"}',
  null,
  $verify$(select count(*) from public.categories
            where user_id = '11111111-1111-1111-1111-111111111111'
              and name = 'QA exec category' and icon = 'star') = 1$verify$
);

select pg_temp.qa_run(
  'createGoal',
  '{"name":"QA exec goal","targetMinor":50000,"currency":"INR","targetDate":"2027-06-01","iconEmoji":"*","notes":"qa"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000102');$setup$,
  $verify$(select count(*) from public.goals
            where user_id = '11111111-1111-1111-1111-111111111111'
              and name = 'QA exec goal') = 1$verify$,
  -- proven executor failure: goals.target_minor no longer exists
  'unsupported'
);

select pg_temp.qa_run(
  'createBill',
  '{"merchant":"QA bill","amountMinor":4500,"currency":"INR","expectedDate":"2026-12-20","isEstimate":true,"categoryId":"c0000000-0000-0000-0000-000000000101","notes":"qa"}',
  null,
  $verify$(select count(*) from public.bill_definitions
            where user_id = '11111111-1111-1111-1111-111111111111'
              and merchant = 'QA bill') = 1$verify$,
  -- proven executor failure: bill_predictions.merchant no longer exists
  'unsupported'
);

select pg_temp.qa_run(
  'updateProfile',
  '{"displayName":"QA Exec Name","preferredCurrency":"USD","timezone":"America/New_York"}',
  null,
  $verify$(select display_name = 'QA Exec Name' and preferred_currency = 'USD'
             and timezone = 'America/New_York'
            from public.profiles where user_id = '11111111-1111-1111-1111-111111111111')$verify$
);

select pg_temp.qa_run('createPlan', '{"plan":{}}', null, null, 'unsupported');

-- ============================================================
-- Batch 2: transaction / account / category / goal / bill basics
-- ============================================================
select pg_temp.qa_run(
  'updateTransaction',
  '{"transactionId":"e0000000-0000-0000-0000-000000000202","amountMinor":900}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000202');
          insert into public.transactions
            (id,user_id,account_id,type,amount_minor,currency,category_id,occurred_at)
          values
            ('e0000000-0000-0000-0000-000000000202','11111111-1111-1111-1111-111111111111',
             'b0000000-0000-0000-0000-000000000202','expense',500,'INR',
             'c0000000-0000-0000-0000-000000000001',current_date);$setup$,
  $verify$(select amount_minor = 900 from public.transactions
            where id = 'e0000000-0000-0000-0000-000000000202')$verify$
);

select pg_temp.qa_run(
  'deleteTransaction',
  '{"transactionId":"e0000000-0000-0000-0000-000000000203"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000203');
          insert into public.transactions
            (id,user_id,account_id,type,amount_minor,currency,category_id,occurred_at)
          values
            ('e0000000-0000-0000-0000-000000000203','11111111-1111-1111-1111-111111111111',
             'b0000000-0000-0000-0000-000000000203','expense',500,'INR',
             'c0000000-0000-0000-0000-000000000001',current_date);$setup$,
  $verify$(select deleted_at is not null from public.transactions
            where id = 'e0000000-0000-0000-0000-000000000203')$verify$
);

select pg_temp.qa_run(
  'addContribution',
  '{"goalId":"90000000-0000-0000-0000-000000000204","accountId":"b0000000-0000-0000-0000-000000000204","amountMinor":2500}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000204', 'bank', 100000);
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000204',
            'b0000000-0000-0000-0000-000000000204', 100000, 0);$setup$,
  $verify$(select count(*) from public.transactions
            where user_id = '11111111-1111-1111-1111-111111111111'
              and goal_id = '90000000-0000-0000-0000-000000000204'
              and type = 'goal_contribution' and amount_minor = 2500 and deleted_at is null) = 1
       and (select balance_minor from public.accounts
             where id = 'b0000000-0000-0000-0000-000000000204') = 100000 - 2500$verify$
);

select pg_temp.qa_run(
  'markBillPaid',
  '{"predictionId":"f0000000-0000-0000-0000-000000000205","accountId":"b0000000-0000-0000-0000-000000000205","categoryId":"c0000000-0000-0000-0000-000000000001","amountMinor":4500,"occurredAt":"2026-12-20","merchant":"QA bill paid","description":"QA exec markBillPaid"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000205', 'bank', 100000);
          insert into public.bill_definitions
            (id,user_id,merchant_pattern,recurrence_interval,detection_source)
          values ('f0000000-0000-0000-0000-000000000305',
                  '11111111-1111-1111-1111-111111111111','QA bill pattern','monthly','manual');
          insert into public.bill_predictions
            (id,user_id,bill_definition_id,expected_date,expected_amount_minor)
          values ('f0000000-0000-0000-0000-000000000205',
                  '11111111-1111-1111-1111-111111111111',
                  'f0000000-0000-0000-0000-000000000305','2026-12-20',4500);$setup$,
  $verify$(select count(*) from public.transactions
            where user_id = '11111111-1111-1111-1111-111111111111'
              and description = 'QA exec markBillPaid'
              and amount_minor = 4500 and deleted_at is null) = 1$verify$
);

select pg_temp.qa_run(
  'updateAccount',
  '{"accountId":"b0000000-0000-0000-0000-000000000206","name":"QA renamed account"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000206');$setup$,
  $verify$(select name = 'QA renamed account' from public.accounts
            where id = 'b0000000-0000-0000-0000-000000000206')$verify$
);

select pg_temp.qa_run(
  'archiveAccount',
  '{"accountId":"b0000000-0000-0000-0000-000000000207"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000207');$setup$,
  $verify$(select is_archived from public.accounts
            where id = 'b0000000-0000-0000-0000-000000000207')$verify$
);

select pg_temp.qa_run(
  'updateBill',
  '{"billId":"f0000000-0000-0000-0000-000000000208","amountMinor":999}',
  $setup$insert into public.bill_definitions
            (id,user_id,merchant_pattern,recurrence_interval,detection_source)
          values ('f0000000-0000-0000-0000-000000000308',
                  '11111111-1111-1111-1111-111111111111','QA bill 2','monthly','manual');
          insert into public.bill_predictions
            (id,user_id,bill_definition_id,expected_date,expected_amount_minor)
          values ('f0000000-0000-0000-0000-000000000208',
                  '11111111-1111-1111-1111-111111111111',
                  'f0000000-0000-0000-0000-000000000308','2026-12-21',100);$setup$,
  $verify$(select expected_amount_minor = 999 from public.bill_predictions
            where id = 'f0000000-0000-0000-0000-000000000208')$verify$,
  -- proven executor failure: bill_predictions.merchant no longer exists
  'unsupported'
);

select pg_temp.qa_run(
  'updateCategory',
  '{"categoryId":"c0000000-0000-0000-0000-000000000209","name":"QA renamed category"}',
  $setup$select pg_temp.qa_category('c0000000-0000-0000-0000-000000000209');$setup$,
  $verify$(select name = 'QA renamed category' from public.categories
            where id = 'c0000000-0000-0000-0000-000000000209')$verify$,
  -- proven executor failure: categories.updated_at does not exist
  'unsupported'
);

select pg_temp.qa_run(
  'deleteCategory',
  '{"categoryId":"c0000000-0000-0000-0000-000000000210"}',
  $setup$select pg_temp.qa_category('c0000000-0000-0000-0000-000000000210');$setup$,
  $verify$not exists (select 1 from public.categories
            where id = 'c0000000-0000-0000-0000-000000000210')$verify$
);

select pg_temp.qa_run(
  'updateGoal',
  '{"goalId":"90000000-0000-0000-0000-000000000211","name":"QA renamed goal"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000211');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000211',
            'b0000000-0000-0000-0000-000000000211');$setup$,
  $verify$(select name = 'QA renamed goal' from public.goals
            where id = '90000000-0000-0000-0000-000000000211')$verify$,
  -- proven executor failure: goals.target_minor no longer exists
  'unsupported'
);

select pg_temp.qa_run(
  'archiveGoal',
  '{"goalId":"90000000-0000-0000-0000-000000000212"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000212');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000212',
            'b0000000-0000-0000-0000-000000000212');$setup$,
  $verify$(select status = 'archived' from public.goals
            where id = '90000000-0000-0000-0000-000000000212')$verify$
);

select pg_temp.qa_run(
  'withdrawContribution',
  '{"goalId":"90000000-0000-0000-0000-000000000213","accountId":"b0000000-0000-0000-0000-000000000213","amountMinor":2000}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000213', 'bank', 100000);
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000213',
            'b0000000-0000-0000-0000-000000000213', 100000, 5000);$setup$,
  $verify$(select count(*) from public.transactions
            where user_id = '11111111-1111-1111-1111-111111111111'
              and goal_id = '90000000-0000-0000-0000-000000000213'
              and type = 'goal_withdrawal' and amount_minor = 2000 and deleted_at is null) = 1
       and (select balance_minor from public.accounts
             where id = 'b0000000-0000-0000-0000-000000000213') = 100000 + 2000$verify$
);

-- ============================================================
-- Batch 3: goal contribution plans
-- ============================================================
select pg_temp.qa_run(
  'createGoalContributionPlan',
  '{"goalId":"90000000-0000-0000-0000-000000000401","frequency":"monthly","amountMinor":1000,"anchorDay":1,"timezone":"Asia/Kolkata","startDate":"2026-12-17","nextDueAt":"2027-01-01T00:00:00Z"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000401');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000401',
            'b0000000-0000-0000-0000-000000000401');$setup$,
  $verify$(select count(*) from public.goal_contribution_plans
            where user_id = '11111111-1111-1111-1111-111111111111'
              and goal_id = '90000000-0000-0000-0000-000000000401'
              and amount_minor = 1000 and frequency = 'monthly') = 1$verify$,
  -- proven executor failure: branch assigns uuid into jsonb
  'unsupported'
);

select pg_temp.qa_run(
  'updateGoalContributionPlan',
  '{"planId":"91000000-0000-0000-0000-000000000402","amountMinor":2000}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000402');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000402',
            'b0000000-0000-0000-0000-000000000402');
          insert into public.goal_contribution_plans
            (id,user_id,goal_id,frequency,amount_minor,anchor_day,timezone,start_date,next_due_at,status)
          values ('91000000-0000-0000-0000-000000000402',
                  '11111111-1111-1111-1111-111111111111',
                  '90000000-0000-0000-0000-000000000402','monthly',1000,1,
                  'Asia/Kolkata',current_date,now(),'active');$setup$,
  $verify$(select amount_minor = 2000 from public.goal_contribution_plans
            where id = '91000000-0000-0000-0000-000000000402')$verify$
);

select pg_temp.qa_run(
  'pauseGoalContributionPlan',
  '{"planId":"91000000-0000-0000-0000-000000000403"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000403');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000403',
            'b0000000-0000-0000-0000-000000000403');
          insert into public.goal_contribution_plans
            (id,user_id,goal_id,frequency,amount_minor,anchor_day,timezone,start_date,next_due_at,status)
          values ('91000000-0000-0000-0000-000000000403',
                  '11111111-1111-1111-1111-111111111111',
                  '90000000-0000-0000-0000-000000000403','monthly',1000,1,
                  'Asia/Kolkata',current_date,now(),'active');$setup$,
  $verify$(select status = 'paused' from public.goal_contribution_plans
            where id = '91000000-0000-0000-0000-000000000403')$verify$
);

select pg_temp.qa_run(
  'resumeGoalContributionPlan',
  '{"planId":"91000000-0000-0000-0000-000000000404","nextDueAt":"2026-12-25T00:00:00Z"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000404');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000404',
            'b0000000-0000-0000-0000-000000000404');
          insert into public.goal_contribution_plans
            (id,user_id,goal_id,frequency,amount_minor,anchor_day,timezone,start_date,next_due_at,status)
          values ('91000000-0000-0000-0000-000000000404',
                  '11111111-1111-1111-1111-111111111111',
                  '90000000-0000-0000-0000-000000000404','monthly',1000,1,
                  'Asia/Kolkata',current_date,now(),'paused');$setup$,
  $verify$(select status = 'active' from public.goal_contribution_plans
            where id = '91000000-0000-0000-0000-000000000404')$verify$
);

select pg_temp.qa_run(
  'deleteGoalContributionPlan',
  '{"planId":"91000000-0000-0000-0000-000000000405"}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000405');
          select pg_temp.qa_goal('90000000-0000-0000-0000-000000000405',
            'b0000000-0000-0000-0000-000000000405');
          insert into public.goal_contribution_plans
            (id,user_id,goal_id,frequency,amount_minor,anchor_day,timezone,start_date,next_due_at,status)
          values ('91000000-0000-0000-0000-000000000405',
                  '11111111-1111-1111-1111-111111111111',
                  '90000000-0000-0000-0000-000000000405','monthly',1000,1,
                  'Asia/Kolkata',current_date,now(),'active');$setup$,
  $verify$(select status = 'completed' from public.goal_contribution_plans
            where id = '91000000-0000-0000-0000-000000000405')$verify$
);

-- ============================================================
-- Batch 4: commitments
-- ============================================================
select pg_temp.qa_run(
  'createCommitment',
  '{"name":"QA commitment","categoryId":"c0000000-0000-0000-0000-000000000001","amountMinor":3000,"amountIsEstimate":false,"currency":"INR","paymentFrequency":"monthly","nextPaymentDate":"2026-12-20","savingCadence":"monthly","savingAmountMinor":3000,"firstSavingDate":"2026-12-15","savingDayRule":15,"paymentAccountId":"b0000000-0000-0000-0000-000000000001","reserveAccountId":"b0000000-0000-0000-0000-000000000001","alreadyReservedMinor":0,"tenureType":"ongoing","notes":"qa","autoPayEnabled":false,"autoProtectEnabled":false,"paymentDayRule":20,"initialOccurrenceDate":"2026-12-20"}',
  null,
  $verify$(select count(*) from public.planned_commitments
            where user_id = '11111111-1111-1111-1111-111111111111'
              and name = 'QA commitment' and amount_minor = 3000 and deleted_at is null) = 1$verify$,
  -- proven executor failure: already_reserved_minor column absent; tenure 'ongoing' invalid
  'unsupported'
);

select pg_temp.qa_run(
  'updateCommitment',
  '{"commitmentId":"92000000-0000-0000-0000-000000000502","name":"QA commitment renamed"}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date)
          values ('92000000-0000-0000-0000-000000000502',
                  '11111111-1111-1111-1111-111111111111','QA commitment old',3000,
                  'monthly','2026-12-20');$setup$,
  $verify$(select name = 'QA commitment renamed' from public.planned_commitments
            where id = '92000000-0000-0000-0000-000000000502')$verify$
);

select pg_temp.qa_run(
  'deleteCommitment',
  '{"commitmentId":"92000000-0000-0000-0000-000000000503"}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date)
          values ('92000000-0000-0000-0000-000000000503',
                  '11111111-1111-1111-1111-111111111111','QA commitment del',3000,
                  'monthly','2026-12-20');$setup$,
  $verify$(select deleted_at is not null from public.planned_commitments
            where id = '92000000-0000-0000-0000-000000000503')$verify$
);

select pg_temp.qa_run(
  'pauseCommitment',
  '{"commitmentId":"92000000-0000-0000-0000-000000000504"}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date,status)
          values ('92000000-0000-0000-0000-000000000504',
                  '11111111-1111-1111-1111-111111111111','QA commitment pause',3000,
                  'monthly','2026-12-20','active');$setup$,
  $verify$(select status = 'paused' from public.planned_commitments
            where id = '92000000-0000-0000-0000-000000000504')$verify$
);

select pg_temp.qa_run(
  'resumeCommitment',
  '{"commitmentId":"92000000-0000-0000-0000-000000000505"}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date,status)
          values ('92000000-0000-0000-0000-000000000505',
                  '11111111-1111-1111-1111-111111111111','QA commitment resume',3000,
                  'monthly','2026-12-20','paused');$setup$,
  $verify$(select status = 'active' from public.planned_commitments
            where id = '92000000-0000-0000-0000-000000000505')$verify$
);

select pg_temp.qa_run(
  'reserveOccurrence',
  '{"occurrenceId":"93000000-0000-0000-0000-000000000506","additionalMinor":500}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date)
          values ('92000000-0000-0000-0000-000000000506',
                  '11111111-1111-1111-1111-111111111111','QA commitment occ',3000,
                  'monthly','2026-12-20');
          insert into public.planned_commitment_occurrences
            (id,commitment_id,user_id,due_date,amount_minor,reserved_minor,status)
          values ('93000000-0000-0000-0000-000000000506',
                  '92000000-0000-0000-0000-000000000506',
                  '11111111-1111-1111-1111-111111111111','2026-12-20',3000,0,'upcoming');$setup$,
  $verify$(select reserved_minor = 500 from public.planned_commitment_occurrences
            where id = '93000000-0000-0000-0000-000000000506')$verify$
);

select pg_temp.qa_run(
  'skipOccurrence',
  '{"occurrenceId":"93000000-0000-0000-0000-000000000507"}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date)
          values ('92000000-0000-0000-0000-000000000507',
                  '11111111-1111-1111-1111-111111111111','QA commitment skip',3000,
                  'monthly','2026-12-20');
          insert into public.planned_commitment_occurrences
            (id,commitment_id,user_id,due_date,amount_minor,reserved_minor,status)
          values ('93000000-0000-0000-0000-000000000507',
                  '92000000-0000-0000-0000-000000000507',
                  '11111111-1111-1111-1111-111111111111','2026-12-20',3000,0,'upcoming');$setup$,
  $verify$(select status = 'skipped' from public.planned_commitment_occurrences
            where id = '93000000-0000-0000-0000-000000000507')$verify$
);

select pg_temp.qa_run(
  'markOccurrencePaid',
  '{"occurrenceId":"93000000-0000-0000-0000-000000000508"}',
  $setup$insert into public.planned_commitments
            (id,user_id,name,amount_minor,payment_frequency,next_payment_date)
          values ('92000000-0000-0000-0000-000000000508',
                  '11111111-1111-1111-1111-111111111111','QA commitment paid',3000,
                  'monthly','2026-12-20');
          insert into public.planned_commitment_occurrences
            (id,commitment_id,user_id,due_date,amount_minor,reserved_minor,status)
          values ('93000000-0000-0000-0000-000000000508',
                  '92000000-0000-0000-0000-000000000508',
                  '11111111-1111-1111-1111-111111111111','2026-12-20',3000,0,'upcoming');$setup$,
  $verify$(select status = 'paid' and paid_at is not null
             from public.planned_commitment_occurrences
            where id = '93000000-0000-0000-0000-000000000508')$verify$
);

-- ============================================================
-- Batch 5: itemized executor
-- ============================================================
select pg_temp.qa_run(
  'createItemizedTransaction',
  '{"accountId":"b0000000-0000-0000-0000-000000000601","amountMinor":600,"merchant":"QA itemized","itemName":"QA item","description":"QA exec itemized","occurredAt":"2026-12-17T10:00:00+05:30","items":[{"name":"QA item","amountMinor":600,"categoryId":"c0000000-0000-0000-0000-000000000001"}]}',
  $setup$select pg_temp.qa_account('b0000000-0000-0000-0000-000000000601', 'bank', 100000);$setup$,
  $verify$(select count(*) from public.transactions
            where user_id = '11111111-1111-1111-1111-111111111111'
              and description = 'QA exec itemized' and is_itemized
              and amount_minor = 600 and deleted_at is null) = 1
       and (select sum(i.amount_minor) from public.transaction_items i
              join public.transactions t on t.id = i.transaction_id
             where t.description = 'QA exec itemized' and i.deleted_at is null) = 600$verify$
);

-- ============================================================
-- Batch 6: plan command types (no confirm branch exists at runtime)
-- ============================================================
-- Each was proven unsupported by execution, then removed from the
-- allowlist: mint must now reject every one of them.
do $$
declare
  v_type text;
begin
  foreach v_type in array array[
    'updatePlan', 'updatePlanBudget', 'updatePlanStatus', 'deletePlan', 'addPlanItem',
    'updatePlanItem', 'updatePlanItemStatus', 'associatePlanGoal', 'dissociatePlanGoal',
    'associatePlanCommitment', 'dissociatePlanCommitment', 'associatePlanAccount',
    'dissociatePlanAccount', 'setTransactionPlan'
  ] loop
    perform pg_temp.qa_run(v_type, '{}'::jsonb, null, null, 'unsupported');
  end loop;
end $$;

-- ============================================================
-- Report
-- ============================================================
select outcome, count(*) from qa_results group by outcome order by 1;
select command_type, outcome, detail from qa_results
 where outcome <> 'PASS' order by command_type;

do $$
declare
  v_fail text;
  v_unsupported text;
begin
  select string_agg(command_type || ' (' || detail || ')', '; ')
    into v_fail from qa_results where outcome = 'FAIL';
  select string_agg(command_type, ', ')
    into v_unsupported from qa_results where outcome = 'UNSUPPORTED';
  if v_fail is not null then raise exception 'QA FAILURES: %', v_fail; end if;
  if v_unsupported is not null then
    raise notice 'UNSUPPORTED: %', v_unsupported;
  end if;
end $$;
rollback;
