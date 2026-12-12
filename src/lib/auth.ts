import { cookies } from "next/headers";
import { query, transaction } from "./db";
import { sha256, token, equal } from "./security";
import { appUrl, demoMode, production } from "./env";
import { BusinessError } from "./authz";
import type { User } from "./types";

export { BusinessError, requireUser, requireStaff, requireOwner } from "./authz";

function safeLocalReturnTo(returnTo: string) {
  return returnTo.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\") ? returnTo : "/";
}

export function loginDestination(user: Pick<User, "role" | "banned">, returnTo: string) {
  const safeReturnTo = safeLocalReturnTo(returnTo);
  if (user.banned) return "/";
  const isAdminPath = safeReturnTo === "/admin" || safeReturnTo.startsWith("/admin/")
    || safeReturnTo.startsWith("/admin?") || safeReturnTo.startsWith("/admin#");
  return user.role !== "USER" && !isAdminPath ? "/admin" : safeReturnTo;
}

export async function session() {
  const cookie = (await cookies()).get("onelink_session")?.value;
  if (!cookie) return { user: null, csrf: "" } as { user: User | null; csrf: string };
  const [row] = await query(`SELECT u.*,s.csrf FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE token_hash=$1 AND expires_at>now()`, [sha256(cookie)]);
  if (!row) return { user: null, csrf: "" };
  const { csrf, ...user } = row;
  return { user: user as User, csrf: csrf as string };
}
export async function createSession(userId: string) {
  const value = token(); const csrf = token();
  await query("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES($1,$2,$3,now()+interval '7 days')", [sha256(value), userId, csrf]);
  (await cookies()).set("onelink_session", value, { httpOnly: true, secure: production, sameSite: "lax", path: "/", maxAge: 604800 });
}
export async function logout() {
  const store = await cookies(); const value = store.get("onelink_session")?.value;
  if (value) await query("DELETE FROM sessions WHERE token_hash=$1", [sha256(value)]);
  store.delete("onelink_session");
}
const localOriginHosts = new Set(["localhost", "127.0.0.1", "::1"]);
export function checkOrigin(request: Request) {
  const origin = request.headers.get("origin") || "";
  const configuredOrigin = appUrl();
  if (origin === configuredOrigin) return;

  if (!production && origin) {
    try {
      const requestOrigin = new URL(origin);
      const expectedOrigin = new URL(configuredOrigin);
      const host = (value: string) => value.toLowerCase().replace(/^\[|\]$/g, "");
      const isCanonicalOrigin = (value: string, parsed: URL) => parsed.origin === value;
      const aliasesAreLocal = localOriginHosts.has(host(requestOrigin.hostname))
        && localOriginHosts.has(host(expectedOrigin.hostname));
      const sameProtocolAndPort = requestOrigin.protocol === expectedOrigin.protocol
        && requestOrigin.port === expectedOrigin.port;
      if (isCanonicalOrigin(origin, requestOrigin)
        && isCanonicalOrigin(configuredOrigin, expectedOrigin)
        && aliasesAreLocal
        && sameProtocolAndPort) return;
    } catch {
      // Invalid Origin headers fall through to the same rejection as mismatched origins.
    }
  }

  throw new BusinessError("请求来源校验失败，请刷新页面", 403);
}
export function checkCsrf(request: Request, csrf: string, submittedToken = request.headers.get("x-csrf-token") || "") {
  checkOrigin(request);
  if (!csrf || !equal(submittedToken, csrf)) throw new BusinessError("会话校验已失效，请刷新页面", 403);
}
export async function rateLimit(bucket: string, max = 30, seconds = 60) {
  const [row] = await query(`INSERT INTO rate_limits(bucket,hits,reset_at) VALUES($1,1,now()+$2*interval '1 second')
    ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN rate_limits.reset_at<now() THEN 1 ELSE rate_limits.hits+1 END,
    reset_at=CASE WHEN rate_limits.reset_at<now() THEN excluded.reset_at ELSE rate_limits.reset_at END RETURNING hits`, [bucket, seconds]);
  if (row.hits > max) throw new BusinessError("操作较频繁，请稍后重试", 429);
}
export async function demoSignIn(person: string) {
  if (!demoMode() || !["localhost", "127.0.0.1"].includes(new URL(appUrl()).hostname)) throw new BusinessError("本地体验入口未开启", 404);
  const account = person === "owner" ? "demo-owner" : "demo-member";
  const [user] = await query("SELECT id FROM users WHERE linuxdo_id=$1", [account]);
  if (!user) throw new BusinessError("请先运行演示数据初始化命令");
  await createSession(user.id);
}
export async function beginOAuth(returnTo: string) {
  if (!process.env.LINUXDO_CLIENT_ID || !process.env.LINUXDO_CLIENT_SECRET) throw new BusinessError("站长尚未配置 Linux DO 登录", 503);
  const state = token(); const browser = token();
  const safeReturn = safeLocalReturnTo(returnTo);
  await query("INSERT INTO oauth_states VALUES($1,$2,$3,now()+interval '10 minutes')", [sha256(state), sha256(browser), safeReturn]);
  (await cookies()).set("onelink_oauth", browser, { httpOnly: true, secure: production, sameSite: "lax", path: "/", maxAge: 600 });
  const url = new URL("https://connect.linux.do/oauth2/authorize");
  url.search = new URLSearchParams({ client_id: process.env.LINUXDO_CLIENT_ID, response_type: "code", redirect_uri: `${appUrl()}/api/auth/callback`, state }).toString();
  return url.toString();
}
/** 头像字段兼容 avatar_url 与 Discourse 风格的 avatar_template（相对路径 + {size} 占位）。 */
function avatarOf(profile: Record<string, unknown>) {
  const raw = typeof profile.avatar_url === "string" && profile.avatar_url
    ? profile.avatar_url
    : typeof profile.avatar_template === "string" ? profile.avatar_template : "";
  if (!raw) return "";
  const sized = raw.replace("{size}", "96");
  try {
    const url = new URL(sized.startsWith("/") ? `https://linux.do${sized}` : sized);
    return url.protocol === "https:" ? url.toString() : "";
  } catch { return ""; }
}

export async function finishOAuth(code: string, state: string) {
  const store = await cookies(); const browser = store.get("onelink_oauth")?.value;
  store.delete("onelink_oauth");
  if (!browser || !code || !state) throw new BusinessError("授权校验失败，请重新登录");
  const [saved] = await query("DELETE FROM oauth_states WHERE token_hash=$1 AND browser_hash=$2 AND expires_at>now() RETURNING return_to", [sha256(state), sha256(browser)]);
  if (!saved) throw new BusinessError("授权已过期或已使用，请重新登录");
  const response = await fetch("https://connect.linux.do/oauth2/token", {
    method: "POST", signal: AbortSignal.timeout(20000),
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${process.env.LINUXDO_CLIENT_ID}:${process.env.LINUXDO_CLIENT_SECRET}`).toString("base64") },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: `${appUrl()}/api/auth/callback` })
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({} as Record<string, unknown>));
    const reason = String((detail as { error?: string }).error || "");
    if (reason === "invalid_client") {
      console.error("Connect token 交换失败：client_id / client_secret 不被接受");
      throw new BusinessError("站长配置的 Linux DO 应用凭证无效，请联系站长处理", 503);
    }
    throw new BusinessError(reason === "invalid_grant" ? "授权码已失效，请重新登录" : "Linux DO 授权失败，请重新尝试");
  }
  const data = await response.json();
  if (typeof data.access_token !== "string") throw new BusinessError("授权响应不完整");
  const profileResponse = await fetch("https://connect.linux.do/api/user", { signal: AbortSignal.timeout(20000), headers: { authorization: `Bearer ${data.access_token}` } });
  if (!profileResponse.ok) throw new BusinessError("暂时无法读取 Linux DO 用户资料");
  const profile = await profileResponse.json();
  if (!profile.id || typeof profile.username !== "string" || profile.active === false) throw new BusinessError("账号资料不完整或账号尚未激活");
  const owners = (process.env.ADMIN_LINUXDO_IDS || "").split(",").map(v => v.trim());
  const owner = owners.includes(String(profile.id));
  const savedUser = await transaction(async db => {
    const [user] = await query(`INSERT INTO users(linuxdo_id,username,name,avatar,trust_level,role) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(linuxdo_id) DO UPDATE SET username=excluded.username,name=excluded.name,avatar=excluded.avatar,
      trust_level=excluded.trust_level,role=CASE WHEN $6='OWNER' THEN 'OWNER' ELSE users.role END RETURNING id,banned,role`,
    [String(profile.id), String(profile.username).slice(0, 100), String(profile.name || profile.username).slice(0, 100),
      avatarOf(profile), Math.max(0, Math.min(4, Number(profile.trust_level) || 0)), owner ? "OWNER" : "USER"], db);
    return { id: user.id as string, banned: Boolean(user.banned), role: user.role as User["role"] };
  });
  await createSession(savedUser.id);
  return loginDestination(savedUser, saved.return_to as string);
}
