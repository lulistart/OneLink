import { z } from "zod";
import { query, transaction, type DB } from "./db";
import { isActiveOwner, isActiveStaff, requireUser, requireCanSubmit, requireStaff, requireOwner, BusinessError } from "./authz";
import { canEditLink } from "./workflow";
import { encrypt, decrypt, sha256, token, validateLink, normalizeDomainEntry, sampleLinkForRule, drawWinners, cents } from "./security";
import { paymentConfigured } from "./env";
import { checkout, checkoutFields, merchant, queryGateway } from "./gateway";
import { audit, notify, staffNotify, event } from "./events";
import { queueRefund, queueRefundAttempt } from "./payments";
import type { User } from "./types";

const id = z.string().uuid();
const text = z.string().trim().max(4000);
function fail(message: string, status = 400): never { throw new BusinessError(message, status); }
const datePassed = (value: unknown) => new Date(String(value)).getTime() <= Date.now();
const terminal = ["SUCCEEDED", "FAILED", "WITHDRAWN", "CANCELED", "NOT_SELECTED"];

export async function freezeTask(db: DB, taskId: string) {
  const [task] = await query("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [taskId], db);
  if (!task || !["OPEN", "PAUSED"].includes(task.state)) return;
  if (task.accepted < task.capacity && !datePassed(task.ends_at)) return;
  await query("UPDATE tasks SET state='CLOSED' WHERE id=$1", [taskId], db);
  if (task.kind === "LOTTERY") {
    const rows = await query("SELECT entry_code FROM submissions WHERE task_id=$1 AND entry_status='ACTIVE' ORDER BY entry_code", [taskId], db);
    const codes = rows.map(r => r.entry_code);
    await query("INSERT INTO task_snapshots(task_id,candidates,snapshot_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [taskId, JSON.stringify(codes), sha256(JSON.stringify(codes))], db);
  }
}
async function taskAvailable(db: DB, taskId: string, user: User) {
  const [task] = await query("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [taskId], db);
  if (!task || task.state !== "OPEN") fail("本次任务尚未开放或已结束", 409);
  if (datePassed(task.ends_at) || task.accepted >= task.capacity) fail("本次征集已截止或名额已满", 409);
  if (!datePassed(task.starts_at)) fail("本次任务尚未开始", 409);
  if (user.trust_level < task.min_trust) fail(`参与本任务需要 Linux DO 信任等级 ${task.min_trust}`, 403);
  return task;
}
async function submissionFor(db: DB, submissionId: string, user: User, lock = true) {
  const [sub] = await query(`SELECT * FROM submissions WHERE id=$1 ${lock ? "FOR UPDATE" : ""}`, [submissionId], db);
  if (!sub) fail("记录不存在", 404);
  if (sub.user_id !== user.id && !isActiveStaff(user)) fail("没有权限访问此记录", 403);
  return sub;
}
async function lockSubmissionTask(db: DB, submissionId: string) {
  const [row] = await query("SELECT task_id FROM submissions WHERE id=$1", [submissionId], db);
  if (row?.task_id) {
    const [task] = await query("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [row.task_id], db);
    return task;
  }
  return null;
}
function canEdit(sub: Record<string, any>, task: Record<string, any> | null) {
  return canEditLink(sub as { kind: string; status: string; entry_status: string }, task as { state: string; ends_at: string } | null);
}
export async function execute(user: User, action: string, input: unknown, idem: string) {
  requireUser(user);
  if (action === "submit" || action === "priority") requireCanSubmit(user);
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(idem)) fail("请求标识无效，请刷新后重试");
  if (action === "refundTradeRepair") return executeRefundTradeRepair(user, input, idem);
  for (let attempt = 1; ; attempt++) {
    try {
      return await transaction(async db => {
        await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${user.id}:${idem}`], db);
        const [saved] = await query("SELECT action,result FROM idempotency WHERE user_id=$1 AND key=$2", [user.id, idem], db);
        if (saved) { if (saved.action !== action) fail("请求标识已用于其他操作", 409); return saved.result; }
        const result = await perform(db, user, action, input);
        await query("INSERT INTO idempotency(user_id,key,action,result) VALUES($1,$2,$3,$4)", [user.id, idem, action, JSON.stringify(result)], db);
        await audit(db, user.id, action, String(result.id || ""), { result: result.message || "ok" });
        return result;
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (["40001", "40P01"].includes(code || "") && attempt < 3) continue;
      throw mapDbError(error);
    }
  }
}

/** LDC 查单在事务外完成；提交前再次锁定并核对订单与退款状态。 */
async function executeRefundTradeRepair(user: User, input: unknown, idem: string) {
  requireOwner(user);
  const data = z.object({ id, body: text.min(1), confirmed: z.literal(true) }).parse(input);
  const [saved] = await query("SELECT action,result FROM idempotency WHERE user_id=$1 AND key=$2", [user.id, idem]);
  if (saved) {
    if (saved.action !== "refundTradeRepair") fail("请求标识已用于其他操作", 409);
    return saved.result;
  }
  const [snapshot] = await query(`SELECT o.id,o.order_no,o.amount_cents,o.config_version,o.merchant_id,o.gateway_trade_no,
      o.status AS order_status,r.id AS refund_id,r.status AS refund_status,r.review_stage,r.active_attempt_id
    FROM orders o JOIN refunds r ON r.order_id=o.id WHERE o.id=$1`, [data.id]);
  if (!snapshot) fail("订单不存在", 404);
  if (snapshot.order_status !== "REFUND_REVIEW" || snapshot.refund_status !== "REVIEW"
    || snapshot.review_stage !== "MISSING_TRADE" || String(snapshot.gateway_trade_no || "").trim())
    fail("退款记录已变化或不处于缺少交易号的核对阶段", 409);
  if (!snapshot.merchant_id) fail("订单缺少商户号，无法核验 LDC 查单结果", 409);

  const config = merchant(snapshot.config_version);
  if (snapshot.merchant_id !== config.pid) fail("订单商户号与其商户配置不匹配", 409);
  const gateway = await queryGateway(snapshot.order_no, config);
  if (gateway.state !== "PAID" || gateway.orderNo !== snapshot.order_no
    || gateway.amountCents !== Number(snapshot.amount_cents) || gateway.pid !== snapshot.merchant_id || !gateway.tradeNo)
    fail("LDC 查单未返回与订单号、金额和商户号匹配的已付款交易", 409);

  for (let attemptNo = 1; ; attemptNo++) {
    try {
      return await transaction(async db => {
        await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${user.id}:${idem}`], db);
        const [saved] = await query("SELECT action,result FROM idempotency WHERE user_id=$1 AND key=$2", [user.id, idem], db);
        if (saved) {
          if (saved.action !== "refundTradeRepair") fail("请求标识已用于其他操作", 409);
          return saved.result;
        }

        const [orderRef] = await query("SELECT submission_id FROM orders WHERE id=$1", [data.id], db);
        if (!orderRef) fail("订单不存在", 404);
        await query("SELECT id FROM submissions WHERE id=$1 FOR UPDATE", [orderRef.submission_id], db);
        const [order] = await query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [data.id], db);
        const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [data.id], db);
        const [refund] = await query("SELECT * FROM refunds WHERE order_id=$1 FOR UPDATE", [data.id], db);

        if (!order || order.order_no !== snapshot.order_no || Number(order.amount_cents) !== Number(snapshot.amount_cents)
          || order.merchant_id !== snapshot.merchant_id || order.config_version !== snapshot.config_version)
          fail("订单号、金额或商户配置在 LDC 查单期间发生变化，请重新核对", 409);
        if (order.status !== "REFUND_REVIEW" || String(order.gateway_trade_no || "").trim() || !refund
          || refund.id !== snapshot.refund_id || refund.active_attempt_id !== snapshot.active_attempt_id
          || refund.status !== "REVIEW" || refund.review_stage !== "MISSING_TRADE")
          fail("退款阶段已变化，未回填交易号", 409);
        if (distribution && !["FAILED", "CANCELED"].includes(distribution.status)
          && !(distribution.status === "SUCCEEDED" && refund.distribution_returned_at
            && String(refund.distribution_return_evidence || "").trim()))
          fail("LDC 分账或资金回转阶段尚未完成核对", 409);
        if (gateway.orderNo !== order.order_no || gateway.amountCents !== Number(order.amount_cents)
          || gateway.pid !== order.merchant_id || !gateway.tradeNo)
          fail("LDC 查单结果与锁定后的订单信息不匹配", 409);

        const [activeAttempt] = refund.active_attempt_id
          ? await query("SELECT * FROM refund_attempts WHERE id=$1 AND refund_id=$2 FOR UPDATE", [refund.active_attempt_id, refund.id], db)
          : [];
        if (!activeAttempt || activeAttempt.status !== "REVIEW") fail("缺少可恢复的退款尝试记录", 409);

        const [updatedOrder] = await query(`UPDATE orders SET gateway_trade_no=$2,updated_at=now()
          WHERE id=$1 AND NULLIF(btrim(gateway_trade_no),'') IS NULL RETURNING id`, [order.id, gateway.tradeNo], db);
        if (!updatedOrder) fail("订单交易号已被其他操作更新，请重新加载", 409);
        await query(`UPDATE refund_attempts SET status='SUPERSEDED',evidence=$2,completed_at=coalesce(completed_at,now()),updated_at=now()
          WHERE id=$1 AND status='REVIEW'`, [activeAttempt.id, `缺少交易号恢复；LDC 查单确认 ${gateway.tradeNo}；站长凭据：${data.body}`], db);
        const nextAttempt = await queueRefundAttempt(db, refund.id, null);
        await query("UPDATE orders SET status='REFUND_PENDING',updated_at=now() WHERE id=$1", [order.id], db);
        await event(db, order.submission_id, user.id, "REFUND_TRADE_REPAIRED",
          "站长通过 LDC 查单核实订单交易号，已恢复原路退款");
        const result = { id: order.id, message: `LDC 查单已核实并恢复退款，第 ${nextAttempt.attemptNo} 次尝试已排队` };
        await audit(db, user.id, "MANUAL_REFUND_TRADE_REPAIRED", order.id, {
          evidence: data.body, orderNo: order.order_no, amountCents: Number(order.amount_cents),
          merchantId: order.merchant_id, tradeNo: gateway.tradeNo, attemptNo: nextAttempt.attemptNo
        });
        await notify(db, order.user_id, "退款处理中", "站长已通过 LDC 查单核实订单，原路退款已重新排队",
          order.submission_id, `refund-trade-repair:${order.id}:${nextAttempt.attemptNo}`);
        await staffNotify(db, "缺少交易号的退款已恢复", `订单 ${order.order_no} 已核实 LDC 交易号并排入第 ${nextAttempt.attemptNo} 次退款尝试`,
          order.submission_id, `refund-trade-repair-staff:${order.id}:${nextAttempt.attemptNo}`, false);
        await query("INSERT INTO idempotency(user_id,key,action,result) VALUES($1,$2,$3,$4)",
          [user.id, idem, "refundTradeRepair", JSON.stringify(result)], db);
        await audit(db, user.id, "refundTradeRepair", order.id, { result: result.message });
        return result;
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (["40001", "40P01"].includes(code || "") && attemptNo < 3) continue;
      throw mapDbError(error);
    }
  }
}

const UNIQUE_MESSAGE: Record<string, string> = {
  submissions_task_id_user_id_key: "你已参加过本次任务，每个 Linux DO 账号只能提交一次",
  submission_task_link: "该链接已被其他用户提交，请确认后重试",
  submission_active_link: "你已有一条使用同一链接的有效记录，请勿重复提交",
  order_active: "该记录已有一笔进行中的加急订单，请在“我的订单”中查看",
  orders_order_no_key: "订单号冲突，请稍后重试",
  orders_gateway_trade_no_key: "该网关交易号已归属其他订单，已转人工核对",
  refunds_order_id_key: "该订单的退款已在处理中",
  refunds_request_id_key: "退款请求重复，已忽略本次请求"
};

function mapDbError(error: unknown) {
  const dbError = error as { code?: string; constraint?: string };
  if (dbError?.code === "23505" && dbError.constraint && UNIQUE_MESSAGE[dbError.constraint])
    return new BusinessError(UNIQUE_MESSAGE[dbError.constraint], 409);
  if (dbError?.code === "23505") return new BusinessError("提交的数据与已有记录重复", 409);
  return error;
}

async function perform(db: DB, user: User, action: string, input: unknown): Promise<Record<string, any>> {
  if (action === "submit") {
    const data = z.object({ taskId: id, link: z.string().max(8192), note: text.default("") }).parse(input);
    const task = await taskAvailable(db, data.taskId, user);
    const link = validateLink(data.link, task.domains);
    const [sub] = await query(`INSERT INTO submissions(user_id,task_id,kind,status,entry_code,link_cipher,fingerprint,host,note,queued_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $3='STANDARD' THEN now() ELSE NULL END) RETURNING id`,
    [user.id, task.id, task.kind, task.kind === "LOTTERY" ? "UNQUEUED" : "QUEUED", token(6).toUpperCase(), encrypt(link.raw), link.fingerprint, link.host, data.note], db);
    await query("UPDATE tasks SET accepted=accepted+1 WHERE id=$1", [task.id], db);
    await event(db, sub.id, user.id, "SUBMITTED", "链接已提交" + (task.kind === "LOTTERY" ? "，等待开奖" : "，等待处理"));
    await notify(db, user.id, "提交成功", task.title, sub.id, `submit:${sub.id}`);
    await freezeTask(db, task.id);
    return { id: sub.id, message: "提交成功，已为你保留本次名额" };
  }
  if (action === "priority") {
    const data = z.object({ link: z.string().max(8192), note: text.default(""), expectedPrice: z.number().int().positive() }).parse(input);
    const [settings] = await query("SELECT * FROM settings WHERE id=1 FOR UPDATE", [], db);
    const capacity = Number(settings.priority_capacity);
    const used = Number(settings.priority_used);
    if (used >= capacity) fail("本轮加急名额已满，暂不接受新的加急", 409);
    if (!settings.priority_open || settings.price_cents <= 0 || !paymentConfigured()) fail("加急服务尚未开放", 409);
    if (settings.price_cents !== data.expectedPrice) fail("加急价格已更新，请刷新页面后重新确认", 409);
    const config = merchant();
    const link = validateLink(data.link, settings.domains);
    const orderNo = `OL${Date.now()}${token(6).toUpperCase()}`;
    // Validate callback URLs (including <= 100 char limit) before creating order and consuming capacity.
    checkoutFields(orderNo, settings.price_cents, config);
    const [sub] = await query(`INSERT INTO submissions(user_id,kind,status,entry_code,link_cipher,fingerprint,host,note)
      VALUES($1,'PRIORITY','UNQUEUED',$2,$3,$4,$5,$6) RETURNING id`,
    [user.id, token(6).toUpperCase(), encrypt(link.raw), link.fingerprint, link.host, data.note], db);
    const [order] = await query(`INSERT INTO orders(order_no,user_id,submission_id,amount_cents,config_version,merchant_id,checkout_url)
      VALUES($1,$2,$3,$4,$5,$6,NULL) RETURNING id`, [orderNo, user.id, sub.id, settings.price_cents, process.env.LDC_CONFIG_VERSION || "v1", config.pid], db);
    const url = checkout(order.id);
    await query("UPDATE orders SET checkout_url=$2 WHERE id=$1", [order.id, url], db);
    const requestNo = `LD${Date.now()}${token(8).toUpperCase()}`;
    await query(`INSERT INTO ldc_distributions(order_id,request_no,recipient_id,recipient_username,amount_cents)
      VALUES($1,$2,$3,$4,$5)`, [order.id, requestNo, process.env.LDC_ADMIN_USER_ID, process.env.LDC_ADMIN_USERNAME, settings.price_cents], db);
    const [quota] = await query(`UPDATE settings
      SET priority_used=priority_used+1,
          priority_open=CASE WHEN priority_used+1 >= priority_capacity THEN false ELSE priority_open END
      WHERE id=1
      RETURNING priority_used,priority_capacity,priority_open`, [], db);
    await event(db, sub.id, user.id, "ORDER_CREATED", "加急订单已创建，等待付款");
    await query("INSERT INTO jobs(kind,reference_id,unique_key,run_at) VALUES('CHECK_PAYMENT',$1,$2,now()+interval '30 seconds')", [order.id, `payment:${order.id}`], db);
    return { id: sub.id, orderId: order.id, checkout: url,
      message: quota.priority_open ? "订单已创建" : `订单已创建，本轮名额已满（${quota.priority_used}/${quota.priority_capacity}），加急入口已自动关闭` };
  }
  if (["withdraw", "edit", "supplement", "reply", "claim", "result", "quickResult", "transfer", "correct", "invalidate", "distributionResolve"].includes(action)) {
    const data = z.object({ id, link: z.string().max(8192).optional(), body: text.default(""), status: z.string().optional(), internal: z.boolean().default(false), assignee: id.optional(), confirmed: z.boolean().default(false) }).parse(input);
    const task = await lockSubmissionTask(db, data.id);
    const sub = await submissionFor(db, data.id, user);
    if (["withdraw", "edit", "supplement"].includes(action) && sub.user_id !== user.id) fail("只能修改本人提交", 403);
    if (action === "withdraw") {
      if (!canEdit(sub, task)) fail("此阶段不能撤回，请联系处理人员", 409);
      await query("UPDATE submissions SET status='WITHDRAWN',entry_status='WITHDRAWN',active=false,completed_at=now(),updated_at=now() WHERE id=$1", [sub.id], db);
      await event(db, sub.id, user.id, "WITHDRAWN", "用户已撤回，本次任务名额不返还");
      return { id: sub.id, message: "已撤回，本次任务的名额不返还" };
    }
    if (action === "edit" || action === "supplement") {
      if (action === "edit" && !canEdit(sub, task)) fail("当前阶段不能编辑链接", 409);
      if (action === "supplement" && sub.status !== "NEEDS_INPUT") fail("当前没有待补充请求", 409);
      const [settings] = await query("SELECT domains FROM settings WHERE id=1", [], db);
      const link = data.link ? validateLink(data.link, task?.domains || settings.domains) : null;
      if (link) await event(db, sub.id, user.id, "VERSION", "修改前版本", true, sub.link_cipher);
      await query(`UPDATE submissions SET link_cipher=coalesce($2,link_cipher),fingerprint=coalesce($3,fingerprint),
        host=coalesce($4,host),note=CASE WHEN $7 THEN $5 ELSE note END,
        status=CASE WHEN $6 THEN 'PROCESSING' ELSE status END,updated_at=now() WHERE id=$1`,
      [sub.id, link ? encrypt(link.raw) : null, link?.fingerprint, link?.host, data.body, action === "supplement", action === "edit"], db);
      await event(db, sub.id, user.id, action === "supplement" ? "SUPPLEMENT" : "EDITED", data.body || "已更新链接");
      if (sub.assigned_to) await notify(db, sub.assigned_to, "用户已补充信息", data.body, sub.id, `supplement:${token(8)}`);
      return { id: sub.id, message: "信息已更新" };
    }
    requireStaff(user);
    if (action === "claim") {
      if (sub.status !== "QUEUED") fail("该记录已被领取或不在待处理队列", 409);
      await query("UPDATE submissions SET status='PROCESSING',assigned_to=$2,updated_at=now() WHERE id=$1", [sub.id, user.id], db);
      await event(db, sub.id, user.id, "CLAIMED", "管理员已受理");
      await notify(db, sub.user_id, "你的提交已受理", "管理员正在处理，请留意后续结果", sub.id, `claim:${sub.id}`);
      return { id: sub.id, message: "已领取，开始处理" };
    }
    if (action === "reply") {
      if (!data.body) fail("请输入回复内容");
      await event(db, sub.id, user.id, "REPLY", data.body, data.internal);
      if (!data.internal) await notify(db, sub.user_id, "管理员回复了你的提交", data.body, sub.id, `reply:${token(8)}`);
      return { id: sub.id, message: data.internal ? "内部备注已保存" : "回复已发送" };
    }
    if (action === "distributionResolve") {
      requireOwner(user);
      if (!data.body) fail("请填写 LDC 后台核对凭据");
      const [order] = await query("SELECT * FROM orders WHERE submission_id=$1 FOR UPDATE", [sub.id], db);
      if (!order) fail("加急订单不存在", 404);
      const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [order.id], db);
      if (!distribution || distribution.status !== "REVIEW") fail("只有已转入人工核对的转账才能确认结果", 409);
      if (!["PAID", "REFUND_REVIEW"].includes(order.status)) fail("当前订单状态不能核对转账", 409);
      if (data.confirmed) {
        await query(`UPDATE ldc_distributions SET status='SUCCEEDED',resolution_note=$2,completed_at=now(),last_error='',updated_at=now()
          WHERE id=$1`, [distribution.id, data.body], db);
        if (order.status === "PAID" && order.cancel_requested) {
          await queueRefund(db, order.id, user.id, "订单已申请取消，LDC 分账到账后转入退款核对流程");
        } else if (order.status === "PAID") {
          if (sub.status !== "UNQUEUED" || !sub.active) fail("提交状态与待入队转账不匹配，请人工核对", 409);
          await query("UPDATE submissions SET status='QUEUED',queued_at=coalesce(queued_at,now()),active=true,updated_at=now() WHERE id=$1", [sub.id], db);
          await event(db, sub.id, user.id, "DISTRIBUTED_MANUAL", "站长核实 LDC 已转入管理员账户，记录进入优先队列");
          await notify(db, sub.user_id, "加急已进入优先队列", "站长已核实 LDC 收款，你的链接已排入优先队列", sub.id, `distributed:${order.id}`);
          await staffNotify(db, "LDC 加急已核实入账", `订单 ${order.order_no} 已核实转入管理员账户并进入优先队列`, sub.id, `distributed-staff:${order.id}`, false);
        } else {
          await query(`UPDATE refunds SET review_stage='DISTRIBUTION_RETURN',last_error='管理员已收款；请先转回站点收款账户',updated_at=now()
            WHERE order_id=$1 AND status='REVIEW'`, [order.id], db);
          await event(db, sub.id, user.id, "DISTRIBUTED_MANUAL", "站长核实 LDC 已转入管理员账户，退款仍待处理");
          await staffNotify(db, "退款前需处理管理员收款", `订单 ${order.order_no} 的 LDC 转账已核实成功，请完成资金回转后再确认平台退款`, sub.id, `distributed-refund:${order.id}`, true);
        }
        await audit(db, user.id, "DISTRIBUTION_MANUAL_CONFIRMED", order.id, { evidence: data.body });
        return { id: sub.id, message: "已记录 LDC 转账核对结果" };
      }
      await query(`UPDATE ldc_distributions SET status='FAILED',resolution_note=$2,last_error='',updated_at=now()
        WHERE id=$1`, [distribution.id, data.body], db);
      await audit(db, user.id, "DISTRIBUTION_MANUAL_FAILED", order.id, { evidence: data.body });
      await queueRefund(db, order.id, user.id, "站长核实 LDC 尚未转入管理员账户，已按原路发起全额退款");
      return { id: sub.id, message: "已记录未转账结果，并按原路发起全额退款" };
    }
    if (action === "transfer") {
      requireOwner(user);
      if (!data.assignee || !data.body) fail("请选择处理员并填写转交原因");
      const [assignee] = await query("SELECT id FROM users WHERE id=$1 AND role IN ('OWNER','OPERATOR') AND NOT banned", [data.assignee], db);
      if (!assignee || !["PROCESSING", "NEEDS_INPUT"].includes(sub.status)) fail("处理员或当前状态无效");
      await query("UPDATE submissions SET assigned_to=$2,updated_at=now() WHERE id=$1", [sub.id, data.assignee], db);
      await event(db, sub.id, user.id, "TRANSFER", data.body, true);
      await notify(db, data.assignee, "一条提交已转交给你", data.body, sub.id, `transfer:${token(8)}`);
      return { id: sub.id, message: "已转交处理" };
    }
    if (action === "invalidate") {
      requireOwner(user);
      if (!task || task.kind !== "LOTTERY" || task.state !== "OPEN" || datePassed(task.ends_at) || !data.body) fail("仅能在征集关闭前填写理由作废参与记录");
      await query("UPDATE submissions SET entry_status='CANCELED',status='CANCELED',active=false,completed_at=now(),updated_at=now() WHERE id=$1", [sub.id], db);
      await event(db, sub.id, user.id, "INVALIDATED", data.body);
      await notify(db, sub.user_id, "本次参与已作废", data.body, sub.id, `invalid:${sub.id}`);
      return { id: sub.id, message: "参与记录已作废" };
    }
    if (action === "correct") {
      requireOwner(user);
      if (!["SUCCEEDED", "FAILED"].includes(sub.status) || !data.body || !["SUCCEEDED", "FAILED"].includes(data.status || "")) fail("仅已登记处理结果的记录可更正，请选择更正结果并填写理由");
      if (sub.kind === "PRIORITY") {
        const [order] = await query(`SELECT o.status, r.id AS refund_id FROM orders o
          LEFT JOIN refunds r ON r.order_id=o.id WHERE o.submission_id=$1 FOR UPDATE OF o`, [sub.id], db);
        if (order?.refund_id || ["REFUND_PENDING", "REFUND_REVIEW", "REFUNDED"].includes(String(order?.status || "")))
          fail("加急订单已进入退款流程，不能直接更正提交结果", 409);
      }
    } else if (action === "quickResult") {
      if (!["QUEUED", "PROCESSING", "NEEDS_INPUT"].includes(sub.status)) fail("该记录当前不能直接登记结果", 409);
      if (sub.status !== "QUEUED" && sub.assigned_to !== user.id && user.role !== "OWNER")
        fail("此记录由其他处理员负责", 403);
      if (!["SUCCEEDED", "FAILED"].includes(data.status || "")) fail("处理状态无效");
      if (data.status !== "SUCCEEDED" && !data.body) fail("请填写用户可见的具体原因");
    } else {
      if (!["PROCESSING", "NEEDS_INPUT"].includes(sub.status)) fail("需要先领取此记录", 409);
      if (sub.assigned_to !== user.id && user.role !== "OWNER") fail("此记录由其他处理员负责", 403);
      if (!["SUCCEEDED", "FAILED", "NEEDS_INPUT"].includes(data.status || "")) fail("处理状态无效");
      if (data.status !== "SUCCEEDED" && !data.body) fail("请填写用户可见的具体原因");
    }
    await query(`UPDATE submissions SET status=$2,active=($2='NEEDS_INPUT'),
      assigned_to=CASE WHEN $3 THEN coalesce(assigned_to,$4) ELSE assigned_to END,
      updated_at=now(),completed_at=CASE WHEN $2='NEEDS_INPUT' THEN NULL ELSE now() END WHERE id=$1`,
    [sub.id, data.status, action === "quickResult", user.id], db);
    const body = data.body || "已处理完成";
    await event(db, sub.id, user.id, action === "correct" ? "CORRECTED" : data.status!, body);
    await notify(db, sub.user_id, data.status === "SUCCEEDED" ? "处理成功" : data.status === "FAILED" ? "本次处理未成功" : "需要补充信息", body, sub.id, `result:${token(8)}`);
    if (data.status === "FAILED" && sub.kind === "PRIORITY") {
      const [order] = await query("SELECT id FROM orders WHERE submission_id=$1 AND status='PAID' FOR UPDATE", [sub.id], db);
      if (order) await queueRefund(db, order.id, user.id, body);
    }
    return { id: sub.id, message: "处理结果已更新并通知用户" };
  }
  if (action === "taskCreate" || action === "taskUpdate") {
    requireOwner(user);
    const data = z.object({
      id: id.optional(), title: z.string().trim().min(2).max(100), description: text,
      kind: z.enum(["STANDARD", "LOTTERY"]), capacity: z.number().int().min(1).max(10000),
      winners: z.number().int().min(0).max(10000).default(0), minTrust: z.number().int().min(0).max(4).default(0),
      domains: z.array(z.string().trim().min(3).max(200)).min(1), startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }),
      publish: z.boolean().default(false)
    }).parse(input);
    const domains = [...new Set(data.domains.map(normalizeDomainEntry))];
    if (new Date(data.endsAt) <= new Date(data.startsAt) || datePassed(data.endsAt)) fail("截止时间需晚于开始时间和当前时间");
    if (data.kind === "LOTTERY" && (data.winners < 1 || data.winners > data.capacity)) fail("中奖人数应在 1 到征集人数之间");
    for (const domain of domains) validateLink(sampleLinkForRule(domain), [domain]);
    if (data.id) {
      const [existing] = await query("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [data.id], db);
      if (!existing || existing.accepted > 0 || existing.state !== "DRAFT") fail("仅未接收提交的草稿可编辑");
      await query(`UPDATE tasks SET title=$2,description=$3,kind=$4,capacity=$5,winners_count=$6,min_trust=$7,domains=$8,
        starts_at=$9,ends_at=$10,state=$11 WHERE id=$1`, [data.id, data.title, data.description, data.kind, data.capacity,
        data.kind === "LOTTERY" ? data.winners : 0, data.minTrust, domains, data.startsAt, data.endsAt, data.publish ? "OPEN" : "DRAFT"], db);
      return { id: data.id, message: "任务已更新" };
    }
    const seed = token();
    const [task] = await query(`INSERT INTO tasks(title,description,kind,state,capacity,winners_count,min_trust,domains,starts_at,ends_at,seed_cipher,seed_commit)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [data.title, data.description, data.kind, data.publish ? "OPEN" : "DRAFT", data.capacity, data.kind === "LOTTERY" ? data.winners : 0,
      data.minTrust, domains, data.startsAt, data.endsAt, encrypt(seed), sha256(seed)], db);
    return { id: task.id, message: data.publish ? "任务已发布" : "草稿已保存" };
  }
  if (action === "taskDomains") {
    requireOwner(user);
    const data = z.object({ id, domains: z.array(z.string().trim().min(3).max(200)).min(1) }).parse(input);
    const domains = [...new Set(data.domains.map(normalizeDomainEntry))];
    for (const domain of domains) validateLink(sampleLinkForRule(domain), [domain]);
    const [task] = await query("SELECT id,state FROM tasks WHERE id=$1 FOR UPDATE", [data.id], db);
    if (!task) fail("任务不存在", 404);
    if (!["DRAFT", "OPEN", "PAUSED"].includes(String(task.state))) fail("已结束的任务不能修改允许规则");
    await query("UPDATE tasks SET domains=$2 WHERE id=$1", [task.id, domains], db);
    return { id: task.id, message: "任务允许规则已更新" };
  }
  if (action === "taskState" || action === "draw") {
    requireOwner(user);
    const data = z.object({ id, state: z.enum(["OPEN", "PAUSED", "CLOSED", "CANCELED", "COMPLETED"]).optional(), body: text.default("") }).parse(input);
    const [task] = await query("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [data.id], db);
    if (!task) fail("任务不存在", 404);
    await freezeTask(db, task.id);
    if (action === "draw") {
      const [existing] = await query("SELECT * FROM draws WHERE task_id=$1", [task.id], db);
      if (existing) return { id: task.id, message: "该任务已开奖，返回原结果", draw: existing };
      const [current] = await query("SELECT state FROM tasks WHERE id=$1", [task.id], db);
      if (task.kind !== "LOTTERY" || current.state !== "CLOSED") fail("征集关闭后才能开奖");
      const [snapshot] = await query("SELECT * FROM task_snapshots WHERE task_id=$1", [task.id], db);
      if (!snapshot) fail("候选快照尚未生成，请执行关闭收尾");
      const codes = snapshot.candidates as string[];
      const seed = decrypt(task.seed_cipher);
      const winners = drawWinners(seed, task.id, codes, Math.min(codes.length, task.winners_count));
      await query("INSERT INTO draws(task_id,seed,seed_commit,candidates,snapshot_hash,winners,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [task.id, seed, task.seed_commit, JSON.stringify(codes), snapshot.snapshot_hash, JSON.stringify(winners), user.id], db);
      const winnerSet = new Set(winners);
      const activeSubs = await query("SELECT id,user_id,entry_code FROM submissions WHERE task_id=$1 AND entry_status='ACTIVE' FOR UPDATE", [task.id], db);
      if (activeSubs.length) {
        const subIds = activeSubs.map(sub => String(sub.id));
        const userIds = activeSubs.map(sub => String(sub.user_id));
        const wonFlags = activeSubs.map(sub => winnerSet.has(String(sub.entry_code)));
        await query(`UPDATE submissions s
          SET entry_status=CASE WHEN v.won THEN 'WINNER' ELSE 'NOT_SELECTED' END,
              status=CASE WHEN v.won THEN 'QUEUED' ELSE 'NOT_SELECTED' END,
              active=v.won,
              queued_at=CASE WHEN v.won THEN now() ELSE NULL END,
              completed_at=CASE WHEN v.won THEN NULL ELSE now() END,
              updated_at=now()
          FROM unnest($1::uuid[], $2::boolean[]) AS v(id, won)
          WHERE s.id=v.id`, [subIds, wonFlags], db);
        await query(`INSERT INTO submission_events(submission_id,actor_id,kind,body,internal)
          SELECT v.id, $3,
            CASE WHEN v.won THEN 'WINNER' ELSE 'NOT_SELECTED' END,
            CASE WHEN v.won THEN '已中签，获得免费处理名额' ELSE '本次未中签，感谢参与' END,
            false
          FROM unnest($1::uuid[], $2::boolean[]) AS v(id, won)`, [subIds, wonFlags, user.id], db);
        await query(`INSERT INTO notifications(user_id,title,body,reference_id,event_key)
          SELECT v.user_id,
            CASE WHEN v.won THEN '恭喜，你已中签' ELSE '抽签结果已公布' END,
            CASE WHEN v.won THEN '你的链接已进入处理队列' ELSE '本次未中签，欢迎参加下次征集' END,
            v.sub_id,
            $4
          FROM unnest($1::uuid[], $2::uuid[], $3::boolean[]) AS v(sub_id, user_id, won)
          ON CONFLICT DO NOTHING`, [subIds, userIds, wonFlags, `draw:${task.id}`], db);
      }
      if (!codes.length) await query("UPDATE tasks SET state='CANCELED',cancel_reason='无有效参与者' WHERE id=$1", [task.id], db);
      return { id: task.id, message: `开奖完成，共 ${winners.length} 位用户中签` };
    }
    const [current] = await query("SELECT state FROM tasks WHERE id=$1", [task.id], db);
    if (data.state === "CLOSED") {
      if (current.state !== "CLOSED") fail("只能在满额或到期后关闭，提前结束请暂停或取消");
      return { id: task.id, message: "征集已关闭" };
    }
    if (data.state === "OPEN") {
      if (!["DRAFT", "PAUSED"].includes(current.state) || datePassed(task.ends_at) || task.accepted >= task.capacity) fail("该任务不能重新开放");
    } else if (data.state === "PAUSED") {
      if (current.state !== "OPEN") fail("只有开放中的任务可以暂停");
    } else if (data.state === "CANCELED") {
      if (!data.body || ["CANCELED", "COMPLETED"].includes(current.state)) fail("请填写取消原因，已完结任务不能取消");
      const openSubs = await query(
        "SELECT id,user_id FROM submissions WHERE task_id=$1 AND status NOT IN ('SUCCEEDED','FAILED','WITHDRAWN','CANCELED','NOT_SELECTED') FOR UPDATE",
        [task.id], db
      );
      if (openSubs.length) {
        const subIds = openSubs.map(sub => String(sub.id));
        const userIds = openSubs.map(sub => String(sub.user_id));
        await query("UPDATE submissions SET status='CANCELED',entry_status='CANCELED',active=false,completed_at=now(),updated_at=now() WHERE id=ANY($1::uuid[])", [subIds], db);
        await query(`INSERT INTO submission_events(submission_id,actor_id,kind,body,internal)
          SELECT v.id, $2, 'CANCELED', $3, false FROM unnest($1::uuid[]) AS v(id)`, [subIds, user.id, data.body], db);
        await query(`INSERT INTO notifications(user_id,title,body,reference_id,event_key)
          SELECT v.user_id, '任务已取消', $3, v.sub_id, $4
          FROM unnest($1::uuid[], $2::uuid[]) AS v(sub_id, user_id)
          ON CONFLICT DO NOTHING`, [subIds, userIds, data.body, `cancel:${task.id}`], db);
      }
    } else if (data.state === "COMPLETED") {
      if (current.state !== "CLOSED") fail("征集关闭后才能标记完成");
      const [pending] = await query("SELECT count(*)::int AS n FROM submissions WHERE task_id=$1 AND status NOT IN ('SUCCEEDED','FAILED','WITHDRAWN','CANCELED','NOT_SELECTED')", [task.id], db);
      const [draw] = await query("SELECT task_id FROM draws WHERE task_id=$1", [task.id], db);
      if (pending.n || task.kind === "LOTTERY" && !draw) fail("仍有待处理记录或尚未开奖");
    } else fail("任务操作无效");
    await query("UPDATE tasks SET state=$2,cancel_reason=CASE WHEN $2='CANCELED' THEN $3 ELSE cancel_reason END WHERE id=$1", [task.id, data.state, data.body], db);
    return { id: task.id, message: "任务状态已更新" };
  }
  if (action === "settings") {
    requireOwner(user);
    const data = z.object({ siteName: z.string().trim().min(1).max(40), announcement: text, priorityOpen: z.boolean(),
      priorityCapacity: z.number().int().min(1).max(10000), price: z.string(), domains: z.array(z.string().trim().min(3).max(200)).min(1),
      guestPreview: z.boolean().optional(), syncActiveTasks: z.boolean().optional() }).parse(input);
    const domains = [...new Set(data.domains.map(normalizeDomainEntry))];
    const trimmedPrice = data.price.trim();
    const price = /^(0|0\.0{1,2})$/.test(trimmedPrice) ? 0 : cents(trimmedPrice);
    for (const domain of domains) validateLink(sampleLinkForRule(domain), [domain]);
    if (data.priorityOpen && (!paymentConfigured() || price <= 0)) fail("请先配置 LDC 商户和有效价格，再开放加急");
    const [currentSettings] = await query("SELECT priority_open,priority_used FROM settings WHERE id=1 FOR UPDATE", [], db);
    const priorityUsed = !currentSettings.priority_open && data.priorityOpen ? 0 : Number(currentSettings.priority_used);
    const priorityOpen = data.priorityOpen && priorityUsed < data.priorityCapacity;
    // 未提交 guestPreview 时保持原值，避免旧客户端/脚本误把开关关掉。
    await query(`UPDATE settings SET site_name=$1,announcement=$2,priority_open=$3,price_cents=$4,
      priority_capacity=$5,priority_used=$6,domains=$7,guest_preview=coalesce($8,guest_preview) WHERE id=1`,
      [data.siteName, data.announcement, priorityOpen, price, data.priorityCapacity, priorityUsed, domains, data.guestPreview ?? null], db);
    let syncedCount = 0;
    if (data.syncActiveTasks) {
      const synced = await query("UPDATE tasks SET domains=$1 WHERE state IN ('DRAFT','OPEN','PAUSED') RETURNING id", [domains], db);
      syncedCount = synced.length;
    }
    const syncNote = data.syncActiveTasks ? `，已同步更新 ${syncedCount} 个未结束任务` : "";
    return { message: data.priorityOpen && !priorityOpen
      ? `站点设置已保存${syncNote}；本轮名额已满（${priorityUsed}/${data.priorityCapacity}），加急入口保持关闭`
      : `站点设置已保存${syncNote}` };
  }
  if (action === "role") {
    requireOwner(user);
    const data = z.object({ id, role: z.enum(["USER", "OPERATOR", "OWNER"]), banned: z.boolean() }).parse(input);
    if (data.id === user.id) fail("不能在此修改自己的站长权限");
    await query("UPDATE users SET role=$2,banned=$3 WHERE id=$1", [data.id, data.role, data.banned], db);
    await query("DELETE FROM sessions WHERE user_id=$1", [data.id], db);
    return { id: data.id, message: "用户权限已更新，旧会话已撤销" };
  }
  if (action === "notificationRead") {
    await query("UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL", [user.id], db);
    return { message: "已全部标记为已读" };
  }
  if (["cancelOrder", "refundRequest", "refundApprove", "refundReady", "refundRetry", "closeUnpaid", "refundResolve"].includes(action)) {
    const data = z.object({ id, body: text.default(""), confirmed: z.boolean().default(false) }).parse(input);
    const [orderRef] = await query("SELECT submission_id FROM orders WHERE id=$1", [data.id], db);
    if (!orderRef) fail("订单不存在", 404);
    // Match the submission -> order lock order used by administrative results.
    await query("SELECT id FROM submissions WHERE id=$1 FOR UPDATE", [orderRef.submission_id], db);
    const [order] = await query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [data.id], db);
    if (order.user_id !== user.id && !isActiveOwner(user)) fail("没有权限访问该订单", 403);
    if (action === "closeUnpaid") {
      requireOwner(user);
      if (!data.confirmed || !data.body || !["PENDING", "REVIEW"].includes(order.status)) fail("必须人工核实网关已关闭且未付款，并填写核实凭据");
      await query("UPDATE orders SET status='CLOSED',cancel_requested=true,updated_at=now() WHERE id=$1", [order.id], db);
      await query("UPDATE submissions SET active=false,status='CANCELED',completed_at=now(),updated_at=now() WHERE id=$1", [order.submission_id], db);
      await query("UPDATE ldc_distributions SET status='CANCELED',completed_at=now(),updated_at=now() WHERE order_id=$1 AND status='PENDING'", [order.id], db);
      await query("UPDATE jobs SET done_at=now(),locked_until=NULL,last_error=NULL WHERE kind='CHECK_PAYMENT' AND reference_id=$1 AND done_at IS NULL", [order.id], db);
      await audit(db, user.id, "MANUAL_GATEWAY_CLOSURE", order.id, { evidence: data.body });
    } else if (action === "refundReady") {
      requireOwner(user);
      if (!data.confirmed || !data.body || order.status !== "REFUND_REVIEW") fail("需要核对 LDC 已转回站点收款账户并填写凭据", 409);
      const [refund] = await query("SELECT * FROM refunds WHERE order_id=$1 FOR UPDATE", [order.id], db);
      const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [order.id], db);
      if (!refund || refund.status !== "REVIEW" || refund.review_stage !== "DISTRIBUTION_RETURN"
        || distribution?.status !== "SUCCEEDED") fail("当前退款未处于管理员收款回转核对阶段", 409);
      await query(`UPDATE refunds SET distribution_returned_at=now(),distribution_return_evidence=$2,
        requested_by=coalesce(requested_by,$3),last_error='',updated_at=now() WHERE id=$1`,
      [refund.id, data.body, user.id], db);
      const attempt = await queueRefundAttempt(db, refund.id, "DISTRIBUTION_RETURNED");
      await query("UPDATE orders SET status='REFUND_PENDING',updated_at=now() WHERE id=$1", [order.id], db);
      await event(db, order.submission_id, user.id, "REFUND_READY", "站长核实管理员已将 LDC 转回站点收款账户，已排入原路退款");
      await audit(db, user.id, "DISTRIBUTION_RETURN_CONFIRMED", order.id, { evidence: data.body, attemptNo: attempt.attemptNo });
      await notify(db, order.user_id, "退款处理中", "站长已核对管理员收款回转，正在提交 LDC 原路退款", order.submission_id,
        `refund-ready:${order.id}`);
      await staffNotify(db, "LDC 退款已具备提交条件", `订单 ${order.order_no} 已确认管理员收款回转，退款作业已排队`,
        order.submission_id, `refund-ready-staff:${order.id}`, false);
    } else if (action === "refundResolve") {
      requireOwner(user);
      if (!data.confirmed || !data.body || order.status !== "REFUND_REVIEW") fail("需要平台已退款凭据，并勾选确认");
      const [refund] = await query("SELECT * FROM refunds WHERE order_id=$1 FOR UPDATE", [order.id], db);
      const [distribution] = await query("SELECT status FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [order.id], db);
      if (!refund || refund.status !== "REVIEW") fail("当前没有待人工确认的退款记录", 409);
      if (refund.review_stage !== "GATEWAY_RESULT") fail("只有退款结果不明时才能确认平台退款结果", 409);
      if (distribution && !["FAILED", "CANCELED"].includes(distribution.status)
        && !(distribution.status === "SUCCEEDED" && refund.distribution_returned_at
          && String(refund.distribution_return_evidence || "").trim()))
        fail("请先核实管理员收款回转并登记凭据，再确认平台退款结果", 409);
      const [attempt] = refund.active_attempt_id
        ? await query("SELECT * FROM refund_attempts WHERE id=$1 FOR UPDATE", [refund.active_attempt_id], db)
        : [];
      if (!attempt || attempt.status !== "REVIEW") fail("当前没有待核对的退款请求记录", 409);
      await query(`UPDATE refund_attempts SET status='SUCCEEDED',evidence=$2,completed_at=now(),updated_at=now()
        WHERE id=$1 AND status='REVIEW'`, [attempt.id, `站长确认平台已退款：${data.body}`], db);
      await query("UPDATE orders SET status='REFUNDED',refunded_at=now(),updated_at=now() WHERE id=$1", [order.id], db);
      await query("UPDATE refunds SET status='SUCCEEDED',completed_at=now(),last_error='',updated_at=now() WHERE id=$1", [refund.id], db);
      await audit(db, user.id, "MANUAL_REFUND_CONFIRMED", order.id, { evidence: data.body });
      await notify(db, order.user_id, "LDC 已全额退回", "站长已核对平台退款结果", order.submission_id, `refunded:${order.id}`);
    } else if (action === "refundRetry") {
      requireOwner(user);
      if (!data.confirmed || !data.body || order.status !== "REFUND_REVIEW")
        fail("请先在 LDC 后台确认本次退款未成功，并填写核对凭据", 409);
      const [refund] = await query("SELECT * FROM refunds WHERE order_id=$1 FOR UPDATE", [order.id], db);
      const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [order.id], db);
      if (!refund || refund.status !== "REVIEW" || refund.review_stage !== "GATEWAY_RESULT")
        fail("只有退款结果不明的记录可以由站长重试", 409);
      if (distribution && !["FAILED", "CANCELED"].includes(distribution.status)
        && !(distribution.status === "SUCCEEDED" && refund.distribution_returned_at
          && String(refund.distribution_return_evidence || "").trim()))
        fail("管理员收款尚未完成核对或转回凭据缺失，暂不能重试退款", 409);
      const [attempt] = refund.active_attempt_id
        ? await query("SELECT * FROM refund_attempts WHERE id=$1 FOR UPDATE", [refund.active_attempt_id], db)
        : [];
      if (!attempt || attempt.status !== "REVIEW") fail("当前退款请求记录状态不允许重试", 409);
      await query(`UPDATE refund_attempts SET status='SUPERSEDED',evidence=$2,updated_at=now()
        WHERE id=$1 AND status='REVIEW'`, [attempt.id, `站长核实平台未退款：${data.body}`], db);
      await query("UPDATE refunds SET requested_by=coalesce(requested_by,$2),updated_at=now() WHERE id=$1", [refund.id, user.id], db);
      const nextAttempt = await queueRefundAttempt(db, refund.id, null);
      await query("UPDATE orders SET status='REFUND_PENDING',updated_at=now() WHERE id=$1", [order.id], db);
      await event(db, order.submission_id, user.id, "REFUND_RETRY", "站长核实平台未退款，已创建新的退款尝试");
      await audit(db, user.id, "MANUAL_REFUND_RETRY", order.id, {
        evidence: data.body, previousAttemptNo: Number(attempt.attempt_no), nextAttemptNo: nextAttempt.attemptNo
      });
      await notify(db, order.user_id, "退款已重新提交", "站长核实平台尚未退款，已重新提交原路退款", order.submission_id,
        `refund-retry:${order.id}:${nextAttempt.attemptNo}`);
      await staffNotify(db, "LDC 退款已由站长重试", `订单 ${order.order_no} 已创建第 ${nextAttempt.attemptNo} 次退款尝试`,
        order.submission_id, `refund-retry-staff:${order.id}:${nextAttempt.attemptNo}`, false);
    } else if (action === "cancelOrder") {
      if (!["PENDING", "REVIEW"].includes(order.status)) fail("只有未确认付款的订单可以取消", 409);
      await query("UPDATE orders SET cancel_requested=true,updated_at=now() WHERE id=$1", [order.id], db);
      await query("UPDATE submissions SET status='CANCELED',active=false,completed_at=now(),updated_at=now() WHERE id=$1", [order.submission_id], db);
      return { id: order.id, message: "请求已取消，订单仍保留核对，迟到付款将退款" };
    } else if (action === "refundApprove") {
      requireOwner(user);
      if (order.status !== "PAID") fail("该订单当前不能发起退款", 409);
      await queueRefund(db, order.id, user.id, data.body || "站长确认的全额退款");
    } else if (action === "refundRequest") {
      if (order.status !== "PAID") fail("该订单当前不能申请退款", 409);
      const [sub] = await query("SELECT * FROM submissions WHERE id=$1", [order.submission_id], db);
      const [settings] = await query("SELECT refund_hours FROM settings WHERE id=1", [], db);
      const refundHours = Math.max(1, Number(settings?.refund_hours) || 24);
      const hours = order.paid_at ? (Date.now() - new Date(order.paid_at).getTime()) / 3600000 : 0;
      if (isActiveOwner(user) || (sub.status === "QUEUED" && hours >= refundHours)) {
        await queueRefund(db, order.id, user.id, data.body || `付款超过 ${refundHours} 小时仍未受理`);
      } else {
        if (!["UNQUEUED", "QUEUED"].includes(sub.status)) fail("该记录已进入处理或已完结，当前不能申请退款", 409);
        if (!data.body) fail("请填写退款或取消原因");
        await event(db, sub.id, user.id, "REFUND_REQUEST", data.body);
        await staffNotify(db, "收到退款申请", data.body, sub.id, `refund-request:${order.id}`, true);
      }
    } else {
      fail("不支持的订单操作", 400);
    }
    return { id: order.id, message: "订单处理已记录" };
  }
  if (action === "privacyRequest" || action === "privacyResolve") {
    if (action === "privacyRequest") {
      await query("INSERT INTO privacy_requests(user_id) SELECT $1 WHERE NOT EXISTS(SELECT 1 FROM privacy_requests WHERE user_id=$1 AND state='OPEN')", [user.id], db);
      await staffNotify(db, "收到数据删除申请", "请在用户管理中核对并处理已完结的业务链接", user.id, `privacy:${token(8)}`, true);
      return { message: "删除申请已提交，未完结订单将在完成后处理" };
    }
    requireOwner(user);
    const data = z.object({ id }).parse(input);
    await query("UPDATE submissions SET link_cipher=NULL WHERE user_id=$1 AND NOT active AND status IN ('SUCCEEDED','FAILED','WITHDRAWN','CANCELED','NOT_SELECTED') AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.submission_id=submissions.id AND o.status IN ('PENDING','REVIEW','REFUND_PENDING','REFUND_REVIEW'))", [data.id], db);
    await query("UPDATE submission_events SET link_cipher=NULL WHERE submission_id IN(SELECT id FROM submissions WHERE user_id=$1 AND link_cipher IS NULL)", [data.id], db);
    await query("UPDATE privacy_requests SET state='RESOLVED' WHERE user_id=$1", [data.id], db);
    await notify(db, data.id, "数据删除申请已处理", "已删除可清理的完整业务链接，未完结订单保留必要资料", null, `privacy-resolved:${token(8)}`);
    return { id: data.id, message: "已清理符合条件的链接" };
  }
  fail("不支持的操作", 404);
}
