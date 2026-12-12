/**
 * 经代理探测 Connect 端点连通性与 client_id 认可情况。
 * 用法：npx tsx scripts/probe-connect-net.ts
 */
import "../src/lib/env";
import { appUrl } from "../src/lib/env";

const id = process.env.LINUXDO_CLIENT_ID!;

async function probe(label: string, url: string, redirect: RequestRedirect = "follow") {
  try {
    const response = await fetch(url, { redirect, signal: AbortSignal.timeout(25000) });
    const text = (await response.text()).slice(0, 240).replace(/\s+/g, " ");
    console.log(`${label}: HTTP ${response.status}${response.headers.get("location") ? ` → ${response.headers.get("location")!.slice(0, 160)}` : ""}`);
    if (text) console.log(`  正文: ${text}`);
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    console.log(`${label}: 失败 ${cause?.code || ""} ${cause?.message || (error instanceof Error ? error.message : "")}`);
  }
}

async function main() {
  await probe("1. discovery", "https://connect.linux.do/.well-known/openid-configuration");
  const authorize = new URL("https://connect.linux.do/oauth2/authorize");
  authorize.search = new URLSearchParams({
    client_id: id, response_type: "code", redirect_uri: `${appUrl()}/api/auth/callback`, state: "probe"
  }).toString();
  await probe("2. authorize(手动重定向)", authorize.toString(), "manual");
  await probe("3. authorize(跟随重定向)", authorize.toString(), "follow");
  await probe("4. 无效 client_id 对照", `${authorize.origin}${authorize.pathname}?client_id=invalid-probe&response_type=code&redirect_uri=${encodeURIComponent(`${appUrl()}/api/auth/callback`)}&state=probe`, "manual");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
