ALTER TABLE settings
  ADD COLUMN IF NOT EXISTS priority_capacity integer NOT NULL DEFAULT 10 CHECK (priority_capacity > 0),
  ADD COLUMN IF NOT EXISTS priority_used integer NOT NULL DEFAULT 0 CHECK (priority_used >= 0);

CREATE TABLE IF NOT EXISTS settings_migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Seed the first quota with currently active priority requests so a rollout does not
-- ignore links that are already waiting for payment, distribution, or processing.
WITH first_application AS (
  INSERT INTO settings_migrations(name)
  VALUES ('priority_capacity_seed')
  ON CONFLICT DO NOTHING
  RETURNING name
), active_priority AS (
  SELECT count(*)::int AS used
  FROM submissions
  WHERE kind='PRIORITY' AND status IN ('UNQUEUED','QUEUED','PROCESSING','NEEDS_INPUT')
)
UPDATE settings
SET priority_used = active_priority.used
FROM active_priority
WHERE settings.id=1 AND EXISTS (SELECT 1 FROM first_application);

UPDATE settings
SET priority_open=false
WHERE id=1 AND priority_used >= priority_capacity;
