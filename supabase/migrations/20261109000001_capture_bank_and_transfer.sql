-- ATC Phase 3+: bank extraction + self-transfer detection columns
--
-- capture_events: store extracted bank from notification text
-- capture_candidates: store bank, account_hint, and transfer-pair link

-- capture_events
ALTER TABLE capture_events
  ADD COLUMN IF NOT EXISTS extracted_bank TEXT;

-- capture_candidates
ALTER TABLE capture_candidates
  ADD COLUMN IF NOT EXISTS bank TEXT,
  ADD COLUMN IF NOT EXISTS account_hint TEXT,
  -- UUID of the paired transfer candidate (no FK — both rows must exist first)
  ADD COLUMN IF NOT EXISTS linked_transfer_candidate_id UUID,
  ADD COLUMN IF NOT EXISTS transfer_confidence REAL;

-- Index to find counterpart candidates quickly during transfer detection
CREATE INDEX IF NOT EXISTS idx_capture_candidates_transfer_match
  ON capture_candidates (user_id, amount_minor, direction, review_status)
  WHERE linked_transfer_candidate_id IS NULL;
