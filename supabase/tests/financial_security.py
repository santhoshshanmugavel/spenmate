"""Security regression tests. Requires a newly created disposable finsec stack."""
import concurrent.futures
import json
import os
import re
import subprocess
from uuid import uuid4


container = os.environ.get("SPENCARE_FINSEC_CONTAINER", "")
if not re.fullmatch(r"supabase_db_spencare_finsec_[a-z0-9_]+", container):
    raise SystemExit("SPENCARE_FINSEC_CONTAINER must name a disposable finsec database container")
project = container.removeprefix("supabase_db_")
inspect = subprocess.run(
    ["docker", "inspect", "-f", '{{ index .Config.Labels "com.supabase.cli.project" }}', container],
    text=True, capture_output=True, check=True,
)
if inspect.stdout.strip() != project:
    raise SystemExit("Refusing a container without the expected disposable project label")


def sql(query, role=None, user=None, check=True):
    prefix = ""
    if role:
        prefix += f"set role {role}; "
    if user:
        prefix += f"set request.jwt.claim.sub = '{user}'; "
    else:
        prefix += "reset request.jwt.claim.sub; "
    result = subprocess.run(
        ["docker", "exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
         "-U", "supabase_admin", "-d", "postgres"],
        input=prefix + query, text=True, capture_output=True,
    )
    if check and result.returncode:
        raise AssertionError(result.stderr.strip())
    return result


def denied(query, role, user=None, message=None):
    result = sql(query, role, user, check=False)
    assert result.returncode != 0, f"Unexpected success: {query}"
    if message:
        assert message.lower() in result.stderr.lower(), result.stderr


def fixture():
    user, other, bank, card, foreign, session = (str(uuid4()) for _ in range(6))
    sql(f"""
      insert into auth.users(id) values ('{user}'), ('{other}');
      insert into public.accounts(id,user_id,name,type,currency,balance_minor)
        values ('{bank}','{user}','Fixture bank','bank','INR',500000);
      insert into public.accounts(id,user_id,name,type,currency,balance_minor,credit_limit_minor,credit_used_minor)
        values ('{card}','{user}','Fixture card','credit_card','INR',0,500000,200000),
               ('{foreign}','{other}','Other card','credit_card','INR',0,500000,0);
      insert into public.mcp_sessions(id,user_id,client_name,token_hash,scopes)
        values ('{session}','{user}','Security test','{uuid4().hex}',array['read','write']);
    """)
    return user, other, bank, card, foreign, session


def proposal(user, bank, card):
    confirmation = str(uuid4())
    payload = {
        "fromAccountId": bank, "toAccountId": card, "amountMinor": 100000,
        "occurredAt": "2026-12-11T00:00:00+05:30",
    }
    raw = json.dumps(payload, separators=(",", ":"))
    sql(f"""insert into public.pending_confirmations
      (id,user_id,source,command_type,payload,preview,expires_at)
      values ('{confirmation}','{user}','mcp','transfer','{raw}'::jsonb,'{{}}',now()+interval '10 minutes');""")
    return confirmation, raw


user, other, bank, card, foreign, session = fixture()
upsert = lambda owner, account, date: (
    f"select public.upsert_cc_obligation('{owner}','{account}','{date}',"
    f"'2026-11-10','2026-12-09',200000,'2026-12-20');"
)
sql(upsert(user, card, "2026-12-10"), "authenticated", user)
denied(upsert(user, foreign, "2026-12-10"), "authenticated", user, "account_not_eligible")
denied(upsert(user, bank, "2026-12-10"), "authenticated", user, "account_not_eligible")
denied(upsert(user, card, "2026-12-11"), "authenticated", None, "not_authorized")
denied(upsert(user, card, "2026-12-11"), "anon", None, "permission denied")

def insert_obligation(owner, account, day):
    return f"""insert into public.credit_card_payment_obligations
      (user_id,account_id,statement_date,period_start,period_end,due_date,statement_balance_minor)
      values ('{owner}','{account}','2026-12-{day}','2026-11-10','2026-12-09','2026-12-20',10000);"""

denied(insert_obligation(user, foreign, "12"), "authenticated", user)
denied(insert_obligation(user, bank, "12"), "authenticated", user)
denied(insert_obligation(user, foreign, "12"), "service_role")
denied(f"""update public.credit_card_payment_obligations set account_id='{foreign}'
  where user_id='{user}' and account_id='{card}';""", "authenticated", user)
cross = sql(f"""update public.credit_card_payment_obligations set statement_balance_minor=1
  where user_id='{user}' and account_id='{card}' returning id;""", "authenticated", other)
assert cross.stdout.strip() == ""
denied(f"update public.accounts set type='bank',credit_limit_minor=null,credit_used_minor=null where id='{card}';",
       "authenticated", user)
print("PASS RPC, direct RLS, service-role and card-type ownership checks")

sql(f"""insert into public.transactions(user_id,account_id,type,amount_minor,currency,category_id,occurred_at)
  values ('{user}','{card}','expense',200000,'INR',
    (select id from public.categories where user_id is null and name='Travel' limit 1),
    '2026-12-01T12:00:00+05:30');""")
billing = lambda sess, acct: (
    f"select public.get_mcp_credit_card_billing_snapshot('{sess}','{acct}',"
    "'2026-12-10','2026-11-10','2026-12-09','2026-12-20','2026-12-10','2027-01-09');"
)
baseline = sql(f"""select md5(coalesce(string_agg(to_jsonb(o)::text,',' order by o.id),''))
  from public.credit_card_payment_obligations o where o.user_id='{user}';""").stdout
snapshot = json.loads(sql(billing(session, card), "service_role").stdout)
assert snapshot["available"] is True and snapshot["user_id"] == user
assert snapshot["obligation"]["remaining_minor"] == 200000
assert sql(f"""select md5(coalesce(string_agg(to_jsonb(o)::text,',' order by o.id),''))
  from public.credit_card_payment_obligations o where o.user_id='{user}';""").stdout == baseline
assert json.loads(sql(billing(session, foreign), "service_role").stdout)["available"] is False
denied(billing(session, card), "authenticated", user, "permission denied")
denied(billing(session, card), "anon", None, "permission denied")
stale_user, _, _, stale_card, _, stale_session = fixture()
sql(upsert(stale_user, stale_card, "2026-12-10"), "authenticated", stale_user)
assert json.loads(sql(billing(stale_session, stale_card), "service_role").stdout)["available"] is False
print("PASS session-bound MCP billing snapshot is read-only and fails closed for stale or foreign cards")

pool_user, _, pool_bank, pool_card, _, pool_session = fixture()
sql(f"""insert into public.transactions(user_id,account_id,type,amount_minor,currency,category_id,occurred_at)
  values ('{pool_user}','{pool_card}','expense',200000,'INR',
    (select id from public.categories where user_id is null and name='Travel' limit 1),
    '2026-12-01T12:00:00+05:30');""")
sql(f"""select (to_leg).id from public.transfer('{pool_user}','{pool_bank}','{pool_card}',
  100000,'2026-12-11T00:00:00+05:30');""", "authenticated", pool_user)
sql(f"""insert into public.credit_card_payment_obligations
  (user_id,account_id,statement_date,period_start,period_end,due_date,statement_balance_minor)
  values ('{pool_user}','{pool_card}','2026-12-10','2026-11-10','2026-12-09','2026-12-20',200000);""")
assert json.loads(sql(billing(pool_session, pool_card), "service_role").stdout)["available"] is False
assert sql(f"""select sum(remaining_minor) from public.cc_advance_pool
  where user_id='{pool_user}' and account_id='{pool_card}' and status='available';""").stdout.strip() == "100000"
assert sql(f"""select paid_minor from public.credit_card_payment_obligations
  where user_id='{pool_user}' and account_id='{pool_card}';""").stdout.strip() == "0"
print("PASS MCP billing read does not drain an unreconciled advance pool")

race_user, _, race_bank, race_card, _, _ = fixture()
race_upsert = upsert(race_user, race_card, "2026-12-10")
race_payment = f"""select (to_leg).id from public.transfer('{race_user}','{race_bank}','{race_card}',
  100000,'2026-12-11T00:00:00+05:30');"""
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    race_results = list(pool.map(
        lambda statement: sql("set lock_timeout='5s'; " + statement, "authenticated", race_user),
        [race_upsert, race_payment],
    ))
assert all(result.returncode == 0 for result in race_results)
assert sql(f"""select paid_minor from public.credit_card_payment_obligations
  where user_id='{race_user}' and account_id='{race_card}';""").stdout.strip() == "100000"
assert sql(f"""select coalesce(sum(remaining_minor),0) from public.cc_advance_pool
  where user_id='{race_user}' and account_id='{race_card}' and status='available';""").stdout.strip() == "0"
print("PASS concurrent obligation refresh and payment preserve advance-pool allocation")

names = [
    "allocate_cc_transfer", "allocate_cc_transfer_emergency_impl",
    "transfer", "transfer_emergency_impl", "delete_transaction", "delete_transaction_emergency_impl",
    "apply_payment_to_obligation", "drain_advance_pool_to_obligation",
    "mark_obligation_paid_externally", "pay_specific_obligation", "reverse_payment_allocation",
    "reverse_payment_allocation_v2", "upsert_cc_obligation",
]
name_list = ",".join(f"'{name}'" for name in names)
acl = sql(f"""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ({name_list})
    and (not p.prosecdef or has_function_privilege('anon',p.oid,'execute')
      or (p.proname not in ('transfer','delete_transaction')
          and has_function_privilege('service_role',p.oid,'execute')));""")
assert acl.stdout.strip() == "0", acl.stdout
assert sql(f"""select count(distinct p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ({name_list});""").stdout.strip() == "13"
assert sql("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in
   ('allocate_cc_transfer','apply_payment_to_obligation','mark_obligation_paid_externally',
    'pay_specific_obligation','reverse_payment_allocation','reverse_payment_allocation_v2','upsert_cc_obligation')
   and not has_function_privilege('authenticated',p.oid,'execute');""").stdout.strip() == "0"
assert sql("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('transfer','delete_transaction')
    and (has_function_privilege('anon',p.oid,'execute')
      or not has_function_privilege('authenticated',p.oid,'execute')
      or not has_function_privilege('service_role',p.oid,'execute'));""").stdout.strip() == "0"
implementation_acl = sql("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='allocate_cc_transfer_emergency_impl'
    and (not p.prosecdef or has_function_privilege('anon',p.oid,'execute')
      or has_function_privilege('authenticated',p.oid,'execute')
      or has_function_privilege('service_role',p.oid,'execute'));""")
assert implementation_acl.stdout.strip() == "0"
denied(upsert(user, card, "2026-12-11"), "service_role", None, "permission denied")
null_user_calls = [
    f"select public.allocate_cc_transfer(null::uuid,'{uuid4()}');",
    f"select public.apply_payment_to_obligation(null::uuid,'{uuid4()}','{uuid4()}');",
    f"select public.pay_specific_obligation(null::uuid,'{uuid4()}','{uuid4()}');",
    f"select public.reverse_payment_allocation(null::uuid,'{uuid4()}');",
    f"select public.reverse_payment_allocation_v2(null::uuid,'{uuid4()}');",
    f"select public.mark_obligation_paid_externally(null::uuid,'{uuid4()}',null::text);",
    f"select public.upsert_cc_obligation(null::uuid,'{card}','2026-12-11','2026-11-10','2026-12-09',1,'2026-12-20');",
]
for query in null_user_calls:
    denied(query, "authenticated", None, "not_authorized")
    denied(query, "anon", None, "permission denied")
cross_user_calls = [
    f"select public.allocate_cc_transfer('{other}','{uuid4()}');",
    f"select public.apply_payment_to_obligation('{other}','{uuid4()}','{uuid4()}');",
    f"select public.pay_specific_obligation('{other}','{uuid4()}','{uuid4()}');",
    f"select public.reverse_payment_allocation('{other}','{uuid4()}');",
    f"select public.reverse_payment_allocation_v2('{other}','{uuid4()}');",
    f"select public.mark_obligation_paid_externally('{other}','{uuid4()}',null::text);",
    upsert(other, foreign, "2026-12-15"),
]
for query in cross_user_calls:
    denied(query, "authenticated", user, "not_authorized")
denied(f"select public.drain_advance_pool_to_obligation('{user}','{card}','{uuid4()}');",
       "authenticated", user, "permission denied")
denied(f"select public.allocate_cc_transfer_emergency_impl('{user}','{uuid4()}');",
       "authenticated", user, "permission denied")
denied(f"select public.transfer_emergency_impl('{user}','{bank}','{card}',1,'2026-12-11');",
       "authenticated", user, "permission denied")
denied(f"select public.delete_transaction_emergency_impl('{user}','{uuid4()}','web');",
       "authenticated", user, "permission denied")
denied("select * from public.mcp_transfer_approvals;", "authenticated", user, "permission denied")
denied("select * from public.mcp_transfer_approvals;", "service_role", None, "permission denied")
print("PASS eight payment RPC anonymous grants and internal service-role restriction")

confirmation, payload = proposal(user, bank, card)
execute = f"select public.confirm_approved_mcp_transfer('{confirmation}','{session}');"
approve = f"select public.approve_mcp_transfer('{confirmation}','{session}','{payload}'::jsonb);"
denied(execute, "service_role", None, "human_approval_required")
denied(approve, "authenticated", other, "mcp_session_not_authorized")
denied(approve, "authenticated", None, "not_authorized")
denied(approve, "service_role", None, "permission denied")
denied(f"select public.approve_mcp_transfer('{confirmation}','{session}','{{}}'::jsonb);",
       "authenticated", user, "proposal_changed")
sql(approve, "authenticated", user)
denied(execute, "authenticated", user, "permission denied")
other_session = str(uuid4())
sql(f"""insert into public.mcp_sessions(id,user_id,client_name,token_hash,scopes)
  values ('{other_session}','{user}','Different session','{uuid4().hex}',array['write']);""")
denied(f"select public.confirm_approved_mcp_transfer('{confirmation}','{other_session}');",
       "service_role", None, "human_approval_required")
denied(f"select public.confirm_approved_mcp_transfer('{confirmation}','{uuid4()}');",
       "service_role", None, "mcp_session_not_authorized")

with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    results = list(pool.map(lambda _: sql(execute, "service_role"), range(2)))
assert json.loads(results[0].stdout) == json.loads(results[1].stdout)
assert sql(f"select count(*) from public.transactions where user_id='{user}' and type='transfer';").stdout.strip() == "2"
assert sql(f"select balance_minor from public.accounts where id='{bank}';").stdout.strip() == "400000"
assert sql(f"select credit_used_minor from public.accounts where id='{card}';").stdout.strip() == "100000"
assert sql(f"select paid_minor from public.credit_card_payment_obligations where user_id='{user}' and account_id='{card}';").stdout.strip() == "100000"
assert json.loads(sql(execute, "service_role").stdout) == json.loads(results[0].stdout)
print("PASS approved service-role transfer, duplicate and concurrent idempotency")

confirmation2, payload2 = proposal(user, bank, card)
sql(f"select public.approve_mcp_transfer('{confirmation2}','{session}','{payload2}'::jsonb);", "authenticated", user)
sql(f"update public.pending_confirmations set payload=jsonb_set(payload,'{{amountMinor}}','1') where id='{confirmation2}';")
denied(f"select public.confirm_approved_mcp_transfer('{confirmation2}','{session}');",
       "service_role", None, "proposal_changed")
print("PASS altered proposal cannot reuse approval")

confirmation3, payload3 = proposal(user, bank, card)
sql(f"select public.approve_mcp_transfer('{confirmation3}','{session}','{payload3}'::jsonb);", "authenticated", user)
sql(f"update public.pending_confirmations set expires_at=now()-interval '1 second' where id='{confirmation3}';")
expired = json.loads(sql(f"select public.confirm_approved_mcp_transfer('{confirmation3}','{session}');", "service_role").stdout)
assert expired["error"] == "confirmation_expired"
assert sql(f"select status from public.pending_confirmations where id='{confirmation3}';").stdout.strip() == "expired"
print("PASS expired proposal cannot transfer")

foreign_confirmation, foreign_payload = proposal(user, bank, foreign)
denied(f"select public.approve_mcp_transfer('{foreign_confirmation}','{session}','{foreign_payload}'::jsonb);",
       "authenticated", user, "account_not_eligible")
expired_approval, expired_payload = proposal(user, bank, card)
sql(f"select public.approve_mcp_transfer('{expired_approval}','{session}','{expired_payload}'::jsonb);",
    "authenticated", user)
sql(f"update public.mcp_transfer_approvals set expires_at=now()-interval '1 second' where confirmation_id='{expired_approval}';")
denied(f"select public.confirm_approved_mcp_transfer('{expired_approval}','{session}');",
       "service_role", None, "human_approval_expired")
cancelled_confirmation, cancelled_payload = proposal(user, bank, card)
sql(f"select public.approve_mcp_transfer('{cancelled_confirmation}','{session}','{cancelled_payload}'::jsonb);",
    "authenticated", user)
sql(f"update public.pending_confirmations set status='cancelled' where id='{cancelled_confirmation}';")
denied(f"select public.confirm_approved_mcp_transfer('{cancelled_confirmation}','{session}');",
       "service_role", None, "confirmation_not_pending")
print("PASS foreign destination, expired approval and cancelled proposal protections")

confirmation5, payload5 = proposal(user, bank, card)
sql(f"update public.profiles set privacy_mode_enabled=true where user_id='{user}';")
denied(f"select public.approve_mcp_transfer('{confirmation5}','{session}','{payload5}'::jsonb);",
       "authenticated", user, "privacy_mode_enabled")
sql(f"update public.profiles set privacy_mode_enabled=false where user_id='{user}';")
sql(f"select public.approve_mcp_transfer('{confirmation5}','{session}','{payload5}'::jsonb);", "authenticated", user)
sql(f"update public.mcp_sessions set revoked_at=now() where id='{session}';")
denied(f"select public.confirm_approved_mcp_transfer('{confirmation5}','{session}');",
       "service_role", None, "mcp_session_not_authorized")
print("PASS privacy mode and revoked-session approval protections")

rollback_user, _, rollback_bank, rollback_card, _, rollback_session = fixture()
confirmation4, payload4 = proposal(rollback_user, rollback_bank, rollback_card)
sql(f"select public.approve_mcp_transfer('{confirmation4}','{rollback_session}','{payload4}'::jsonb);",
    "authenticated", rollback_user)
sql(f"""create function public.finsec_test_reject_confirmation_audit() returns trigger language plpgsql as $$
begin if new.user_id='{rollback_user}' and new.action='command_confirmed' then raise exception 'injected_failure'; end if;
return new; end $$;
create trigger finsec_test_reject_confirmation_audit before insert on public.audit_log
for each row execute function public.finsec_test_reject_confirmation_audit();""")
try:
    denied(f"select public.confirm_approved_mcp_transfer('{confirmation4}','{rollback_session}');",
           "service_role", None, "injected_failure")
    assert sql(f"select status from public.pending_confirmations where id='{confirmation4}';").stdout.strip() == "pending"
    assert sql(f"select count(*) from public.transactions where user_id='{rollback_user}' and type='transfer';").stdout.strip() == "0"
    assert sql(f"select balance_minor from public.accounts where id='{rollback_bank}';").stdout.strip() == "500000"
    assert sql(f"select credit_used_minor from public.accounts where id='{rollback_card}';").stdout.strip() == "200000"
    assert sql(f"select count(*) from public.cc_advance_pool where user_id='{rollback_user}';").stdout.strip() == "0"
    assert sql(f"select count(*) from public.mcp_transfer_approvals where confirmation_id='{confirmation4}' and used_at is null;").stdout.strip() == "1"
finally:
    sql("drop trigger finsec_test_reject_confirmation_audit on public.audit_log; drop function public.finsec_test_reject_confirmation_audit();")
print("PASS failed transfer rolls back ledger, balances, proposal and approval")

# The emergency transfer/delete wrappers intentionally preserve the existing
# cron/server integrations while the seven user RPCs remain service-denied.
service_user, _, service_bank, service_card, _, _ = fixture()
service_transfer = f"""select (to_leg).id from public.transfer('{service_user}','{service_bank}',
  '{service_card}',100000,'2026-12-11T00:00:00+05:30');"""
service_payment = sql(service_transfer, "service_role")
assert service_payment.stdout.strip()
service_txn = service_payment.stdout.strip()
assert sql(f"select credit_used_minor from public.accounts where id='{service_card}';").stdout.strip() == "100000"
assert sql(f"select status from public.cc_transfer_state where transaction_id='{service_txn}';").stdout.strip() == "allocated"
deleted = sql(f"select public.delete_transaction('{service_user}','{service_txn}','web');", "service_role")
assert deleted.returncode == 0
assert sql(f"select deleted_at is not null from public.transactions where id='{service_txn}';").stdout.strip() == "t"
assert sql(f"select count(*) from public.cc_transfer_state where transaction_id='{service_txn}' and status='reversed';").stdout.strip() == "1"
print("PASS server-side payment and delete integrations retain narrowly owner-scoped service access")
