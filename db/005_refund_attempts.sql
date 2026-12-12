-- 每次退款外部请求使用独立 attempt，避免旧 worker 回包覆盖人工重试后的状态。
CREATE TABLE IF NOT EXISTS refund_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id uuid NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  job_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('PENDING','SENDING','SUCCEEDED','REVIEW','SUPERSEDED')),
  evidence text NOT NULL DEFAULT '',
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(refund_id, attempt_no)
);

ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS active_attempt_id uuid,
  ADD COLUMN IF NOT EXISTS distribution_returned_at timestamptz,
  ADD COLUMN IF NOT EXISTS distribution_return_evidence text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='refunds_active_attempt_fk') THEN
    ALTER TABLE refunds ADD CONSTRAINT refunds_active_attempt_fk
      FOREIGN KEY(active_attempt_id) REFERENCES refund_attempts(id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS refund_attempts_refund_id_attempt_no
  ON refund_attempts(refund_id, attempt_no DESC);

-- 旧版只把资金回转凭据保存在 audit.detail；回填到退款记录供执行前校验。
UPDATE refunds r
SET distribution_returned_at = evidence.created_at,
    distribution_return_evidence = coalesce(nullif(evidence.detail->>'evidence', ''), '旧版站长流程已登记转回凭据，详见审计记录')
FROM (
  SELECT DISTINCT ON (target_id) target_id, created_at, detail
  FROM audit
  WHERE action='DISTRIBUTION_RETURN_CONFIRMED'
  ORDER BY target_id, created_at DESC
) evidence
WHERE evidence.target_id = r.order_id::text
  AND r.distribution_returned_at IS NULL;

-- 给已有的待执行、执行中、已完成和退款结果待核对记录建立 attempt 1。
-- PENDING 优先复用未完成 job；其他状态保留最近一个 job key 以识别晚到回包。
INSERT INTO refund_attempts(refund_id, attempt_no, job_key, status, started_at, completed_at)
SELECT r.id,
       1,
       coalesce(
         (SELECT j.unique_key FROM jobs j
          WHERE j.kind='REFUND' AND j.reference_id=r.id
            AND (r.status <> 'PENDING' OR j.done_at IS NULL)
          ORDER BY j.created_at DESC LIMIT 1),
         'refund:' || r.id::text || ':legacy:' || gen_random_uuid()::text
       ),
       CASE r.status WHEN 'PENDING' THEN 'PENDING' WHEN 'SENDING' THEN 'SENDING'
         WHEN 'SUCCEEDED' THEN 'SUCCEEDED' ELSE 'REVIEW' END,
       CASE WHEN r.status='SENDING' THEN coalesce(r.started_at,r.updated_at,r.created_at) ELSE r.started_at END,
       CASE WHEN r.status IN ('SUCCEEDED','REVIEW') THEN coalesce(r.completed_at,r.updated_at,r.created_at) ELSE r.completed_at END
FROM refunds r
WHERE r.status IN ('PENDING','SENDING','SUCCEEDED')
   OR (r.status='REVIEW' AND r.review_stage='GATEWAY_RESULT')
ON CONFLICT (refund_id, attempt_no) DO NOTHING;

UPDATE refunds r
SET active_attempt_id = a.id
FROM refund_attempts a
WHERE a.refund_id=r.id AND a.attempt_no=1 AND r.active_attempt_id IS NULL
  AND (r.status IN ('PENDING','SENDING','SUCCEEDED')
       OR (r.status='REVIEW' AND r.review_stage='GATEWAY_RESULT'));

-- Repair a legacy PENDING row that had no open job at migration time.
INSERT INTO jobs(kind, reference_id, unique_key)
SELECT 'REFUND', r.id, a.job_key
FROM refunds r JOIN refund_attempts a ON a.id=r.active_attempt_id
WHERE r.status='PENDING'
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind='REFUND' AND j.reference_id=r.id AND j.done_at IS NULL)
ON CONFLICT DO NOTHING;
