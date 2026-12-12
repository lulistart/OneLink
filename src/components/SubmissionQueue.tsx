import Link from "next/link";
import { fmtDate, submissionLabel } from "@/lib/format";
import { linkStatus } from "@/lib/workflow";
import type { User } from "@/lib/types";
import { Badge, Empty } from "./ui";
import { LinkCell, ResultButtons } from "./QueueActions";

export function SubmissionQueue({ rows, csrf, viewer, showTask = false }: {
  rows: Record<string, any>[]; csrf: string; viewer: User; showTask?: boolean;
}) {
  if (!rows.length) return <Empty>这里还没有链接，试试调整筛选条件。</Empty>;
  return (
    <div className="table-wrap">
      <table className="inbox-table">
        <thead><tr><th>提交者</th><th>链接{showTask ? " / 任务" : ""}</th><th>类型</th><th>状态</th><th>提交时间</th><th>操作</th></tr></thead>
        <tbody>{rows.map(row => {
          const status = String(row.status);
          const canResult = ["PROCESSING", "NEEDS_INPUT"].includes(status) && (viewer.role === "OWNER" || row.assigned_to === viewer.id);
          const priority = row.kind === "PRIORITY";
          return (
            <tr key={String(row.id)}>
              <td data-label="提交者"><strong className="table-name">{String(row.user_name)}</strong><div className="small muted">@{String(row.username)}</div></td>
              <td data-label={showTask ? "链接与任务" : "链接"} className="link-cell-td"><LinkCell submissionId={String(row.id)} host={String(row.host)} />
                {showTask ? <div className="small muted queue-task">{String(row.task_title || "独立加急提交")}</div> : null}</td>
              <td data-label="类型"><Badge label={priority ? "LDC 加急" : row.kind === "LOTTERY" ? "抽签" : "普通征集"} tone={priority ? "accent" : "muted"} /></td>
              <td data-label="状态"><Badge label={linkStatus({ kind: String(row.kind), status })} tone={submissionLabel(status)[1]} />
                {row.assigned_name && ["PROCESSING", "NEEDS_INPUT"].includes(status) ? <div className="small muted queue-task">{String(row.assigned_name)}</div> : null}</td>
              <td data-label="提交时间" className="small nowrap muted">{fmtDate(String(row.created_at))}</td>
              <td data-label="处理操作"><div className="table-actions">
                {status === "QUEUED" ? <ResultButtons submissionId={String(row.id)} csrf={csrf}
                  context={`${String(row.user_name)} · ${String(row.host)}`} priority={priority} action="quickResult" /> : null}
                {canResult ? <ResultButtons submissionId={String(row.id)} csrf={csrf} context={String(row.user_name) + " · " + String(row.host)} priority={priority} /> : null}
                <Link className="button button-ghost button-sm" href={"/admin/queue/" + row.id}>回复 / 详情</Link>
              </div></td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}
