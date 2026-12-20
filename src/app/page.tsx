import Link from "next/link";
import Image from "next/image";
import { ArrowRight, CalendarClock, Link2, Megaphone, Ticket, Zap } from "lucide-react";
import { session } from "@/lib/auth";
import { listTasks, readSettings } from "@/lib/data";
import { paymentConfigured } from "@/lib/env";
import { fmtDay, money, taskKind } from "@/lib/format";
import { taskAvailability } from "@/lib/workflow";
import { Badge, Progress } from "@/components/ui";
import { AutoRefresh } from "@/components/RevealLink";
import { KineticSurface, LiveClock } from "@/components/KineticPrimitives";
import { GoogleOneShowcase } from "@/components/GoogleOneShowcase";
import type { Task, User } from "@/lib/types";

export const dynamic = "force-dynamic";

function TaskCard({ task, user, index, featured }: { task: Task; user: User | null; index: number; featured: boolean }) {
  const { reason, ended } = taskAvailability(task, user);
  const lottery = task.kind === "LOTTERY";
  const own = task.own_submission;
  const detail = `/tasks/${task.id}`;
  const target = own ? `/mine/${own}` : reason ? detail : user ? `${detail}#submit` : `/login?returnTo=${detail}`;
  const cta = own ? "查看我的提交" : reason ? (task.drawn_at ? "查看开奖结果" : "查看详情")
    : !user ? "登录后参与" : lottery ? "参与抽签" : "提交链接";

  if (featured) {
    return (
      <KineticSurface as="article" className="collection is-featured" stagger={index}>
        <div className="collection-featured-left">
          <div className="collection-head">
            <span className={`task-type${lottery ? " lottery" : ""}`}>
              {lottery ? <Ticket size={14} /> : <Link2 size={14} />}{taskKind(task.kind)}
            </span>
            {own ? <Badge label="已参与" tone="info" /> : reason ? <Badge label={reason} /> :
              <span className="availability"><i />征集中</span>}
          </div>
          <div className="collection-copy">
            <h2><Link href={detail}>{task.title}</Link></h2>
            {task.description && <p>{task.description}</p>}
          </div>
          <div className="row">
            <span className="deadline" title="北京时间"><CalendarClock size={14} />{fmtDay(task.ends_at)} 截止</span>
            {lottery && <Badge label={`抽取 ${task.winners_count} 人`} tone="info" />}
          </div>
        </div>
        <div className="collection-featured-right">
          <Progress value={task.accepted} max={task.capacity} label={`${task.title} 名额进度`} />
          <div className="collection-meta">
            <span>{ended ? (task.drawn_at ? "已开奖" : "征集结束") : `剩余 ${Math.max(0, task.capacity - task.accepted)} 个名额`}</span>
            <strong>{task.accepted} / {task.capacity}</strong>
          </div>
          <div className="collection-bottom">
            <span className="small muted">{lottery ? "关闭后统一抽签" : "提交即锁定名额"}</span>
            <Link href={target} className={`button button-${reason || own ? "ghost" : "primary"}`}>{cta}<ArrowRight size={15} /></Link>
          </div>
        </div>
      </KineticSurface>
    );
  }

  return (
    <KineticSurface as="article" className="collection" stagger={index}>
      <div className="collection-head">
        <span className={`task-type${lottery ? " lottery" : ""}`}>
          {lottery ? <Ticket size={14} /> : <Link2 size={14} />}{taskKind(task.kind)}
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
        <span className="deadline" title="北京时间"><CalendarClock size={14} />{fmtDay(task.ends_at)} 截止</span>
        <Link href={target} className={`button button-${reason || own ? "ghost" : "primary"} button-sm`}>{cta}<ArrowRight size={14} /></Link>
      </div>
    </KineticSurface>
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
  const openSlots = current.reduce((sum, task) => sum + Math.max(0, task.capacity - task.accepted), 0);
  const priority = settings.priority_open && settings.priority_used < settings.priority_capacity
    && settings.price_cents > 0 && paymentConfigured();
  const priorityRemaining = Math.max(settings.priority_capacity - settings.priority_used, 0);

  return (
    <div className="collection-page stack">
      {!gated && <AutoRefresh seconds={30} />}

      {settings.announcement && (
        <div className="announcement">
          <span className="announcement-icon"><Megaphone size={14} /></span>
          <span>{settings.announcement}</span>
        </div>
      )}

      <GoogleOneShowcase>
        <div className="folio-kicker">
          <span className="folio-status-pill"><i />Linux DO 社区征集</span>
          <LiveClock />
        </div>

        <div className="folio-heading">
          <span className="folio-serif">Google One · Student Offer</span>
          <h1>
            <span className="folio-title-ink">链接征集</span>
            <span className="folio-title-dot" aria-hidden="true">.</span>
          </h1>
          <svg className="folio-brush" viewBox="0 0 210 12" fill="none" aria-hidden="true">
            <path d="M3 8.5C58 2.8 148 1.8 207 6.8" stroke="#EE6328" strokeWidth="4.2" strokeLinecap="round" />
          </svg>
          <p>公开征集、可复核抽签与 LDC 加急通道，提交的每条链接都经过加密妥善保存。</p>
        </div>

        <div className="folio-metrics">
          <div className="folio-metric">
            <span><i className="dot-blue" />开放征集</span>
            <strong>{gated ? "—" : current.length}</strong>
          </div>
          <div className="folio-metric">
            <span><i className="dot-green" />当前余量</span>
            <strong>{gated ? "—" : openSlots}</strong>
          </div>
          <div className="folio-metric">
            <span><i className="dot-warm" />加急名额</span>
            <strong>{priority ? priorityRemaining : 0}</strong>
          </div>
        </div>
      </GoogleOneShowcase>

      {gated ? (
        <section className="gated">
          <Image className="gated-icon" src="/icon.svg" alt="" width={34} height={34} unoptimized />
          <h2>登录后查看征集任务</h2>
          <Link className="button button-primary" href="/login">使用 Linux DO 登录 <ArrowRight size={16} /></Link>
        </section>
      ) : (
        <section className="plaza-board">
          <div className="plaza-board-head">
            <div className="plaza-section-label">
              <h2>{history ? "历史任务" : "当前开放"}</h2>
              <span className="plaza-count">{visible.length} 项</span>
            </div>
            <nav aria-label="征集状态" className="segments">
              <Link href="/" aria-current={!history ? "page" : undefined}>当前任务 <span>{current.length}</span></Link>
              <Link href="/?view=history" aria-current={history ? "page" : undefined}>历史任务 <span>{historyTasks.length}</span></Link>
            </nav>
          </div>

          {visible.length ? (
            <div className="grid collections">
              {visible.map((task, idx) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  user={user}
                  index={idx}
                  featured={idx === 0 && (visible.length === 1 || visible.length % 2 === 1)}
                />
              ))}
            </div>
          ) : (
            <div className="plaza-empty-band">
              <div className="plaza-empty-copy">
                <span className="plaza-empty-icon"><CalendarClock size={18} /></span>
                <div>
                  <strong>{history ? "暂无历史任务记录" : "当前暂无开放中的征集"}</strong>
                  <p>{history ? "已结束的普通征集与抽签任务会归档在这里。" : "新任务发布后会第一时间展示在这里；你也可以先查看往期记录或使用下方 LDC 加急通道。"}</p>
                </div>
              </div>
              <div className="row">
                {!history && historyTasks.length > 0 && (
                  <Link className="button button-ghost button-sm" href="/?view=history">查看 {historyTasks.length} 条历史任务<ArrowRight size={14} /></Link>
                )}
                {user?.role === "OWNER" && !user.banned && !history && (
                  <Link className="button button-primary button-sm" href="/admin/tasks?new=1#new-task">发布征集任务<ArrowRight size={14} /></Link>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      <Link className="priority-showcase" href="/priority">
        <img className="priority-showcase-bg" src="/visuals/priority-express.jpg" alt="" />
        <div className="priority-showcase-scrim" aria-hidden="true" />
        <div className="priority-showcase-main">
          <span className="priority-icon"><Zap size={21} /></span>
          <div className="priority-copy">
            <strong>LDC 加急通道</strong>
            <p>{priority ? `本轮剩余 ${priorityRemaining} 个名额 · 付款确认后进入优先队列` : priorityRemaining === 0 ? "本轮名额已满" : "暂未开放"}</p>
          </div>
        </div>
        <div className="priority-showcase-cta">
          {priority && <span className="priority-price">{money(settings.price_cents)}</span>}
          <span className="priority-arrow"><ArrowRight size={18} /></span>
        </div>
      </Link>
    </div>
  );
}
