/**
 * 出网代理支持。
 *
 * Node 内置 fetch（undici）不会读取 HTTP_PROXY/HTTPS_PROXY，也不会使用 Windows 系统代理。
 * 开发机经常只能通过本地代理访问 connect.linux.do / credit.linux.do，
 * 因此当环境变量里显式配置了代理地址时，把全局 fetch 换成带 EnvHttpProxyAgent 的 undici fetch，
 * 原生支持 HTTP_PROXY / HTTPS_PROXY / NO_PROXY 与代理身份认证。
 *
 * 生产环境不配置代理变量时不会替换任何东西，走直连。
 */
import { EnvHttpProxyAgent, fetch as undiciFetch, setGlobalDispatcher } from "undici";

let applied = false;

export function setupProxy() {
  if (applied) return;
  const httpsProxy = process.env.HTTPS_PROXY || process.env.https_proxy || "";
  const httpProxy = process.env.HTTP_PROXY || process.env.http_proxy || "";
  const raw = httpsProxy || httpProxy;
  if (!raw) return;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("unsupported proxy protocol");
    }
    const noProxy = process.env.NO_PROXY || process.env.no_proxy || "localhost,127.0.0.1,::1";
    setGlobalDispatcher(new EnvHttpProxyAgent({
      httpProxy: httpProxy || undefined,
      httpsProxy: httpsProxy || httpProxy || undefined,
      noProxy
    }));
    // Node 内置 fetch 用的是内置 undici 实例，必须换成同一个实例上的 fetch 才会走上面的 dispatcher。
    globalThis.fetch = undiciFetch as unknown as typeof fetch;
    applied = true;
    console.log(`[proxy] 出网代理已启用：${parsed.host}`);
  } catch {
    console.error("[proxy] 代理地址格式无效，继续保持直连（已隐藏具体地址以防泄露凭据）");
  }
}

export const proxyEnabled = () => applied;
