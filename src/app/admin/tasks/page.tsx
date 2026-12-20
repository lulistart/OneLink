import Link from "next/link";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { listTasks, readSettings, taskSubmissionStats } from "@/lib/data";
import { dateTimeLocal, fmtDate, fromNow, taskKind, taskLabel } from "@/lib/format";
import { Badge, Card, Empty, Notice, Progress } from "@/components/ui";
import { ActionForm, type Field } from "@/components/ActionForm";
import type { Task } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "任务管理" };

function taskFields(defaultDomains: string[], task?: Task): Field[] {
  const end = dateTimeLocal(task?.ends_at || new Date(Date.now() + 7 * 86400_000).toISOString());
  return [
    ...(task ? [{ name: "id", as: "hidden" as const, defaultValue: task.id }] : []),
    { name: "title", label: "任务标题", required: true, span: "full", placeholder: "例如：本期链接测试征集", defaultValue: task?.title || "" },
    { name: "kind", label: "征集类型", as: "select", defaultValue: task?.kind || "STANDARD",
      options: [{ value: "STANDARD", label: "普通征集（提交即获得资格）" }, { value: "LOTTERY", label: "抽签征集（关闭后开奖）" }] },
    { name: "capacity", label: "征集人数上限", as: "number", coerce: "number", min: 1, required: true, defaultValue: task?.capacity || 10 },
    { name: "winners", label: "抽取人数", as: "number", coerce: "number", min: 1, required: true, defaultValue: task?.winners_count || 1,
      help: "仅中签的链接需要处理", visibleWhen: { field: "kind", equals: "LOTTERY" } },
    { name: "minTrust", as: "hidden", coerce: "number", defaultValue: task?.min_trust ?? 0 },
    { name: "startsAt", as: "hidden", defaultValue: task ? new Date(task.starts_at).toISOString() : new Date().toISOString() },
    { name: "endsAt", label: "截止时间（北京时间）", as: "datetime-local", required: true, defaultValue: end },
    { name: "domains", label: "接收哪些域名的链接", as: "textarea", rows: 2, coerce: "list", span: "full", required: true,
      defaultValue: (task?.domains ?? defaultDomains).join("\n"), help: "每行一个，例如 example.com；可用 *.example.com 接收子域名，也可粘贴 https://example.com/" },
    { name: "description", label: "任务说明", as: "textarea", rows: 3, span: "full", defaultValue: task?.description || "" },
    { name: "publish", label: "发布设置", as: "checkbox", defaultValue: !task, placeholder: "立即发布；取消勾选则保存为草稿" }
  ];
}

export default async function AdminTasksPage({ searchParams }: { searchParams: Promise<{ edit?: string; new?: string }> }) {
  const { user, csrf } = await session();
  if (!user) redirect("/login?returnTo=/admin/tasks");
  if (user.role === "USER" || user.banned) redirect("/");
  const params = await searchParams;
  const [tasks, stats, settings] = await Promise.all([listTasks(user), taskSubmissionStats(), readSettings()]);
  const editing = params.edit ? tasks.find(task => task.id === params.edit) : undefined;

  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <span className="eyebrow">MISSIONS</span>
          <h1>征集任务</h1>
          <p>发布普通或抽签征集，实时监控名额进度与开奖状态。</p>
        </div>
        <div className="page-actions">
          {user.role === "OWNER" ? <Link className="button button-primary" href="/admin/tasks?new=1#new-task">发布任务</Link> : null}
        </div>
      </header>

      <div className="grid grid-3">
        {tasks.map(task => {
          const row = stats.get(task.id);
          const [stateLabel, stateTone] = taskLabel(task.state);
          const pending = (row?.queued || 0) + (row?.needs_input || 0);
          return (
            <article className="card task-card" key={task.id}>
              <div className="card-body task-card">
                <div className="task-top">
                  <div>
                    <h3><Link href={`/admin/tasks/${task.id}`}>{task.title}</Link></h3>
                    <div className="task-meta">
                      <span>{taskKind(task.kind)}</span>
                      <span>上限 {task.capacity}</span>
                      {task.kind === "LOTTERY" ? <span>抽 {task.winners_count}</span> : null}
                    </div>
                  </div>
                  <div className="row">
                    <Badge label={stateLabel} tone={stateTone} />
                    {pending ? <Badge label={`待处理 ${pending}`} tone="warn" /> : null}
                  </div>
                </div>
                <Progress value={task.accepted} max={task.capacity} />
                <div className="task-meta">
                  <span>提交 {row?.total || 0} 条</span>
                  <span>处理中 {row?.processing || 0}</span>
                  <span>成功 {row?.succeeded || 0}</span>
                  <span>失败 {row?.failed || 0}</span>
                </div>
                <div className="task-meta">
                  <span>截止 {fmtDate(task.ends_at)}（{fromNow(task.ends_at)}）</span>
                  {task.drawn_at ? <span>已开奖</span> : null}
                </div>
                <div className="row">
                  <Link className="button button-primary button-sm" href={`/admin/tasks/${task.id}`}>{task.kind === "LOTTERY" && task.state === "CLOSED" && !task.drawn_at && user.role === "OWNER" ? "去开奖" : "查看任务"}</Link>
                  {task.state === "DRAFT" && user.role === "OWNER" ? <Link className="button button-ghost button-sm" href={`/admin/tasks?edit=${task.id}#new-task`}>编辑</Link> : null}
                  <Link className="button button-ghost button-sm" href={`/tasks/${task.id}`}>前台视图</Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {!tasks.length ? <Card title="还没有任务"><Empty>先创建第一个任务。</Empty></Card> : null}

      {user.role === "OWNER" ? <details className="card create-task" id="new-task" open={!!editing || params.new === "1"}>
        <summary>{editing ? `编辑草稿：${editing.title}` : "新建征集任务"}<span className="small muted">人数、类型和截止时间</span></summary>
        <div className="card-body">
        {editing && editing.state !== "DRAFT" ? (
          <Notice tone="warn">只有未接收提交的草稿可以编辑；要改已发布任务请新建一个任务。</Notice>
        ) : (
          <ActionForm key={editing?.id || "new"} action={editing ? "taskUpdate" : "taskCreate"} csrf={csrf} submitLabel={editing ? "保存修改" : "保存任务"}
            redirect={editing ? "/admin/tasks" : undefined} fields={taskFields(settings.domains, editing)} />
        )}
        {editing ? <p className="small"><Link href="/admin/tasks">取消编辑</Link></p> : null}
        </div>
      </details> : null}
    </div>
  );
}
