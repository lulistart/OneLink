import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { BusinessError } from "./authz";

const FIELD_LABEL: Record<string, string> = {
  taskId: "任务", link: "链接", note: "备注", id: "记录", body: "说明", status: "状态", title: "标题",
  description: "说明", capacity: "人数上限", winners: "中奖人数", minTrust: "信任等级", domains: "允许域名",
  startsAt: "开始时间", endsAt: "截止时间", price: "价格", siteName: "站名", announcement: "公告", role: "角色"
};

export function zodMessage(error: ZodError) {
  const issue = error.issues[0];
  const field = String(issue.path[0] ?? "");
  const label = FIELD_LABEL[field] || field || "请求参数";
  if (issue.code === "too_small") return `${label}不能为空或小于允许值`;
  if (issue.code === "too_big") return `${label}超出允许长度或数值`;
  if (issue.code === "invalid_type") return `${label}格式无效`;
  return `${label}格式无效`;
}

export const noStore = { "cache-control": "no-store" } as const;

/**
 * 统一 JSON 响应：显式声明 charset。
 * 不声明时 Windows PowerShell 5.1 的 Invoke-RestMethod 会按 Latin-1 解码，
 * 中文读回来变成 Ã¦Â¯ 这类双重编码，再被写回库就固化了。
 */
export function jsonResponse(body: unknown, status = 200) {
  return new NextResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

export function errorResponse(error: unknown) {
  if (error instanceof BusinessError) return jsonResponse({ error: error.message }, error.status);
  if (error instanceof ZodError) return jsonResponse({ error: zodMessage(error) }, 400);
  const detail = error instanceof Error ? error.message : String(error);
  console.error("Unhandled request error:", detail);
  return jsonResponse({ error: "服务暂时不可用，请稍后重试" }, 500);
}
