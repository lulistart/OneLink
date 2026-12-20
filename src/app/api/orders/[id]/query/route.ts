import { BusinessError, checkCsrf, isActiveStaff, isUuid, rateLimit, session } from "@/lib/auth";
import { query } from "@/lib/db";
import { merchant, queryGateway } from "@/lib/gateway";
import { confirmPayment } from "@/lib/payments";
import { errorResponse, jsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

const ORDER_NO = /^[A-Za-z0-9_-]{4,64}$/;

/** 主动查单：支付结果只以服务端核对的网关结果为准，不信任浏览器跳转参数。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { user, csrf } = await session();
    if (!user) throw new BusinessError("请先使用 Linux DO 登录", 401);
    checkCsrf(request, csrf);
    await rateLimit(`query:${user.id}`, 30, 60);
    const byId = isUuid(id);
    if (!byId && !ORDER_NO.test(id)) throw new BusinessError("订单不存在", 404);
    const [order] = await query(`SELECT * FROM orders WHERE ${byId ? "id=$1" : "order_no=$1"}`, [id]);
    if (!order) throw new BusinessError("订单不存在", 404);
    if (order.user_id !== user.id && !isActiveStaff(user)) throw new BusinessError("没有权限查询该订单", 403);
    await rateLimit(`query:${user.id}:${order.id}`, 10, 60);
    if (["PAID", "REFUND_PENDING", "REFUND_REVIEW", "REFUNDED"].includes(order.status))
      return jsonResponse(await paymentProgress(order.id, order.status, false));
    const gateway = await queryGateway(order.order_no, merchant(order.config_version));
    if (gateway.state !== "PAID" || gateway.amountCents === undefined)
      return jsonResponse(await paymentProgress(order.id, order.status, false));
    const result = await confirmPayment({ orderNo: order.order_no, tradeNo: gateway.tradeNo || "", amountCents: gateway.amountCents, pid: gateway.pid });
    const [current] = await query("SELECT status FROM orders WHERE id=$1", [order.id]);
    return jsonResponse(await paymentProgress(order.id, current.status, result === "PAID"));
  } catch (error) {
    return errorResponse(error);
  }
}

async function paymentProgress(orderId: string, status: string, changed: boolean) {
  const [row] = await query(`SELECT o.status,s.status AS submission_status,d.status AS distribution_status
    FROM orders o JOIN submissions s ON s.id=o.submission_id
    LEFT JOIN ldc_distributions d ON d.order_id=o.id WHERE o.id=$1`, [orderId]);
  return {
    status: row?.status || status,
    submissionStatus: row?.submission_status || "",
    distributionStatus: row?.distribution_status || "",
    changed
  };
}
