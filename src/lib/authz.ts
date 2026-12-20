import type { User } from "./types";

/**
 * 纯业务权限判定与错误类型：不依赖 Next 运行时，
 * 便于后台 worker、脚本与集成测试直接复用同一套规则。
 */
export class BusinessError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function isActiveStaff(user: User | null | undefined): boolean {
  return Boolean(user && !user.banned && user.role !== "USER");
}

export function isActiveOwner(user: User | null | undefined): boolean {
  return Boolean(user && !user.banned && user.role === "OWNER");
}

export function requireUser(user: User | null): asserts user is User {
  if (!user) throw new BusinessError("请先使用 Linux DO 登录", 401);
}

export function requireCanSubmit(user: User | null): asserts user is User {
  requireUser(user);
  if (user.banned) throw new BusinessError("该账号已暂停新的提交，已有记录和订单仍可查看与处理", 403);
}

export function requireStaff(user: User | null): asserts user is User {
  requireCanSubmit(user);
  if (user.role === "USER") throw new BusinessError("此操作需要管理员权限", 403);
}

export function requireOwner(user: User | null): asserts user is User {
  requireCanSubmit(user);
  if (user.role !== "OWNER") throw new BusinessError("此操作需要站长权限", 403);
}
