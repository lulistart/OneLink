CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), linuxdo_id text UNIQUE NOT NULL,
 username text NOT NULL, name text NOT NULL, avatar text NOT NULL DEFAULT '', trust_level integer NOT NULL DEFAULT 0,
 role text NOT NULL DEFAULT 'USER' CHECK (role IN ('USER','OPERATOR','OWNER')),
 banned boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), csrf text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_states (
 token_hash text PRIMARY KEY, browser_hash text NOT NULL, return_to text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
 id integer PRIMARY KEY CHECK (id=1), site_name text NOT NULL DEFAULT 'OneLink',
 announcement text NOT NULL DEFAULT '每一次提交，都值得被认真处理。',
 priority_open boolean NOT NULL DEFAULT false, price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents>=0),
 domains text[] NOT NULL DEFAULT '{}', refund_hours integer NOT NULL DEFAULT 24 CHECK (refund_hours=24)
);
INSERT INTO settings(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS tasks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, description text NOT NULL DEFAULT '',
 kind text NOT NULL CHECK (kind IN ('STANDARD','LOTTERY')), state text NOT NULL DEFAULT 'DRAFT'
 CHECK (state IN ('DRAFT','OPEN','PAUSED','CLOSED','COMPLETED','CANCELED')),
 capacity integer NOT NULL CHECK (capacity>0), accepted integer NOT NULL DEFAULT 0 CHECK (accepted>=0 AND accepted<=capacity),
 winners_count integer NOT NULL DEFAULT 0 CHECK (winners_count>=0 AND winners_count<=capacity),
 min_trust integer NOT NULL DEFAULT 0 CHECK (min_trust BETWEEN 0 AND 4), domains text[] NOT NULL,
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL, CHECK (ends_at>starts_at),
 seed_cipher text NOT NULL DEFAULT '', seed_commit text NOT NULL DEFAULT '', announcement text NOT NULL DEFAULT '',
 cancel_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS submissions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id), task_id uuid REFERENCES tasks(id),
 kind text NOT NULL CHECK (kind IN ('STANDARD','LOTTERY','PRIORITY')),
 status text NOT NULL CHECK (status IN ('UNQUEUED','QUEUED','PROCESSING','NEEDS_INPUT','SUCCEEDED','FAILED','WITHDRAWN','CANCELED','NOT_SELECTED')),
 entry_status text NOT NULL DEFAULT 'ACTIVE', entry_code text NOT NULL UNIQUE,
 link_cipher text, fingerprint text NOT NULL, host text NOT NULL, note text NOT NULL DEFAULT '',
 active boolean NOT NULL DEFAULT true, assigned_to uuid REFERENCES users(id), queued_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
 UNIQUE(task_id,user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS submission_task_link ON submissions(task_id,fingerprint) WHERE task_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS submission_active_link ON submissions(user_id,fingerprint) WHERE active;
CREATE INDEX IF NOT EXISTS submission_queue ON submissions(status,kind,queued_at);
CREATE TABLE IF NOT EXISTS submission_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), submission_id uuid NOT NULL REFERENCES submissions(id),
 actor_id uuid REFERENCES users(id), kind text NOT NULL, body text NOT NULL DEFAULT '', internal boolean NOT NULL DEFAULT false,
 link_cipher text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS draws (
 task_id uuid PRIMARY KEY REFERENCES tasks(id), seed text NOT NULL, seed_commit text NOT NULL,
 candidates jsonb NOT NULL, snapshot_hash text NOT NULL, winners jsonb NOT NULL, algorithm text NOT NULL DEFAULT 'HMAC-SHA256-v1',
 actor_id uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS task_snapshots (
 task_id uuid PRIMARY KEY REFERENCES tasks(id), candidates jsonb NOT NULL, snapshot_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_no text UNIQUE NOT NULL, user_id uuid NOT NULL REFERENCES users(id),
 submission_id uuid NOT NULL REFERENCES submissions(id), amount_cents integer NOT NULL CHECK (amount_cents>0),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','REVIEW','PAID','CLOSED','REFUND_PENDING','REFUNDED','REFUND_REVIEW')),
 config_version text NOT NULL, merchant_id text NOT NULL, rules_version text NOT NULL DEFAULT 'v1',
 gateway_trade_no text UNIQUE, checkout_url text, cancel_requested boolean NOT NULL DEFAULT false,
 paid_at timestamptz, refunded_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS order_active ON orders(submission_id) WHERE status IN ('PENDING','REVIEW','PAID','REFUND_PENDING','REFUND_REVIEW');
CREATE TABLE IF NOT EXISTS refunds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid UNIQUE NOT NULL REFERENCES orders(id),
 request_id text UNIQUE NOT NULL, status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENDING','SUCCEEDED','REVIEW')),
 reason text NOT NULL, requested_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id), title text NOT NULL, body text NOT NULL DEFAULT '',
 reference_id text, event_key text NOT NULL, read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,event_key)
);
CREATE TABLE IF NOT EXISTS audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid REFERENCES users(id), action text NOT NULL,
 target_id text, detail jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, reference_id uuid,
 unique_key text UNIQUE NOT NULL, attempts integer NOT NULL DEFAULT 0, run_at timestamptz NOT NULL DEFAULT now(),
 locked_until timestamptz, done_at timestamptz, last_error text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rate_limits (
 bucket text PRIMARY KEY, hits integer NOT NULL DEFAULT 1, reset_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency (
 user_id uuid NOT NULL REFERENCES users(id), key text NOT NULL, action text NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,key)
);
CREATE TABLE IF NOT EXISTS privacy_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id), state text NOT NULL DEFAULT 'OPEN',
 created_at timestamptz NOT NULL DEFAULT now()
);
