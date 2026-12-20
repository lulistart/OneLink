import Link from "next/link";
import { redirect } from "next/navigation";
import { isActiveOwner, isActiveStaff, session } from "@/lib/auth";
import { staffOrders } from "@/lib/data";
import { fmtDate, money, orderLabel, refundLabel } from "@/lib/format";
import { Badge, Card, Empty, KeyValue, Notice } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { QueryOrderButton } from "@/components/QueryOrderButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "订单与退款" };

function distributionLabel(value: unknown) {
  const labels: Record<string, string> = {
    PENDING: "待分账", SENDING: "转账中", SUCCEEDED: "已到账", REVIEW: "待人工核对",
    FAILED: "已确认未到账", CANCELED: "已取消"
  };
  return labels[String(value || "")] || "—";
}

function refundStageLabel(value: unknown) {
  const labels: Record<string, string> = {
    DISTRIBUTION_RESULT: "核实管理员是否到账", DISTRIBUTION_RETURN: "管理员收款转回站点账户",
    DISTRIBUTION_RETURNED: "已确认转回，等待原路退款", GATEWAY_RESULT: "核实 LDC 原路退款结果",
    MISSING_TRADE: "订单缺少网关交易号"
  };
  return labels[String(value || "")] || "—";
}

function refundAttemptLabel(attemptNo: unknown, status: unknown) {
  if (!attemptNo) return "尚未发起退款请求";
  const labels: Record<string, string> = {
    PENDING: "待执行", SENDING: "退款中", SUCCEEDED: "已确认成功", REVIEW: "待核对", SUPERSEDED: "已结束"
  };
  return `第 ${String(attemptNo)} 次 · ${labels[String(status || "")] || "状态未知"}`;
}

export default async function AdminOrdersPage({ searchParams }: { searchParams: Promise<{ focus?: string }> }) {
  const { user, csrf } = await session();
  if (!user) redirect("/login?returnTo=/admin/orders");
  if (!isActiveStaff(user)) redirect("/");
  const params = await searchParams;
  const rows = await staffOrders();
  const owner = isActiveOwner(user);
  const focus = params.focus ? rows.find(row => row.id === params.focus) : undefined;
  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <span className="eyebrow">FINANCIAL LEDGER</span>
          <h1>订单与退款</h1>
          <p>本站订单与平台状态、LDC 分账核对、全额退款与异常处理。处理成功不会改变财务状态。</p>
        </div>
      </header>

      {focus ? (
        <Card title={`订单 ${focus.order_no as string}`} tone="warn">
          <KeyValue rows={[
            ["用户", String(focus.user_name)],
            ["金额", money(focus.amount_cents as number)],
            ["订单状态", (() => { const [label, tone] = orderLabel(String(focus.status)); return <Badge key="s" label={label} tone={tone} />; })()],
            ["退款状态", focus.refund_status ? (() => { const [label, tone] = refundLabel(String(focus.refund_status)); return <Badge key="r" label={label} tone={tone} />; })() : "—"],
            ["LDC 分账", distributionLabel(focus.distribution_status)],
            ["管理员收款账号", focus.distribution_recipient_username ? `@${focus.distribution_recipient_username}` : "—"],
            ["分账请求号", <code key="dr" className="mono">{String(focus.distribution_request_no || "—")}</code>],
            ["分账交易号", <code key="dt" className="mono">{String(focus.distribution_trade_no || "—")}</code>],
            ["退款尝试", refundAttemptLabel(focus.refund_attempt_no, focus.refund_attempt_status)],
            ["LDC 转回凭据", focus.distribution_returned_at
              ? `${fmtDate(focus.distribution_returned_at as string)} · ${String(focus.distribution_return_evidence || "")}`
              : "未登记"],
            ["退款核对阶段", refundStageLabel(focus.refund_review_stage)],
            ["最新核对信息", String(focus.status === "REVIEW"
              ? focus.payment_review_reason || "等待网关查单核实"
              : focus.refund_error || focus.distribution_error || "—")],
            ["网关交易号", <code key="t" className="mono">{String(focus.gateway_trade_no || "未记录")}</code>],
            ["商户配置版本", String(focus.config_version)],
            ["创建 / 付款", `${fmtDate(focus.created_at as string)} / ${focus.paid_at ? fmtDate(focus.paid_at as string) : "未确认"}`],
            ["关联记录", <Link key="l" href={`/admin/queue/${focus.submission_id}`}>{String(focus.host)}</Link>]
          ]} />
          <div className="row">
            {["PENDING", "REVIEW"].includes(String(focus.status)) ? <QueryOrderButton orderId={String(focus.id)} csrf={csrf} compact={false} /> : null}
            <Link className="button button-ghost" href="/admin/orders">关闭</Link>
          </div>
          {owner ? (
            <div className="grid grid-2">
              {focus.status === "PAID" ? (
                <ActionForm action="refundApprove" csrf={csrf} payload={{ id: focus.id }} submitLabel="发起全额退款" variant="danger"
                  confirmText="将创建唯一退款记录并入队执行，同一订单不会重复退款。确认？"
                  fields={[{ name: "body", label: "退款原因（用户可见）", as: "textarea", rows: 2, span: "full", required: true, defaultValue: "站长确认的全额退款" }]} />
              ) : null}
              {focus.status === "REFUND_REVIEW" && focus.refund_review_stage === "DISTRIBUTION_RETURN" ? (
                <ActionForm action="refundReady" csrf={csrf} payload={{ id: focus.id }} submitLabel="确认已转回并继续退款" variant="danger"
                  confirmText="确认管理员已将对应 LDC 转回站点收款账户，并已核对到账流水？"
                  fields={[
                    { name: "body", label: "站点收款账户到账凭据（内部留存）", as: "textarea", rows: 2, span: "full", required: true },
                    { name: "confirmed", label: "已核对", as: "checkbox", placeholder: "我已确认站点收款账户到账", required: true }
                  ]} />
              ) : null}
              {focus.distribution_status === "SENDING" ? (
                <Notice tone="info">LDC 分账请求仍在处理中，暂不开放人工判定。结果超过 5 分钟未收口后会转入待核对。</Notice>
              ) : null}
              {["PAID", "REFUND_REVIEW"].includes(String(focus.status)) && focus.distribution_status === "REVIEW" ? (
                <>
                  <ActionForm action="distributionResolve" csrf={csrf} payload={{ id: focus.submission_id }} submitLabel="核实管理员已到账" variant="primary"
                    confirmText={focus.status === "REFUND_REVIEW" || focus.cancel_requested
                      ? "确认你已在 LDC 后台核对这笔转账已到账？确认后将停止加急并要求先转回收款账户。"
                      : "确认你已在 LDC 后台核对这笔转账已到账？确认后链接将立即进入优先处理队列。"}
                    fields={[
                      { name: "body", label: "LDC 已到账凭据（内部留存）", as: "textarea", rows: 2, span: "full", required: true },
                      { name: "confirmed", label: "已核对", as: "checkbox", placeholder: "我已核实管理员账户已收到这笔 LDC", required: true }
                    ]} />
                  <ActionForm action="distributionResolve" csrf={csrf} payload={{ id: focus.submission_id, confirmed: false }} submitLabel="核实管理员未到账并退款" variant="ghost"
                    confirmText="确认 LDC 后台显示这笔转账未到账？此操作会关闭分账并排入全额原路退款。"
                    fields={[{ name: "body", label: "未到账核对凭据（内部留存）", as: "textarea", rows: 2, span: "full", required: true }]} />
                </>
              ) : null}
              {focus.status === "REFUND_REVIEW" && focus.refund_review_stage === "GATEWAY_RESULT" ? (
                <ActionForm action="refundResolve" csrf={csrf} payload={{ id: focus.id }} submitLabel="确认平台已退款" variant="danger"
                  fields={[
                    { name: "body", label: "平台退款凭据（内部留存）", as: "textarea", rows: 2, span: "full", required: true, defaultValue: "" },
                    { name: "confirmed", label: "已核对", as: "checkbox", placeholder: "我已核对 LDC 平台退款结果", required: true }
                  ]} />
              ) : null}
              {focus.status === "REFUND_REVIEW" && focus.refund_status === "REVIEW"
                && focus.refund_review_stage === "GATEWAY_RESULT" ? (
                <ActionForm action="refundRetry" csrf={csrf} payload={{ id: focus.id }} submitLabel="确认未退款并重新提交" variant="danger"
                  confirmText="请先在 LDC 后台核实当前退款请求未成功，确认后系统会创建新的退款尝试。系统会按尝试编号隔离迟到回包，避免旧回包覆盖当前记录。继续？"
                  fields={[
                    { name: "body", label: "未退款核对凭据（内部留存）", as: "textarea", rows: 2, span: "full", required: true,
                      placeholder: "填写 LDC 后台订单查询结果或人工核对记录" },
                    { name: "confirmed", label: "已核对", as: "checkbox", placeholder: "我已在 LDC 后台确认该退款未成功", required: true }
                  ]} />
              ) : null}
              {focus.status === "REFUND_REVIEW" && focus.refund_status === "REVIEW"
                && focus.refund_review_stage === "MISSING_TRADE" ? (
                <ActionForm action="refundTradeRepair" csrf={csrf} payload={{ id: focus.id }} submitLabel="查单并恢复退款" variant="danger"
                  confirmText="系统将使用订单冻结的商户配置向 LDC 查单；仅当订单号、金额、商户号和已付款状态全部匹配时，才会登记平台返回的交易号并重新排入退款。继续？"
                  fields={[
                    { name: "body", label: "核对说明（内部留存）", as: "textarea", rows: 2, span: "full", required: true,
                      placeholder: "说明此次人工核对背景" },
                    { name: "confirmed", label: "确认查单", as: "checkbox", placeholder: "我确认按订单冻结信息向 LDC 查单", required: true }
                  ]} />
              ) : null}
              {["PENDING", "REVIEW"].includes(String(focus.status)) ? (
                <ActionForm action="closeUnpaid" csrf={csrf} payload={{ id: focus.id }} submitLabel="人工确认关闭未付款订单" variant="ghost"
                  fields={[
                    { name: "body", label: "核实凭据（内部留存）", as: "textarea", rows: 2, span: "full", required: true, defaultValue: "" },
                    { name: "confirmed", label: "已核对", as: "checkbox", placeholder: "我已向网关确认该订单已关闭且未付款", required: true }
                  ]} />
              ) : null}
            </div>
          ) : <Notice tone="info">处理员不能执行退款或修改商户配置，此操作需要站长权限。</Notice>}
        </Card>
      ) : null}

      <Card title={`订单 ${rows.length} 笔（上限 200）`}>
        {rows.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>订单号</th><th>用户</th><th>金额</th><th>订单状态</th><th>LDC 分账</th><th>退款</th><th>关联记录</th><th>时间</th><th>操作</th></tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const [label, tone] = orderLabel(String(row.status));
                  const [refundText, refundTone] = row.refund_status ? refundLabel(String(row.refund_status)) : ["—", "muted"];
                  return (
                    <tr key={row.id as string}>
                      <td className="mono">{row.order_no as string}</td>
                      <td>{row.user_name as string}</td>
                      <td className="nowrap">{money(row.amount_cents as number)}</td>
                      <td><Badge label={label} tone={tone} /></td>
                      <td>{distributionLabel(row.distribution_status)}</td>
                      <td>{row.refund_status ? <Badge label={refundText} tone={refundTone} /> : "—"}</td>
                      <td className="mono small">{row.host as string}</td>
                      <td className="small nowrap">{fmtDate(row.created_at as string)}<br />{row.paid_at ? fmtDate(row.paid_at as string) : "未付款"}</td>
                      <td>
                        <div className="table-actions">
                          <Link className="button button-ghost button-sm" href={`/admin/orders?focus=${row.id}`}>核对</Link>
                          {["PENDING", "REVIEW"].includes(String(row.status)) ? <QueryOrderButton orderId={String(row.id)} csrf={csrf} /> : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty>还没有订单。</Empty>}
      </Card>

      <Notice tone="info">
        退款只做全额原路退回，不做部分退款或余额替代；平台确认退款成功后才显示“已退款”。
        查单状态 0 与 404 的含义在真实商户联调中确认，不把一次 404 当作退款成功。
      </Notice>
    </div>
  );
}
