import { query } from "./db";
import { isActiveStaff } from "./authz";
import { appUrl, demoMode, oauthConfigured, paymentConfigured } from "./env";
import type { Bootstrap, Settings, Task, User } from "./types";

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, "\\$&");
}

const TASK_COLUMNS = `t.id,t.title,t.description,t.kind,t.state,t.capacity,t.accepted,t.winners_count,t.min_trust,
  t.domains,t.starts_at,t.ends_at,t.created_at,t.seed_commit,t.announcement,t.cancel_reason,
  (SELECT count(*)::int FROM submissions s WHERE s.task_id=t.id AND s.entry_status='ACTIVE') AS candidate_count,
  (SELECT count(*)::int FROM submissions s WHERE s.task_id=t.id AND s.status IN ('QUEUED','PROCESSING','NEEDS_INPUT','SUCCEEDED','FAILED')) AS valid_count,
  (SELECT d.created_at FROM draws d WHERE d.task_id=t.id) AS drawn_at`;

export async function readSettings(): Promise<Settings> {
  const [row] = await query("SELECT site_name,announcement,priority_open,price_cents,priority_capacity,priority_used,domains,refund_hours,guest_preview FROM settings WHERE id=1");
  return row as Settings;
}

export async function listTasks(viewer: User | null): Promise<Task[]> {
  const staff = isActiveStaff(viewer);
  const rows = await query(`SELECT ${TASK_COLUMNS},
      (SELECT s.id FROM submissions s WHERE s.task_id=t.id AND s.user_id=$1) AS own_submission
    FROM tasks t
    WHERE $2::boolean OR t.state NOT IN ('DRAFT','CANCELED')
    ORDER BY (t.state='OPEN') DESC,(t.state='PAUSED') DESC,t.ends_at DESC,t.created_at DESC`, [viewer?.id ?? null, staff]);
  return rows as unknown as Task[];
}

/** 每个任务的提交状态统计（用于任务卡片与任务处理页）。 */
export async function taskSubmissionStats() {
  const rows = await query<{ task_id: string; total: number; queued: number; processing: number; needs_input: number; succeeded: number; failed: number }>(`
    SELECT task_id,
      count(*)::int AS total,
      count(*) FILTER (WHERE status='QUEUED')::int AS queued,
      count(*) FILTER (WHERE status='PROCESSING')::int AS processing,
      count(*) FILTER (WHERE status='NEEDS_INPUT')::int AS needs_input,
      count(*) FILTER (WHERE status='SUCCEEDED')::int AS succeeded,
      count(*) FILTER (WHERE status='FAILED')::int AS failed
    FROM submissions WHERE task_id IS NOT NULL GROUP BY task_id`);
  return new Map(rows.map(row => [row.task_id, row]));
}

export async function readTaskForStaff(taskId: string) {
  const [task] = await query(`SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.id=$1`, [taskId]);
  return task ? (task as unknown as Task) : null;
}

export async function readTask(taskId: string, viewer: User | null) {
  const staff = isActiveStaff(viewer);
  const [task] = await query(`SELECT ${TASK_COLUMNS},
      (SELECT s.id FROM submissions s WHERE s.task_id=t.id AND s.user_id=$2) AS own_submission
    FROM tasks t WHERE t.id=$1 AND (t.state NOT IN ('DRAFT','CANCELED') OR $3::boolean)`, [taskId, viewer?.id ?? null, staff]);
  if (!task) return null;
  const [own] = viewer
    ? await query(`SELECT id,status,entry_status,entry_code,note,created_at,updated_at FROM submissions WHERE task_id=$1 AND user_id=$2`, [taskId, viewer.id])
    : [undefined];
  const [draw] = await query("SELECT seed,seed_commit,candidates,snapshot_hash,winners,algorithm,created_at FROM draws WHERE task_id=$1", [taskId]);
  return { task: task as unknown as Task, own: own ?? null, draw: draw ?? null };
}

export async function publicWinners(taskId: string) {
  const [draw] = await query("SELECT winners,seed,created_at FROM draws WHERE task_id=$1", [taskId]);
  return draw ?? null;
}

export async function ownSubmissions(userId: string) {
  return await query(`SELECT s.id,s.user_id,s.task_id,s.kind,s.status,s.entry_status,s.host,s.note,s.assigned_to,
      s.queued_at,s.created_at,s.updated_at,s.completed_at,t.title AS task_title,o.status AS order_status,o.id AS order_id,
      d.status AS distribution_status,r.status AS refund_status,r.review_stage AS refund_review_stage,
      (SELECT e.body FROM submission_events e WHERE e.submission_id=s.id AND NOT e.internal
        AND e.kind IN ('REPLY','SUCCEEDED','FAILED','NEEDS_INPUT','CORRECTED') ORDER BY e.created_at DESC,e.id DESC LIMIT 1) AS latest_reply
    FROM submissions s LEFT JOIN tasks t ON t.id=s.task_id LEFT JOIN orders o ON o.submission_id=s.id
    LEFT JOIN ldc_distributions d ON d.order_id=o.id LEFT JOIN refunds r ON r.order_id=o.id
    WHERE s.user_id=$1 ORDER BY s.created_at DESC LIMIT 200`, [userId]);
}

export async function readSubmission(submissionId: string) {
  const [row] = await query(`SELECT s.*,t.title AS task_title,t.kind AS task_kind,t.state AS task_state,t.ends_at AS task_ends_at,
      u.name AS user_name,u.username AS username,u.linuxdo_id AS linuxdo_id,
      a.name AS assigned_name,o.status AS order_status,o.id AS order_id,o.amount_cents,o.paid_at,o.created_at AS order_created_at,
      d.status AS distribution_status,r.status AS refund_status,r.review_stage AS refund_review_stage
    FROM submissions s LEFT JOIN tasks t ON t.id=s.task_id LEFT JOIN users u ON u.id=s.user_id
    LEFT JOIN users a ON a.id=s.assigned_to LEFT JOIN orders o ON o.submission_id=s.id
    LEFT JOIN ldc_distributions d ON d.order_id=o.id LEFT JOIN refunds r ON r.order_id=o.id
    WHERE s.id=$1`, [submissionId]);
  return row ?? null;
}

export async function submissionEvents(submissionId: string, internal: boolean) {
  return await query(`SELECT e.id,e.kind,e.body,e.internal,e.created_at,u.name AS actor_name
    FROM submission_events e LEFT JOIN users u ON u.id=e.actor_id
    WHERE e.submission_id=$1 AND ($2::boolean OR e.internal=false)
    ORDER BY e.created_at`, [submissionId, internal]);
}

export async function ownOrders(userId: string) {
  return await query(`SELECT o.id,o.order_no,o.amount_cents,o.status,o.created_at,o.paid_at,o.refunded_at,o.checkout_url,
      o.cancel_requested,s.id AS submission_id,s.host,s.status AS submission_status,t.title AS task_title,
      d.status AS distribution_status,r.status AS refund_status,r.review_stage AS refund_review_stage
    FROM orders o JOIN submissions s ON s.id=o.submission_id LEFT JOIN tasks t ON t.id=s.task_id
    LEFT JOIN ldc_distributions d ON d.order_id=o.id
    LEFT JOIN refunds r ON r.order_id=o.id WHERE o.user_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [userId]);
}

export async function readOrder(orderId: string) {
  const [row] = await query(`SELECT o.*,s.host,s.status AS submission_status,s.kind AS submission_kind,u.name AS user_name,
      d.status AS distribution_status,d.request_no AS distribution_request_no,d.provider_trade_no AS distribution_trade_no,
      d.recipient_username AS distribution_recipient_username,d.last_error AS distribution_error,
      r.status AS refund_status,r.reason AS refund_reason,r.review_stage AS refund_review_stage,r.last_error AS refund_error
    FROM orders o JOIN submissions s ON s.id=o.submission_id JOIN users u ON u.id=o.user_id
    LEFT JOIN ldc_distributions d ON d.order_id=o.id
    LEFT JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`, [orderId]);
  return row ?? null;
}

export async function notifications(userId: string) {
  return await query("SELECT id,title,body,reference_id,read_at,created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [userId]);
}

export async function unreadNotificationCount(userId: string): Promise<number> {
  const [row] = await query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL", [userId]);
  return row?.n || 0;
}

export async function counters(user: User | null): Promise<Record<string, number>> {
  const stats: Record<string, number> = {};
  if (!user) return stats;
  const [mine] = await query(`SELECT
      count(*) FILTER (WHERE status='QUEUED')::int AS queued,
      count(*) FILTER (WHERE status='PROCESSING')::int AS processing,
      count(*) FILTER (WHERE status='NEEDS_INPUT')::int AS needs_input,
      count(*) FILTER (WHERE status='SUCCEEDED')::int AS succeeded,
      count(*) FILTER (WHERE status='FAILED')::int AS failed,
      count(*) FILTER (WHERE kind='PRIORITY' AND status IN ('QUEUED','PROCESSING','NEEDS_INPUT'))::int AS priority_active
    FROM submissions WHERE user_id=$1`, [user.id]);
  Object.assign(stats, mine);
  const [unread] = await query("SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL", [user.id]);
  stats.unread = unread.n;
  if (!isActiveStaff(user)) return stats;
  const [flow] = await query(`SELECT
      count(*) FILTER (WHERE status='QUEUED' AND kind='PRIORITY')::int AS priority_queue,
      count(*) FILTER (WHERE status='QUEUED' AND kind<>'PRIORITY')::int AS free_queue,
      count(*) FILTER (WHERE status='PROCESSING')::int AS staff_processing,
      count(*) FILTER (WHERE status='NEEDS_INPUT')::int AS staff_needs_input,
      count(*) FILTER (WHERE status='SUCCEEDED')::int AS staff_succeeded,
      count(*) FILTER (WHERE status='FAILED')::int AS staff_failed,
      count(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date=(now() AT TIME ZONE 'Asia/Shanghai')::date)::int AS today_submissions,
      count(*) FILTER (WHERE (completed_at AT TIME ZONE 'Asia/Shanghai')::date=(now() AT TIME ZONE 'Asia/Shanghai')::date AND status='SUCCEEDED')::int AS today_succeeded,
      count(*) FILTER (WHERE (completed_at AT TIME ZONE 'Asia/Shanghai')::date=(now() AT TIME ZONE 'Asia/Shanghai')::date AND status='FAILED')::int AS today_failed
    FROM submissions`);
  Object.assign(stats, flow);
  const [money] = await query(`SELECT
      COALESCE(sum(amount_cents) FILTER (WHERE status IN ('PAID','REFUND_PENDING','REFUND_REVIEW')),0)::int AS paid_cents,
      COALESCE(sum(amount_cents) FILTER (WHERE status='REFUNDED'),0)::int AS refunded_cents,
      count(*) FILTER (WHERE status='PENDING')::int AS pending_orders,
      count(*) FILTER (WHERE status='REVIEW')::int AS review_orders,
      count(*) FILTER (WHERE status IN ('REFUND_PENDING','REFUND_REVIEW'))::int AS refund_open
    FROM orders`);
  Object.assign(stats, money);
  const [awaiting] = await query(`SELECT count(*)::int AS n FROM tasks t WHERE t.kind='LOTTERY' AND t.state='CLOSED'
    AND NOT EXISTS(SELECT 1 FROM draws d WHERE d.task_id=t.id)`);
  stats.awaiting_draw = awaiting.n;
  const [privacy] = await query("SELECT count(*)::int AS n FROM privacy_requests WHERE state='OPEN'");
  stats.privacy_open = privacy.n;
  return stats;
}

export async function staffUsers(options: { query?: string; page?: number; pageSize?: number } = {}) {
  const search = (options.query || "").trim().slice(0, 100);
  const pageSize = Math.min(50, Math.max(1, Math.trunc(options.pageSize || 25)));
  const requestedPage = Math.max(1, Math.trunc(options.page || 1));
  const values: unknown[] = [];
  const where = search
    ? `WHERE (name ILIKE $1 ESCAPE E'\\\\' OR username ILIKE $1 ESCAPE E'\\\\'
        OR linuxdo_id::text ILIKE $1 ESCAPE E'\\\\' OR id::text ILIKE $1 ESCAPE E'\\\\')`
    : "";
  if (search) values.push(`%${escapeLike(search)}%`);
  const [count] = await query<{ total: number }>(`SELECT count(*)::int AS total FROM users ${where}`, values);
  const total = Number(count?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const queryValues = [...values, pageSize, (page - 1) * pageSize];
  const rows = await query(`SELECT id,linuxdo_id,username,name,avatar,trust_level,role,banned,created_at,
      (SELECT count(*)::int FROM submissions s WHERE s.user_id=users.id) AS submissions,
      (SELECT count(*)::int FROM orders o WHERE o.user_id=users.id AND o.status IN ('PAID','REFUND_PENDING'))::int AS paid_orders
    FROM users ${where}
    ORDER BY (role='OWNER') DESC,(role='OPERATOR') DESC,created_at DESC,id
    LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`, queryValues);
  return { rows, total, page, pageSize, totalPages };
}

export async function staffAssignees() {
  return await query(`SELECT id,username,name,role,banned FROM users
    WHERE role IN ('OWNER','OPERATOR') AND NOT banned
    ORDER BY (role='OWNER') DESC,created_at DESC,id`);
}

export async function staffSubmissions(filter: { status?: string; kind?: string; taskId?: string; query?: string; order?: "queue" | "recent"; limit?: number; offset?: number }) {
  const where: string[] = ["1=1"]; const values: unknown[] = [];
  if (filter.status) { values.push(filter.status); where.push(`s.status=$${values.length}`); }
  if (filter.kind) { values.push(filter.kind); where.push(`s.kind=$${values.length}`); }
  if (filter.taskId) { values.push(filter.taskId); where.push(`s.task_id=$${values.length}`); }
  if (filter.query) {
    const search = filter.query.trim().slice(0, 100);
    if (search) {
      values.push(`%${escapeLike(search)}%`);
      where.push(`(u.name ILIKE $${values.length} ESCAPE E'\\\\' OR o.order_no ILIKE $${values.length} ESCAPE E'\\\\' OR s.host ILIKE $${values.length} ESCAPE E'\\\\')`);
    }
  }
  // 未完成记录优先；已付款加急排在前面，管理员仍可自主选择处理。
  const order = filter.order === "recent" ? "s.created_at DESC,s.id" :
    "(s.status IN ('QUEUED','PROCESSING','NEEDS_INPUT')) DESC,(s.kind='PRIORITY') DESC,s.queued_at NULLS LAST,s.created_at,s.id";
  const limit = Math.min(300, Math.max(1, Math.trunc(filter.limit || 300)));
  const offset = Math.max(0, Math.trunc(filter.offset || 0));
  values.push(limit, offset);
  return await query(`SELECT s.id,s.kind,s.status,s.entry_status,s.host,s.note,s.assigned_to,s.queued_at,s.created_at,s.updated_at,
      u.name AS user_name,u.username AS username,t.title AS task_title,a.name AS assigned_name,
      o.status AS order_status,o.id AS order_id,o.order_no
    FROM submissions s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN tasks t ON t.id=s.task_id
    LEFT JOIN users a ON a.id=s.assigned_to LEFT JOIN orders o ON o.submission_id=s.id
    WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
}

export async function staffOrders() {
  return await query(`SELECT o.id,o.order_no,o.amount_cents,o.status,o.created_at,o.paid_at,o.gateway_trade_no,o.cancel_requested,
      o.config_version,s.id AS submission_id,s.host,s.status AS submission_status,u.name AS user_name,
      d.status AS distribution_status,d.request_no AS distribution_request_no,d.provider_trade_no AS distribution_trade_no,
      d.recipient_id AS distribution_recipient_id,d.recipient_username AS distribution_recipient_username,
      d.amount_cents AS distribution_amount_cents,d.last_error AS distribution_error,
      payment_review.reason AS payment_review_reason,
      r.status AS refund_status,r.reason AS refund_reason,r.id AS refund_id,r.review_stage AS refund_review_stage,r.last_error AS refund_error,
      r.distribution_returned_at,r.distribution_return_evidence,ra.attempt_no AS refund_attempt_no,
      ra.status AS refund_attempt_status
    FROM orders o JOIN submissions s ON s.id=o.submission_id JOIN users u ON u.id=o.user_id
    LEFT JOIN ldc_distributions d ON d.order_id=o.id
    LEFT JOIN refunds r ON r.order_id=o.id
    LEFT JOIN refund_attempts ra ON ra.id=r.active_attempt_id
    LEFT JOIN LATERAL (
      SELECT a.detail->>'reason' AS reason FROM audit a
      WHERE a.action='PAYMENT_REVIEW' AND a.target_id=o.id::text
      ORDER BY a.created_at DESC LIMIT 1
    ) payment_review ON true
    ORDER BY (o.status IN ('REVIEW','REFUND_PENDING','REFUND_REVIEW')) DESC,o.created_at DESC LIMIT 200`);
}

export async function auditLog() {
  return await query(`SELECT a.id,a.action,a.target_id,a.detail,a.created_at,u.name AS actor_name
    FROM audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 80`);
}

export async function privacyQueue() {
  return await query(`SELECT p.id,p.state,p.created_at,u.id AS user_id,u.name FROM privacy_requests p JOIN users u ON u.id=p.user_id
    WHERE p.state='OPEN' ORDER BY p.created_at`);
}

export async function queueOverview() {
  const [next] = await query(`SELECT s.id,s.kind,s.queued_at,u.name AS user_name FROM submissions s JOIN users u ON u.id=s.user_id
    WHERE s.status='QUEUED' ORDER BY (s.kind='PRIORITY') DESC,s.queued_at,s.id LIMIT 1`);
  return next ?? null;
}

/** 加急积压数量：已付款待处理 + 处理中，供前台透明展示，避免承诺确定时间。 */
export async function priorityBacklog() {
  const [row] = await query(`SELECT
      count(*) FILTER (WHERE status='QUEUED')::int AS queued,
      count(*) FILTER (WHERE status='PROCESSING')::int AS processing
    FROM submissions WHERE kind='PRIORITY'`);
  return { queued: row?.queued || 0, processing: row?.processing || 0, waiting: (row?.queued || 0) + (row?.processing || 0) };
}

export async function getBootstrap(viewer: User | null, csrf: string): Promise<Bootstrap> {
  const staff = isActiveStaff(viewer);
  const settings = await readSettings();
  return {
    user: viewer,
    csrf,
    demo: demoMode(),
    oauth: oauthConfigured(),
    payment: paymentConfigured(),
    appUrl: appUrl(),
    settings,
    tasks: viewer || settings.guest_preview ? await listTasks(viewer) : [],
    submissions: viewer ? (await ownSubmissions(viewer.id)) as never[] : [],
    orders: viewer ? (await ownOrders(viewer.id)) as never[] : [],
    notifications: viewer ? (await notifications(viewer.id)) as never[] : [],
    stats: await counters(viewer),
    ...(staff ? { audit: await auditLog() as never[] } : {})
  };
}
