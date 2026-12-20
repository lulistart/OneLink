import Link from "next/link";
import Image from "next/image";
import { ArrowRight, CalendarClock, Link2, Megaphone, Ticket, Zap } from "lucide-react";
import { session } from "@/lib/auth";
import { listTasks, readSettings } from "@/lib/data";
import { paymentConfigured } from "@/lib/env";
import { fmtDay, money, taskKind } from "@/lib/format";
import { taskAvailability } from "@/lib/workflow";
import { Badge, Empty, Progress } from "@/components/ui";
import { AutoRefresh } from "@/components/RevealLink";
import type { Task, User } from "@/lib/types";

export const dynamic = "force-dynamic";

function TaskCard({ task, user }: { task: Task; user: User | null }) {
  const { reason, ended } = taskAvailability(task, user);
  const lottery = task.kind === "LOTTERY";
  const own = task.own_submission;
  const detail = `/tasks/${task.id}`;
  const target = own ? `/mine/${own}` : reason ? detail : user ? `${detail}#submit` : `/login?returnTo=${detail}`;
  const cta = own ? "查看我的提交" : reason ? (task.drawn_at ? "查看开奖结果" : "查看详情")
    : !user ? "登录后参与" : lottery ? "参与抽签" : "提交链接";
  return (
    <article className="card collection">
      <div className="collection-head">
        <span className={`task-type${lottery ? " lottery" : ""}`}>
          {lottery ? <Ticket size={18} /> : <Link2 size={18} />}{taskKind(task.kind)}
        </span>
        {own ? <Badge label="已参与" tone="info" /> : reason ? <Badge label={reason} /> :
          <span className="availability"><i />征集中</span>}
      </div>
      <div className="collection-copy">
        <h2><Link href={detail}>{task.title}</Link></h2>
        {task.description && <p>{task.description}</p>}
      </div>
      <div className="collection-progress">
        <Progress value={task.accepted} max={task.capacity} label={`${task.title} 名额进度`} />
        <div className="collection-meta">
          <span>{ended ? (task.drawn_at ? "已开奖" : "征集结束") : `剩余 ${Math.max(0, task.capacity - task.accepted)} 个名额`}</span>
          {lottery && <strong>抽取 {task.winners_count} 人</strong>}
        </div>
      </div>
      <div className="collection-bottom">
        <span className="deadline" title="北京时间"><CalendarClock size={15} />{fmtDay(task.ends_at)} 截止</span>
        <Link href={target} className={`button button-${reason || own ? "ghost" : "primary"}`}>{cta}<ArrowRight size={15} /></Link>
      </div>
    </article>
  );
}

export default async function HomePage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const [{ user }, settings, { view }] = await Promise.all([session(), readSettings(), searchParams]);
  const history = view === "history";
  const gated = !user && !settings.guest_preview;
  const tasks = gated ? [] : (await listTasks(user)).filter(t => !["DRAFT", "CANCELED"].includes(t.state));
  const now = Date.now();
  const current = tasks.filter(t => !taskAvailability(t, user, now).ended);
  const historyTasks = tasks.filter(t => taskAvailability(t, user, now).ended);
  const visible = history ? historyTasks : current;
  const priority = settings.priority_open && settings.priority_used < settings.priority_capacity
    && settings.price_cents > 0 && paymentConfigured();
  const priorityRemaining = Math.max(settings.priority_capacity - settings.priority_used, 0);
  return (
    <div className="collection-page stack">
      {!gated && <AutoRefresh seconds={30} />}
      <header className="page-head">
        <h1>链接征集</h1>
        {!gated && <nav aria-label="征集状态" className="segments">
          <Link href="/" aria-current={!history ? "page" : undefined}>当前任务 <span>{current.length}</span></Link>
          <Link href="/?view=history" aria-current={history ? "page" : undefined}>历史任务 <span>{historyTasks.length}</span></Link>
        </nav>}
      </header>
      {settings.announcement && <div className="announcement"><Megaphone size={16} /><span>{settings.announcement}</span></div>}
      {gated ? <section className="gated">
        <Image className="gated-icon" src="/icon.svg" alt="" width={30} height={30} unoptimized />
        <h2>登录后查看征集任务</h2>
        <Link className="button button-primary" href="/login">使用 Linux DO 登录 <ArrowRight size={16} /></Link>
      </section> : visible.length ? <div className="grid collections">
        {visible.map(task => <TaskCard key={task.id} task={task} user={user} />)}
      </div> : <section className="blank-section"><Empty>{history ? "暂无历史任务" : "当前没有开放的征集"}</Empty>
        {user?.role === "OWNER" && !user.banned && !history && <Link href="/admin/tasks?new=1#new-task">发布征集任务</Link>}
      </section>}
      <Link className="priority-line" href="/priority">
        <span className="priority-icon"><Zap size={20} /></span>
        <div className="priority-copy"><strong>LDC 加急</strong><p>{priority ? `本轮剩余 ${priorityRemaining} 个名额，付款确认并核实管理员到账后进入优先队列` : priorityRemaining === 0 ? "本轮名额已满" : "暂未开放"}</p></div>
        <span className="spacer" />{priority && <span className="priority-price">{money(settings.price_cents)}</span>}<ArrowRight size={18} />
      </Link>
    </div>
  );
}
