-- Worker liveness is exposed by /api/health so payment jobs can be distinguished
-- from a healthy web process when the background worker is stopped or stale.
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_name text PRIMARY KEY,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
