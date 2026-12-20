-- 009_indexes.sql: Secondary and partial indexes for worker queues, admin views, and retention sweeps.

CREATE INDEX IF NOT EXISTS jobs_pending_run_at
  ON jobs(run_at, created_at)
  WHERE done_at IS NULL;

CREATE INDEX IF NOT EXISTS jobs_kind_ref_created
  ON jobs(kind, reference_id, created_at DESC);

CREATE INDEX IF NOT EXISTS jobs_done_at
  ON jobs(done_at)
  WHERE done_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS submission_events_sub_created
  ON submission_events(submission_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS submission_events_cipher_created
  ON submission_events(created_at)
  WHERE link_cipher IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_action_target_created
  ON audit(action, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_created_at
  ON audit(created_at DESC);

CREATE INDEX IF NOT EXISTS submissions_user_created
  ON submissions(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS submissions_retention
  ON submissions(completed_at)
  WHERE completed_at IS NOT NULL AND link_cipher IS NOT NULL;

CREATE INDEX IF NOT EXISTS orders_submission_id
  ON orders(submission_id);

CREATE INDEX IF NOT EXISTS orders_user_created
  ON orders(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_status_updated
  ON orders(status, updated_at, created_at);

CREATE INDEX IF NOT EXISTS notifications_user_created
  ON notifications(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS notifications_user_unread
  ON notifications(user_id)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS sessions_user_id
  ON sessions(user_id);

CREATE INDEX IF NOT EXISTS sessions_expires_at
  ON sessions(expires_at);

CREATE INDEX IF NOT EXISTS oauth_states_expires_at
  ON oauth_states(expires_at);

CREATE INDEX IF NOT EXISTS rate_limits_reset_at
  ON rate_limits(reset_at);

CREATE INDEX IF NOT EXISTS idempotency_created_at
  ON idempotency(created_at);

CREATE INDEX IF NOT EXISTS tasks_active_ends_at
  ON tasks(ends_at)
  WHERE state IN ('OPEN', 'PAUSED');

CREATE INDEX IF NOT EXISTS privacy_requests_state_created
  ON privacy_requests(state, created_at);
