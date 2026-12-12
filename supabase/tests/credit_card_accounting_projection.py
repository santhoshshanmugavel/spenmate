"""Disposable-DB contract and ownership checks for the card projection RPC."""
import json
import re
import subprocess
import sys
from uuid import uuid4
from pathlib import Path


database = sys.argv[1]
if not re.fullmatch(r"refund24_[a-z0-9_]+", database):
    raise SystemExit("Expected an explicitly disposable refund24_* database")


def psql(query):
    return subprocess.run(
        [
            "docker", "exec", "-i", "supabase_db_spencare", "psql",
            "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin",
            "-d", database,
        ],
        input=query,
        text=True,
        capture_output=True,
    )


owner, other, account = (str(uuid4()) for _ in range(3))
seed = f"""
insert into auth.users(id) values ('{owner}'), ('{other}');
insert into public.accounts(
  id, user_id, name, type, currency, balance_minor,
  credit_limit_minor, credit_used_minor
) values (
  '{account}', '{owner}', 'Projection contract card', 'credit_card',
  'INR', 0, 3000000, -500000
);
"""
result = psql(seed)
if result.returncode:
    raise RuntimeError(result.stderr.strip())

owner_query = f"""
set role authenticated;
set request.jwt.claim.sub = '{owner}';
select coalesce(json_agg(to_jsonb(p)), '[]'::json)::text
from public.get_credit_card_accounting('{owner}', '{account}') p;
"""
result = psql(owner_query)
if result.returncode:
    raise RuntimeError(result.stderr.strip())
rows = json.loads(result.stdout.strip())
assert rows == [{
    "account_id": account,
    "credit_used_signed_minor": -500000,
    "credit_limit_minor": 3000000,
    "cash_advance_pool_minor": 0,
    "card_debt_minor": 0,
    "issuer_credit_balance_minor": 500000,
    "available_credit_minor": 3000000,
    "utilization_percent": 0,
}], rows
print("RPC PASS owner receives exact projection", flush=True)

cross_user_query = f"""
set role authenticated;
set request.jwt.claim.sub = '{other}';
select coalesce(json_agg(to_jsonb(p)), '[]'::json)::text
from public.get_credit_card_accounting('{owner}', '{account}') p;
"""
result = psql(cross_user_query)
if result.returncode:
    raise RuntimeError(result.stderr.strip())
cross_user_rows = json.loads(result.stdout.strip())
assert cross_user_rows == [], cross_user_rows
assert account not in result.stdout and "500000" not in result.stdout
print("RPC PASS cross-user request returns no rows or card data", flush=True)

anonymous_query = f"""
set role anon;
set request.jwt.claim.sub = '{owner}';
select coalesce(json_agg(to_jsonb(p)), '[]'::json)::text
from public.get_credit_card_accounting('{owner}', '{account}') p;
"""
result = psql(anonymous_query)
assert result.returncode != 0 and "permission denied" in result.stderr.lower(), result.stderr
assert "500000" not in result.stdout and account not in result.stdout
print("RPC PASS anon execution denied without card data", flush=True)

# Regression for a user whose earlier dashboard read materialized a zero,
# paid obligation before a later/backdated statement purchase was recorded.
# The refreshed, still-unfrozen obligation must accept the new balance and
# consume the advance pool; the amount cannot remain both debt and cash pool.
sys.path.insert(0, str(Path(__file__).parent))
import refund_matrix as refund_matrix

fixture = refund_matrix.Fixture(card=True)
fixture.statement(11, 1_500_000)
fixture.pay(2_000_000)  # 1.5k obligation + 0.5k excess advance
placeholder = json.loads(fixture.run(
    f"""select upsert_cc_obligation(
      '{fixture.user}', '{fixture.account}', '2027-01-10',
      '2026-12-10', '2027-01-09', 0, '2027-01-10'
    )"""
))
assert placeholder["status"] == "paid" and placeholder["remaining_minor"] == 0, placeholder
fixture.run(f"""select (create_transaction(
  '{fixture.user}', '{fixture.account}', 'expense', 800000,
  '{fixture.category}', '2026-12-11', 'Late eligible card purchase'
)).id""")
refreshed = json.loads(fixture.run(
    f"""select upsert_cc_obligation(
      '{fixture.user}', '{fixture.account}', '2027-01-10',
      '2026-12-10', '2027-01-09', 800000, '2027-01-10'
    )"""
))
assert (refreshed["paid_minor"], refreshed["remaining_minor"], refreshed["status"]) == (
    500000, 300000, "partial"
), refreshed
fixture.check(
    "advance pool drained from refreshed obligation",
    f"""select coalesce(sum(remaining_minor),0) from cc_advance_pool
         where account_id='{fixture.account}' and status='available'""",
    0,
)
accounting = json.loads(fixture.run(
    f"""select to_jsonb(p) from get_credit_card_accounting(
      '{fixture.user}', '{fixture.account}'
    ) p"""
))
assert (
    accounting["card_debt_minor"],
    accounting["issuer_credit_balance_minor"],
    accounting["cash_advance_pool_minor"],
    accounting["available_credit_minor"],
    round(float(accounting["utilization_percent"])),
) == (300000, 0, 0, 2700000, 10), accounting
print("Projection PASS refreshed obligation consumes advance pool exactly once", flush=True)
