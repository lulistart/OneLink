import { query, transaction, type DB } from "./db";
import { BusinessError } from "./authz";
import { token } from "./security";
import { audit, notify, staffNotify, event } from "./events";
import { ldcDistributionCredentials } from "./env";
import { distributeGateway, refundGateway, merchant } from "./gateway";

type LockedOrder = { order: Record<string, any>; submission: Record<string, any> };
type DistributionSnapshot = {
  id: string; order_id: string; request_no: string; recipient_id: string;
  recipient_username: string; amount_cents: number; status: string;
};

async function lockOrder(db: DB, orderId: string): Promise<LockedOrder | null> {
  const [reference] = await query("SELECT id,submission_id FROM orders WHERE id=$1", [orderId], db);
  if (!reference) return null;
  const [submission] = await query("SELECT * FROM submissions WHERE id=$1 FOR UPDATE", [reference.submission_id], db);
  const [order] = await query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId], db);
  if (!submission || !order) return null;
  return { order, submission };
}

async function lockOrderByNo(db: DB, orderNo: string): Promise<LockedOrder | null> {
  const [reference] = await query("SELECT id FROM orders WHERE order_no=$1", [orderNo], db);
  return reference ? lockOrder(db, reference.id) : null;
}

async function lockDistribution(db: DB, distributionId: string) {
  const [reference] = await query("SELECT order_id FROM ldc_distributions WHERE id=$1", [distributionId], db);
  if (!reference) return null;
  const context = await lockOrder(db, reference.order_id);
  if (!context) return null;
  const [distribution] = await query("SELECT * FROM ldc_distributions WHERE id=$1 FOR UPDATE", [distributionId], db);
  return distribution ? { ...context, distribution } : null;
}

async function lockRefund(db: DB, refundId: string) {
  const [reference] = await query("SELECT order_id FROM refunds WHERE id=$1", [refundId], db);
  if (!reference) return null;
  const context = await lockOrder(db, reference.order_id);
  if (!context) return null;
  const [refund] = await query("SELECT * FROM refunds WHERE id=$1 FOR UPDATE", [refundId], db);
  return refund ? { ...context, refund } : null;
}

export async function queueRefundAttempt(db: DB, refundId: string, reviewStage: string | null) {
  const [next] = await query("SELECT coalesce(max(attempt_no),0)+1 AS attempt_no FROM refund_attempts WHERE refund_id=$1", [refundId], db);
  const attemptNo = Number(next.attempt_no);
  const jobKey = `refund:${refundId}:attempt:${attemptNo}:${token(12)}`;
  await query(`UPDATE refund_attempts SET status='SUPERSEDED',updated_at=now()
    WHERE id=(SELECT active_attempt_id FROM refunds WHERE id=$1)
      AND status IN ('PENDING','REVIEW')`, [refundId], db);
  const [attempt] = await query(`INSERT INTO refund_attempts(refund_id,attempt_no,job_key,status)
    VALUES($1,$2,$3,'PENDING') RETURNING id`, [refundId, attemptNo, jobKey], db);
  await query(`UPDATE refunds SET status='PENDING',active_attempt_id=$2,review_stage=$3,
    started_at=NULL,completed_at=NULL,last_error='',updated_at=now() WHERE id=$1`,
  [refundId, attempt.id, reviewStage], db);
  await query("INSERT INTO jobs(kind,reference_id,unique_key) VALUES('REFUND',$1,$2) ON CONFLICT DO NOTHING",
    [refundId, jobKey], db);
  return { attemptId: String(attempt.id), attemptNo, jobKey };
}

async function markPaymentReview(db: DB, order: Record<string, any>, reason: string) {
  await query(`UPDATE orders SET status=CASE WHEN status IN ('PENDING','REVIEW','CLOSED') THEN 'REVIEW' ELSE status END,
      updated_at=now() WHERE id=$1`, [order.id], db);
  await staffNotify(db, "支付异常待核实", `${order.order_no}：${reason}`, order.submission_id, `payment-review:${order.id}`, true);
  const [last] = await query(
    `SELECT detail->>'reason' AS reason FROM audit WHERE action='PAYMENT_REVIEW' AND target_id=$1 ORDER BY created_at DESC LIMIT 1`,
    [String(order.id)], db
  );
  if (last?.reason !== reason) {
    await audit(db, null, "PAYMENT_REVIEW", order.id, { reason });
  }
}

async function markDistributionReview(
  db: DB,
  order: Record<string, any>,
  distribution: Record<string, any>,
  reason: string
) {
  await query(`UPDATE ldc_distributions SET status='REVIEW',last_error=$2,updated_at=now()
    WHERE id=$1 AND status IN ('PENDING','SENDING','REVIEW')`, [distribution.id, reason.slice(0, 500)], db);
  await staffNotify(db, "LDC 分账待人工核对", `订单 ${order.order_no}：${reason}`, order.submission_id,
    `distribution-review:${distribution.id}`, true);
  await audit(db, null, "DISTRIBUTION_REVIEW", order.id, { requestNo: distribution.request_no, reason });
}

/**
 * 将已付款订单加入全额退款流程。持锁顺序固定为提交记录 → 订单 → 分账记录 → 退款记录。
 * 分账尚未发送时会先取消分账；分账已成功或结果不明时停在人工核对状态。
 */
export async function queueRefund(db: DB, orderId: string, actor: string | null, reason: string) {
  const context = await lockOrder(db, orderId);
  if (!context) throw new BusinessError("订单不存在", 404);
  const { order, submission } = context;
  const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [orderId], db);
  const [existing] = await query("SELECT * FROM refunds WHERE order_id=$1 FOR UPDATE", [orderId], db);

  if (order.status === "REFUNDED" || existing?.status === "SUCCEEDED") return;
  if (!["PAID", "REFUND_REVIEW", "REFUND_PENDING"].includes(order.status))
    throw new BusinessError("此订单尚未确认付款");
  if (order.status === "REFUND_PENDING" || existing?.status === "PENDING" || existing?.status === "SENDING") return;

  const confirmedNoDistribution = !distribution || ["FAILED", "CANCELED"].includes(distribution.status);
  const manuallyClearedDistribution = existing?.status === "REVIEW"
    && existing.review_stage === "DISTRIBUTION_RESULT" && confirmedNoDistribution;

  if (existing?.status === "REVIEW" && !manuallyClearedDistribution) return;

  let refundStatus = "PENDING";
  let reviewStage: string | null = null;
  let reviewReason = "";
  if (distribution?.status === "PENDING") {
    await query(`UPDATE ldc_distributions SET status='CANCELED',completed_at=now(),updated_at=now()
      WHERE id=$1 AND status='PENDING'`, [distribution.id], db);
    await query(`UPDATE jobs SET done_at=now(),locked_until=NULL,last_error=NULL
      WHERE kind='DISTRIBUTE' AND reference_id=$1 AND done_at IS NULL`, [distribution.id], db);
  } else if (distribution && ["SENDING", "REVIEW"].includes(distribution.status)) {
    refundStatus = "REVIEW";
    reviewStage = "DISTRIBUTION_RESULT";
    reviewReason = "分账请求已发出或结果不明，需先核实管理员账户是否到账";
  } else if (distribution?.status === "SUCCEEDED") {
    refundStatus = "REVIEW";
    reviewStage = "DISTRIBUTION_RETURN";
    reviewReason = "管理员已收款，请先将 LDC 转回站点收款账户并登记凭据";
  } else if (existing?.status === "REVIEW" && !manuallyClearedDistribution) {
    return;
  }

  if (existing) {
    await query(`UPDATE refunds SET status=$2,reason=$3,requested_by=coalesce($4,requested_by),
      review_stage=$5,last_error=$6,started_at=NULL,updated_at=now() WHERE id=$1`,
    [existing.id, refundStatus, reason, actor, reviewStage, reviewReason], db);
  } else {
    await query(`INSERT INTO refunds(order_id,request_id,reason,requested_by,status,review_stage,last_error)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [orderId, `RF${token(12)}`, reason, actor, refundStatus, reviewStage, reviewReason], db);
  }
  await query("UPDATE orders SET status=$2,updated_at=now() WHERE id=$1", [orderId, refundStatus === "PENDING" ? "REFUND_PENDING" : "REFUND_REVIEW"], db);
  await query(`UPDATE submissions SET status=CASE WHEN status IN ('FAILED','SUCCEEDED') THEN status ELSE 'CANCELED' END,
    active=false,completed_at=coalesce(completed_at,now()),updated_at=now() WHERE id=$1`, [submission.id], db);

  const [refund] = await query("SELECT id FROM refunds WHERE order_id=$1", [orderId], db);
  if (refundStatus === "PENDING") {
    await queueRefundAttempt(db, refund.id, null);
    await notify(db, order.user_id, "退款已受理", reason, order.submission_id, `refund-start:${order.id}`);
  } else {
    await notify(db, order.user_id, "退款待核对", "订单已停止进入优先队列，站长正在核对 LDC 分账与退款进度", order.submission_id,
      `refund-review:${order.id}`);
    await staffNotify(db, "加急退款需要人工处理", `订单 ${order.order_no}：${reviewReason}`, order.submission_id,
      `refund-distribution-review:${order.id}`, true);
  }
  await event(db, submission.id, actor, "REFUND_REQUEST", reason);
}

/** 可信付款确认后只记账并排入一次分账作业；分账确认成功后才进入优先队列。 */
export async function confirmPayment(payload: {
  orderNo: string; tradeNo: string; amountCents: number | null; pid?: string;
}): Promise<"PAID" | "ALREADY" | "REVIEW"> {
  return transaction(async db => {
    const context = await lockOrderByNo(db, payload.orderNo);
    if (!context) throw new BusinessError("订单不存在", 404);
    const { order, submission } = context;

    if (["PAID", "REFUND_PENDING", "REFUND_REVIEW", "REFUNDED"].includes(order.status)) return "ALREADY";
    if (order.merchant_id && (!payload.pid || payload.pid !== order.merchant_id)) {
      await markPaymentReview(db, order, "回调商户号缺失或与本单商户不一致"); return "REVIEW";
    }
    if (payload.amountCents === null || payload.amountCents !== order.amount_cents) {
      const received = payload.amountCents === null ? "格式无效" : `${payload.amountCents} 分`;
      await markPaymentReview(db, order, `回调金额 ${received}，与订单金额 ${order.amount_cents} 分不一致`);
      return "REVIEW";
    }
    if (!payload.tradeNo) { await markPaymentReview(db, order, "回调缺少网关交易号"); return "REVIEW"; }

    const [taken] = await query("SELECT id FROM orders WHERE gateway_trade_no=$1 AND id<>$2", [payload.tradeNo, order.id], db);
    if (taken) { await markPaymentReview(db, order, "同一网关交易号已归属其他订单"); return "REVIEW"; }

    const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [order.id], db);
    await query("UPDATE orders SET status='PAID',gateway_trade_no=$2,paid_at=coalesce(paid_at,now()),updated_at=now() WHERE id=$1",
      [order.id, payload.tradeNo], db);

    const latePayment = order.status === "CLOSED" || order.cancel_requested
      || ["CANCELED", "WITHDRAWN"].includes(submission.status);
    if (latePayment) {
      if (distribution?.status === "PENDING") {
        await query("UPDATE ldc_distributions SET status='CANCELED',completed_at=now(),updated_at=now() WHERE id=$1", [distribution.id], db);
        await query(`UPDATE jobs SET done_at=now(),locked_until=NULL,last_error=NULL
          WHERE kind='DISTRIBUTE' AND reference_id=$1 AND done_at IS NULL`, [distribution.id], db);
      }
      await event(db, submission.id, null, "PAYMENT_LATE", "请求关闭后收到付款，已登记并进入退款核对流程");
      await query("UPDATE submissions SET active=false,status='CANCELED',completed_at=coalesce(completed_at,now()),updated_at=now() WHERE id=$1",
        [submission.id], db);
      await queueRefund(db, order.id, null, "请求关闭后收到付款，按规则全额原路退款");
      await staffNotify(db, "收到关闭订单的迟到付款", `订单 ${order.order_no} 已登记并进入退款流程，请核对`, submission.id,
        `paid-late:${order.id}`, false);
      return "PAID";
    }

    if (!distribution) {
      await staffNotify(db, "付款订单缺少分账快照", `订单 ${order.order_no} 已确认付款，但没有分账收款人快照；请人工核对后处理`,
        submission.id, `distribution-missing:${order.id}`, true);
      await audit(db, null, "DISTRIBUTION_SNAPSHOT_MISSING", order.id, { orderNo: order.order_no });
      await notify(db, order.user_id, "付款已确认，等待人工核对", "付款已登记，站长正在核对加急处理状态", submission.id,
        `paid-review:${order.id}`);
      return "PAID";
    }
    if (distribution.status !== "PENDING") {
      await markDistributionReview(db, order, distribution, `付款确认时分账状态为 ${distribution.status}`);
      return "PAID";
    }

    await query("INSERT INTO jobs(kind,reference_id,unique_key,run_at) VALUES('DISTRIBUTE',$1,$2,now()) ON CONFLICT DO NOTHING",
      [distribution.id, `distribute:${distribution.id}`], db);
    await event(db, submission.id, null, "PAID", "LDC 付款已确认，正在转入管理员账户；转账确认后进入优先队列");
    await notify(db, order.user_id, "付款已确认", "LDC 正在转入管理员账户，转账确认后你的链接会进入优先队列", submission.id,
      `paid:${order.id}`);
    await staffNotify(db, "加急订单付款已确认，等待 LDC 分账", `订单 ${order.order_no} 的分账任务已排队`, submission.id,
      `paid-staff:${order.id}`, false);
    return "PAID";
  });
}

/**
 * Keep checking recent pending and review orders after an inconclusive gateway response.
 * A completed check suppresses another job for 60 seconds; review polling stops 24 hours
 * after the latest review update and can still be triggered manually from the order page.
 */
export async function enqueuePaymentChecks(limit = 20) {
  const rows = await query(`SELECT o.id FROM orders o
    WHERE (
      (o.status='PENDING' AND o.created_at < now()-interval '60 seconds')
      OR (o.status='REVIEW' AND o.updated_at > now()-interval '24 hours')
    )
    AND NOT EXISTS(
      SELECT 1 FROM jobs j WHERE j.kind='CHECK_PAYMENT' AND j.reference_id=o.id
        AND j.done_at IS NULL
    )
    AND NOT EXISTS(
      SELECT 1 FROM jobs j WHERE j.kind='CHECK_PAYMENT' AND j.reference_id=o.id
        AND j.created_at > now()-interval '60 seconds'
    )
    ORDER BY (o.status='REVIEW') DESC,o.updated_at,o.created_at LIMIT $1`, [limit]);
  const minuteSlot = Math.floor(Date.now() / 60_000);
  let enqueued = 0;
  for (const row of rows) {
    const inserted = await query<{ id: string }>("INSERT INTO jobs(kind,reference_id,unique_key) VALUES('CHECK_PAYMENT',$1,$2) ON CONFLICT DO NOTHING RETURNING id",
      [row.id, `payment:${row.id}:${minuteSlot}`]);
    enqueued += inserted.length;
  }
  return enqueued;
}

function clientCredentials() {
  const credentials = ldcDistributionCredentials();
  if (!credentials) throw new BusinessError("LDC 分账凭据尚未配置", 503);
  return credentials;
}

/** 分账调用采用 at-most-once：先提交 SENDING，再发网络请求；任何模糊结果都转人工核对。 */
export async function runDistribution(distributionId: string): Promise<"SUCCEEDED" | "REVIEW" | "SKIP"> {
  const credentials = clientCredentials();
  const start = await transaction(async db => {
    const context = await lockDistribution(db, distributionId);
    if (!context) return null;
    const { order, submission, distribution } = context;
    if (distribution.status !== "PENDING") return null;
    if (order.status !== "PAID") {
      await query(`UPDATE ldc_distributions SET status='CANCELED',completed_at=now(),updated_at=now()
        WHERE id=$1 AND status='PENDING'`, [distribution.id], db);
      return null;
    }
    if (order.cancel_requested) {
      await queueRefund(db, order.id, null, "订单已申请取消，已停止分账并按原路发起全额退款");
      return null;
    }
    if (submission.status !== "UNQUEUED" || !submission.active) {
      await markDistributionReview(db, order, distribution, "付款对应的提交状态与待加急状态不一致");
      return null;
    }
    await query("UPDATE ldc_distributions SET status='SENDING',started_at=now(),last_error='',updated_at=now() WHERE id=$1",
      [distribution.id], db);
    return {
      orderId: order.id, orderNo: order.order_no, submissionId: submission.id, userId: order.user_id,
      requestNo: distribution.request_no, recipientId: distribution.recipient_id,
      username: distribution.recipient_username, amountCents: distribution.amount_cents
    };
  });
  if (!start) return "SKIP";

  let result: Awaited<ReturnType<typeof distributeGateway>>;
  try {
    result = await distributeGateway({
      recipientId: start.recipientId, username: start.username,
      amountCents: start.amountCents, requestNo: start.requestNo
    }, credentials);
  } catch (error) {
    result = { state: "UNKNOWN", requestNo: start.requestNo };
  }

  return transaction(async db => {
    const context = await lockDistribution(db, distributionId);
    if (!context) return "SKIP";
    const { order, submission, distribution } = context;
    if (distribution.status !== "SENDING") return "SKIP";

    if (result.state !== "SUCCEEDED" || !result.tradeNo || result.requestNo !== distribution.request_no) {
      const reason = result.state === "UNKNOWN" ? "分账请求响应不完整或网络结果不明；禁止自动重发" : "分账响应与本次请求不匹配";
      await markDistributionReview(db, order, distribution, reason);
      return "REVIEW";
    }

    await query(`UPDATE ldc_distributions SET status='SUCCEEDED',provider_trade_no=$2,last_error='',completed_at=now(),updated_at=now()
      WHERE id=$1`, [distribution.id, result.tradeNo], db);
    await audit(db, null, "DISTRIBUTION_SUCCEEDED", order.id, {
      requestNo: distribution.request_no, tradeNo: result.tradeNo,
      recipientId: distribution.recipient_id, username: distribution.recipient_username,
      amountCents: distribution.amount_cents
    });

    if (order.status === "REFUND_REVIEW") {
      await query(`UPDATE refunds SET review_stage='DISTRIBUTION_RETURN',last_error='管理员已收款；请先转回站点收款账户',updated_at=now()
        WHERE order_id=$1 AND status='REVIEW'`, [order.id], db);
      await event(db, submission.id, null, "DISTRIBUTED_REFUND_REVIEW", "LDC 已转入管理员账户；退款前需先转回站点收款账户", true);
      await staffNotify(db, "LDC 已到账，退款前需转回收款账户", `订单 ${order.order_no} 的分账已确认成功，请先人工转回后登记退款`,
        submission.id, `distributed-refund:${order.id}`, true);
      return "SUCCEEDED";
    }

    if (order.cancel_requested) {
      await queueRefund(db, order.id, null, "用户已提出退款请求，LDC 分账到账后转入退款流程");
      return "SUCCEEDED";
    }

    if (order.status === "PAID" && submission.status === "UNQUEUED" && submission.active) {
      await query(`UPDATE submissions SET status='QUEUED',queued_at=coalesce(queued_at,now()),active=true,updated_at=now()
        WHERE id=$1`, [submission.id], db);
      await event(db, submission.id, null, "DISTRIBUTED", "LDC 已转入管理员账户，链接进入优先队列");
      await notify(db, start.userId, "加急已进入优先队列", "LDC 已转入管理员账户，你的链接已排入优先队列", submission.id,
        `distributed:${order.id}`);
      await staffNotify(db, "LDC 加急已入账并进入优先队列", `订单 ${order.order_no} 已完成分账`, submission.id,
        `distributed-staff:${order.id}`, false);
    } else {
      await staffNotify(db, "LDC 分账成功但记录未入队", `订单 ${order.order_no} 状态为 ${order.status}/${submission.status}，请人工核对`,
        submission.id, `distributed-state-mismatch:${order.id}`, true);
      await audit(db, null, "DISTRIBUTION_QUEUE_MISMATCH", order.id, { orderStatus: order.status, submissionStatus: submission.status });
    }
    return "SUCCEEDED";
  });
}

/** 退款同样先持久化 SENDING；worker lease 失效后绝不把该记录自动送第二次。 */
export async function runRefund(refundId: string, expectedJobKey: string): Promise<"SUCCEEDED" | "REVIEW" | "SKIP"> {
  const start = await transaction(async db => {
    const context = await lockRefund(db, refundId);
    if (!context) return null;
    const { order, submission, refund } = context;
    if (refund.status !== "PENDING") return null;
    if (!refund.active_attempt_id) return null;
    const [attempt] = await query("SELECT * FROM refund_attempts WHERE id=$1 FOR UPDATE", [refund.active_attempt_id], db);
    if (!attempt || attempt.status !== "PENDING" || expectedJobKey !== attempt.job_key) return null;
    const [distribution] = await query("SELECT * FROM ldc_distributions WHERE order_id=$1 FOR UPDATE", [order.id], db);
    const distributionUnresolved = !!distribution
      && !["FAILED", "CANCELED"].includes(distribution.status)
      && !(distribution.status === "SUCCEEDED"
        && refund.distribution_returned_at && String(refund.distribution_return_evidence || "").trim());
    if (distribution && distributionUnresolved) {
      const stage = distribution.status === "SUCCEEDED" ? "DISTRIBUTION_RETURN" : "DISTRIBUTION_RESULT";
      await query(`UPDATE refund_attempts SET status='REVIEW',evidence=$2,completed_at=now(),updated_at=now()
        WHERE id=$1 AND status='PENDING'`, [attempt.id, "LDC 分账状态尚未满足退款条件"], db);
      await query(`UPDATE refunds SET status='REVIEW',review_stage=$2,last_error=$3,updated_at=now() WHERE id=$1`,
        [refund.id, stage, "LDC 分账状态尚未满足退款条件"], db);
      await query("UPDATE orders SET status='REFUND_REVIEW',updated_at=now() WHERE id=$1", [order.id], db);
      await staffNotify(db, "退款转人工核对", `订单 ${order.order_no} 的 LDC 分账状态为 ${distribution.status}`,
        submission.id, `refund-distribution:${refund.id}`, true);
      return null;
    }
    if (!order.gateway_trade_no) {
      await query(`UPDATE refund_attempts SET status='REVIEW',evidence='订单缺少网关交易号',completed_at=now(),updated_at=now()
        WHERE id=$1 AND status='PENDING'`, [attempt.id], db);
      await query(`UPDATE refunds SET status='REVIEW',review_stage='MISSING_TRADE',last_error='订单缺少网关交易号',updated_at=now()
        WHERE id=$1`, [refund.id], db);
      await query("UPDATE orders SET status='REFUND_REVIEW',updated_at=now() WHERE id=$1", [order.id], db);
      await staffNotify(db, "退款无法自动发起", "订单缺少网关交易号，请人工核对后处理", submission.id,
        `refund-manual:${refund.id}`, true);
      return null;
    }
    const merchantConfig = merchant(order.config_version);
    await query(`UPDATE refund_attempts SET status='SENDING',started_at=now(),updated_at=now()
      WHERE id=$1 AND status='PENDING'`, [attempt.id], db);
    await query(`UPDATE refunds SET status='SENDING',started_at=now(),review_stage=NULL,last_error='',updated_at=now()
      WHERE id=$1 AND active_attempt_id=$2 AND status='PENDING'`, [refund.id, attempt.id], db);
    return {
      attemptId: String(attempt.id), attemptNo: Number(attempt.attempt_no), jobKey: String(attempt.job_key),
      orderId: order.id, orderNo: order.order_no, amountCents: order.amount_cents,
      merchantConfig, tradeNo: order.gateway_trade_no,
      submissionId: submission.id, userId: order.user_id
    };
  });
  if (!start) return "SKIP";

  let succeeded = false;
  try {
    succeeded = await refundGateway(start.tradeNo, start.amountCents, start.merchantConfig, start.orderNo);
  } catch {
    succeeded = false;
  }

  return transaction(async db => {
    const context = await lockRefund(db, refundId);
    if (!context) return "SKIP";
    const { order, refund } = context;
    if (refund.active_attempt_id !== start.attemptId || refund.status !== "SENDING" || order.status === "REFUNDED") return "SKIP";
    const [attempt] = await query("SELECT * FROM refund_attempts WHERE id=$1 FOR UPDATE", [start.attemptId], db);
    if (!attempt || attempt.status !== "SENDING" || attempt.job_key !== start.jobKey
      || Number(attempt.attempt_no) !== start.attemptNo) return "SKIP";
    if (succeeded) {
      await query(`UPDATE refund_attempts SET status='SUCCEEDED',completed_at=now(),evidence='',updated_at=now()
        WHERE id=$1 AND status='SENDING'`, [attempt.id], db);
      await query(`UPDATE refunds SET status='SUCCEEDED',review_stage=NULL,last_error='',completed_at=now(),updated_at=now()
        WHERE id=$1 AND active_attempt_id=$2 AND status='SENDING'`, [refund.id, attempt.id], db);
      await query("UPDATE orders SET status='REFUNDED',refunded_at=now(),updated_at=now() WHERE id=$1", [order.id], db);
      await event(db, start.submissionId, null, "REFUNDED", "LDC 已全额原路退回");
      await notify(db, start.userId, "LDC 已全额退回", `订单 ${start.orderNo} 已退款 ${(start.amountCents / 100).toFixed(2)} LDC`,
        start.submissionId, `refunded:${start.orderId}`);
      return "SUCCEEDED";
    }
    await query(`UPDATE refund_attempts SET status='REVIEW',evidence='退款接口未返回可确认成功的结果',
      completed_at=now(),updated_at=now() WHERE id=$1 AND status='SENDING'`, [attempt.id], db);
    await query(`UPDATE refunds SET status='REVIEW',review_stage='GATEWAY_RESULT',last_error='退款接口未返回可确认成功的结果',updated_at=now()
      WHERE id=$1 AND active_attempt_id=$2 AND status='SENDING'`, [refund.id, attempt.id], db);
    await query("UPDATE orders SET status='REFUND_REVIEW',updated_at=now() WHERE id=$1", [order.id], db);
    await staffNotify(db, "退款结果待人工核对", `订单 ${start.orderNo} 的退款接口没有返回可确认成功的结果；请在平台核实后处理`,
      start.submissionId, `refund-review:${refund.id}`, true);
    return "REVIEW";
  });
}

/** worker 重启后将已开始但未收口的外部请求转人工核对，永不自动重发。 */
export async function reviewStaleRequests(): Promise<number> {
  const [distributions, refunds] = await Promise.all([
    query("SELECT id FROM ldc_distributions WHERE status='SENDING' AND started_at < now()-interval '5 minutes' ORDER BY started_at LIMIT 100"),
    query("SELECT id FROM refunds WHERE status='SENDING' AND started_at < now()-interval '5 minutes' ORDER BY started_at LIMIT 100")
  ]);
  let reviewed = 0;
  for (const row of distributions) {
    const changed = await transaction(async db => {
      const context = await lockDistribution(db, row.id);
      if (!context || context.distribution.status !== "SENDING") return false;
      const [stale] = await query("SELECT started_at < now()-interval '5 minutes' AS yes FROM ldc_distributions WHERE id=$1",
        [row.id], db);
      if (!stale?.yes) return false;
      await markDistributionReview(db, context.order, context.distribution, "worker 在发起请求后未能记录最终回包；请人工核对，禁止自动重发");
      await query(`UPDATE jobs SET done_at=now(),locked_until=NULL,last_error='分账结果待人工核对'
        WHERE kind='DISTRIBUTE' AND reference_id=$1 AND done_at IS NULL`, [row.id], db);
      return true;
    });
    if (changed) reviewed++;
  }
  for (const row of refunds) {
    const changed = await transaction(async db => {
      const context = await lockRefund(db, row.id);
      if (!context || context.refund.status !== "SENDING") return false;
      const [stale] = await query("SELECT started_at < now()-interval '5 minutes' AS yes FROM refunds WHERE id=$1",
        [row.id], db);
      if (!stale?.yes) return false;
      await query(`UPDATE refunds SET status='REVIEW',review_stage='GATEWAY_RESULT',last_error='worker 在发起退款后未能记录最终回包',updated_at=now()
        WHERE id=$1 AND status='SENDING'`, [row.id], db);
      await query(`UPDATE refund_attempts SET status='REVIEW',evidence='worker 在发起退款后未能记录最终回包',
        completed_at=now(),updated_at=now() WHERE id=$1 AND status='SENDING'`, [context.refund.active_attempt_id], db);
      await query("UPDATE orders SET status='REFUND_REVIEW',updated_at=now() WHERE id=$1", [context.order.id], db);
      await staffNotify(db, "退款结果待人工核对", `订单 ${context.order.order_no} 的退款作业中断；请核实平台结果，禁止自动重发`,
        context.submission.id, `refund-stale:${row.id}`, true);
      await query(`UPDATE jobs SET done_at=now(),locked_until=NULL,last_error='退款结果待人工核对'
        WHERE kind='REFUND' AND reference_id=$1 AND done_at IS NULL`, [row.id], db);
      return true;
    });
    if (changed) reviewed++;
  }
  return reviewed;
}
