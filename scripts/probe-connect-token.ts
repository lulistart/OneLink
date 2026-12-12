/**
 * Connect token 端点鉴权方式探测：
 * A) HTTP Basic（当前实现）
 * B) client_id / client_secret 放表单体
 * C) 两者同时带
 * 用无效授权码请求，只要能返回 invalid_grant 就说明「客户端凭证有效 + 该鉴权方式可用」。
 * 用法：npx tsx scripts/probe-connect-token.ts
 */
import "../src/lib/env";
import { appUrl } from "../src/lib/env";

const id = process.env.LINUXDO_CLIENT_ID!;
const secret = process.env.LINUXDO_CLIENT_SECRET!;
const endpoint = "https://connect.linux.do/oauth2/token";
const redirect = `${appUrl()}/api/auth/callback`;

type Strategy = { name: string; build: () => { headers: Record<string, string>; body: URLSearchParams } };

const base = () => new URLSearchParams({
  grant_type: "authorization_code", code: "invalid-probe-code", redirect_uri: redirect
});

const strategies: Strategy[] = [
  {
    name: "A: HTTP Basic",
    build: () => ({
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
      body: base()
    })
  },
  {
    name: "B: body(client_id+client_secret)",
    build: () => {
      const body = base(); body.set("client_id", id); body.set("client_secret", secret);
      return { headers: { "content-type": "application/x-www-form-urlencoded" }, body };
    }
  },
  {
    name: "C: Basic + body",
    build: () => {
      const body = base(); body.set("client_id", id); body.set("client_secret", secret);
      return { headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` }, body };
    }
  }
];

async function main() {
  let usable: string[] = [];
  for (const strategy of strategies) {
    const { headers, body } = strategy.build();
    try {
      const response = await fetch(endpoint, { method: "POST", headers, body, signal: AbortSignal.timeout(20000) });
      const text = await response.text();
      const verdict = /invalid_client|unauthorized_client/i.test(text) ? "凭证被拒"
        : /invalid_grant|invalid_request|unsupported_grant_type/i.test(text) ? "凭证有效（授权码无效属预期）"
          : "无法判定";
      if (verdict.startsWith("凭证有效")) usable.push(strategy.name);
      console.log(`${strategy.name} → HTTP ${response.status} | ${verdict} | ${text.slice(0, 160)}`);
    } catch (error) {
      console.log(`${strategy.name} → 请求失败：${error instanceof Error ? error.message : error}`);
    }
  }
  console.log("");
  console.log(usable.length ? `可用鉴权方式：${usable.join(" / ")}` : "三种方式都不可用：请核对 Client Secret 是否与页面完全一致。");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
