import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { User } from "../src/lib/types";

/**
 * 集成测试：直接跑真实 PostgreSQL（onelink_test），验证事务约束与并发行为。
 * 前置：数据库 onelink_test 已按文件名顺序应用 db/ 下全部 SQL 迁移（001–008；README 中有初始化命令）。
 */

const TEST_URL = process.env.TEST_DATABASE_URL || "postgresql://onelink:onelink_local_dev@127.0.0.1:5432/onelink_test";

type Modules = {
  db: typeof import("../src/lib/db");
  svc: typeof import("../src/lib/service");
  pay: typeof import("../src/lib/payments");
  env: typeof import("../src/lib/env");
  notify: typeof import("../src/app/api/payments/notify/route");
  sign: typeof import("../src/lib/gateway")["sign"];
};

let modules: Modules;

before(async () => {
  process.env.DATABASE_URL = TEST_URL;
  process.env.LINK_ENCRYPTION_KEY = process.env.LINK_ENCRYPTION_KEY || "2".repeat(64);
  process.env.LINK_FINGERPRINT_KEY = process.env.LINK_FINGERPRINT_KEY || "3".repeat(64);
  process.env.LDC_PID = "test-pid";
  process.env.LDC_KEY = "test-key";
  process.env.LDC_CONFIG_VERSION = "v1";
  process.env.LDC_DISTRIBUTE_CLIENT_ID = "test-distribution-client";
  process.env.LDC_DISTRIBUTE_CLIENT_SECRET = "test-distribution-secret";
  process.env.LDC_ADMIN_USER_ID = "123456";
  process.env.LDC_ADMIN_USERNAME = "test-admin";
  modules = {
    db: await import("../src/lib/db"),
    svc: await import("../src/lib/service"),
    pay: await import("../src/lib/payments"),
    env: await import("../src/lib/env"),
    notify: await import("../src/app/api/payments/notify/route"),
    sign: (await import("../src/lib/gateway")).sign
  };
  await modules.db.pool.query("SELECT 1");
});

after(async () => { await modules?.db.pool.end(); });

beforeEach(async () => {
  await modules.db.pool.query(`TRUNCATE users, tasks, submissions, submission_events, draws, task_snapshots,
    ldc_distributions, orders, refunds, refund_attempts, notifications, audit, jobs, rate_limits, idempotency, privacy_requests, sessions, oauth_states CASCADE`);
  await modules.db.pool.query("UPDATE settings SET priority_open=false,price_cents=0,priority_capacity=100,priority_used=0,domains=$1 WHERE id=1",
    [["example.com", "*.example.com"]]);
});

let counter = 0;
async function makeUser(role: User["role"] = "USER", trust = 3): Promise<User> {
  counter += 1;
  const { rows } = await modules.db.pool.query(
    "INSERT INTO users(linuxdo_id,username,name,trust_level,role) VALUES($1,$2,$3,$4,$5) RETURNING *",
    [`test-${counter}`, `user${counter}`, `用户${counter}`, trust, role]);
  return rows[0] as User;
}

async function makeTask(owner: User, overrides: Record<string, unknown> = {}) {
  const starts = new Date(Date.now() - 60_000).toISOString();
  const ends = new Date(Date.now() + 3_600_000).toISOString();
  const payload = {
    title: `测试任务 ${counter}`, description: "集成测试", kind: "STANDARD", capacity: 5, winners: 0,
    minTrust: 0, domains: ["example.com"], startsAt: starts, endsAt: ends, publish: true, ...overrides
  };
  const result = await modules.svc.execute(owner, "taskCreate", payload, `idem-task-${++counter}`);
  return result.id as string;
}

const idem = () => `idem-${Math.random().toString(36).slice(2, 12)}-${Date.now()}`;
const link = (n: number, tag = "a") => `https://example.com/link-demo?sig=${tag}${n}&n=${n}`;

type PriorityOrder = { id: string; orderId: string; orderNo: string; distributionId: string; requestNo: string };

async function createPriorityOrder(user: User, n: number, price = 500, tag = "pri"): Promise<PriorityOrder> {
  await modules.db.pool.query("UPDATE settings SET priority_open=true,price_cents=$1,domains=$2 WHERE id=1", [price, ["example.com"]]);
  const created = await modules.svc.execute(user, "priority", {
    link: link(n, tag), note: "", expectedPrice: price
  }, idem());
  const { rows } = await modules.db.pool.query(`SELECT o.order_no,d.id AS distribution_id,d.request_no
    FROM orders o JOIN ldc_distributions d ON d.order_id=o.id WHERE o.id=$1`, [created.orderId]);
  return {
    id: String(created.id), orderId: String(created.orderId), orderNo: rows[0].order_no,
    distributionId: rows[0].distribution_id, requestNo: rows[0].request_no
  };
}

test("LDC 加急名额并发占用不超额，最后一个订单创建后自动关闭", async () => {
  const users = await Promise.all(Array.from({ length: 8 }, () => makeUser()));
  await modules.db.pool.query(`UPDATE settings SET priority_open=true,price_cents=500,
    priority_capacity=3,priority_used=0,domains=$1 WHERE id=1`, [["example.com"]]);

  const results = await Promise.allSettled(users.map((user, index) => modules.svc.execute(user, "priority", {
    link: link(500 + index, "quota"), note: "", expectedPrice: 500
  }, idem())));
  const accepted = results.filter(result => result.status === "fulfilled");
  const rejected = results.filter(result => result.status === "rejected");
  assert.equal(accepted.length, 3);
  assert.equal(rejected.length, 5);
  assert.ok(rejected.every(result => result.status === "rejected" && /名额已满/.test(String(result.reason))));

  const [settings] = (await modules.db.pool.query("SELECT priority_open,priority_capacity,priority_used FROM settings WHERE id=1")).rows;
  const [orders] = (await modules.db.pool.query("SELECT count(*)::int AS count FROM orders")).rows;
  assert.equal(settings.priority_open, false);
  assert.equal(Number(settings.priority_capacity), 3);
  assert.equal(Number(settings.priority_used), 3);
  assert.equal(Number(orders.count), 3);
});

test("站长重新开放 LDC 加急时重置本轮已用名额", async () => {
  const owner = await makeUser("OWNER");
  await modules.db.pool.query(`UPDATE settings SET priority_open=false,price_cents=500,
    priority_capacity=7,priority_used=7,domains=$1 WHERE id=1`, [["example.com"]]);

  await modules.svc.execute(owner, "settings", {
    siteName: "OneLink", announcement: "", priorityOpen: true, priorityCapacity: 7,
    price: "5.00", domains: ["example.com"], guestPreview: true
  }, idem());

  const [settings] = (await modules.db.pool.query("SELECT priority_open,priority_capacity,priority_used FROM settings WHERE id=1")).rows;
  assert.equal(settings.priority_open, true);
  assert.equal(Number(settings.priority_capacity), 7);
  assert.equal(Number(settings.priority_used), 0);
});

async function confirmPriorityPayment(order: PriorityOrder, tradeNo: string, amountCents = 500) {
  return modules.pay.confirmPayment({ orderNo: order.orderNo, tradeNo, amountCents, pid: "test-pid" });
}

async function withFetchMock<T>(mock: typeof fetch, run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock;
  try { return await run(); }
  finally { globalThis.fetch = originalFetch; }
}

async function completeDistribution(order: PriorityOrder, tradeNo: string) {
  let requests = 0;
  const mockFetch: typeof fetch = async (_input, init) => {
    requests += 1;
    const body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ code: 1, data: { trade_no: tradeNo, out_trade_no: body.out_trade_no } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  const result = await withFetchMock(mockFetch, () => modules.pay.runDistribution(order.distributionId));
  assert.equal(result, "SUCCEEDED");
  assert.equal(requests, 1, "分账成功场景只发送一次请求");
}

async function prepareGatewayRefundReview(user: User, owner: User, n: number, tag: string, runAttempt = true) {
  const order = await createPriorityOrder(user, n, 500, tag);
  await confirmPriorityPayment(order, `TRADE-${tag}`);
  await completeDistribution(order, `DIST-${tag}`);
  await modules.svc.execute(owner, "refundApprove", { id: order.orderId, body: "集成测试退款" }, idem());
  await modules.svc.execute(owner, "refundReady", {
    id: order.orderId, body: "站点收款账户已到账：集成测试凭据", confirmed: true
  }, idem());

  const { rows } = await modules.db.pool.query(`SELECT r.id AS refund_id,j.unique_key,a.id AS attempt_id,
      a.attempt_no,a.status AS attempt_status
    FROM refunds r JOIN jobs j ON j.kind='REFUND' AND j.reference_id=r.id
    JOIN refund_attempts a ON a.id=r.active_attempt_id WHERE r.order_id=$1 AND j.done_at IS NULL`, [order.orderId]);
  assert.equal(rows.length, 1, "退款就绪时创建 attempt 1 与对应作业");

  if (runAttempt) {
    let calls = 0;
    const unknownRefund: typeof fetch = async () => {
      calls += 1;
      throw new Error("simulated refund timeout");
    };
    const result = await withFetchMock(unknownRefund, () => modules.pay.runRefund(rows[0].refund_id, rows[0].unique_key));
    assert.equal(result, "REVIEW");
    assert.equal(calls, 1, "每个 attempt 只发送一次退款请求");
  }
  return {
    order,
    refundId: String(rows[0].refund_id),
    jobKey: String(rows[0].unique_key),
    attemptId: String(rows[0].attempt_id),
    attemptNo: Number(rows[0].attempt_no)
  };
}

async function prepareMissingTradeRefund(user: User, owner: User, n: number, tag: string) {
  const prepared = await prepareGatewayRefundReview(user, owner, n, tag, false);
  await modules.db.pool.query("UPDATE orders SET gateway_trade_no=NULL WHERE id=$1", [prepared.order.orderId]);
  assert.equal(await modules.pay.runRefund(prepared.refundId, prepared.jobKey), "SKIP",
    "缺少交易号时应转入人工核对，不调用退款接口");
  const { rows } = await modules.db.pool.query(`SELECT o.status AS order_status,r.status AS refund_status,
      r.review_stage,a.status AS attempt_status FROM orders o JOIN refunds r ON r.order_id=o.id
    JOIN refund_attempts a ON a.id=r.active_attempt_id WHERE o.id=$1`, [prepared.order.orderId]);
  assert.equal(rows[0].order_status, "REFUND_REVIEW");
  assert.equal(rows[0].refund_status, "REVIEW");
  assert.equal(rows[0].review_stage, "MISSING_TRADE");
  assert.equal(rows[0].attempt_status, "REVIEW");
  return prepared;
}

test("限额：200 人并发抢 10 个名额，只接受 10 条且计数一致", async () => {
  const owner = await makeUser("OWNER");
  const taskId = await makeTask(owner, { capacity: 10 });
  const users = await Promise.all(Array.from({ length: 20 }, () => makeUser()));

  const attempts: Promise<unknown>[] = [];
  for (const [index, user] of users.entries()) {
    for (let round = 0; round < 10; round++) {
      attempts.push(modules.svc.execute(user, "submit", { taskId, link: link(index * 100 + round), note: "" }, idem()));
    }
  }
  const results = await Promise.allSettled(attempts);
  const fulfilled = results.filter(result => result.status === "fulfilled").length;
  const rejected = results.filter(result => result.status === "rejected").length;

  const { rows } = await modules.db.pool.query("SELECT accepted,capacity FROM tasks WHERE id=$1", [taskId]);
  const { rows: counted } = await modules.db.pool.query("SELECT count(*)::int AS n FROM submissions WHERE task_id=$1", [taskId]);
  assert.equal(fulfilled, 10, "恰好接受 10 条");
  assert.equal(rejected, 190, "其余请求必须明确拒绝");
  assert.equal(rows[0].accepted, 10, "计数与记录一致");
  assert.equal(counted[0].n, 10, "提交表只有 10 行");
});

test("幂等：同一请求标识重复提交只保存一条，不重复占额", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const taskId = await makeTask(owner, { capacity: 5 });
  const key = idem();
  const input = { taskId, link: link(1), note: "双击" };

  const [first, second] = await Promise.all([
    modules.svc.execute(user, "submit", input, key),
    modules.svc.execute(user, "submit", input, key)
  ]);
  assert.equal(first.id, second.id);
  const { rows } = await modules.db.pool.query("SELECT count(*)::int AS n FROM submissions WHERE task_id=$1 AND user_id=$2", [taskId, user.id]);
  assert.equal(rows[0].n, 1);
  const { rows: task } = await modules.db.pool.query("SELECT accepted FROM tasks WHERE id=$1", [taskId]);
  assert.equal(task[0].accepted, 1);
});

test("去重：同一任务内同一链接不能被不同用户占额，且不泄露原提交者", async () => {
  const owner = await makeUser("OWNER");
  const [alice, bob] = [await makeUser(), await makeUser()];
  const taskId = await makeTask(owner, { capacity: 5 });
  await modules.svc.execute(alice, "submit", { taskId, link: link(7, "shared"), note: "" }, idem());
  await assert.rejects(
    modules.svc.execute(bob, "submit", { taskId, link: link(7, "shared"), note: "" }, idem()),
    (error: Error) => {
      assert.match(error.message, /链接/);
      assert.doesNotMatch(error.message, new RegExp(`${alice.name}|${alice.username}|${alice.id}`));
      return true;
    });
});

test("撤回不返还名额，且同一用户不能再次参与", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const taskId = await makeTask(owner, { capacity: 2 });
  const created = await modules.svc.execute(user, "submit", { taskId, link: link(3), note: "" }, idem());
  await modules.svc.execute(user, "withdraw", { id: created.id }, idem());
  const { rows } = await modules.db.pool.query("SELECT accepted FROM tasks WHERE id=$1", [taskId]);
  assert.equal(rows[0].accepted, 1, "撤回不返还名额");
  await assert.rejects(modules.svc.execute(user, "submit", { taskId, link: link(4), note: "" }, idem()), /已参加/);
});

test("抽签：只中 K 人，重复开奖返回原结果，公开种子可复核", async () => {
  const owner = await makeUser("OWNER");
  const users = await Promise.all(Array.from({ length: 5 }, () => makeUser()));
  const taskId = await makeTask(owner, { kind: "LOTTERY", capacity: 5, winners: 2 });
  for (const [index, user] of users.entries())
    await modules.svc.execute(user, "submit", { taskId, link: link(index, "lot"), note: "" }, idem());

  await modules.db.pool.query("UPDATE tasks SET ends_at=now()-interval '1 minute' WHERE id=$1", [taskId]);
  await modules.db.transaction(db => modules.svc.freezeTask(db, taskId));

  const [first, second] = await Promise.all([
    modules.svc.execute(owner, "draw", { id: taskId }, idem()),
    modules.svc.execute(owner, "draw", { id: taskId }, idem())
  ]);
  assert.ok(first.message && second.message);

  const { rows: draws } = await modules.db.pool.query("SELECT winners,candidates,seed FROM draws WHERE task_id=$1", [taskId]);
  assert.equal(draws.length, 1, "同一任务只有一次开奖记录");
  const winners = draws[0].winners as string[];
  const candidates = draws[0].candidates as string[];
  assert.equal(winners.length, 2, "恰好 2 人中签");
  assert.equal(candidates.length, 5);

  const { rows: queued } = await modules.db.pool.query(
    "SELECT count(*)::int AS n FROM submissions WHERE task_id=$1 AND status='QUEUED'", [taskId]);
  assert.equal(queued[0].n, 2, "仅中签记录入队");

  const { drawWinners } = await import("../src/lib/security");
  assert.deepEqual(drawWinners(draws[0].seed, taskId, candidates, 2), winners, "公开种子可复算");
});

test("抽签：有效人数少于中奖数时全部中签", async () => {
  const owner = await makeUser("OWNER");
  const users = await Promise.all(Array.from({ length: 2 }, () => makeUser()));
  const taskId = await makeTask(owner, { kind: "LOTTERY", capacity: 10, winners: 3 });
  for (const [index, user] of users.entries())
    await modules.svc.execute(user, "submit", { taskId, link: link(index, "few"), note: "" }, idem());
  await modules.db.pool.query("UPDATE tasks SET ends_at=now()-interval '1 minute' WHERE id=$1", [taskId]);
  await modules.db.transaction(db => modules.svc.freezeTask(db, taskId));
  const result = await modules.svc.execute(owner, "draw", { id: taskId }, idem());
  const { rows } = await modules.db.pool.query("SELECT winners FROM draws WHERE task_id=$1", [taskId]);
  assert.equal((rows[0].winners as string[]).length, 2);
  assert.match(result.message, /2 位/);
});

test("抽签：无人参与时不产生空中奖，任务标记取消", async () => {
  const owner = await makeUser("OWNER");
  const taskId = await makeTask(owner, { kind: "LOTTERY", capacity: 5, winners: 2 });
  await modules.db.pool.query("UPDATE tasks SET ends_at=now()-interval '1 minute' WHERE id=$1", [taskId]);
  await modules.db.transaction(db => modules.svc.freezeTask(db, taskId));
  await modules.svc.execute(owner, "draw", { id: taskId }, idem());
  const { rows } = await modules.db.pool.query("SELECT state,cancel_reason FROM tasks WHERE id=$1", [taskId]);
  assert.equal(rows[0].state, "CANCELED");
  assert.match(rows[0].cancel_reason, /无有效参与/);
});

test("接单：两名处理员并发领取同一记录，只有一个成功", async () => {
  const owner = await makeUser("OWNER");
  const [op1, op2] = [await makeUser("OPERATOR"), await makeUser("OPERATOR")];
  const user = await makeUser();
  const taskId = await makeTask(owner, { capacity: 3 });
  const created = await modules.svc.execute(user, "submit", { taskId, link: link(11), note: "" }, idem());

  const results = await Promise.allSettled([
    modules.svc.execute(op1, "claim", { id: created.id, body: "并发领取" }, idem()),
    modules.svc.execute(op2, "claim", { id: created.id, body: "并发领取" }, idem())
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const { rows } = await modules.db.pool.query("SELECT status,assigned_to FROM submissions WHERE id=$1", [created.id]);
  assert.equal(rows[0].status, "PROCESSING");
  assert.ok([op1.id, op2.id].includes(rows[0].assigned_to));
});

test("越权：处理员不能执行站长操作，普通用户不能领取记录", async () => {
  const owner = await makeUser("OWNER");
  const operator = await makeUser("OPERATOR");
  const user = await makeUser();
  const taskId = await makeTask(owner, { capacity: 3 });
  const created = await modules.svc.execute(user, "submit", { taskId, link: link(12), note: "" }, idem());
  await assert.rejects(modules.svc.execute(operator, "refundResolve", { id: created.id, body: "x", confirmed: true }, idem()));
  await assert.rejects(modules.svc.execute(user, "claim", { id: created.id }, idem()), /管理员/);
  await assert.rejects(modules.svc.execute(operator, "taskCreate", {
    title: "越权任务", description: "", kind: "STANDARD", capacity: 1, winners: 0, minTrust: 0,
    domains: ["example.com"], startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 3600_000).toISOString()
  }, idem()), /站长/);
});

test("支付：重复通知只确认一次并排一次分账作业，分账前提交保持未入队", async () => {
  const user = await makeUser();
  const order = await createPriorityOrder(user, 21, 500, "pri");

  const results = await Promise.all(Array.from({ length: 10 }, () => confirmPriorityPayment(order, "TRADE-1")));
  assert.equal(results.filter(result => result === "PAID").length, 1, "仅一次真正入账");
  assert.equal(results.filter(result => result === "ALREADY").length, 9, "其余为幂等返回");

  const { rows: paid } = await modules.db.pool.query("SELECT status,gateway_trade_no FROM orders WHERE id=$1", [order.orderId]);
  assert.equal(paid[0].status, "PAID");
  assert.equal(paid[0].gateway_trade_no, "TRADE-1");
  const { rows: sub } = await modules.db.pool.query("SELECT status FROM submissions WHERE id=$1", [order.id]);
  assert.equal(sub[0].status, "UNQUEUED", "分账完成前不得进入加急队列");
  const { rows: distribution } = await modules.db.pool.query("SELECT status FROM ldc_distributions WHERE id=$1", [order.distributionId]);
  assert.equal(distribution[0].status, "PENDING");
  const { rows: jobs } = await modules.db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind='DISTRIBUTE' AND reference_id=$1", [order.distributionId]);
  assert.equal(jobs[0].n, 1, "付款回调只排入一笔分账作业");
  const { rows: notes } = await modules.db.pool.query("SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND event_key LIKE 'paid:%'", [user.id]);
  assert.equal(notes[0].n, 1, "只发一条付款通知");
});

test("分账：明确成功后才入优先队列，重复作业不会再次请求", async () => {
  const user = await makeUser();
  const order = await createPriorityOrder(user, 22, 500, "dist-ok");
  await confirmPriorityPayment(order, "TRADE-DIST-OK");

  let calls = 0;
  let requestUrl = "";
  let requestMethod = "";
  let requestAuth = "";
  let requestBody: Record<string, unknown> = {};
  const mockFetch: typeof fetch = async (input, init) => {
    calls += 1;
    requestUrl = String(input);
    requestMethod = String(init?.method || "GET");
    requestAuth = new Headers(init?.headers).get("authorization") || "";
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      code: 1, data: { trade_no: "DIST-TRADE-1", out_trade_no: order.requestNo }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const results = await withFetchMock(mockFetch, async () => [
    await modules.pay.runDistribution(order.distributionId),
    await modules.pay.runDistribution(order.distributionId)
  ]);
  assert.deepEqual(results, ["SUCCEEDED", "SKIP"]);
  assert.equal(calls, 1, "成功的分账不得重发");
  assert.equal(requestUrl, "https://credit.linux.do/lpay/distribute");
  assert.equal(requestMethod, "POST");
  assert.equal(requestAuth, `Basic ${Buffer.from("test-distribution-client:test-distribution-secret").toString("base64")}`);
  assert.deepEqual(requestBody, {
    user_id: 123456, username: "test-admin", amount: "5.00", out_trade_no: order.requestNo
  });

  const { rows: distribution } = await modules.db.pool.query("SELECT status,provider_trade_no FROM ldc_distributions WHERE id=$1", [order.distributionId]);
  assert.equal(distribution[0].status, "SUCCEEDED");
  assert.equal(distribution[0].provider_trade_no, "DIST-TRADE-1");
  const { rows: sub } = await modules.db.pool.query("SELECT status FROM submissions WHERE id=$1", [order.id]);
  assert.equal(sub[0].status, "QUEUED");
  const { rows: queueNotes } = await modules.db.pool.query(
    "SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND event_key LIKE 'distributed:%'", [user.id]);
  assert.equal(queueNotes[0].n, 1);
});

test("分账：网络结果不明进入 REVIEW，重复运行不再次请求", async () => {
  const user = await makeUser();
  const order = await createPriorityOrder(user, 23, 500, "dist-unknown");
  await confirmPriorityPayment(order, "TRADE-DIST-UNKNOWN");

  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    throw new Error("simulated network timeout");
  };
  const results = await withFetchMock(mockFetch, async () => [
    await modules.pay.runDistribution(order.distributionId),
    await modules.pay.runDistribution(order.distributionId)
  ]);
  assert.deepEqual(results, ["REVIEW", "SKIP"]);
  assert.equal(calls, 1, "结果不明时禁止自动重发");

  const { rows: distribution } = await modules.db.pool.query("SELECT status,last_error FROM ldc_distributions WHERE id=$1", [order.distributionId]);
  assert.equal(distribution[0].status, "REVIEW");
  assert.match(distribution[0].last_error, /结果不明|人工核对/);
  const { rows: sub } = await modules.db.pool.query("SELECT status FROM submissions WHERE id=$1", [order.id]);
  assert.equal(sub[0].status, "UNQUEUED");
});

test("分账：worker 中断后的延迟回包转人工核对且不入队", async () => {
  const user = await makeUser();
  const order = await createPriorityOrder(user, 231, 500, "dist-stale");
  await confirmPriorityPayment(order, "TRADE-DIST-STALE");

  let releaseResponse!: (response: Response) => void;
  let notifyStarted!: () => void;
  let calls = 0;
  const requestStarted = new Promise<void>(resolve => { notifyStarted = resolve; });
  const delayedResponse = new Promise<Response>(resolve => { releaseResponse = resolve; });
  const delayedFetch: typeof fetch = async () => {
    calls += 1;
    notifyStarted();
    return delayedResponse;
  };

  const lateResult = await withFetchMock(delayedFetch, async () => {
    const pending = modules.pay.runDistribution(order.distributionId);
    await requestStarted;
    await modules.db.pool.query(
      "UPDATE ldc_distributions SET started_at=now()-interval '6 minutes' WHERE id=$1", [order.distributionId]);
    assert.equal(await modules.pay.reviewStaleRequests(), 1, "过期的 SENDING 分账转入人工核对");
    releaseResponse(new Response(JSON.stringify({
      code: 1, data: { trade_no: "DIST-LATE", out_trade_no: order.requestNo }
    }), { status: 200, headers: { "content-type": "application/json" } }));
    return pending;
  });

  assert.equal(lateResult, "SKIP", "人工核对后到达的旧回包不得覆盖 REVIEW");
  assert.equal(calls, 1, "分账请求只发送一次");
  const { rows } = await modules.db.pool.query(`SELECT d.status AS distribution_status,s.status AS submission_status,
      j.done_at FROM ldc_distributions d JOIN orders o ON o.id=d.order_id
    JOIN submissions s ON s.id=o.submission_id
    JOIN jobs j ON j.kind='DISTRIBUTE' AND j.reference_id=d.id WHERE d.id=$1`, [order.distributionId]);
  assert.equal(rows[0].distribution_status, "REVIEW");
  assert.equal(rows[0].submission_status, "UNQUEUED");
  assert.ok(rows[0].done_at, "人工核对期间的分账作业已关闭，不会自动重发");
});

test("退款：按 LDC API 文档 POST /epay/api.php 并携带本站订单号", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const prepared = await prepareGatewayRefundReview(user, owner, 232, "refund-api-shape", false);
  let requestUrl = "";
  let requestMethod = "";
  let requestBody = new URLSearchParams();
  const mockFetch: typeof fetch = async (input, init) => {
    requestUrl = String(input);
    requestMethod = String(init?.method || "GET");
    requestBody = new URLSearchParams(String(init?.body || ""));
    return new Response(JSON.stringify({ code: 1 }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };

  const result = await withFetchMock(mockFetch,
    () => modules.pay.runRefund(prepared.refundId, prepared.jobKey));

  assert.equal(result, "SUCCEEDED");
  assert.equal(requestUrl, "https://credit.linux.do/epay/api.php");
  assert.equal(requestMethod, "POST");
  assert.equal(requestBody.get("pid"), "test-pid");
  assert.equal(requestBody.get("key"), "test-key");
  assert.equal(requestBody.get("trade_no"), "TRADE-refund-api-shape");
  assert.equal(requestBody.get("money"), "5.00");
  assert.equal(requestBody.get("out_trade_no"), prepared.order.orderNo);
});

test("LDC 凭据：分账默认复用 ePay 凭据，成对覆盖并拒绝不完整覆盖", () => {
  const previousId = process.env.LDC_DISTRIBUTE_CLIENT_ID;
  const previousSecret = process.env.LDC_DISTRIBUTE_CLIENT_SECRET;
  try {
    delete process.env.LDC_DISTRIBUTE_CLIENT_ID;
    delete process.env.LDC_DISTRIBUTE_CLIENT_SECRET;
    assert.deepEqual(modules.env.ldcDistributionCredentials(), {
      clientId: "test-pid", clientSecret: "test-key"
    });
    assert.equal(modules.env.paymentConfigured(), true);

    process.env.LDC_DISTRIBUTE_CLIENT_ID = "override-client";
    assert.equal(modules.env.ldcDistributionCredentials(), null, "只配置一半覆盖凭据时视为未配置");
    assert.equal(modules.env.paymentConfigured(), false);

    process.env.LDC_DISTRIBUTE_CLIENT_SECRET = "override-secret";
    assert.deepEqual(modules.env.ldcDistributionCredentials(), {
      clientId: "override-client", clientSecret: "override-secret"
    });
    assert.equal(modules.env.paymentConfigured(), true);
  } finally {
    if (previousId === undefined) delete process.env.LDC_DISTRIBUTE_CLIENT_ID;
    else process.env.LDC_DISTRIBUTE_CLIENT_ID = previousId;
    if (previousSecret === undefined) delete process.env.LDC_DISTRIBUTE_CLIENT_SECRET;
    else process.env.LDC_DISTRIBUTE_CLIENT_SECRET = previousSecret;
  }
});

test("支付通知：无效签名不改状态，已验签的金额或交易号异常进入人工核对", async () => {
  const mismatched = await createPriorityOrder(await makeUser(), 233, 500, "notify-mismatch");
  const malformed = await createPriorityOrder(await makeUser(), 234, 500, "notify-malformed");
  const missingTrade = await createPriorityOrder(await makeUser(), 236, 500, "notify-missing-trade");
  const invalidSignature = await createPriorityOrder(await makeUser(), 237, 500, "notify-invalid-signature");

  const invalidFields = {
    pid: "test-pid", type: "epay", out_trade_no: invalidSignature.orderNo,
    trade_no: "TRADE-NOTIFY-BAD-SIGN", trade_status: "TRADE_SUCCESS", money: "5.00"
  };
  const invalidParams = new URLSearchParams({
    ...invalidFields, sign: modules.sign(invalidFields, "wrong-key"), sign_type: "MD5"
  });
  const invalidResponse = await modules.notify.GET(
    new Request(`http://localhost:3108/api/payments/notify?${invalidParams}`));
  assert.equal(invalidResponse.status, 400);
  assert.equal(await invalidResponse.text(), "invalid notification");
  const unknownParams = new URLSearchParams({
    ...invalidFields, out_trade_no: "OL-NON-EXISTENT-99999", sign: "0".repeat(32), sign_type: "MD5"
  });
  const unknownResponse = await modules.notify.GET(
    new Request(`http://localhost:3108/api/payments/notify?${unknownParams}`));
  assert.equal(unknownResponse.status, 400);
  assert.equal(await unknownResponse.text(), "invalid notification", "未知订单与无效签名返回统一响应，防止枚举订单号");
  const { rows: unchanged } = await modules.db.pool.query(
    "SELECT status,gateway_trade_no,paid_at FROM orders WHERE id=$1", [invalidSignature.orderId]);
  assert.equal(unchanged[0].status, "PENDING");
  assert.equal(unchanged[0].gateway_trade_no, null);
  assert.equal(unchanged[0].paid_at, null);

  for (const { order, extra } of [
    { order: mismatched, extra: { trade_no: "TRADE-NOTIFY-MISMATCH", money: "4.99" } },
    { order: malformed, extra: { trade_no: "TRADE-NOTIFY-MALFORMED", money: "not-money" } },
    { order: missingTrade, extra: { money: "5.00" } }
  ] as const) {
    const fields: Record<string, string> = {
      pid: "test-pid", type: "epay", out_trade_no: order.orderNo,
      trade_status: "TRADE_SUCCESS", ...extra
    };
    const params = new URLSearchParams({ ...fields, sign: modules.sign(fields, "test-key"), sign_type: "MD5" });
    const response = await modules.notify.GET(new Request(`http://localhost:3108/api/payments/notify?${params}`));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "success");
  }

  const { rows } = await modules.db.pool.query(`SELECT o.order_no,o.status AS order_status,o.gateway_trade_no,o.paid_at,
      s.status AS submission_status,d.status AS distribution_status
    FROM orders o JOIN submissions s ON s.id=o.submission_id
    JOIN ldc_distributions d ON d.order_id=o.id WHERE o.order_no=ANY($1::text[]) ORDER BY o.order_no`,
  [[mismatched.orderNo, malformed.orderNo, missingTrade.orderNo]]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.order_status), ["REVIEW", "REVIEW", "REVIEW"]);
  assert.deepEqual(rows.map(row => row.submission_status), ["UNQUEUED", "UNQUEUED", "UNQUEUED"]);
  assert.deepEqual(rows.map(row => row.distribution_status), ["PENDING", "PENDING", "PENDING"]);
  const missingTradeRow = rows.find(row => row.order_no === missingTrade.orderNo);
  assert.equal(missingTradeRow?.gateway_trade_no, null);
  assert.equal(missingTradeRow?.paid_at, null);
});

test("支付：金额或商户不符不入账，转待核实", async () => {
  const user = await makeUser();
  const order = await createPriorityOrder(user, 24, 500, "pri2");

  assert.equal(await modules.pay.confirmPayment({ orderNo: order.orderNo, tradeNo: "TRADE-2", amountCents: 100 }), "REVIEW");
  assert.equal(await modules.pay.confirmPayment({ orderNo: order.orderNo, tradeNo: "TRADE-2", amountCents: 500, pid: "other-pid" }), "REVIEW");
  const { rows: after } = await modules.db.pool.query("SELECT status FROM orders WHERE id=$1", [order.orderId]);
  assert.equal(after[0].status, "REVIEW", "可疑回调不能把订单当作已支付");
  const { rows: sub } = await modules.db.pool.query("SELECT status FROM submissions WHERE id=$1", [order.id]);
  assert.notEqual(sub[0].status, "QUEUED", "不得进入加急队列");
});

test("支付查单：REVIEW 订单按 60 秒限频补查，后续有效付款确认只排一笔分账", async () => {
  const order = await createPriorityOrder(await makeUser(), 235, 500, "review-recheck");
  assert.equal(await confirmPriorityPayment(order, "TRADE-REVIEW-BAD", 499), "REVIEW");

  await modules.db.pool.query(`UPDATE jobs SET done_at=now()-interval '2 minutes',created_at=now()-interval '2 minutes'
    WHERE kind='CHECK_PAYMENT' AND reference_id=$1`, [order.orderId]);
  assert.equal(await modules.pay.enqueuePaymentChecks(), 1, "REVIEW 订单进入后续查单队列");
  assert.equal(await modules.pay.enqueuePaymentChecks(), 0, "同一分钟不重复排查单作业");

  await modules.db.pool.query(`UPDATE jobs SET done_at=now(),created_at=now()-interval '2 minutes'
    WHERE kind='CHECK_PAYMENT' AND reference_id=$1 AND done_at IS NULL`, [order.orderId]);
  assert.equal(await modules.pay.enqueuePaymentChecks(), 0, "同一分钟唯一键冲突时不误报新作业");
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 120_000;
    assert.equal(await modules.pay.enqueuePaymentChecks(), 1, "上一轮查单仍无结论时，一分钟后可以继续查单");
    assert.equal(await modules.pay.enqueuePaymentChecks(), 0, "补查仍受 60 秒间隔限制");
  } finally {
    Date.now = originalNow;
  }

  assert.equal(await confirmPriorityPayment(order, "TRADE-REVIEW-VALID", 500), "PAID");
  assert.equal(await confirmPriorityPayment(order, "TRADE-REVIEW-VALID", 500), "ALREADY");
  const { rows } = await modules.db.pool.query(`SELECT o.status,d.status AS distribution_status,
      (SELECT count(*)::int FROM jobs j WHERE j.kind='DISTRIBUTE' AND j.reference_id=d.id) AS distribution_jobs
    FROM orders o JOIN ldc_distributions d ON d.order_id=o.id WHERE o.id=$1`, [order.orderId]);
  assert.equal(rows[0].status, "PAID");
  assert.equal(rows[0].distribution_status, "PENDING");
  assert.equal(rows[0].distribution_jobs, 1, "有效付款只创建一笔分账作业");
});

test("退款：分账到账后需站长确认转回；不明退款结果不会自动重发", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const order = await createPriorityOrder(user, 31, 500, "refund-return");
  await confirmPriorityPayment(order, "TRADE-REFUND");
  await completeDistribution(order, "DIST-REFUND");

  await modules.svc.execute(owner, "refundApprove", { id: order.orderId, body: "处理失败，申请全额退款" }, idem());
  const { rows: waiting } = await modules.db.pool.query(`SELECT o.status AS order_status,r.status AS refund_status,
      r.review_stage FROM orders o JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`, [order.orderId]);
  assert.equal(waiting[0].order_status, "REFUND_REVIEW");
  assert.equal(waiting[0].refund_status, "REVIEW");
  assert.equal(waiting[0].review_stage, "DISTRIBUTION_RETURN");
  const { rows: noJobs } = await modules.db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind='REFUND'");
  assert.equal(noJobs[0].n, 0, "站长确认转回前不创建退款作业");

  await assert.rejects(modules.svc.execute(user, "refundReady", {
    id: order.orderId, body: "已转回", confirmed: true
  }, idem()));
  await modules.svc.execute(owner, "refundReady", {
    id: order.orderId, body: "LDC 已转回站点账户：测试凭据", confirmed: true
  }, idem());
  const { rows: ready } = await modules.db.pool.query(`SELECT o.status AS order_status,r.id AS refund_id,
      r.status AS refund_status,r.review_stage FROM orders o JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`, [order.orderId]);
  assert.equal(ready[0].order_status, "REFUND_PENDING");
  assert.equal(ready[0].refund_status, "PENDING");
  assert.equal(ready[0].review_stage, "DISTRIBUTION_RETURNED");
  const { rows: refundJobs } = await modules.db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind='REFUND' AND reference_id=$1", [ready[0].refund_id]);
  assert.equal(refundJobs[0].n, 1, "站长确认资金已转回后才排入退款作业");
  const { rows: attempt } = await modules.db.pool.query(`SELECT a.id,a.attempt_no,a.job_key,j.unique_key
    FROM refunds r JOIN refund_attempts a ON a.id=r.active_attempt_id
    JOIN jobs j ON j.kind='REFUND' AND j.reference_id=r.id AND j.unique_key=a.job_key
    WHERE r.id=$1`, [ready[0].refund_id]);
  assert.equal(attempt[0].attempt_no, 1);

  let refundCalls = 0;
  const unknownRefund: typeof fetch = async () => {
    refundCalls += 1;
    throw new Error("simulated refund timeout");
  };
  const refundResults = await withFetchMock(unknownRefund, async () => [
    await modules.pay.runRefund(ready[0].refund_id, attempt[0].job_key),
    await modules.pay.runRefund(ready[0].refund_id, attempt[0].job_key)
  ]);
  assert.deepEqual(refundResults, ["REVIEW", "SKIP"]);
  assert.equal(refundCalls, 1, "退款结果不明后重复运行不得再次请求");
  const { rows: finalState } = await modules.db.pool.query(`SELECT o.status AS order_status,r.status AS refund_status,
      r.review_stage FROM orders o JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`, [order.orderId]);
  assert.equal(finalState[0].order_status, "REFUND_REVIEW");
  assert.equal(finalState[0].refund_status, "REVIEW");
  assert.equal(finalState[0].review_stage, "GATEWAY_RESULT");
});

test("分账：SENDING 时站长不能按未到账关闭并排入退款", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const order = await createPriorityOrder(user, 33, 500, "dist-sending-review");
  await confirmPriorityPayment(order, "TRADE-DIST-SENDING");
  await modules.db.pool.query(`UPDATE ldc_distributions
    SET status='SENDING',started_at=now(),updated_at=now() WHERE id=$1`, [order.distributionId]);

  await assert.rejects(modules.svc.execute(owner, "distributionResolve", {
    id: order.id, body: "后台暂未看到到账", confirmed: false
  }, idem()));

  const { rows: state } = await modules.db.pool.query(`SELECT d.status AS distribution_status,o.status AS order_status,
      (SELECT count(*)::int FROM refunds r WHERE r.order_id=o.id) AS refunds,
      (SELECT count(*)::int FROM jobs j JOIN refunds r ON r.id=j.reference_id
        WHERE j.kind='REFUND' AND r.order_id=o.id) AS refund_jobs
    FROM orders o JOIN ldc_distributions d ON d.order_id=o.id WHERE o.id=$1`, [order.orderId]);
  assert.equal(state[0].distribution_status, "SENDING");
  assert.equal(state[0].order_status, "PAID");
  assert.equal(state[0].refunds, 0, "SENDING 结果不明时不能据此退款");
  assert.equal(state[0].refund_jobs, 0, "拒绝人工关闭时不创建退款作业");
});

test("退款：refundResolve 仅接受 GATEWAY_RESULT 且存在分账回转凭据", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const order = await createPriorityOrder(user, 34, 500, "refund-resolve-gates");
  await confirmPriorityPayment(order, "TRADE-REFUND-GATES");
  await completeDistribution(order, "DIST-REFUND-GATES");

  await modules.svc.execute(owner, "refundApprove", { id: order.orderId, body: "集成测试退款" }, idem());
  await assert.rejects(modules.svc.execute(owner, "refundResolve", {
    id: order.orderId, body: "平台显示已退款", confirmed: true
  }, idem()));

  await modules.svc.execute(owner, "refundReady", {
    id: order.orderId, body: "LDC 回转流水 REFUND-GATE-EVIDENCE", confirmed: true
  }, idem());
  const { rows: ready } = await modules.db.pool.query(`SELECT r.id AS refund_id,a.job_key
    FROM refunds r JOIN refund_attempts a ON a.id=r.active_attempt_id WHERE r.order_id=$1`, [order.orderId]);
  const timeout: typeof fetch = async () => { throw new Error("simulated refund timeout"); };
  assert.equal(await withFetchMock(timeout, () => modules.pay.runRefund(ready[0].refund_id, ready[0].job_key)), "REVIEW");

  const { rows: gatewayReview } = await modules.db.pool.query(`SELECT status,review_stage,distribution_returned_at,
      distribution_return_evidence FROM refunds WHERE id=$1`, [ready[0].refund_id]);
  assert.equal(gatewayReview[0].status, "REVIEW");
  assert.equal(gatewayReview[0].review_stage, "GATEWAY_RESULT");
  assert.ok(gatewayReview[0].distribution_returned_at);
  assert.equal(gatewayReview[0].distribution_return_evidence, "LDC 回转流水 REFUND-GATE-EVIDENCE");

  await modules.db.pool.query(`UPDATE refunds SET distribution_returned_at=NULL,distribution_return_evidence=''
    WHERE id=$1`, [ready[0].refund_id]);
  await assert.rejects(modules.svc.execute(owner, "refundResolve", {
    id: order.orderId, body: "平台显示已退款", confirmed: true
  }, idem()));
  await assert.rejects(modules.svc.execute(owner, "refundRetry", {
    id: order.orderId, body: "核实 LDC 暂无退款记录", confirmed: true
  }, idem()));

  const { rows: blocked } = await modules.db.pool.query(`SELECT r.status,r.review_stage,r.active_attempt_id,
      (SELECT count(*)::int FROM refund_attempts a WHERE a.refund_id=r.id) AS attempts,
      (SELECT count(*)::int FROM jobs j WHERE j.kind='REFUND' AND j.reference_id=r.id) AS jobs
    FROM refunds r WHERE r.id=$1`, [ready[0].refund_id]);
  assert.equal(blocked[0].status, "REVIEW");
  assert.equal(blocked[0].review_stage, "GATEWAY_RESULT");
  assert.equal(blocked[0].attempts, 1);
  assert.equal(blocked[0].jobs, 1, "缺少回转凭据时不新增退款 attempt 或 job");

  await modules.db.pool.query(`UPDATE refunds SET distribution_returned_at=now(),
    distribution_return_evidence='LDC 回转流水 REFUND-GATE-EVIDENCE' WHERE id=$1`, [ready[0].refund_id]);
  await modules.svc.execute(owner, "refundResolve", {
    id: order.orderId, body: "平台退款流水 REFUND-RESOLVED-EVIDENCE", confirmed: true
  }, idem());
  const { rows: resolved } = await modules.db.pool.query(`SELECT o.status AS order_status,r.status AS refund_status,
      a.status AS attempt_status FROM orders o JOIN refunds r ON r.order_id=o.id
      JOIN refund_attempts a ON a.id=r.active_attempt_id WHERE o.id=$1`, [order.orderId]);
  assert.equal(resolved[0].order_status, "REFUNDED");
  assert.equal(resolved[0].refund_status, "SUCCEEDED");
  assert.equal(resolved[0].attempt_status, "SUCCEEDED");
});

test("退款：站长核实未退款后创建递增 attempt 与新 job", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const prepared = await prepareGatewayRefundReview(user, owner, 35, "refund-retry");
  assert.equal(prepared.attemptNo, 1);

  await modules.svc.execute(owner, "refundRetry", {
    id: prepared.order.orderId, body: "LDC 退款记录核对：无退款流水 REFUND-RETRY-EVIDENCE", confirmed: true
  }, idem());

  const { rows: attempts } = await modules.db.pool.query(`SELECT id,attempt_no,job_key,status
    FROM refund_attempts WHERE refund_id=$1 ORDER BY attempt_no`, [prepared.refundId]);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].id, prepared.attemptId);
  assert.equal(attempts[0].attempt_no, 1);
  assert.equal(attempts[1].attempt_no, 2);
  assert.notEqual(attempts[1].job_key, prepared.jobKey, "每次退款 attempt 使用新 job key");
  assert.equal(attempts[1].status, "PENDING");

  const { rows: active } = await modules.db.pool.query(`SELECT r.status,r.active_attempt_id,a.attempt_no,a.job_key,
      j.unique_key,j.done_at,j.reference_id FROM refunds r
    JOIN refund_attempts a ON a.id=r.active_attempt_id
    JOIN jobs j ON j.kind='REFUND' AND j.unique_key=a.job_key
    WHERE r.id=$1`, [prepared.refundId]);
  assert.equal(active[0].status, "PENDING");
  assert.equal(active[0].active_attempt_id, attempts[1].id);
  assert.equal(active[0].attempt_no, 2);
  assert.equal(active[0].unique_key, attempts[1].job_key);
  assert.equal(active[0].reference_id, prepared.refundId);
  assert.equal(active[0].done_at, null, "新 attempt 的 job 保持待执行");
});

test("退款：LDC 查单恢复缺少交易号的退款并保持幂等", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const prepared = await prepareMissingTradeRefund(user, owner, 55, "refund-missing-trade");
  const repairedTradeNo = "QUERY-CONFIRMED-TRADE-55";
  let calls = 0;
  const queryOrder: typeof fetch = async input => {
    calls += 1;
    const url = new URL(String(input));
    assert.equal(url.searchParams.get("act"), "order");
    assert.equal(url.searchParams.get("pid"), "test-pid");
    assert.equal(url.searchParams.get("out_trade_no"), prepared.order.orderNo);
    return new Response(JSON.stringify({
      code: 1, status: 1, type: "epay", pid: "test-pid", out_trade_no: prepared.order.orderNo,
      money: "5.00", trade_no: repairedTradeNo
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const requestKey = idem();
  const request = {
    id: prepared.order.orderId, body: "LDC 查单确认支付成功，凭据 REFUND-TRADE-REPAIR-55",
    confirmed: true, tradeNo: "CLIENT-FORGED-TRADE-NO"
  };

  const result = await withFetchMock(queryOrder, () => modules.svc.execute(owner, "refundTradeRepair", request, requestKey));
  assert.match(String(result.message), /已核实并恢复退款/);
  const cached = await modules.svc.execute(owner, "refundTradeRepair", request, requestKey);
  assert.deepEqual(cached, result, "同一 idempotency key 返回首次提交结果");
  assert.equal(calls, 1, "已完成的幂等重放不再次调用 LDC");

  const { rows: state } = await modules.db.pool.query(`SELECT o.status AS order_status,o.gateway_trade_no,
      r.status AS refund_status,r.review_stage,r.active_attempt_id,active.attempt_no AS active_attempt_no,
      active.status AS active_attempt_status,active.job_key AS active_job_key,
      old.status AS old_attempt_status,old.evidence AS old_evidence,j.unique_key,j.done_at,j.reference_id
    FROM orders o JOIN refunds r ON r.order_id=o.id
    JOIN refund_attempts old ON old.id=$2
    JOIN refund_attempts active ON active.id=r.active_attempt_id
    JOIN jobs j ON j.kind='REFUND' AND j.unique_key=active.job_key
    WHERE o.id=$1`, [prepared.order.orderId, prepared.attemptId]);
  assert.equal(state[0].order_status, "REFUND_PENDING");
  assert.equal(state[0].gateway_trade_no, repairedTradeNo, "只回填 LDC 查单返回的交易号");
  assert.notEqual(state[0].gateway_trade_no, request.tradeNo, "忽略客户端提交的交易号");
  assert.equal(state[0].refund_status, "PENDING");
  assert.equal(state[0].review_stage, null);
  assert.equal(state[0].active_attempt_no, 2);
  assert.equal(state[0].active_attempt_status, "PENDING");
  assert.notEqual(state[0].active_attempt_id, prepared.attemptId);
  assert.equal(state[0].active_job_key, state[0].unique_key);
  assert.equal(state[0].old_attempt_status, "SUPERSEDED");
  assert.match(state[0].old_evidence, /REFUND-TRADE-REPAIR-55/);
  assert.equal(state[0].done_at, null, "新退款 job 等待 worker 执行");
  assert.equal(state[0].reference_id, prepared.refundId);
});

test("退款：缺少交易号恢复仅允许站长执行", async () => {
  const owner = await makeUser("OWNER");
  const operator = await makeUser("OPERATOR");
  const user = await makeUser();
  const prepared = await prepareMissingTradeRefund(user, owner, 56, "refund-missing-trade-role");
  let calls = 0;
  const queryOrder: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  await withFetchMock(queryOrder, () => assert.rejects(modules.svc.execute(operator, "refundTradeRepair", {
    id: prepared.order.orderId, body: "核对凭据", confirmed: true
  }, idem())));
  assert.equal(calls, 0, "权限校验在 LDC 查单之前完成");
  const { rows } = await modules.db.pool.query(`SELECT o.status AS order_status,o.gateway_trade_no,
      r.status AS refund_status,r.review_stage FROM orders o JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`,
  [prepared.order.orderId]);
  assert.equal(rows[0].order_status, "REFUND_REVIEW");
  assert.equal(rows[0].gateway_trade_no, null);
  assert.equal(rows[0].refund_status, "REVIEW");
  assert.equal(rows[0].review_stage, "MISSING_TRADE");
});

test("退款：查单期间退款阶段变化时拒绝回填交易号", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const prepared = await prepareMissingTradeRefund(user, owner, 57, "refund-missing-trade-race");
  const queryOrder: typeof fetch = async () => {
    await modules.db.pool.query("UPDATE refunds SET review_stage='GATEWAY_RESULT' WHERE id=$1", [prepared.refundId]);
    return new Response(JSON.stringify({
      code: 1, status: 1, type: "epay", pid: "test-pid", out_trade_no: prepared.order.orderNo,
      money: "5.00", trade_no: "QUERY-STALE-TRADE-57"
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  await assert.rejects(withFetchMock(queryOrder, () => modules.svc.execute(owner, "refundTradeRepair", {
    id: prepared.order.orderId, body: "核对凭据", confirmed: true
  }, idem())), /退款阶段已变化/);
  const { rows } = await modules.db.pool.query(`SELECT o.status AS order_status,o.gateway_trade_no,
      r.status AS refund_status,r.review_stage,r.active_attempt_id,
      (SELECT count(*)::int FROM refund_attempts a WHERE a.refund_id=r.id) AS attempts
    FROM orders o JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`, [prepared.order.orderId]);
  assert.equal(rows[0].order_status, "REFUND_REVIEW");
  assert.equal(rows[0].gateway_trade_no, null, "过期查单结果没有写回订单");
  assert.equal(rows[0].refund_status, "REVIEW");
  assert.equal(rows[0].review_stage, "GATEWAY_RESULT");
  assert.equal(rows[0].active_attempt_id, prepared.attemptId);
  assert.equal(rows[0].attempts, 1, "阶段变化时不新增退款尝试");
});

test("退款：旧 attempt 延迟成功回包不会覆盖重试 attempt", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const prepared = await prepareGatewayRefundReview(user, owner, 36, "refund-late-response", false);
  let releaseOldResponse!: (response: Response) => void;
  let notifyStarted!: () => void;
  const oldResponse = new Promise<Response>(resolve => { releaseOldResponse = resolve; });
  const requestStarted = new Promise<void>(resolve => { notifyStarted = resolve; });
  let calls = 0;
  const delayedSuccess: typeof fetch = async () => {
    calls += 1;
    notifyStarted();
    return oldResponse;
  };

  const lateResult = await withFetchMock(delayedSuccess, async () => {
    const oldRun = modules.pay.runRefund(prepared.refundId, prepared.jobKey);
    await requestStarted;
    await modules.db.pool.query(`UPDATE refunds SET status='SENDING',started_at=now()-interval '6 minutes',
      updated_at=now()-interval '6 minutes' WHERE id=$1`, [prepared.refundId]);
    await modules.db.pool.query(`UPDATE refund_attempts SET status='SENDING',started_at=now()-interval '6 minutes',
      updated_at=now()-interval '6 minutes' WHERE id=$1`, [prepared.attemptId]);
    const reviewed = await modules.pay.reviewStaleRequests();
    assert.equal(reviewed, 1, "stale refund attempt is moved to manual review");
    await modules.svc.execute(owner, "refundRetry", {
      id: prepared.order.orderId, body: "LDC 退款记录核对：暂无退款流水 DELAYED-RETRY-EVIDENCE", confirmed: true
    }, idem());
    releaseOldResponse(new Response(JSON.stringify({ code: 1 }), {
      status: 200, headers: { "content-type": "application/json" }
    }));
    return oldRun;
  });

  assert.equal(await lateResult, "SKIP", "旧 attempt 回包因 active_attempt_id 不匹配而跳过");
  assert.equal(calls, 1, "延迟测试仅发送 attempt 1 的 mock 请求");
  const { rows: state } = await modules.db.pool.query(`SELECT o.status AS order_status,r.status AS refund_status,
      r.active_attempt_id,active.attempt_no AS active_attempt_no,active.status AS active_attempt_status,
      old.status AS old_attempt_status,active.job_key AS active_job_key,j.unique_key AS job_key,j.done_at
    FROM orders o JOIN refunds r ON r.order_id=o.id
    JOIN refund_attempts old ON old.id=$2
    JOIN refund_attempts active ON active.id=r.active_attempt_id
    JOIN jobs j ON j.kind='REFUND' AND j.unique_key=active.job_key
    WHERE o.id=$1`, [prepared.order.orderId, prepared.attemptId]);
  assert.equal(state[0].order_status, "REFUND_PENDING");
  assert.equal(state[0].refund_status, "PENDING");
  assert.equal(state[0].active_attempt_id, (await modules.db.pool.query(
    "SELECT id FROM refund_attempts WHERE refund_id=$1 AND attempt_no=2", [prepared.refundId])).rows[0].id);
  assert.equal(state[0].active_attempt_no, 2);
  assert.equal(state[0].active_attempt_status, "PENDING", "旧 attempt 回包不得覆盖新 attempt 状态");
  assert.equal(state[0].old_attempt_status, "SUPERSEDED");
  assert.equal(state[0].active_job_key, state[0].job_key);
  assert.equal(state[0].done_at, null, "新 attempt job 仍待 worker 执行");
});

test("退款：付款超过 24 小时未受理时用户可申请，分账成功后转人工确认退款", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const order = await createPriorityOrder(user, 32, 500, "rp");
  await confirmPriorityPayment(order, "TRADE-9");
  await completeDistribution(order, "DIST-9");
  await modules.db.pool.query("UPDATE orders SET paid_at=now()-interval '25 hours' WHERE id=$1", [order.orderId]);

  await modules.svc.execute(user, "refundRequest", { id: order.orderId, body: "超过 24 小时未受理" }, idem());
  const { rows: waiting } = await modules.db.pool.query("SELECT status FROM orders WHERE id=$1", [order.orderId]);
  assert.equal(waiting[0].status, "REFUND_REVIEW");
  const { rows: noJobs } = await modules.db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind='REFUND'");
  assert.equal(noJobs[0].n, 0, "站长确认收款已转回前不自动退款");

  await modules.svc.execute(owner, "refundReady", {
    id: order.orderId, body: "已转回站点收款账户", confirmed: true
  }, idem());
  const { rows: refundRows } = await modules.db.pool.query("SELECT id,status FROM refunds WHERE order_id=$1", [order.orderId]);
  assert.equal(refundRows[0].status, "PENDING");
  const { rows: jobs } = await modules.db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind='REFUND'");
  assert.equal(jobs[0].n, 1, "只排入一次退款作业");
  await assert.rejects(modules.svc.execute(owner, "refundReady", {
    id: order.orderId, body: "重复确认", confirmed: true
  }, idem()));
  const { rows: refundCount } = await modules.db.pool.query("SELECT count(*)::int AS n FROM refunds WHERE order_id=$1", [order.orderId]);
  assert.equal(refundCount[0].n, 1);
});

test("结果：处理失败进入退款核对，成功不触发退款", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const failed = await createPriorityOrder(user, 41, 800, "fail");
  await confirmPriorityPayment(failed, "TRADE-10", 800);
  await completeDistribution(failed, "DIST-10");
  await modules.svc.execute(owner, "claim", { id: failed.id, body: "直接受理" }, idem());
  await modules.svc.execute(owner, "result", { id: failed.id, status: "FAILED", body: "外部系统拒绝" }, idem());
  const { rows: refundPending } = await modules.db.pool.query("SELECT status FROM orders WHERE id=$1", [failed.orderId]);
  assert.equal(refundPending[0].status, "REFUND_REVIEW", "管理员已收款，先核对转回后再退款");

  const ok = await createPriorityOrder(user, 42, 800, "ok");
  await confirmPriorityPayment(ok, "TRADE-11", 800);
  await completeDistribution(ok, "DIST-11");
  await modules.svc.execute(owner, "claim", { id: ok.id, body: "直接受理" }, idem());
  await modules.svc.execute(owner, "result", { id: ok.id, status: "SUCCEEDED", body: "已完成" }, idem());
  const { rows: paid } = await modules.db.pool.query("SELECT status FROM orders WHERE id=$1", [ok.orderId]);
  assert.equal(paid[0].status, "PAID", "成功不自动退款");
});

test("队列快捷处理：无需先领取即可登记结果；已进入退款流程的加急结果不能改为成功", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const taskId = await makeTask(owner, { capacity: 5 });
  const submitted = await modules.svc.execute(user, "submit", {
    taskId, link: link(43, "quick"), note: ""
  }, idem());
  await modules.svc.execute(owner, "quickResult", {
    id: submitted.id, status: "SUCCEEDED", body: "链接已收录"
  }, idem());
  const { rows: standard } = await modules.db.pool.query(
    "SELECT status,assigned_to FROM submissions WHERE id=$1", [submitted.id]);
  assert.equal(standard[0].status, "SUCCEEDED");
  assert.equal(standard[0].assigned_to, owner.id, "快捷登记仍记录实际处理人");

  const priority = await createPriorityOrder(user, 44, 500, "quick-fail");
  await confirmPriorityPayment(priority, "TRADE-QUICK-FAIL");
  await completeDistribution(priority, "DIST-QUICK-FAIL");
  await modules.svc.execute(owner, "quickResult", {
    id: priority.id, status: "FAILED", body: "目标链接已失效"
  }, idem());
  const { rows: beforeCorrection } = await modules.db.pool.query(`SELECT s.status AS submission_status,
      o.status AS order_status,r.status AS refund_status,r.review_stage
    FROM submissions s JOIN orders o ON o.submission_id=s.id JOIN refunds r ON r.order_id=o.id
    WHERE s.id=$1`, [priority.id]);
  assert.equal(beforeCorrection[0].submission_status, "FAILED");
  assert.equal(beforeCorrection[0].order_status, "REFUND_REVIEW");
  assert.equal(beforeCorrection[0].refund_status, "REVIEW");
  assert.equal(beforeCorrection[0].review_stage, "DISTRIBUTION_RETURN");

  await assert.rejects(modules.svc.execute(owner, "correct", {
    id: priority.id, status: "SUCCEEDED", body: "重新核对后已成功"
  }, idem()), /已进入退款流程/);
  const { rows: afterCorrection } = await modules.db.pool.query(`SELECT s.status AS submission_status,
      o.status AS order_status,r.status AS refund_status,r.review_stage
    FROM submissions s JOIN orders o ON o.submission_id=s.id JOIN refunds r ON r.order_id=o.id
    WHERE s.id=$1`, [priority.id]);
  assert.deepEqual(afterCorrection[0], beforeCorrection[0], "拒绝更正时提交状态和退款状态保持一致");
});

test("迟到付款：订单取消后收到付款时登记并进入退款", async () => {
  const user = await makeUser();
  const order = await createPriorityOrder(user, 51, 500, "late");
  await modules.svc.execute(user, "cancelOrder", { id: order.orderId }, idem());
  assert.equal(await confirmPriorityPayment(order, "TRADE-LATE"), "PAID");
  const { rows: orderRow } = await modules.db.pool.query("SELECT status FROM orders WHERE id=$1", [order.orderId]);
  assert.equal(orderRow[0].status, "REFUND_PENDING", "迟到付款且分账尚未发送时直接进入退款队列");
  const { rows: jobs } = await modules.db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind='REFUND'");
  assert.equal(jobs[0].n, 1);
});

test("领取顺序：确认分账的加急排在免费记录之前", async () => {
  const owner = await makeUser("OWNER");
  const [freeUser, paidUser] = [await makeUser(), await makeUser()];
  const taskId = await makeTask(owner, { capacity: 5 });
  await modules.svc.execute(freeUser, "submit", { taskId, link: link(61), note: "" }, idem());
  const paid = await createPriorityOrder(paidUser, 62, 300, "pri");
  await confirmPriorityPayment(paid, "TRADE-PRI", 300);
  await completeDistribution(paid, "DIST-PRI");

  const { rows: queue } = await modules.db.pool.query(
    "SELECT id FROM submissions WHERE status='QUEUED' ORDER BY (kind='PRIORITY') DESC,queued_at,id LIMIT 1");
  assert.equal(queue[0].id, paid.id, "分账确认后的加急记录排在优先队列首位");
  const claimed = await modules.svc.execute(owner, "claim", { id: paid.id }, idem());
  assert.match(claimed.message, /已领取/);
});

test("截止时间由服务端判定：定时器未运行也不能继续接收", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const taskId = await makeTask(owner, { capacity: 5 });
  await modules.db.pool.query("UPDATE tasks SET ends_at=now()-interval '1 second' WHERE id=$1", [taskId]);
  await assert.rejects(modules.svc.execute(user, "submit", { taskId, link: link(71), note: "" }, idem()), /截止|已结束/);
});

test("暂停与取消分别阻止新提交，取消会通知已参与用户", async () => {
  const owner = await makeUser("OWNER");
  const [user, other] = [await makeUser(), await makeUser()];
  const taskId = await makeTask(owner, { capacity: 5 });
  await modules.svc.execute(user, "submit", { taskId, link: link(72), note: "" }, idem());

  await modules.svc.execute(owner, "taskState", { id: taskId, state: "PAUSED" }, idem());
  await assert.rejects(modules.svc.execute(other, "submit", { taskId, link: link(73), note: "" }, idem()), /尚未开放|已结束/);
  await modules.svc.execute(owner, "taskState", { id: taskId, state: "OPEN" }, idem());

  await modules.svc.execute(owner, "taskState", { id: taskId, state: "CANCELED", body: "名额调整，本次取消" }, idem());
  const { rows } = await modules.db.pool.query("SELECT status FROM submissions WHERE task_id=$1 AND user_id=$2", [taskId, user.id]);
  assert.equal(rows[0].status, "CANCELED");
  const { rows: notes } = await modules.db.pool.query("SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND title='任务已取消'", [user.id]);
  assert.equal(notes[0].n, 1);
});

test("安全与状态机修复：被封禁站长不能操作他人订单；cancelOrder 不落入退款；早申退款不致订单孤岛", async () => {
  const owner = await makeUser("OWNER");
  const bannedOwner = { ...(await makeUser("OWNER")), banned: true };
  await modules.db.pool.query("UPDATE users SET banned=true WHERE id=$1", [bannedOwner.id]);
  const user = await makeUser();

  const order = await createPriorityOrder(user, 81, 500, "h1-h2");
  await assert.rejects(
    modules.svc.execute(bannedOwner, "cancelOrder", { id: order.orderId }, idem()),
    /没有权限/
  );
  await confirmPriorityPayment(order, "TRADE-H1-H2");
  await assert.rejects(
    modules.svc.execute(bannedOwner, "refundRequest", { id: order.orderId, body: "越权退款" }, idem()),
    /没有权限/
  );
  // cancelOrder on PAID order must be rejected (409), never fall through into refundRequest.
  await assert.rejects(
    modules.svc.execute(user, "cancelOrder", { id: order.orderId }, idem()),
    /只有未确认付款的订单可以取消/
  );
  // Early refundRequest before distribution must NOT set cancel_requested or orphan the order.
  await modules.svc.execute(user, "refundRequest", { id: order.orderId, body: "提前申请退款复核" }, idem());
  const { rows: orderCheck } = await modules.db.pool.query("SELECT cancel_requested FROM orders WHERE id=$1", [order.orderId]);
  assert.equal(orderCheck[0].cancel_requested, false, "提前退款申请不置位 cancel_requested");
  await completeDistribution(order, "DIST-H1-H2");
  const { rows: subCheck } = await modules.db.pool.query("SELECT status FROM submissions WHERE id=$1", [order.id]);
  assert.equal(subCheck[0].status, "QUEUED", "分账成功后仍正常进入优先队列，不会变成孤岛");

  // If cancel_requested IS true while distribution is PENDING, runDistribution queues a refund instead of orphaning.
  const order2 = await createPriorityOrder(user, 82, 500, "orphan-guard");
  await confirmPriorityPayment(order2, "TRADE-ORPHAN");
  await modules.db.pool.query("UPDATE orders SET cancel_requested=true WHERE id=$1", [order2.orderId]);
  const { rows: dist2 } = await modules.db.pool.query("SELECT id FROM ldc_distributions WHERE order_id=$1", [order2.orderId]);
  assert.equal(await modules.pay.runDistribution(dist2[0].id), "SKIP");
  const { rows: order2After } = await modules.db.pool.query("SELECT status FROM orders WHERE id=$1", [order2.orderId]);
  assert.equal(order2After[0].status, "REFUND_PENDING", "PENDING 分账遇到 cancel_requested 应转入原路退款");
});

test("业务逻辑修复：supplement 保留原始备注、correct 拒绝撤回记录、staffUsers 正确匹配下划线", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const { staffUsers } = await import("../src/lib/data");
  await modules.db.pool.query("UPDATE users SET username='linux_do_tester' WHERE id=$1", [user.id]);
  const found = await staffUsers({ query: "linux_do" });
  assert.equal(found.rows.some(r => r.id === user.id), true, "含下划线的用户名应可被精确搜出");

  const taskId = await makeTask(owner, { capacity: 5 });
  const sub = await modules.svc.execute(user, "submit", { taskId, link: link(83), note: "原始重要备注" }, idem());
  await modules.svc.execute(owner, "claim", { id: sub.id }, idem());
  await modules.svc.execute(owner, "result", { id: sub.id, status: "NEEDS_INPUT", body: "请补充说明" }, idem());
  await modules.svc.execute(user, "supplement", { id: sub.id, body: "补充回复内容" }, idem());
  const { rows: afterSup } = await modules.db.pool.query("SELECT note,status FROM submissions WHERE id=$1", [sub.id]);
  assert.equal(afterSup[0].note, "原始重要备注", "supplement 不应覆盖用户原始提交备注");
  assert.equal(afterSup[0].status, "PROCESSING");

  const task2 = await makeTask(owner, { capacity: 5 });
  const withdrawn = await modules.svc.execute(user, "submit", { taskId: task2, link: link(84), note: "" }, idem());
  await modules.svc.execute(user, "withdraw", { id: withdrawn.id }, idem());
  await assert.rejects(
    modules.svc.execute(owner, "correct", { id: withdrawn.id, status: "SUCCEEDED", body: "强行改写" }, idem()),
    /仅已登记处理结果的记录可更正/
  );
});

test("链接规则同步：站点设置可同步未结束任务，且支持单任务更新路径前缀规则", async () => {
  const owner = await makeUser("OWNER");
  const user = await makeUser();
  const openTaskId = await makeTask(owner, { capacity: 5 });
  const closedTaskId = await makeTask(owner, { capacity: 5 });
  await modules.svc.execute(owner, "taskState", { id: closedTaskId, state: "CANCELED", body: "测试归档" }, idem());

  const sheerRule = "https://services.sheerid.com/verify/*";
  const res = await modules.svc.execute(owner, "settings", {
    siteName: "OneLink", announcement: "", priorityOpen: false, priorityCapacity: 10,
    price: "1.00", domains: [sheerRule], syncActiveTasks: true
  }, idem());
  assert.match(String(res.message), /已同步更新/);

  const { rows: openRow } = await modules.db.pool.query("SELECT domains FROM tasks WHERE id=$1", [openTaskId]);
  const { rows: closedRow } = await modules.db.pool.query("SELECT domains FROM tasks WHERE id=$1", [closedTaskId]);
  assert.deepEqual(openRow[0].domains, [sheerRule]);
  assert.deepEqual(closedRow[0].domains, ["example.com"], "已取消历史任务不应被覆盖");

  // 同步后任务只接收匹配的 SheerID 验证链接
  await assert.rejects(
    modules.svc.execute(user, "submit", { taskId: openTaskId, link: "https://services.sheerid.com/other", note: "" }, idem()),
    /域名或路径/
  );
  const okSub = await modules.svc.execute(user, "submit", {
    taskId: openTaskId, link: "https://services.sheerid.com/verify/67c8c14f5f17a83b745e3f82/?verificationId=v1", note: ""
  }, idem());
  assert.ok(okSub.id);

  // 单任务规则修改：活跃任务允许修改，已取消任务拒绝修改
  await modules.svc.execute(owner, "taskDomains", { id: openTaskId, domains: ["one.google.com", sheerRule] }, idem());
  const { rows: updatedRow } = await modules.db.pool.query("SELECT domains FROM tasks WHERE id=$1", [openTaskId]);
  assert.deepEqual(updatedRow[0].domains, ["one.google.com", sheerRule]);
  await assert.rejects(
    modules.svc.execute(owner, "taskDomains", { id: closedTaskId, domains: [sheerRule] }, idem()),
    /已结束的任务不能修改允许规则/
  );
});
