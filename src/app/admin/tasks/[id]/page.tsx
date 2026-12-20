import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { isActiveStaff, isUuid, session } from "@/lib/auth";
import { readTaskForStaff, staffSubmissions, taskSubmissionStats } from "@/lib/data";
import { fmtDate, taskKind, taskLabel } from "@/lib/format";
import { Badge, Card, KeyValue, Notice, Progress, Stat } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { SubmissionQueue } from "@/components/SubmissionQueue";

export const dynamic = "force-dynamic";

export default async function AdminTaskDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, csrf } = await session();
  if (!user) redirect(`/login?returnTo=/admin/tasks/${id}`);
  if (!isActiveStaff(user)) redirect("/");
  if (!isUuid(id)) notFound();
  const task = await readTaskForStaff(id);
  if (!task) notFound();
  const [rows, stats] = await Promise.all([
    staffSubmissions({ taskId: id, order: "queue" }),
    taskSubmissionStats()
  ]);
  const stat = stats.get(id);
  const [stateLabel, stateTone] = taskLabel(task.state);
  const pending = (stat?.queued || 0) + (stat?.needs_input || 0);

  return (
    <div className="stack">
      <Link className="back-link" href="/admin/tasks"><ArrowLeft size={15} />返回任务列表</Link>
      <header className="page-head">
        <div>
          <h1>{task.title}</h1>
          <p>
            {taskKind(task.kind)} · 上限 {task.capacity} 人
            {task.kind === "LOTTERY" ? ` · 抽 ${task.winners_count} 人` : ""} · 截止 {fmtDate(task.ends_at)}
          </p>
        </div>
        <div className="page-actions">
          <Badge label={stateLabel} tone={stateTone} />
          {task.drawn_at ? <Badge label="已开奖" tone="ok" /> : null}
          {pending ? <Badge label={`待处理 ${pending}`} tone="warn" /> : null}
        </div>
      </header>

      <div className="grid grid-4">
        <Stat label="提交总数" value={stat?.total || 0} />
        <Stat label="待处理" value={stat?.queued || 0} tone="accent" />
        <Stat label="处理中 / 待补充" value={(stat?.processing || 0) + (stat?.needs_input || 0)} />
        <Stat label="成功 / 失败" value={`${stat?.succeeded || 0} / ${stat?.failed || 0}`} tone="ok" />
      </div>

      <Card title="收到的链接" actions={<Link className="small" href={`/admin?task=${id}`}>{rows.length === 300 ? "仅显示前 300 条，查看全部" : "在收件箱筛选"}</Link>}>
        <SubmissionQueue rows={rows} csrf={csrf} viewer={user} />
      </Card>

      <div className="grid grid-2">
        <Card title="任务信息">
          <KeyValue rows={[
            ["状态", <Badge key="s" label={stateLabel} tone={stateTone} />],
            ["类型", taskKind(task.kind)],
            ["名额", `${task.accepted} / ${task.capacity}（有效参与 ${task.candidate_count ?? 0}）`],
            ["开始时间", fmtDate(task.starts_at)],
            ["截止时间", fmtDate(task.ends_at)],
            ["允许规则", task.domains.map(domain => <code key={domain} style={{ marginRight: 6 }}>{domain}</code>)],
            ["任务说明", task.description || "—"]
          ]} />
          <Progress value={task.accepted} max={task.capacity} />
        </Card>

        {user.role === "OWNER" ? <Card title="任务操作">
          <div className="stack">
            {task.state === "DRAFT" ? <ActionForm action="taskState" csrf={csrf} payload={{ id: task.id, state: "OPEN" }} submitLabel="发布任务" compact /> : null}
            {task.state === "OPEN" ? <ActionForm action="taskState" csrf={csrf} payload={{ id: task.id, state: "PAUSED" }} submitLabel="暂停征集" variant="ghost" compact /> : null}
            {task.state === "PAUSED" ? <ActionForm action="taskState" csrf={csrf} payload={{ id: task.id, state: "OPEN" }} submitLabel="恢复征集" compact /> : null}
            {["DRAFT", "OPEN", "PAUSED"].includes(task.state) ? (
              <details className="details-panel">
                <summary>修改本任务允许的链接规则</summary>
                <ActionForm action="taskDomains" csrf={csrf} payload={{ id: task.id }} submitLabel="更新任务规则" variant="ghost"
                  fields={[{
                    name: "domains", label: "允许的链接规则", as: "textarea", rows: 3, span: "full", coerce: "list", required: true,
                    defaultValue: task.domains.join("\n"),
                    help: "每行一条，支持域名、*.子域 或路径前缀（如 https://services.sheerid.com/verify/*）"
                  }]} />
              </details>
            ) : null}
            {["OPEN", "PAUSED"].includes(task.state) ? (
              <ActionForm action="taskState" csrf={csrf} payload={{ id: task.id, state: "CANCELED" }} submitLabel="取消任务" variant="danger"
                fields={[{ name: "body", label: "用户可见的取消原因", as: "textarea", rows: 2, span: "full", required: true, defaultValue: "" }]}
                confirmText="取消会通知已参与用户且不删除原始记录。确认取消？" />
            ) : null}
            {task.state === "CLOSED" && task.kind === "LOTTERY" && !task.drawn_at ? (
              <ActionForm action="draw" csrf={csrf} payload={{ id: task.id }} submitLabel={`开奖（抽 ${task.winners_count} 人）`}
                confirmText="开奖只能成功一次，重复点击会返回原结果。确认现在开奖？" />
            ) : null}
            {task.state === "CLOSED" ? (
              <ActionForm action="taskState" csrf={csrf} payload={{ id: task.id, state: "COMPLETED" }} submitLabel="标记完成" variant="ghost"
                confirmText="仅当所有获得处理资格的记录都进入终态（抽签任务还需已开奖）才能完成。" />
            ) : null}
            <p className="small muted">
              满额或到期后系统自动关闭征集；“关闭征集”只做收尾，要提前结束请用暂停或取消，不能提前冻结候选池。
            </p>
            {task.announcement ? <Notice tone="info">{task.announcement}</Notice> : null}
          </div>
        </Card> : null}
      </div>
    </div>
  );
}
