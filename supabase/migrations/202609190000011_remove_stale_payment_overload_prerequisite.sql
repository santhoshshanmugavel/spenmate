-- Remove the obsolete 10-argument overload created by
-- 20260919000001_pay_commitment_occurrence_atomic.sql before
-- 20260919000002_fix_pay_commitment_occurrence_atomic.sql creates the intended
-- 9-argument overload and applies grants using an unqualified function name.
--
-- This interstitial version is intentionally 15 digits so its version sorts
-- after 20260919000001 and before 20260919000002 without changing either
-- already-applied migration. Supabase CLI accepts digit-only versions of this
-- length; applying it to an existing linked database requires --include-all.
-- The exact-signature DROP is idempotent and does not touch financial data.
drop function if exists public.pay_commitment_occurrence_atomic(
  uuid, uuid, uuid, uuid, uuid, bigint, text, date, date, boolean
);
