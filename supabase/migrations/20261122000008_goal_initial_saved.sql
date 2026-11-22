-- MP13 Phase 3C.2 — Goal accounting correction
--
-- Root cause (Phase 3C.1 audit §3.2):
--   getActiveGoalsReservedTotal returned SUM(saved_amount_minor), which
--   includes both the initial metadata amount (declared at creation, never
--   deducted from any account) AND all subsequent contribution amounts
--   (which HAVE already debited accounts.balance_minor via add_goal_contribution).
--   Safe-to-Spend subtracted this total from availableBalance, double-counting
--   every rupee the user ever contributed to a goal.
--
-- Fix:
--   Add initial_saved_amount_minor column — the amount declared at goal
--   creation, never backed by an account debit. This is the only portion that
--   genuinely represents virtual earmarking not yet reflected in the balance.
--   getActiveGoalsReservedTotal will sum this column instead of saved_amount_minor.
--
-- Backfill derivation:
--   saved_amount_minor = initial + SUM(contributions) - SUM(withdrawals)
--   => initial = saved_amount_minor - SUM(contributions) + SUM(withdrawals)
--   GREATEST(0,...) guards against data inconsistency (can't have negative initial).

ALTER TABLE public.goals
  ADD COLUMN initial_saved_amount_minor bigint NOT NULL DEFAULT 0
    CHECK (initial_saved_amount_minor >= 0);

UPDATE public.goals g
SET initial_saved_amount_minor = GREATEST(0,
  g.saved_amount_minor
  - COALESCE((
      SELECT SUM(t.amount_minor)
      FROM public.transactions t
      WHERE t.goal_id = g.id
        AND t.type = 'goal_contribution'
        AND t.deleted_at IS NULL
    ), 0)
  + COALESCE((
      SELECT SUM(t.amount_minor)
      FROM public.transactions t
      WHERE t.goal_id = g.id
        AND t.type = 'goal_withdrawal'
        AND t.deleted_at IS NULL
    ), 0)
);

-- add_goal_contribution and withdraw_goal_contribution update saved_amount_minor only;
-- initial_saved_amount_minor is set once at creation and never modified thereafter.
-- No trigger or RPC change needed.

COMMENT ON COLUMN public.goals.initial_saved_amount_minor IS
  'Amount declared as already saved at goal creation (never deducted from any account). '
  'Used by Safe-to-Spend to avoid double-counting contributions that already reduced '
  'accounts.balance_minor. Immutable after creation.';
