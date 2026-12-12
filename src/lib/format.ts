export const TZ = "Asia/Shanghai";

export function fmtDate(value?: string | Date | null) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
  }).format(date);
}

export function fmtDay(value?: string | Date | null) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

export function fromNow(value?: string | Date | null) {
  if (!value) return "";
  const diff = new Date(value).getTime() - Date.now();
  const abs = Math.abs(diff);
  const units: [number, string][] = [[86400000, "天"], [3600000, "小时"], [60000, "分钟"]];
  for (const [ms, label] of units) {
    if (abs >= ms) return diff > 0 ? `${Math.floor(abs / ms)} ${label}后` : `${Math.floor(abs / ms)} ${label}前`;
  }
  return diff > 0 ? "即将开始" : "刚刚";
}

export const money = (cents: number) => `${((cents || 0) / 100).toFixed(2)} LDC`;
export const dateTimeLocal = (value: string) => {
  const date = new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
};

const SUBMISSION: Record<string, [string, string]> = {
  UNQUEUED: ["待入队", "muted"], QUEUED: ["待处理", "info"], PROCESSING: ["处理中", "accent"],
  NEEDS_INPUT: ["待补充", "warn"], SUCCEEDED: ["成功", "ok"], FAILED: ["失败", "danger"],
  WITHDRAWN: ["已撤回", "muted"], CANCELED: ["已取消", "muted"], NOT_SELECTED: ["未中签", "muted"]
};
const ENTRY: Record<string, [string, string]> = {
  ACTIVE: ["有效参与", "info"], WINNER: ["已中签", "ok"], NOT_SELECTED: ["未中签", "muted"],
  WITHDRAWN: ["已撤回", "muted"], CANCELED: ["已作废", "muted"]
};
const ORDER: Record<string, [string, string]> = {
  PENDING: ["待支付", "warn"], REVIEW: ["待核实", "warn"], PAID: ["已支付", "ok"], CLOSED: ["已关闭", "muted"],
  REFUND_PENDING: ["退款中", "accent"], REFUNDED: ["已退款", "muted"], REFUND_REVIEW: ["退款异常", "danger"]
};
const TASK: Record<string, [string, string]> = {
  DRAFT: ["草稿", "muted"], OPEN: ["开放中", "ok"], PAUSED: ["已暂停", "warn"], CLOSED: ["征集结束", "info"],
  COMPLETED: ["已完成", "muted"], CANCELED: ["已取消", "danger"]
};
const REFUND: Record<string, [string, string]> = {
  PENDING: ["待发起", "warn"], SENDING: ["退款中", "accent"], SUCCEEDED: ["已退款", "ok"], REVIEW: ["待核对", "danger"]
};

const pick = (map: Record<string, [string, string]>, key?: string | null): [string, string] => map[String(key || "")] || [String(key || "未知"), "muted"];
export const submissionLabel = (key?: string | null) => pick(SUBMISSION, key);
export const entryLabel = (key?: string | null) => pick(ENTRY, key);
export const orderLabel = (key?: string | null) => pick(ORDER, key);
export const taskLabel = (key?: string | null) => pick(TASK, key);
export const refundLabel = (key?: string | null) => pick(REFUND, key);

export const taskKind = (kind?: string) => (kind === "LOTTERY" ? "抽签征集" : "普通征集");
export const channel = (kind?: string) => (kind === "PRIORITY" ? "LDC 加急" : kind === "LOTTERY" ? "抽签参与" : "免费征集");
