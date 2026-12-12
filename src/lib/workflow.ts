export function canEditLink(
  submission: { kind: string; status: string; entry_status?: string },
  task: { state: string; ends_at: string | Date } | null
) {
  if (submission.kind === "PRIORITY" || !["QUEUED", "UNQUEUED"].includes(submission.status)) return false;
  if (submission.kind === "LOTTERY" && submission.entry_status !== "WINNER") {
    return !!task && task.state === "OPEN" && new Date(task.ends_at).getTime() > Date.now();
  }
  return !task || task.state !== "CANCELED";
}

export function linkStatus(row: { kind: string; status: string }): string {
  if (row.status === "UNQUEUED") return row.kind === "LOTTERY" ? "等待抽签" : "等待付款";
  return ({ QUEUED: "待处理", PROCESSING: "处理中", NEEDS_INPUT: "待补充", SUCCEEDED: "成功", FAILED: "失败",
    NOT_SELECTED: "未中签", WITHDRAWN: "已撤回", CANCELED: "已取消" } as Record<string, string>)[row.status] || row.status;
}
import type { Task, User } from "./types";

export function taskAvailability(task: Task, user: User | null, now = Date.now()) {
  const ended = ["CLOSED", "COMPLETED", "CANCELED"].includes(task.state)
    || task.accepted >= task.capacity || new Date(task.ends_at).getTime() <= now;
  let reason = "";
  if (task.state === "CANCELED") reason = "已取消";
  else if (task.state === "DRAFT") reason = "尚未发布";
  else if (task.accepted >= task.capacity) reason = "名额已满";
  else if (ended) reason = "已截止";
  else if (task.state === "PAUSED") reason = "已暂停";
  else if (new Date(task.starts_at).getTime() > now) reason = "尚未开始";
  else if (user?.banned) reason = "当前账号已暂停提交";
  else if (user && user.trust_level < task.min_trust) reason = `需 Linux DO 等级 TL${task.min_trust} 及以上`;
  return { ended, reason };
}

