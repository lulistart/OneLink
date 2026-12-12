/**
 * Connect 凭证与出网自检（不产生登录）：
 * 1) 用无效授权码请求 token 端点，区分「客户端凭证无效」与「授权码无效」；
 * 2) 请求用户端点确认 Bearer 校验行为。
 * 用法：npx tsx scripts/check-connect.ts
 */
import "./../src/lib/env";
import { appUrl } from "../src/lib/env";

const id = process.env.LINUXDO_CLIENT_ID;
const secret = process.env.LINUXDO_CLIENT_SECRET;

if (!id || !secret) {
  console.error("缺少 LINUXDO_CLIENT_ID / LINUXDO_CLIENT_SECRET");
  process.exit(1);
}

const basic = Buffer.from(`${id}:${secret}`).toString("base64");

async function tokenProbe() {
  try {
    const response = await fetch("https://connect.linux.do/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "invalid-probe-code",
        redirect_uri: `${appUrl()}/api/auth/callback`
      }),
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    console.log(`token 端点：HTTP ${response.status} ${text.slice(0, 300)}`);
    if (/invalid_client|unauthorized_client/i.test(text)) {
      console.log("→ 结论：Client ID 或 Secret 不被接受，需要重新核对。");
      return false;
    }
    if (/invalid_grant|invalid_request|unsupported_grant_type/i.test(text)) {
      console.log("→ 结论：客户端凭证有效，只是授权码无效（预期结果）。");
      return true;
    }
    console.log("→ 结论：返回内容无法判定，请人工查看上面的响应。");
    return false;
  } catch (error) {
    console.log(`token 端点：请求失败（${error instanceof Error ? error.message : error}）——检查代理或网络。`);
    return false;
  }
}

async function userProbe() {
  try {
    const response = await fetch("https://connect.linux.do/api/user", {
      headers: { authorization: "Bearer invalid-probe-token" },
      signal: AbortSignal.timeout(20000)
    });
    console.log(`用户端点：HTTP ${response.status}（无效令牌应返回 401/403）`);
  } catch (error) {
    console.log(`用户端点：请求失败（${error instanceof Error ? error.message : error}）`);
  }
}

async function main() {
  const ok = await tokenProbe();
  await userProbe();
  process.exit(ok ? 0 : 1);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
