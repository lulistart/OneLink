import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, CalendarClock, Link2, ShieldCheck, Ticket } from "lucide-react";
import { isUuid, session } from "@/lib/auth";
import { readSettings, readTask } from "@/lib/data";
import { fmtDate, submissionLabel, taskKind } from "@/lib/format";
import { linkStatus, taskAvailability } from "@/lib/workflow";
import { Badge, Card, Notice, Progress } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { AutoRefresh } from "@/components/RevealLink";
import { KineticSurface } from "@/components/KineticPrimitives";

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, csrf } = await session();
  if (!user && !(await readSettings()).guest_preview) redirect(`/login?returnTo=/tasks/${id}`);
  if (!isUuid(id)) notFound();
  const data = await readTask(id, user);
  if (!data) notFound();
  const { task, own, draw } = data;
  const { reason } = taskAvailability(task, user);
  const lottery = task.kind === "LOTTERY";
  const winners: string[] = draw?.winners ?? [];
  return (
    <div className="narrow stack">
      <AutoRefresh seconds={30} />
      <Link className="back-link" href="/"><ArrowLeft size={14} />返回链接征集</Link>
      <header className="page-head">
        <div>
          <span className="eyebrow">{lottery ? "LOTTERY ALLOCATION" : "STANDARD ALLOCATION"}</span>
          <h1>{task.title}</h1>
          <p className="row">
            <span className={`task-type${lottery ? " lottery" : ""}`}>
              {lottery ? <Ticket size={14} /> : <Link2 size={14} />}{taskKind(task.kind)}
            </span>
            <span className="deadline"><CalendarClock size={14} />{fmtDate(task.ends_at)} 截止（北京时间）</span>
          </p>
        </div>
        <div className="page-actions">
          {lottery && <Badge label={`抽取 ${task.winners_count} 人`} tone="info" />}
          {reason ? <Badge label={reason} tone="warn" /> : <span className="availability"><i />征集中</span>}
        </div>
      </header>
      {task.announcement && <Notice>{task.announcement}</Notice>}

      <div className="dossier-grid">
        <div className="stack">
          <KineticSurface as="section" className="task-brief stack">
            <span className="eyebrow">MISSION BRIEF</span>
            {task.description ? <p className="prose">{task.description}</p> : <p className="small muted">本任务未附加额外说明，按允许域名提交有效 HTTPS 链接即可。</p>}
            <Progress value={task.accepted} max={task.capacity} />
            <div className="row small muted">
              <span>允许域名：</span>
              {task.domains.map(domain => <code key={domain} className="badge badge-muted">{domain}</code>)}
            </div>
          </KineticSurface>

          {lottery && (
            <KineticSurface as="section" className="draw-block stack">
              <div className="row">
                <ShieldCheck size={17} />
                <h2>{draw ? `开奖结果 · ${winners.length} 人中签` : task.state === "CANCELED" ? "任务已取消" : "等待开奖"}</h2>
              </div>
              {draw && <div className="result-list">{winners.map(code => <code key={code}>{code}</code>)}</div>}
              <details className="disclosure">
                <summary>抽签公示与可复核校验数据</summary>
                <div className="stack small">
                  <p>开奖前公布的种子摘要：<code>{task.seed_commit}</code></p>
                  {draw && (
                    <>
                      <p>开奖时间：{fmtDate(draw.created_at)} · {draw.algorithm}</p>
                      <p>公开种子：<code>{draw.seed}</code></p>
                      <p>候选名单摘要：<code>{draw.snapshot_hash}</code></p>
                      <p>候选编号（{draw.candidates.length} 人）：{draw.candidates.join("、")}</p>
                      <p>按 HMAC-SHA256(公开种子, “v1|{id}|参与编号”) 的分值从小到大抽取。</p>
                    </>
                  )}
                </div>
              </details>
            </KineticSurface>
          )}
        </div>

        <div id="submit" className="stack">
          {own ? (
            <Card title="我的提交" actions={<Badge label={linkStatus({ kind: task.kind, status: own.status })} tone={submissionLabel(own.status)[1]} />}>
              {lottery && <p>参与编号 <code>{own.entry_code}</code>{own.entry_status === "WINNER" && " · 已中签"}</p>}
              <Link className="button button-primary" href={`/mine/${own.id}`}>查看提交与回复</Link>
            </Card>
          ) : reason ? (
            <Notice tone="warn">{reason}{task.cancel_reason && ` · ${task.cancel_reason}`}</Notice>
          ) : (
            <KineticSurface as="section" className="stack submit-panel">
              <span className="eyebrow">SUBMISSION TERMINAL</span>
              {lottery && <Notice>满额或截止后开奖，仅中签的链接由管理员处理。</Notice>}
              {user ? (
                <ActionForm
                  action="submit"
                  payload={{ taskId: task.id }}
                  csrf={csrf}
                  submitLabel={lottery ? "提交链接并参与抽签" : "提交链接"}
                  fields={[
                    { name: "link", label: "链接", required: true, placeholder: "https://", span: "full", help: `支持域名：${task.domains.join("、")}` },
                    { name: "note", label: "备注（可选）", as: "textarea", rows: 3, placeholder: "给管理员的补充说明" }
                  ]}
                  description="每人限一次，撤回后不能重新参与。"
                />
              ) : (
                <Link className="button button-primary" href={`/login?returnTo=/tasks/${id}`}>使用 Linux DO 登录</Link>
              )}
            </KineticSurface>
          )}
        </div>
      </div>
    </div>
  );
}
