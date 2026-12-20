import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Plus } from "lucide-react";
import { session } from "@/lib/auth";
import { ownSubmissions } from "@/lib/data";
import { channel, fmtDate, submissionLabel } from "@/lib/format";
import { Badge, Empty } from "@/components/ui";
import { AutoRefresh } from "@/components/RevealLink";
import { KineticSurface } from "@/components/KineticPrimitives";

export const dynamic = "force-dynamic";
export const metadata = { title: "我的提交" };

function distributionLabel(status: unknown, orderStatus: unknown, refundStage: unknown) {
  const value = String(status || "");
  if (String(orderStatus) === "REFUND_REVIEW" && String(refundStage) === "DISTRIBUTION_RETURN") return "退款待处理 · 管理员收款待转回";
  if (String(orderStatus) === "REFUND_REVIEW") return "退款结果待站长核对";
  if (String(orderStatus) === "REFUND_PENDING") return "管理员已转回收款账户 · 原路退款处理中";
  if (value === "SUCCEEDED") return "LDC 已转入管理员账户 · 已进入优先队列";
  if (value === "REVIEW") return "LDC 收款待人工核对";
  if (value === "PENDING" || value === "SENDING") return "付款已确认 · 管理员收款确认中";
  return "";
}

export default async function MinePage() {
  const { user } = await session();
  if (!user) redirect("/login?returnTo=/mine");

  const rows = await ownSubmissions(user.id);
  const active = rows.filter(row => ["UNQUEUED", "QUEUED", "PROCESSING", "NEEDS_INPUT"].includes(String(row.status))).length;
  const succeeded = rows.filter(row => String(row.status) === "SUCCEEDED").length;

  return (
    <div className="stack mine-page">
      <AutoRefresh seconds={20} />
      <header className="page-head">
        <div>
          <span className="eyebrow">SIGNAL ARCHIVE</span>
          <h1>我的提交</h1>
          <p>实时追踪链接处理进度、管理员回复与抽签结果。</p>
        </div>
        <div className="page-actions">
          <Link className="button button-primary" href="/priority"><Plus size={16} />提交加急</Link>
        </div>
      </header>

      <section className="mine-overview" aria-label="提交概况">
        <KineticSurface><span>全部记录</span><strong>{rows.length}</strong></KineticSurface>
        <KineticSurface><span>处理中</span><strong>{active}</strong></KineticSurface>
        <KineticSurface><span>已完成</span><strong>{succeeded}</strong></KineticSurface>
      </section>

      <section className="submission-list" aria-label="提交记录">
        {rows.map((row, idx) => {
          const status = String(row.status);
          const [statusText, statusTone] = submissionLabel(status);
          const isLottery = row.kind === "LOTTERY";
          const entryStatus = String(row.entry_status);
          const entryText = entryStatus === "ACTIVE" ? "等待开奖"
            : entryStatus === "WINNER" ? "已中签"
              : entryStatus === "NOT_SELECTED" ? "未中签" : entryStatus;
          const entryTone = entryStatus === "WINNER" ? "ok" : "muted";
          const latestReply = String(row.latest_reply || "").trim();
          const distribution = row.kind === "PRIORITY"
            ? distributionLabel(row.distribution_status, row.order_status, row.refund_review_stage) : "";
          const label = row.task_title ? String(row.task_title) : channel(String(row.kind));

          return (
            <Link className="submission-item" href={`/mine/${row.id}`} key={String(row.id)}>
              <div className="submission-item-main">
                <div className="submission-item-title">
                  <span className="submission-item-index">{String(idx + 1).padStart(2, "0")}</span>
                  <strong>{label}</strong>
                  {isLottery ? <Badge label={entryText} tone={entryTone} /> : null}
                  <Badge label={statusText} tone={statusTone} />
                </div>
                <span className="submission-item-host mono">{String(row.host)}</span>
                {distribution ? <span className="submission-item-reply">{distribution}</span> : null}
                {latestReply ? <span className="submission-item-reply">管理员：{latestReply}</span> : null}
              </div>
              <div className="submission-item-meta">
                <span>{fmtDate(row.updated_at as string)}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </div>
            </Link>
          );
        })}
        {!rows.length ? (
          <div className="submission-empty">
            <Empty>还没有提交记录。</Empty>
            <Link className="button button-primary button-sm" href="/"><Plus size={15} />去浏览征集</Link>
          </div>
        ) : null}
      </section>
    </div>
  );
}
