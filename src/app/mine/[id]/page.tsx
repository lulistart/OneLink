import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { isActiveStaff, isUuid, session } from "@/lib/auth";
import { readSubmission, submissionEvents } from "@/lib/data";
import { channel, fmtDate, money, orderLabel, submissionLabel, entryLabel } from "@/lib/format";
import { canEditLink, linkStatus } from "@/lib/workflow";
import { Badge, Card, Empty, KeyValue, Notice } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { RevealLink, AutoRefresh } from "@/components/RevealLink";
import { QueryOrderButton } from "@/components/QueryOrderButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "提交详情" };

const EVENT_LABEL: Record<string, string> = {
  SUBMITTED: "已提交", VERSION: "历史版本", EDITED: "修改链接", SUPPLEMENT: "补充信息", CLAIMED: "管理员已受理",
  REPLY: "管理员回复", TRANSFER: "转交处理", WINNER: "抽签中签", NOT_SELECTED: "未中签", INVALIDATED: "参与作废",
  CANCELED: "已取消", CORRECTED: "结果更正", WITHDRAWN: "已撤回", PAID: "付款确认", PAYMENT_LATE: "付款待核对",
  DISTRIBUTED: "LDC 已转入管理员账户并进入优先队列", DISTRIBUTED_MANUAL: "站长已核对 LDC 分账",
  REFUND_READY: "退款已具备提交条件", DISTRIBUTED_REFUND_REVIEW: "退款待核对管理员收款回转",
  ORDER_CREATED: "加急订单已创建", REFUND_REQUEST: "退款申请", REFUNDED: "退款完成",
  SUCCEEDED: "处理成功", FAILED: "处理失败", NEEDS_INPUT: "需要补充信息"
};

function distributionMessage(status: unknown, orderStatus: unknown, refundStage: unknown) {
  const value = String(status || "");
  if (String(orderStatus) === "REFUND_REVIEW" && String(refundStage) === "DISTRIBUTION_RETURN")
    return { tone: "warn" as const, text: "退款暂停中，站长需先将已转入管理员账户的 LDC 转回站点收款账户。" };
  if (String(orderStatus) === "REFUND_REVIEW") return { tone: "warn" as const, text: "退款结果需要站长人工核对。" };
  if (String(orderStatus) === "REFUND_PENDING") return { tone: "info" as const, text: "管理员收款已转回，LDC 原路退款处理中。" };
  if (value === "SUCCEEDED") return { tone: "ok" as const, text: "已转入管理员账户，链接已进入优先队列。" };
  if (value === "REVIEW") return { tone: "warn" as const, text: "付款已确认，管理员收款需要人工核对。" };
  if (value === "PENDING" || value === "SENDING") return { tone: "info" as const, text: "付款已确认，管理员收款确认中。" };
  return null;
}

export default async function SubmissionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, csrf } = await session();
  if (!user) redirect(`/login?returnTo=/mine/${id}`);
  if (!isUuid(id)) notFound();

  const sub = await readSubmission(id);
  const staff = isActiveStaff(user);
  if (!sub || (sub.user_id !== user.id && !staff)) notFound();
  const events = await submissionEvents(id, staff);
  const [statusText, statusTone] = submissionLabel(String(sub.status));
  const [entryText, entryTone] = entryLabel(String(sub.entry_status));
  const [orderText, orderTone] = sub.order_status
    ? orderLabel(String(sub.order_status))
    : ["待支付", "warn"];
  const distribution = distributionMessage(sub.distribution_status, sub.order_status, sub.refund_review_stage);
  const editable = canEditLink(
    { kind: String(sub.kind), status: String(sub.status), entry_status: String(sub.entry_status) },
    sub.task_id ? { state: String(sub.task_state), ends_at: sub.task_ends_at as string } : null
  );
  const latestReply = [...events].reverse().find(event =>
    !event.internal && ["REPLY", "SUCCEEDED", "FAILED", "NEEDS_INPUT", "CORRECTED"].includes(String(event.kind))
  );
  const lottery = sub.kind === "LOTTERY";
  const isPriority = sub.kind === "PRIORITY";
  const stateText = linkStatus({ kind: String(sub.kind), status: String(sub.status) });

  return (
    <div className="stack submission-detail">
      <AutoRefresh seconds={20} />
      <Link className="back-link" href="/mine"><ArrowLeft size={15} />我的提交</Link>
      <header className="page-head">
        <div>
          <h1>{sub.task_title || (isPriority ? "LDC 加急提交" : "链接提交详情")}</h1>
          <p>{channel(String(sub.kind))} · 提交于 {fmtDate(sub.created_at as string)}</p>
        </div>
        <div className="page-actions">
          {lottery ? <Badge label={entryText} tone={entryTone} /> : null}
          <Badge label={stateText} tone={statusTone} />
        </div>
      </header>

      {latestReply ? (
        <Notice tone={sub.status === "FAILED" ? "danger" : sub.status === "SUCCEEDED" ? "ok" : "info"}>
          <div className="latest-reply">
            <div className="latest-reply-head">
              <strong>{EVENT_LABEL[String(latestReply.kind)] || "管理员回复"}</strong>
              <time>{fmtDate(latestReply.created_at as string)}</time>
            </div>
            <p>{String(latestReply.body || "处理状态已更新")}</p>
          </div>
        </Notice>
      ) : (
        <Notice tone={sub.status === "NEEDS_INPUT" ? "warn" : "info"}>
          {sub.status === "NEEDS_INPUT" ? "管理员正在等待你补充信息。"
            : sub.status === "UNQUEUED" && lottery ? "已收到你的参与，抽签结果公布后会在这里更新。"
              : sub.status === "UNQUEUED" && isPriority ? "订单付款确认后，链接会进入管理员的加急队列。"
                : sub.status === "QUEUED" ? "链接已进入处理队列，管理员受理后会在这里更新。"
                  : "记录状态有更新时，管理员回复会显示在这里。"}
        </Notice>
      )}

      <div className="grid grid-2">
        <Card title="提交信息">
          <KeyValue rows={[
            ["链接域名", <code key="host" className="mono">{String(sub.host)}</code>],
            ["当前状态", <Badge key="status" label={stateText} tone={statusTone} />],
            ...(lottery ? [["抽签状态", <Badge key="entry" label={entryText} tone={entryTone} />] as [string, React.ReactNode]] : []),
            ["提交时间", fmtDate(sub.created_at as string)],
            ["最近更新", fmtDate(sub.updated_at as string)],
            ["管理员", String(sub.assigned_name || "尚未受理")],
            ["提交备注", String(sub.note || "—")]
          ]} />
          <div className="row">
            <RevealLink submissionId={String(sub.id)} />
            {sub.task_id ? <Link className="button button-ghost button-sm" href={`/tasks/${sub.task_id}`}>查看征集任务</Link> : null}
          </div>
        </Card>

        {sub.order_id ? (
          <Card title="加急订单">
            <KeyValue rows={[
              ["订单状态", <Badge key="order" label={orderText} tone={orderTone} />],
              ["支付金额", money(Number(sub.amount_cents || 0))],
              ["创建时间", fmtDate(sub.order_created_at as string)],
              ["付款时间", sub.paid_at ? fmtDate(sub.paid_at as string) : "等待支付确认"]
            ]} />
            <div className="row">
              <Link className="button button-ghost button-sm" href="/orders">我的订单</Link>
              {["PENDING", "REVIEW"].includes(String(sub.order_status))
                ? <QueryOrderButton orderId={String(sub.order_id)} csrf={csrf} /> : null}
            </div>
            {distribution ? <Notice tone={distribution.tone}>LDC 转账：{distribution.text}</Notice> : null}
            {sub.order_status === "REFUND_REVIEW" ? <Notice tone="warn">退款结果需要站长核对，状态确认后会显示在订单页。</Notice> : null}
          </Card>
        ) : null}
      </div>

      {(sub.status === "NEEDS_INPUT" || editable) ? (
        <div className="grid grid-2">
          {sub.status === "NEEDS_INPUT" ? (
            <Card title="补充信息" tone="warn">
              <ActionForm action="supplement" csrf={csrf} submitLabel="提交补充信息"
                description="管理员收到后会继续处理，链接可按需更新。"
                fields={[
                  { name: "id", as: "hidden", defaultValue: String(sub.id) },
                  { name: "link", label: "更新链接（可选）", span: "full", placeholder: "https://…" },
                  { name: "body", label: "补充说明", as: "textarea", rows: 3, required: true, span: "full" }
                ]} />
            </Card>
          ) : null}
          {editable ? (
            <Card title="修改或撤回提交">
              <ActionForm action="edit" csrf={csrf} submitLabel="保存修改"
                description="修改会重新检查域名与重复链接，并保留版本记录。"
                fields={[
                  { name: "id", as: "hidden", defaultValue: String(sub.id) },
                  { name: "link", label: "新链接", span: "full", placeholder: "留空则只更新备注" },
                  { name: "body", label: "备注", as: "textarea", rows: 2, span: "full", defaultValue: String(sub.note || "") }
                ]} />
              <hr />
              <ActionForm action="withdraw" csrf={csrf} submitLabel="撤回提交" variant="danger"
                confirmText="撤回后本次征集名额不会返还，且不能再次参与。确认撤回？"
                fields={[{ name: "id", as: "hidden", defaultValue: String(sub.id) }]} />
            </Card>
          ) : null}
        </div>
      ) : null}

      <Card title="处理记录">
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
        {!events.length ? <Empty>暂无处理记录。</Empty> : null}
      </Card>
    </div>
  );
}
