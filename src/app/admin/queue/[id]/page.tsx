import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { isActiveOwner, isActiveStaff, isUuid, session } from "@/lib/auth";
import { readSubmission, submissionEvents, staffAssignees } from "@/lib/data";
import { channel, fmtDate, money, orderLabel, submissionLabel, entryLabel } from "@/lib/format";
import { Badge, Card, Empty, KeyValue, Notice } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { RevealLink } from "@/components/RevealLink";
import { ClaimButton, ResultButtons } from "@/components/QueueActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "链接处理详情" };

const EVENT_LABEL: Record<string, string> = {
  SUBMITTED: "用户提交", VERSION: "历史版本", EDITED: "用户修改", SUPPLEMENT: "用户补充", CLAIMED: "管理员受理",
  REPLY: "用户可见回复", TRANSFER: "转交处理", WINNER: "抽签中签", NOT_SELECTED: "未中签", INVALIDATED: "参与作废",
  CANCELED: "已取消", CORRECTED: "结果更正", WITHDRAWN: "用户撤回", PAID: "付款确认", PAYMENT_LATE: "迟到付款",
  ORDER_CREATED: "加急订单创建", REFUND_REQUEST: "退款申请", REFUNDED: "退款完成",
  SUCCEEDED: "处理成功", FAILED: "处理失败", NEEDS_INPUT: "请求用户补充信息"
};

function distributionMessage(status: unknown) {
  const value = String(status || "");
  if (value === "SUCCEEDED") return { tone: "ok" as const, text: "已转入管理员账户。" };
  if (value === "REVIEW") return { tone: "warn" as const, text: "付款已确认，管理员收款需要人工核对。" };
  if (value === "PENDING" || value === "SENDING") return { tone: "info" as const, text: "付款已确认，管理员收款确认中。" };
  return null;
}

export default async function AdminSubmissionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, csrf } = await session();
  if (!user) redirect(`/login?returnTo=/admin/queue/${id}`);
  if (!isActiveStaff(user)) redirect("/");
  if (!isUuid(id)) notFound();

  const sub = await readSubmission(id);
  if (!sub) notFound();
  const events = await submissionEvents(id, true);
  const [statusText, statusTone] = submissionLabel(String(sub.status));
  const [entryText, entryTone] = entryLabel(String(sub.entry_status));
  const [orderText, orderTone] = sub.order_status
    ? orderLabel(String(sub.order_status))
    : ["无订单", "muted"];
  const distribution = distributionMessage(sub.distribution_status);
  const owner = isActiveOwner(user);
  const handlers = owner ? await staffAssignees() : [];
  const active = ["PROCESSING", "NEEDS_INPUT"].includes(String(sub.status));
  const canSetResult = active && (owner || sub.assigned_to === user.id);
  const canInvalidate = owner && sub.kind === "LOTTERY" && sub.task_state === "OPEN" && sub.entry_status === "ACTIVE";
  const terminal = ["SUCCEEDED", "FAILED"].includes(String(sub.status));
  const isPriority = sub.kind === "PRIORITY";

  return (
    <div className="stack queue-detail">
      <Link className="back-link" href="/admin"><ArrowLeft size={15} />返回收件箱</Link>
      <header className="page-head">
        <div>
          <h1>{sub.task_title || (isPriority ? "LDC 加急提交" : "链接提交")}</h1>
          <p>{channel(String(sub.kind))} · {fmtDate(sub.created_at as string)}</p>
        </div>
        <div className="page-actions">
          {isPriority ? <Badge label="优先处理" tone="accent" /> : null}
          {sub.kind === "LOTTERY" ? <Badge label={entryText} tone={entryTone} /> : null}
          <Badge label={statusText} tone={statusTone} />
        </div>
      </header>

      <div className="grid grid-2">
        <Card title="提交内容">
          <KeyValue rows={[
            ["提交用户", <span key="user">{String(sub.user_name)} <span className="muted">@{String(sub.username)}</span></span>],
            ["提交类型", channel(String(sub.kind))],
            ["链接域名", <code key="host" className="mono">{String(sub.host)}</code>],
            ["用户备注", String(sub.note || "—")],
            ["处理人员", String(sub.assigned_name || "尚未领取")],
            ["提交时间", fmtDate(sub.created_at as string)],
            ["入队时间", sub.queued_at ? fmtDate(sub.queued_at as string) : "—"],
            ["最近更新", fmtDate(sub.updated_at as string)],
            ["完成时间", sub.completed_at ? fmtDate(sub.completed_at as string) : "—"]
          ]} />
          <div className="stack-sm">
            <RevealLink submissionId={String(sub.id)} label="解密并查看完整链接（会记录查看日志）" />
            {sub.task_id ? <Link className="small" href={`/admin/tasks/${sub.task_id}`}>查看关联任务 →</Link> : null}
          </div>
        </Card>

        <Card title="处理时间线">
          <ul className="timeline">
            {events.map(event => (
              <li key={String(event.id)}>
                <div className="tl-head">
                  <strong>{EVENT_LABEL[String(event.kind)] || String(event.kind)}</strong>
                  <span className="tl-time">{fmtDate(event.created_at as string)}{event.actor_name ? ` · ${String(event.actor_name)}` : ""}</span>
                  {event.internal ? <Badge label="内部" tone="warn" /> : null}
                </div>
                {event.body ? <p>{String(event.body)}</p> : null}
              </li>
            ))}
          </ul>
          {!events.length ? <Empty>暂无记录。</Empty> : null}
        </Card>
      </div>

      {sub.order_id ? (
        <Card title="加急订单">
          <div className="queue-order-summary">
            <KeyValue rows={[
              ["订单状态", <Badge key="order" label={orderText} tone={orderTone} />],
              ["金额", money(Number(sub.amount_cents || 0))],
              ["下单时间", fmtDate(sub.order_created_at as string)],
              ["付款时间", sub.paid_at ? fmtDate(sub.paid_at as string) : "等待支付确认"]
            ]} />
            <Link className="button button-ghost button-sm" href="/admin/orders">查看订单与退款</Link>
          </div>
          {distribution ? <Notice tone={distribution.tone}>LDC 转账：{distribution.text}</Notice> : null}
          {sub.order_status === "REFUND_REVIEW" ? <Notice tone="warn">该订单的退款结果需要核对。</Notice> : null}
        </Card>
      ) : null}

      <div className="grid grid-2">
        <Card title="领取与回复">
          {sub.status === "QUEUED" ? (
            <div className="stack-sm">
              <p className="small muted">领取后记录会进入处理中，并通知用户。</p>
              <ClaimButton submissionId={String(sub.id)} csrf={csrf} />
            </div>
          ) : (
            <Notice tone="info">{sub.assigned_name ? `当前由 ${String(sub.assigned_name)} 负责处理。` : `当前状态：${statusText}。`}</Notice>
          )}
          <hr />
          <ActionForm action="reply" csrf={csrf} payload={{ id: String(sub.id) }} submitLabel="发送回复"
            description="回复会显示在用户的提交详情中，并发送站内通知。"
            fields={[{ name: "body", label: "给用户的回复", as: "textarea", rows: 3, span: "full", required: true }]} />
          <details className="details-panel">
            <summary>添加内部备注</summary>
            <ActionForm action="reply" csrf={csrf} payload={{ id: String(sub.id), internal: true }} submitLabel="保存内部备注" variant="ghost"
              description="仅管理员可见，不会通知用户。"
              fields={[{ name: "body", label: "内部备注", as: "textarea", rows: 3, span: "full", required: true }]} />
          </details>
        </Card>

        <Card title="登记处理结果">
          {canSetResult ? (
            <div className="stack">
              <p className="small muted">保存后用户会在详情页看到结果和你的回复。</p>
              <ResultButtons submissionId={String(sub.id)} csrf={csrf}
                context={`${String(sub.user_name)} · ${String(sub.host)}`} priority={isPriority} />
              <details className="details-panel">
                <summary>请求用户补充信息</summary>
                <ActionForm action="result" csrf={csrf} payload={{ id: String(sub.id), status: "NEEDS_INPUT" }} submitLabel="发送补充请求" variant="ghost"
                  fields={[{ name: "body", label: "需要用户补充的内容", as: "textarea", rows: 3, span: "full", required: true }]} />
              </details>
            </div>
          ) : terminal ? (
            <Notice tone={owner ? "warn" : "ok"}>
              {owner ? "记录已完成；如需改正结果，请在站长操作中填写更正理由。" : `处理结果：${statusText}。`}
            </Notice>
          ) : (
            <Notice tone="warn">请先领取记录；处理员只能登记自己负责的记录，站长可以处理全部记录。</Notice>
          )}
        </Card>
      </div>

      {owner ? (
        <Card title="站长操作" tone="muted">
          <div className="grid grid-2">
            {active ? (
              <details className="details-panel">
                <summary>转交给其他处理员</summary>
                {handlers.length ? (
                  <ActionForm action="transfer" csrf={csrf} payload={{ id: String(sub.id) }} submitLabel="转交记录" variant="ghost"
                    fields={[
                      { name: "assignee", label: "处理员", as: "select", options: handlers.map(row => ({ value: String(row.id), label: String(row.name) })), required: true },
                      { name: "body", label: "转交说明", as: "textarea", rows: 2, span: "full", required: true }
                    ]} />
                ) : <Empty>没有可选的处理员账号。</Empty>}
              </details>
            ) : null}
            {canInvalidate ? (
              <details className="details-panel">
                <summary>作废抽签参与记录</summary>
                <ActionForm action="invalidate" csrf={csrf} payload={{ id: String(sub.id) }} submitLabel="作废参与" variant="danger"
                  description="作废后会通知用户，且记录不再参与本次抽签。"
                  fields={[{ name: "body", label: "作废原因", as: "textarea", rows: 2, span: "full", required: true }]} />
              </details>
            ) : null}
            {terminal ? (
              <details className="details-panel">
                <summary>更正已登记结果</summary>
                <ActionForm action="correct" csrf={csrf} payload={{ id: String(sub.id) }} submitLabel="保存更正" variant="danger"
                  fields={[
                    { name: "status", label: "更正为", as: "select", options: [
                      { value: "SUCCEEDED", label: "成功" }, { value: "FAILED", label: "失败" }
                    ], defaultValue: sub.status === "SUCCEEDED" ? "FAILED" : "SUCCEEDED" },
                    { name: "body", label: "更正原因（用户可见）", as: "textarea", rows: 2, span: "full", required: true }
                  ]} />
              </details>
            ) : null}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
