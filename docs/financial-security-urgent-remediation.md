# Financial security: separate production remediation plan

**Status: emergency migration drafted and isolated validation pending. Do not
execute without separate production approval.** Production was inspected
read-only; no exploit or production write was attempted. Deploy this remediation
separately before the financial feature batch.

## Observed production inventory

All eight routines below are `SECURITY DEFINER`, owned by `postgres`, and have
effective `EXECUTE` for `PUBLIC`, `anon`, `authenticated`, and `service_role`.
`anon` execution is not required for any of them. Their `p_user_id` arguments
are caller-supplied; matching a row against that argument alone does not
authenticate the caller. SQL `<> auth.uid()` is NULL when `auth.uid()` is
NULL, so the six indicated checks do not reject that caller.

| Function signature | Existing production authorization and scope |
| --- | --- |
| `allocate_cc_transfer(uuid, uuid)` | NULL-unsafe `p_user_id <> auth.uid()`; looks up a transfer by the supplied user. |
| `apply_payment_to_obligation(uuid, uuid, uuid)` | NULL-unsafe comparison; scopes obligation and transfer to supplied user and card. |
| `drain_advance_pool_to_obligation(uuid, uuid, uuid)` | No `auth.uid()` or role check; internal helper scopes rows by supplied user. |
| `mark_obligation_paid_externally(uuid, uuid, text)` | No `auth.uid()` or role check; inserts an adjustment for the supplied user's obligation. |
| `pay_specific_obligation(uuid, uuid, uuid)` | NULL-unsafe comparison; checks transaction/obligation against supplied user. |
| `reverse_payment_allocation(uuid, uuid)` | NULL-unsafe comparison; reverses links scoped to supplied user. |
| `reverse_payment_allocation_v2(uuid, uuid)` | NULL-unsafe comparison; reverses links and pool state scoped to supplied user. |
| `upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date)` | NULL-unsafe comparison; does not verify supplied card belongs to the user. |

Production's obligation RLS policy checks only `user_id = auth.uid()` and
authenticated users have direct write privileges. The current separate
foreign keys do not bind the account owner to the obligation owner. The
read-only production baseline found zero mismatched owners among 18 rows;
that does not establish whether other misuse occurred.

## Smallest safe changes

1. In one reviewed transaction revoke `EXECUTE` from `PUBLIC` and `anon` for
   all eight exact signatures. Keep the drain helper owner-only: also revoke
   its direct execution from `authenticated` and `service_role`.
2. Replace the seven user-facing bodies with explicit `auth.uid() IS NOT NULL`
   and caller/owner checks; in particular, add the missing check to
   `mark_obligation_paid_externally`. Do not rely on revoking `anon` alone:
   an authenticated-role request without a subject must also fail.
3. Validate that obligation accounts are owned credit cards in the upsert,
   and enforce the relationship for direct inserts and updates with RLS and
   a database constraint/trigger. Review and resolve any pre-existing
   violations before validating the constraint.
4. Grant authenticated execution only to the seven intended public commands.
   Do not grant generic service-role execution merely to restore MCP: use a
   narrowly scoped, session-bound and human-approved flow.

The tested draft is `supabase/migrations/20261211100000_emergency_lockdown_payment_rpcs.sql`.
It preserves the seven authenticated RPCs, keeps the advance-pool drain helper
owner-only, replaces `mark_obligation_paid_externally` with a null-safe version,
adds owned-card enforcement, and denies `anon`/`PUBLIC` execution. Service-role
direct access is revoked. The internal allocation body is renamed and called
only behind the authenticated transfer wrapper.

The draft is a forward migration, separate from the 12-feature batch. The
staged 12 files are already pending and must retain their tested hashes. Do
not edit them into a different release artifact or mark the emergency version
applied without executing its SQL.

## Operational precautions and recovery

- **Backup/PITR is not confirmed by this review.** The available Supabase
  interface did not expose backup inventory or recovery-point details. The
  project owner must verify a restorable backup/PITR point and recovery
  procedure in the Supabase dashboard/support path before approval. Record the current migration
  history, function definitions/grants, policies, obligation counts and
  active payment operations before an approved write.
- Use a low-write maintenance window; DDL and index creation may block
  financial traffic. The owner should watch failures and lock waits.
- A temporary emergency quarantine that revokes all eight routines from every
  client role is fail-closed but interrupts card billing, payment allocation
  and reconciliation. Communicate the outage before choosing it.
- Validate anonymous, NULL-subject, cross-user, direct-table, normal payment,
  advance-pool, MCP and concurrency cases in a new disposable database.
  Production functional tests that create or change data require their own
  explicit approval.
- On failure, stop and inspect which migration versions committed. Prefer a
  reviewed forward correction; do not restore the anonymous grants as a
  rollback. A full restore can lose unrelated writes after the backup point
  and requires separate approval and reconciliation.

## Deployment-order note (verified on disposable stacks)

`20261211100000_emergency_lockdown_payment_rpcs.sql` sorts after the 12 feature
migrations. Tested orders:

- **Single `supabase db push --linked --include-all --skip-vault` of all 13**
  (replay order): full security suite, 25 refund scenarios, projection and real
  MCP HTTP/browser integration pass. This is the fully tested end state.
- **Emergency migration alone first, then the 12**: the emergency migration applies
  cleanly on a production-like 158-migration baseline and removes anon/PUBLIC
  execute on all eight RPCs. The later feature migrations then recreate
  `transfer`/`delete_transaction`, so those two end up authenticated-only
  (no service_role execute). This fails closed and MCP transfer confirmation
  still works (it calls `transfer` inside a service-only definer RPC), but
  `financial_security.py` fails its service-role wrapper assertion in this order.
