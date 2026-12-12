-- Refund lifecycle metadata used by payments.ts.
-- Existing refunds remain valid; legacy SENDING/SUCCEEDED rows receive timestamps
-- from their existing update/create timestamps so stale-request recovery can see them.
ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS review_stage text,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT '';

UPDATE refunds
SET started_at = CASE
      WHEN status = 'SENDING' THEN coalesce(started_at, updated_at, created_at)
      ELSE started_at
    END,
    completed_at = CASE
      WHEN status = 'SUCCEEDED' THEN coalesce(completed_at, updated_at, created_at)
      ELSE completed_at
    END,
    last_error = coalesce(last_error, '');

ALTER TABLE refunds
  ALTER COLUMN last_error SET DEFAULT '',
  ALTER COLUMN last_error SET NOT NULL;

CREATE INDEX IF NOT EXISTS refunds_sending_started_at
  ON refunds(started_at)
  WHERE status = 'SENDING';
