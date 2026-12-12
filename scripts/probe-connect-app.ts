/**
 * Connect 应用可用性探测（不改任何数据）：
 * 1) 打印本地凭证的长度与字符（用于核对抄写错误，如 0/O、1/l、多余空格）；
 * 2) 请求 authorize 端点，看客户端是否被认可（无效 client 会直接报错，而不是跳登录页）。
 * 用法：npx tsx scripts/probe-connect-app.ts
 */
import "../src/lib/env";
import { appUrl } from "../src/lib/env";

const id = process.env.LINUXDO_CLIENT_ID || "";
const secret = process.env.LINUXDO_CLIENT_SECRET || "";

function describe(label: string, value: string) {
  const suspicious = /[\s"'`]/.test(value) ? " 含空白或引号（需要去掉）" : "";
  const chars = value.split("").map(ch => (/[0O]/.test(ch) ? "0/O?" : /[1lI]/.test(ch) ? "1/l/I?" : ch)).join("");
  console.log(`${label}: 长度=${value.length}${suspicious}`);
  console.log(`  逐字符: ${chars}`);
}

async function probeAuthorize() {
  const url = new URL("https://connect.linux.do/oauth2/authorize");
  url.search = new URLSearchParams({
    client_id: id, response_type: "code", redirect_uri: `${appUrl()}/api/auth/callback`, state: "probe"
  }).toString();
  try {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20000) });
    const location = response.headers.get("location") || "";
    const text = (await response.text()).slice(0, 300);
    console.log(`authorize：HTTP ${response.status}`);
    if (location) console.log(`  Location: ${location.slice(0, 200)}`);
    if (text) console.log(`  正文: ${text.replace(/\s+/g, " ")}`);
    if (response.status >= 400) console.log("  → 客户端不被认可：应用可能未审核通过，或 client_id 有误。");
    else if (/\/login|session/i.test(location)) console.log("  → 客户端已被认可，跳到了登录页（说明 client_id 有效，问题在 secret）。");
    else console.log("  → 需要人工判断上面的响应。");
  } catch (error) {
    console.log(`authorize：请求失败（${error instanceof Error ? error.message : error}）`);
  }
}

async function main() {
  describe("Client ID", id);
  describe("Client Secret", secret);
  console.log("");
  await probeAuthorize();
}

main().catch(error => { console.error(error); process.exitCode = 1; });
