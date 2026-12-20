import { pool, query, transaction } from "../src/lib/db";
import { merchant, queryGateway } from "../src/lib/gateway";
import { confirmPayment, enqueuePaymentChecks, reviewStaleRequests, runDistribution, runRefund } from "../src/lib/payments";
import { audit, notify, staffNotify } from "../src/lib/events";
import { freezeTask } from "../src/lib/service";

const INTERVAL_MS = Number(process.env.WORKER_INTERVAL_MS || 5000);
const HEARTBEAT_INTERVAL_MS = Number(process.env.WORKER_HEARTBEAT_INTERVAL_MS || 10000);
const MAINTENANCE_INTERVAL_MS = Number(process.env.WORKER_MAINTENANCE_MS || 600_000);
const MAX_ATTEMPTS = Number(process.env.WORKER_MAX_ATTEMPTS || 20);
const LEASE = "2 minutes";

type Job = {
  id: string; kind: string; reference_id: string | null; unique_key: string;
  attempts: number; locked_until: Date | string;
};

/** 每次最多认领 4 条，确保串行外部请求总超时远小于 2 分钟租约。 */
async function claimJobs(limit = 4): Promise<Job[]> {
  return transaction(async db => {
    const rows = await query<Job>(`WITH picked AS (
        SELECT id FROM jobs
        WHERE done_at IS NULL AND run_at<=now() AND (locked_until IS NULL OR locked_until<now())
        ORDER BY run_at,created_at LIMIT $1 FOR UPDATE SKIP LOCKED
      )
      UPDATE jobs j
      SET locked_until=now()+interval '${LEASE}', attempts=j.attempts+1
      FROM picked
      WHERE j.id=picked.id
      RETURNING j.id,j.kind,j.reference_id,j.unique_key,j.attempts,j.locked_until`, [limit], db);
    return rows;
  });
}

async function finish(job: Job, error?: unknown) {
  if (!error) {
    await query(
      "UPDATE jobs SET done_at=now(),locked_until=NULL,last_error=NULL WHERE id=$1 AND locked_until=$2",
      [job.id, job.locked_until]
    );
    return;
  }
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  if (job.attempts >= MAX_ATTEMPTS) {
    await query(
      "UPDATE jobs SET done_at=now(),locked_until=NULL,last_error=$3 WHERE id=$1 AND locked_until=$2",
      [job.id, job.locked_until, `达到最大重试次数(${MAX_ATTEMPTS})：${message}`]
    );
    await staffNotify(
      pool,
      `后台作业 ${job.kind} 多次失败已停止重试`,
      `作业 ${job.id}（关联 ${job.reference_id || "无"}）在重试 ${job.attempts} 次后仍失败：${message}`,
      null,
      `job-dead:${job.id}`,
      true
    );
    console.error(`job ${job.kind} ${job.id} dead-lettered after ${job.attempts} attempts: ${message}`);
    return;
  }
  await query(`UPDATE jobs SET locked_until=NULL,last_error=$3,
    run_at=now()+least(300,15*greatest(attempts,1))*interval '1 second'
    WHERE id=$1 AND locked_until=$2`, [job.id, job.locked_until, message]);
  console.error(`job ${job.kind} ${job.id} failed (attempt ${job.attempts}): ${message}`);
}

async function checkPayment(orderId: string) {
  const [order] = await query("SELECT * FROM orders WHERE id=$1", [orderId]);
  if (!order || !["PENDING", "REVIEW"].includes(order.status)) return;
  const gateway = await queryGateway(order.order_no, merchant(order.config_version));
  if (gateway.state !== "PAID" || gateway.amountCents === undefined) return;
  if (gateway.orderNo && gateway.orderNo !== order.order_no) {
    await confirmPayment({ orderNo: order.order_no, tradeNo: gateway.tradeNo || "", amountCents: null, pid: gateway.pid });
    return;
  }
  await confirmPayment({
    orderNo: order.order_no,
    tradeNo: gateway.tradeNo || "",
    amountCents: gateway.amountCents,
    pid: gateway.pid
  });
}

async function processJobs() {
  const jobs = await claimJobs();
  for (const job of jobs) {
    try {
      if (job.kind === "CHECK_PAYMENT" && job.reference_id) await checkPayment(job.reference_id);
      else if (job.kind === "DISTRIBUTE" && job.reference_id) await runDistribution(job.reference_id);
      else if (job.kind === "REFUND" && job.reference_id) await runRefund(job.reference_id, job.unique_key);
      await finish(job);
    } catch (error) { await finish(job, error); }
  }
  return jobs.length;
}

/** 到期或满额任务收尾：新提交接口也同步检查，定时器只是兜底。 */
async function closeDueTasks() {
  const rows = await query(`SELECT id FROM tasks WHERE state IN ('OPEN','PAUSED')
    AND (accepted>=capacity OR ends_at<=now()) LIMIT 50`);
  for (const row of rows) await transaction(db => freezeTask(db, row.id));
  return rows.length;
}

/** 本地超时不等于网关关闭：仍可能付款的订单不能直接当作不存在。 */
async function reviewStaleOrders() {
  const stale = await query(`SELECT o.id,o.order_no,o.submission_id FROM orders o
    WHERE o.status='PENDING' AND o.created_at < now()-interval '24 hours'
    AND NOT EXISTS(SELECT 1 FROM orders x WHERE x.submission_id=o.submission_id AND x.status='PAID')`);
  for (const order of stale) {
    await query("UPDATE orders SET status='REVIEW',updated_at=now() WHERE id=$1 AND status='PENDING'", [order.id]);
    await staffNotify(pool, "订单长期未确认付款", `订单 ${order.order_no} 超过 24 小时仍未收到付款确认，请人工核对网关`, order.submission_id, `stale:${order.id}`, true);
  }
  return stale.length;
}

/** 付款后 24 小时未被受理：提醒用户与站长，但不未经申请自动取消。 */
async function remindUnclaimed() {
  const rows = await query(`SELECT o.id,o.order_no,o.user_id,o.submission_id,o.paid_at FROM orders o
    JOIN submissions s ON s.id=o.submission_id
    WHERE o.status='PAID' AND s.status='QUEUED' AND o.paid_at < now()-interval '24 hours' LIMIT 50`);
  for (const order of rows) {
    await notify(pool, order.user_id, "加急订单尚未被受理",
      "你的加急订单付款已超过 24 小时仍未被受理，可在“我的订单”申请全额退款", order.submission_id, `overdue:${order.id}`);
    await staffNotify(pool, "有超过 24 小时未受理的加急订单", `订单 ${order.order_no} 请尽快受理或按规则退款`, order.submission_id, `overdue-staff:${order.id}`, false);
  }
  return rows.length;
}

/** 保留策略：完结 30 天后删除链接正文，并清理过期的作业、会话、幂等记录与限流桶。 */
async function retentionCleanup() {
  const [links] = await query(`WITH cleared AS (
      UPDATE submissions SET link_cipher=NULL
      WHERE completed_at IS NOT NULL AND completed_at < now()-interval '30 days' AND link_cipher IS NOT NULL
      RETURNING 1)
    SELECT count(*)::int AS n FROM cleared`);
  const [history] = await query(`WITH cleared AS (
      UPDATE submission_events SET link_cipher=NULL
      WHERE created_at < now()-interval '30 days' AND link_cipher IS NOT NULL RETURNING 1)
    SELECT count(*)::int AS n FROM cleared`);
  await query("DELETE FROM jobs WHERE done_at IS NOT NULL AND ((kind='CHECK_PAYMENT' AND done_at < now()-interval '7 days') OR done_at < now()-interval '30 days')");
  await query("DELETE FROM rate_limits WHERE reset_at < now()-interval '1 hour'");
  await query("DELETE FROM oauth_states WHERE expires_at < now()-interval '1 hour'");
  await query("DELETE FROM sessions WHERE expires_at < now()-interval '1 day'");
  await query("DELETE FROM idempotency WHERE created_at < now()-interval '7 days'");
  if (links.n || history.n) {
    await audit(pool, null, "RETENTION_CLEANUP", null, { links: links.n, history: history.n });
    console.log(`retention: cleared ${links.n} links, ${history.n} history entries`);
  }
}

let running = true;
let heartbeatTimer: NodeJS.Timeout | undefined;
let sleepTimer: NodeJS.Timeout | undefined;
let wakeSleep: (() => void) | undefined;
let heartbeatInFlight: Promise<void> | null = null;
let lastMaintenanceAt = 0;

function heartbeat() {
  if (!running) return;
  heartbeatInFlight = (async () => {
    try {
      await query(`INSERT INTO worker_heartbeats(worker_name,last_seen_at)
        VALUES('primary',now())
        ON CONFLICT(worker_name) DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at`);
    } catch (error) {
      console.error("[worker] heartbeat failed:", error instanceof Error ? error.message : error);
    } finally {
      heartbeatInFlight = null;
      if (running) heartbeatTimer = setTimeout(heartbeat, HEARTBEAT_INTERVAL_MS);
    }
  })();
}

async function tick() {
  const jobs = await processJobs();
  const paymentReviews = await reviewStaleRequests();
  const closed = await closeDueTasks();
  const queued = await enqueuePaymentChecks();
  let stale = 0;
  let reminded = 0;
  const now = Date.now();
  if (now - lastMaintenanceAt >= MAINTENANCE_INTERVAL_MS) {
    lastMaintenanceAt = now;
    stale = await reviewStaleOrders();
    reminded = await remindUnclaimed();
    await retentionCleanup();
  }
  if (jobs || paymentReviews || closed || queued || stale || reminded)
    console.log(`[worker] jobs=${jobs} paymentReviews=${paymentReviews} closed=${closed} enqueued=${queued} stale=${stale} reminded=${reminded}`);
}

async function main() {
  console.log(`[worker] started, interval ${INTERVAL_MS}ms`);
  heartbeat();
  const shutdown = () => {
    running = false;
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    if (sleepTimer) clearTimeout(sleepTimer);
    wakeSleep?.();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  while (running) {
    try { await tick(); }
    catch (error) { console.error("[worker] tick failed:", error instanceof Error ? error.message : error); }
    if (!running) break;
    await new Promise<void>(resolve => {
      wakeSleep = resolve;
      sleepTimer = setTimeout(() => { wakeSleep = undefined; resolve(); }, INTERVAL_MS);
    });
  }
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  if (heartbeatInFlight) await heartbeatInFlight;
  await pool.end();
  console.log("[worker] stopped");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
