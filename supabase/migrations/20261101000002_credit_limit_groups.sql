-- Credit limit groups: multiple credit cards can share one issuer credit limit.
-- Each card retains its own billing cycle, due date, and payment obligations.
-- The group tracks the combined limit for display; each card's own credit_limit_minor
-- is set to NULL when the card is part of a group (avoid double-counting).

CREATE TABLE IF NOT EXISTS credit_limit_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name        text NOT NULL,
  -- Total issuer-approved limit shared across all cards in this group, in minor units.
  limit_minor bigint NOT NULL CHECK (limit_minor >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE credit_limit_groups ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own groups"
  ON credit_limit_groups FOR ALL
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Trigger: keep updated_at current.
CREATE TRIGGER set_updated_at_credit_limit_groups
  BEFORE UPDATE ON credit_limit_groups
  FOR EACH ROW EXECUTE FUNCTION moddatetime(updated_at);

-- Foreign key from accounts to the group they belong to (nullable: most cards have no group).
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS limit_group_id uuid REFERENCES credit_limit_groups(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS accounts_limit_group_id_idx ON accounts (limit_group_id)
  WHERE limit_group_id IS NOT NULL;
