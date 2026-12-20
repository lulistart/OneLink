import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import { session } from "@/lib/auth";
import { ownOrders } from "@/lib/data";
import { fmtDate, money, orderLabel } from "@/lib/format";
import { Badge, Card, Empty } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { PaymentReturn } from "@/components/PaymentReturn";
import { QueryOrderButton } from "@/components/QueryOrderButton";
import { checkout } from "@/lib/gateway";

export const dynamic = "force-dynamic";

function customerOrderStatus(row: Record<string, unknown>): [string, string] {
  const orderStatus = String(row.status || "");
  const submissionStatus = String(row.submission_status || "");
  const distributionStatus = String(row.distribution_status || "");

  if (orderStatus === "REFUNDED") return ["已退款", "ok"];
  if (orderStatus === "REFUND_PENDING") return ["退款处理中", "accent"];
  if (orderStatus === "REFUND_REVIEW") return ["退款进度核对中", "warn"];
  if (orderStatus === "CLOSED") return ["已关闭", "muted"];
  if (orderStatus === "PENDING") return row.cancel_requested
    ? ["取消请求处理中", "warn"]
    : ["待付款", "warn"];
  if (orderStatus === "REVIEW") return ["付款确认中", "warn"];

  if (["PENDING", "SENDING"].includes(distributionStatus)) return ["付款已确认，收款确认中", "info"];
  if (distributionStatus === "REVIEW") return ["管理员收款核对中", "warn"];
  if (submissionStatus === "QUEUED" || submissionStatus === "UNQUEUED") return ["排队中", "info"];
  if (submissionStatus === "PROCESSING") return ["管理员处理中", "accent"];
  if (submissionStatus === "NEEDS_INPUT") return ["待补充信息", "warn"];
  if (submissionStatus === "SUCCEEDED") return ["已完成", "ok"];
  if (submissionStatus === "FAILED") return ["处理失败", "danger"];
  return orderLabel(orderStatus);
}

export default async function OrdersPage() {
  const { user, csrf } = await session();
  if (!user) {
    return (
      <Card title="我的订单">
        <Empty>请先 <Link href="/login?returnTo=/orders">使用 Linux DO 登录</Link>。</Empty>
      </Card>
    );
  }
  const rows = await ownOrders(user.id);
  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <span className="eyebrow">ORDER LEDGER</span>
          <h1>我的订单</h1>
          <p>查看加急链接的处理进度、LDC 分账与付款状态。</p>
        </div>
        <Link className="button button-primary" href="/priority"><Plus size={16} />提交加急链接</Link>
      </header>
      <Suspense fallback={null}><PaymentReturn csrf={csrf} /></Suspense>

      {rows.length ? (
        <div className="grid grid-2">
          {rows.map(row => {
            const [statusText, statusTone] = customerOrderStatus(row as Record<string, unknown>);
            const pending = ["PENDING", "REVIEW"].includes(row.status as string);
            const payable = row.status === "PENDING" && !row.cancel_requested;
            const refundEligible = Boolean(row.paid_at)
              && Date.now() - new Date(row.paid_at as string).getTime() >= 24 * 60 * 60 * 1000;
            const mayRequestRefund = row.status === "PAID" && row.submission_status === "QUEUED";
            return (
              <Card key={row.id as string} title={<span className="mono">{String(row.host)}</span>} actions={<Badge label={statusText} tone={statusTone} />}>
                <div className="stack-sm">
                  <div className="order-price-row">
                    <strong className="order-price">{money(row.amount_cents as number)}</strong>
                    <span className="small muted mono">{String(row.order_no)}</span>
                  </div>
                  <Link className="order-link" href={`/mine/${row.submission_id}`}>查看链接提交与管理员回复<ArrowRight size={14} /></Link>
                  <div className="small muted">
                    创建于 {fmtDate(row.created_at as string)}
                    {row.paid_at ? ` · 付款于 ${fmtDate(row.paid_at as string)}` : ""}
                    {row.refunded_at ? ` · 退款于 ${fmtDate(row.refunded_at as string)}` : ""}
                  </div>

                  {row.cancel_requested && pending ? (
                    <p className="small muted">取消请求已提交，系统正在核实付款结果；若付款已到账，会按退款流程处理。</p>
                  ) : null}
                  {mayRequestRefund && refundEligible ? (
                    <ActionForm action="refundRequest" csrf={csrf} payload={{ id: row.id }} submitLabel="申请全额退款" variant="ghost" compact
                      fields={[{ name: "body", label: "退款原因", as: "textarea", rows: 2, span: "full", required: true,
                        defaultValue: "付款满 24 小时仍未被受理，申请全额退款" }]} />
                  ) : mayRequestRefund ? (
                    <p className="small muted">付款满 24 小时仍未受理时，可在这里申请全额退款。</p>
                  ) : null}
                  {row.status === "REFUND_REVIEW" ? <p className="small muted">站长正在核对退款进度，结果会在这里更新。</p> : null}

                  <div className="table-actions">
                    {payable ? (
                      <form method="post" action={checkout(String(row.id))}>
                        <input type="hidden" name="csrf" value={csrf} />
                        <button className="button button-primary button-sm" type="submit">继续支付</button>
                      </form>
                    ) : null}
                    {pending ? <QueryOrderButton orderId={row.id as string} csrf={csrf} /> : null}
                    {row.status === "PENDING" && !row.cancel_requested ? (
                      <ActionForm action="cancelOrder" csrf={csrf} payload={{ id: row.id }} submitLabel="取消订单" variant="ghost"
                        compact confirmText="取消请求后，系统仍会核实付款结果；已到账的款项会按退款流程处理。确认？" />
                    ) : null}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card title="还没有加急订单">
          <Empty>需要优先处理某条链接时，可以 <Link href="/priority">提交加急链接</Link>。</Empty>
        </Card>
      )}
    </div>
  );
}
