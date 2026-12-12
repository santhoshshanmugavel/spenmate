"""Run against an explicitly disposable local database, with independent users per case."""
import concurrent.futures
import json
import re
import subprocess
import sys
from uuid import uuid4


database = sys.argv[1]
if not re.fullmatch(r"refund24_[a-z0-9_]+", database):
    raise SystemExit("Expected a disposable refund24_* database")


def sql(query, user=None):
    if user:
        query = f"set role authenticated; set request.jwt.claim.sub='{user}';\n" + query
    result = subprocess.run(
        ["docker", "exec", "-i", "supabase_db_spencare", "psql", "-XqAt",
         "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin", "-d", database],
        input=query, text=True, capture_output=True,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return result.stdout.strip()


class Fixture:
    def __init__(self, card=False):
        self.user, self.bank, self.account = (str(uuid4()) for _ in range(3))
        self.card = card
        self.price = 1500000 if card else 150000
        sql(f"insert into auth.users(id) values('{self.user}');")
        for account in [self.bank, self.account]:
            is_card = card and account == self.account
            sql(f"""insert into accounts(id,user_id,name,type,currency,balance_minor,credit_used_minor,credit_limit_minor)
                values('{account}','{self.user}','Test','{'credit_card' if is_card else 'bank'}','INR',
                {0 if is_card else 2000000},{'0,3000000' if is_card else 'null,null'});""")
        self.category = sql("select id from categories where user_id is null and name='Travel' limit 1;")
        self.txn = self.run(f"""select (create_transaction('{self.user}','{self.account}','expense',
            {self.price},'{self.category}','2026-11-10','Test purchase')).id;""")

    def run(self, query):
        return sql(query, self.user)

    def refund(self, amount, day=1, status="completed", dest=None):
        kind = "full_refund" if amount == self.price else "partial_refund"
        destination = "statement_credit" if self.card else ("different_account" if dest else "same_account")
        return json.loads(self.run(f"""select record_refund('{self.user}','{self.txn}','{dest or self.account}',
            '{kind}',{amount},'{status}','{destination}','2026-12-{day:02d}');"""))["refund_id"]

    def reverse(self, receipt):
        self.run(f"select reverse_refund('{self.user}','{receipt}');")

    def confirm(self, command, payload):
        proposal = sql(f"""insert into pending_confirmations(user_id,source,command_type,payload,preview,expires_at)
            values('{self.user}','web','{command}','{json.dumps(payload)}','{{}}',now()+interval '5 minutes') returning id""")
        return self.run(f"select confirm_command('{self.user}','{proposal}','web')")

    def pay(self, amount):
        leg = self.run(f"""select (to_leg).id from transfer('{self.user}','{self.bank}','{self.account}',
            {amount},'2026-12-02')""")
        return json.loads(self.run(f"select allocate_cc_transfer('{self.user}','{leg}')"))

    def check(self, label, query, expected):
        actual = int(self.run(query))
        if actual != expected:
            raise AssertionError(f"{label}: expected {expected}, got {actual}")
        print(f"  {label}: {actual} (expected {expected})")

    def balance(self, expected, dest=None):
        column = "credit_used_minor" if self.card else "balance_minor"
        self.check(column, f"select {column} from accounts where id='{dest or self.account}'", expected)

    def statement(self, month, gross, paid=0, overdue=False):
        start = f"2026-{month:02d}-01"
        return sql(f"""insert into credit_card_payment_obligations(user_id,account_id,statement_date,
            period_start,period_end,due_date,statement_balance_minor,paid_minor,status) values(
            '{self.user}','{self.account}',date '{start}'+27,'{start}',date '{start}'+27,
            date '{start}'+{28 if overdue else 45},{gross},{paid},
            '{'paid' if paid == gross else 'partial' if paid else 'unpaid'}') returning id""")

    def applied(self, statement, expected):
        self.check("active credit on statement", f"""select coalesce(sum(amount_applied_minor),0)
            from cc_statement_credit_applications where obligation_id='{statement}' and reversed_at is null""", expected)

    def report(self, expense, income):
        self.check("net category expense", f"""select coalesce(sum(case when type='expense' then amount_minor
            when refund_event_id is not null then -amount_minor else 0 end),0) from transactions
            where category_id='{self.category}' and deleted_at is null and transfer_pair_id is null""", expense)
        self.check("earned income", """select coalesce(sum(amount_minor),0) from transactions
            where type='income' and refund_event_id is null and deleted_at is null""", income)


def rejected(action, message):
    try:
        action()
    except RuntimeError as error:
        if message not in str(error):
            raise
    else:
        raise AssertionError(f"Expected rejection: {message}")


def scenario(n):
    f = Fixture(card=8 <= n <= 16 or n == 21)
    opening = 1500000 if f.card else 1850000
    f.balance(opening)
    if n in (1, 2, 19, 20, 25):
        amount = f.price if n == 1 else 80000
        f.refund(amount)
        f.balance(opening + amount)
        f.report(f.price - amount, 0)
        if n in (19, 25):
            sql(f"""insert into budgets(user_id, category_id, amount_minor, period_start, period_end)
                values('{f.user}','{f.category}',200000,'2026-11-01','2026-12-31')""")
            f.check("budget less net spend", f"""select amount_minor-(select sum(case when type='expense'
                then amount_minor else -amount_minor end) from transactions where category_id=b.category_id
                and occurred_at::date between b.period_start and b.period_end) from budgets b""", 130000)
    elif n == 3:
        for day in range(1, 4):
            f.refund(50000, day)
            f.balance(opening + day * 50000)
        f.report(0, 0)
    elif n == 4:
        rid = json.loads(f.confirm("recordRefund", dict(accountId=f.account, originalTransactionId=f.txn,
          eventType="partial_refund", amountMinor=50000, occurredAt="2026-12-01")))["refund_id"]
        f.confirm("updateRefund", dict(refundId=rid, amountMinor=80000))
        f.balance(opening)
        f.report(f.price, 0)
        for _ in range(2):
            f.confirm("transitionRefund", dict(refundId=rid, newStatus="completed"))
            f.balance(opening + 80000)
        f.confirm("reverseRefund", dict(refundId=rid))
        f.balance(opening)
        pending = f.refund(50000, status="pending")
        f.confirm("deleteRefund", dict(refundId=pending))
        f.balance(opening)
    elif n == 5:
        rid = f.refund(80000)
        f.balance(opening + 80000)
        for _ in range(2):
            f.reverse(rid)
            f.balance(opening)
        f.check("live receipt and compensating debit", f"select count(*) from transactions where refund_event_id='{rid}' and deleted_at is null", 2)
        f.report(f.price, 0)
    elif n == 6:
        f.refund(50000)
        rejected(lambda: f.refund(50000), "transaction_refunds_dedup")
        f.balance(opening + 50000)
    elif n == 7:
        f.refund(80000, dest=f.bank)
        f.balance(opening)
        f.balance(2080000, f.bank)
    elif 8 <= n <= 16 or n == 21:
        paid = {10: 600000, 11: 1500000, 14: 1300000, 15: 1300000}.get(n, 0)
        source = None if n == 8 else f.statement(11, opening, overdue=n == 12)
        if paid:
            assert f.pay(paid)["total_to_links"] == paid
        f.balance(opening - paid)
        if n == 13:
            older = f.statement(10, 900000)
            newer = f.statement(12, 900000)
        rid = f.refund(500000)
        f.balance(opening - paid - 500000)
        if source:
            f.applied(source, min(opening-paid, 500000))
        else:
            f.check("unapplied credit", "select amount_minor from cc_statement_credits", 500000)
            f.applied(f.statement(11, opening), 500000)
        if n == 13:
            f.applied(older, 0)
            f.applied(newer, 0)
        if n in (14, 15, 11):
            f.check("unconsumed", """select amount_minor-coalesce((select sum(amount_applied_minor)
                from cc_statement_credit_applications where credit_id=c.id and reversed_at is null),0) from cc_statement_credits c""",
                    500000-min(opening-paid,500000))
        if n == 15:
            f.applied(f.statement(12, 600000), 300000)
        if n == 16:
            for _ in range(2):
                f.reverse(rid)
                f.balance(opening)
            f.applied(source, 0)
            f.report(opening, 0)
        if n == 21:
            f.check("available credit", "select credit_limit_minor-credit_used_minor from accounts where type='credit_card'", 2000000)
            f.check("utilization basis points", "select round(10000::numeric*credit_used_minor/credit_limit_minor) from accounts where type='credit_card'", 3333)
            f.check("net worth", "select sum(balance_minor-coalesce(credit_used_minor,0)) from accounts", 1000000)
        f.check("advance pool unaffected", "select coalesce(sum(remaining_minor),0) from cc_advance_pool", 0)
        if n == 9:
            payment = f.pay(1100000)
            assert payment["total_to_links"] == 1000000
            assert payment["total_to_pool"] == 100000
            f.check("unallocated cash", "select remaining_minor from cc_advance_pool", 100000)
            f.balance(-100000)
    elif n in (17,18,23):
        sql(f"""insert into smart_save_allocations(user_id,currency,source_transaction_id,contribution_minor,config_snapshot,status)
            values('{f.user}','INR','{f.txn}',5000,'{{}}','confirmed');
            insert into smart_save_pools(user_id,currency,total_captured_minor) values('{f.user}','INR',{0 if n==23 else 5000});""")
        if n == 23:
            rejected(lambda: f.refund(50000), "reversal_exceeds_confirmed_pool")
            f.balance(opening)
            f.check("events after failure", "select count(*) from transaction_refunds", 0)
            f.check("ledger after failure", "select count(*) from transactions", 1)
        else:
            receipts = []
            for day, expected in enumerate([1667,3333,5000],1):
                receipts.append(f.refund(50000, day))
                f.check("Smart Save reversed", "select total_reversed_minor from smart_save_pools", expected)
            if n == 18:
                for index, expected in [(1,3333),(0,1667),(2,0)]:
                    f.reverse(receipts[index])
                    f.reverse(receipts[index])
                    f.check("after restoration", "select total_reversed_minor from smart_save_pools", expected)
                f.balance(opening)
    elif n == 22:
        def attempt(day):
            try:
                f.refund(100000, day)
                return True
            except RuntimeError as error:
                if "refund_exceeds_original" not in str(error):
                    raise
                return False
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            assert sorted(pool.map(attempt,[1,2])) == [False,True]
        f.balance(opening + 100000)
        f.check("exactly one refund", "select count(*) from transaction_refunds", 1)
    elif n == 24:
        other = Fixture()
        rid = f.refund(50000)
        other.check("foreign receipt visible", f"select count(*) from transaction_refunds where id='{rid}'", 0)
        rejected(lambda: other.run(f"select reverse_refund('{f.user}','{rid}')"), "not_authorized")
        rejected(lambda: other.run(f"select reverse_refund('{other.user}','{rid}')"), "no rows")
        rejected(lambda: f.run(f"update transaction_refunds set status='failed' where id='{rid}'"), "permission denied")
        f.balance(opening + 50000)
    return f


if __name__ == "__main__":
    failed = []
    for number in range(1, 26):
        print(f"Scenario {number}", flush=True)
        try:
            fixture = scenario(number)
            print(f"SQL PASS {number}")
            if number == 25:
                print(f"App verification fixture user: {fixture.user}; account: {fixture.account}")
        except (AssertionError, RuntimeError) as exc:
            failed.append(number)
            print(f"FAIL {number}: {exc}")
    sys.exit(bool(failed))
