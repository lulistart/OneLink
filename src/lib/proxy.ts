/**
 * 出网代理支持。
 *
 * Node 内置 fetch（undici）不会读取 HTTP_PROXY/HTTPS_PROXY，也不会使用 Windows 系统代理。
 * 开发机经常只能通过本地代理访问 connect.linux.do / credit.linux.do，
 * 因此当环境变量里显式配置了代理地址时，把全局 fetch 换成带 ProxyAgent 的 undici fetch。
 *
 * 生产环境不配置代理变量时不会替换任何东西，走直连。
 */
import { fetch as undiciFetch, ProxyAgent, setGlobalDispatcher } from "undici";

let applied = false;

export function setupProxy() {
  if (applied) return;
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!raw) return;
  try {
    const url = new URL(raw);
    setGlobalDispatcher(new ProxyAgent({ uri: `${url.protocol}//${url.host}` }));
    // Node 内置 fetch 用的是内置 undici 实例，必须换成同一个实例上的 fetch 才会走上面的 dispatcher。
    globalThis.fetch = undiciFetch as unknown as typeof fetch;
    applied = true;
    console.log(`[proxy] 出网代理已启用：${url.host}`);
  } catch {
    console.error(`[proxy] 代理地址无效，继续保持直连：${raw}`);
  }
}

export const proxyEnabled = () => applied;
