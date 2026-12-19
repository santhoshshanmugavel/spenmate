-- Migration: ai_provider_preference on profiles
-- Phase: Managed AI Slice 2 — Provider Preference Persistence
-- Branch: a2-mcp-approval
--
-- Purpose: Add an explicit, persistent AI provider preference to every user
-- profile.  The preference records whether the user wants to use Spenmate's
-- managed AI service or their own BYOK key.
--
-- Naming: 'managed' | 'byok' — mirrors the resolver's provider-source values
-- (ProviderPreference = ActiveProviderSource) so no translation layer is
-- needed between the DB and the resolver.
--
-- New-user default: 'managed' — new rows get managed by DEFAULT so a new user
-- who signs up when the managed service is active gets Spensa immediately,
-- without any API-key configuration step.
--
-- Existing-user preservation (requirement: no silent migration):
--   Users who already have an active BYOK credential are set to 'byok'
--   atomically in the same transaction, preserving their current behaviour
--   exactly.  This UPDATE runs only on rows that existed BEFORE this
--   migration; new rows written after this migration get the DEFAULT.
--
-- RLS: profiles is RLS-enabled.  The data migration UPDATE runs with the
-- migration's elevated role (supabase_admin / postgres), which bypasses RLS,
-- so all existing rows are covered regardless of session.  Application writes
-- via updateAiProviderPreference use the caller's own RLS-scoped client and
-- always include .eq('user_id', userId) as the explicit ownership check.
--
-- Rollback comment: DROP COLUMN IF EXISTS ai_provider_preference; revert data
-- migration is a no-op (the column will be gone).

-- Step 1: add the column.
-- NOT NULL with a DEFAULT so every existing row gets 'managed' instantly;
-- the data migration below immediately corrects existing BYOK users to 'byok'.
-- (No BEGIN/COMMIT here: migration runners such as `supabase db push` already
-- wrap each migration in a transaction; the ALTER's lock is held until then.)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS ai_provider_preference TEXT
    NOT NULL
    DEFAULT 'managed'
    CONSTRAINT profiles_ai_provider_preference_check
    CHECK (ai_provider_preference IN ('managed', 'byok'));

-- Step 2: data migration — existing BYOK users keep their effective behaviour.
-- The predicate matches EXACTLY what the resolver's credential read considers
-- active (getActiveEncryptedCredential filters `is_active = true` only), so a
-- user whose key is actually in use can never be left on 'managed'.
-- Uses a correlated EXISTS rather than a JOIN to avoid accidental fan-out if
-- a user somehow has >1 active row (the application enforces one-active, but
-- this migration is defensive).
UPDATE public.profiles p
SET    ai_provider_preference = 'byok'
WHERE  EXISTS (
         SELECT 1
         FROM   public.ai_provider_credentials c
         WHERE  c.user_id   = p.user_id
           AND  c.is_active = true
       );
