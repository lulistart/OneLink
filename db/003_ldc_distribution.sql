-- LDC 加急款到账后，把款项转入管理员 Linux DO 账户，再将链接排入优先队列。
-- 每笔付款只允许发起一次转账；网络结果不明确时保留 REVIEW 供人工核对。
CREATE TABLE IF NOT EXISTS ldc_distributions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid UNIQUE NOT NULL REFERENCES orders(id),
 request_no text UNIQUE NOT NULL,
 recipient_id text NOT NULL CHECK (recipient_id ~ '^[0-9]+$'),
 recipient_username text NOT NULL,
 amount_cents integer NOT NULL CHECK (amount_cents > 0),
 status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENDING','SUCCEEDED','REVIEW','FAILED','CANCELED')),
 provider_trade_no text UNIQUE,
 started_at timestamptz,
 completed_at timestamptz,
 resolution_note text NOT NULL DEFAULT '',
 last_error text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ldc_distribution_status ON ldc_distributions(status,created_at);
