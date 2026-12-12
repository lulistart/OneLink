import Link from "next/link";
import { redirect } from "next/navigation";
import { Inbox, Plus, Zap } from "lucide-react";
import { session } from "@/lib/auth";
import { counters, listTasks, staffSubmissions } from "@/lib/data";
import { Card, Notice } from "@/components/ui";
import { SubmissionQueue } from "@/components/SubmissionQueue";
import { RefreshButton } from "@/components/RevealLink";

export const dynamic = "force-dynamic";
export const metadata = { title: "链接收件箱" };
const statuses = [["", "全部状态"], ["QUEUED", "待处理"], ["PROCESSING", "处理中"], ["NEEDS_INPUT", "待补充"], ["SUCCEEDED", "成功"], ["FAILED", "失败"], ["UNQUEUED", "待入队"], ["NOT_SELECTED", "未中签"], ["WITHDRAWN", "已撤回"], ["CANCELED", "已取消"]];

export default async function AdminHome({ searchParams }: { searchParams: Promise<{ status?: string; kind?: string; task?: string; q?: string; page?: string }> }) {
  const { user, csrf } = await session();
  if (!user) redirect("/login?returnTo=/admin");
  if (user.role === "USER" || user.banned) redirect("/");
  const params = await searchParams;
  const page = Math.min(100000, Math.max(1, Math.trunc(Number(params.page) || 1)));
  const [stats, tasks] = await Promise.all([counters(user), listTasks(user)]);
  const status = statuses.some(([v]) => v === params.status) ? params.status : "";
  const kind = ["STANDARD", "LOTTERY", "PRIORITY"].includes(params.kind || "") ? params.kind : "";
  const taskId = tasks.some(t => t.id === params.task) ? params.task : undefined;
  const result = await staffSubmissions({ status, kind, taskId, query: params.q, order: "queue", limit: 51, offset: (page - 1) * 50 });
  const more = result.length > 50;
  const rows = result.slice(0, 50);
  function pageUrl(next: number) {
    const query = new URLSearchParams();
    if (status) query.set("status", status);
    if (kind) query.set("kind", kind);
    if (taskId) query.set("task", taskId);
    if (params.q) query.set("q", params.q);
    query.set("page", String(next));
    return "/admin?" + query.toString();
  }
  const tiles = [
    { label: "待处理", value: (stats.free_queue || 0) + (stats.priority_queue || 0), href: "/admin?status=QUEUED" },
    { label: "已付款加急", value: stats.priority_queue || 0, href: "/admin?status=QUEUED&kind=PRIORITY", accent: true },
    { label: "处理中", value: stats.staff_processing || 0, href: "/admin?status=PROCESSING" },
    { label: "待用户补充", value: stats.staff_needs_input || 0, href: "/admin?status=NEEDS_INPUT" }
  ];
  return (
    <div className="stack workspace-stack">
      <header className="page-head"><div><span className="eyebrow">INBOX</span><h1>链接收件箱</h1><p>收集在这里，处理后给用户一个结果。</p></div>
        <div className="page-actions"><RefreshButton />{user.role === "OWNER" ? <Link className="button button-primary" href="/admin/tasks?new=1#new-task"><Plus size={16} />发布任务</Link> : null}</div>
      </header>
      <div className="inbox-stats">{tiles.map(tile => <Link className={"inbox-stat" + (tile.accent ? " accent" : "")} key={tile.label} href={tile.href}><span>{tile.label}</span><strong>{tile.value}</strong></Link>)}</div>
      {stats.priority_queue > 0 ? <Notice><span className="row"><Zap size={16} /><span>有 {stats.priority_queue} 条已付款加急等待处理，已优先排列。</span><Link href="/admin?status=QUEUED&kind=PRIORITY">查看加急 →</Link></span></Notice> : null}
      <Card className="inbox-card">
        <form className="filter-bar" method="get" action="/admin">
          <label className="field filter-search"><span className="sr-only">搜索链接</span><input type="text" name="q" defaultValue={params.q || ""} placeholder="搜索用户、域名或订单号" /></label>
          <label className="field"><span className="sr-only">处理状态</span><select name="status" defaultValue={status}>{statuses.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select></label>
          <label className="field"><span className="sr-only">提交类型</span><select name="kind" defaultValue={kind}><option value="">全部类型</option><option value="STANDARD">普通征集</option><option value="LOTTERY">抽签征集</option><option value="PRIORITY">LDC 加急</option></select></label>
          <label className="field"><span className="sr-only">征集任务</span><select name="task" defaultValue={taskId || ""}><option value="">全部任务</option>{tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
          <button className="button button-ghost" type="submit">筛选</button>
          {params.q || status || kind || taskId ? <Link className="small" href="/admin">重置</Link> : null}
        </form>
        <div className="list-caption"><span className="row"><Inbox size={15} />本页 {rows.length} 条链接</span><span>已付款加急优先 · 每 15 秒更新</span></div>
        <SubmissionQueue rows={rows} csrf={csrf} viewer={user} showTask />
        {page > 1 || more ? <div className="pagination">{page > 1 ? <Link className="button button-ghost button-sm" href={pageUrl(page - 1)}>上一页</Link> : null}<span className="small muted">第 {page} 页</span>{more ? <Link className="button button-ghost button-sm" href={pageUrl(page + 1)}>下一页</Link> : null}</div> : null}
      </Card>
    </div>
  );
}
