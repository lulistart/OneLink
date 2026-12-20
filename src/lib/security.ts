import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { key } from "./env";
import { BusinessError } from "./authz";

export const token = (bytes = 32) => randomBytes(bytes).toString("hex");
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
export function equal(a: string, b: string) {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function encrypt(text: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("LINK_ENCRYPTION_KEY"), iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(b => b.toString("base64url")).join(".");
}
export function decrypt(text: string) {
  const parts = text.split(".");
  if (parts.length !== 3) throw new BusinessError("密文格式无效", 500);
  const [iv, tag, body] = parts.map(v => Buffer.from(v, "base64url"));
  if (iv.length !== 12 || tag.length !== 16) throw new BusinessError("密文校验参数无效", 500);
  const cipher = createDecipheriv("aes-256-gcm", key("LINK_ENCRYPTION_KEY"), iv, { authTagLength: 16 });
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(body), cipher.final()]).toString("utf8");
}
function parseDomainRule(entry: string) {
  const value = entry.trim();
  if (/^https:\/\//i.test(value)) {
    const rest = value.slice(8);
    const slash = rest.indexOf("/");
    const hostPart = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase().replace(/\.$/, "");
    const pathPart = slash === -1 ? "" : rest.slice(slash);
    const hostWildcard = hostPart.startsWith("*.");
    const host = domainToASCII(hostWildcard ? hostPart.slice(2) : hostPart);
    const pathRule = pathPart && pathPart !== "/" && pathPart !== "/*" ? pathPart : null;
    return { hostWildcard, host, pathRule };
  }
  const slash = value.indexOf("/");
  const hostPart = (slash === -1 ? value : value.slice(0, slash)).toLowerCase().replace(/\.$/, "");
  const pathPart = slash === -1 ? "" : value.slice(slash);
  const hostWildcard = hostPart.startsWith("*.");
  const host = domainToASCII(hostWildcard ? hostPart.slice(2) : hostPart);
  const pathRule = pathPart && pathPart !== "/" && pathPart !== "/*" ? pathPart : null;
  return { hostWildcard, host, pathRule };
}

export function normalizeDomainEntry(raw: string) {
  const value = raw.trim();
  if (!value || /[\s\u0000-\u001f\\]/.test(value)) {
    throw new BusinessError("请输入有效域名或链接规则，例如 services.sheerid.com 或 https://services.sheerid.com/verify/*");
  }
  if (value.includes("?") || value.includes("#")) {
    throw new BusinessError("请不要包含账号密码、端口、查询参数或片段");
  }

  let hostname = value;
  let rawPath = "";

  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
    if (!/^https:\/\//i.test(value)) throw new BusinessError("允许域名仅支持 HTTPS 地址");
    const rest = value.slice(8);
    const slash = rest.indexOf("/");
    const authority = slash === -1 ? rest : rest.slice(0, slash);
    rawPath = slash === -1 ? "" : rest.slice(slash);
    if (!authority || authority.includes("@") || authority.includes(":")) {
      throw new BusinessError("请不要包含账号密码、端口、查询参数或片段");
    }
    let url: URL;
    try { url = new URL(value); }
    catch { throw new BusinessError("请输入有效域名或链接规则，例如 https://services.sheerid.com/verify/*"); }
    if (url.username || url.password || url.port) {
      throw new BusinessError("请不要包含账号密码、端口、查询参数或片段");
    }
    hostname = authority;
  } else {
    if (value.includes("@") || value.includes(":")) {
      throw new BusinessError("请不要包含账号密码、端口、查询参数或片段");
    }
    const slash = value.indexOf("/");
    hostname = slash === -1 ? value : value.slice(0, slash);
    rawPath = slash === -1 ? "" : value.slice(slash);
  }

  if (/[\s\u0000-\u001f\\/?#@:]/.test(hostname)) {
    throw new BusinessError("请输入有效域名或链接规则，例如 services.sheerid.com 或 https://services.sheerid.com/verify/*");
  }

  const wildcard = hostname.startsWith("*.");
  if (hostname.includes("*") && !wildcard) {
    throw new BusinessError("通配符只能写在域名前缀或路径末尾，例如 *.example.com 或 https://services.sheerid.com/verify/*");
  }
  const ascii = domainToASCII((wildcard ? hostname.slice(2) : hostname).toLowerCase().replace(/\.$/, ""));
  const labels = ascii.split(".");
  const validLabels = labels.every(label => label.length > 0 && label.length <= 63
    && /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label));
  if (!ascii || ascii.length > 253 || !ascii.includes(".") || !validLabels
    || isIP(ascii) || ascii === "localhost" || ascii.endsWith(".localhost") || ascii.endsWith(".local")) {
    throw new BusinessError("不支持本机、内网或 IP 地址；请输入公开域名，例如 services.sheerid.com");
  }
  const normalizedHost = `${wildcard ? "*." : ""}${ascii}`;

  if (!rawPath || rawPath === "/" || rawPath === "/*") {
    return normalizedHost;
  }
  if (!rawPath.startsWith("/") || rawPath.includes("//") || /(^|\/)\.\.?($|\/)/.test(rawPath)) {
    throw new BusinessError("路径规则格式无效，例如 https://services.sheerid.com/verify/*");
  }
  if (rawPath.includes("*")) {
    if (rawPath.indexOf("*") !== rawPath.length - 1) {
      throw new BusinessError("路径通配符仅支持写在路径末尾，例如 https://services.sheerid.com/verify/*");
    }
  }
  return `https://${normalizedHost}${rawPath}`;
}

export function sampleLinkForRule(rule: string) {
  const parsed = parseDomainRule(rule);
  const host = parsed.hostWildcard ? `test.${parsed.host}` : parsed.host;
  const path = !parsed.pathRule
    ? "/"
    : parsed.pathRule.endsWith("*")
      ? `${parsed.pathRule.slice(0, -1)}sample`
      : parsed.pathRule;
  return `https://${host}${path}`;
}

export function validateLink(raw: string, domains: string[]) {
  if (raw.length > 8192) throw new BusinessError("链接最多支持 8192 个字符");
  if (raw !== raw.trim() || /[\u0000-\u0020\\]/.test(raw)) throw new BusinessError("链接中包含空格或无效字符");
  let url: URL;
  try { url = new URL(raw); } catch { throw new BusinessError("请输入完整有效的 HTTPS 链接"); }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443")
    throw new BusinessError("仅支持不含账号密码的 HTTPS 链接");
  if (isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") || host.endsWith(".local") || host.endsWith(".localhost"))
    throw new BusinessError("不支持本机、内网或 IP 地址链接");
  let decodedPath = url.pathname;
  try { decodedPath = decodeURIComponent(url.pathname); }
  catch { throw new BusinessError("链接路径编码无效"); }
  if (/(^|\/)\.\.($|\/)/.test(decodedPath)) {
    throw new BusinessError("链接路径包含无效的跳转片段");
  }
  const allowed = domains.some(entry => {
    const rule = parseDomainRule(entry);
    if (!rule.host) return false;
    const hostOk = rule.hostWildcard ? host.endsWith("." + rule.host) : host === rule.host;
    if (!hostOk) return false;
    if (!rule.pathRule) return true;
    if (rule.pathRule.endsWith("*")) {
      return url.pathname.startsWith(rule.pathRule.slice(0, -1));
    }
    return url.pathname === rule.pathRule;
  });
  if (!allowed) throw new BusinessError("链接域名或路径不在本次任务允许范围内");
  // Preserve signed paths, query ordering and fragments exactly as supplied.
  const suffix = raw.slice(raw.indexOf("://") + 3).replace(/^[^/?#]+/, "");
  const normalized = `https://${host}${suffix}`;
  return { raw, host, fingerprint: createHmac("sha256", key("LINK_FINGERPRINT_KEY")).update(normalized).digest("hex") };
}
export function drawWinners(seed: string, taskId: string, candidates: string[], count: number) {
  return candidates.map(code => ({
    code, score: createHmac("sha256", seed).update(`v1|${taskId}|${code}`, "utf8").digest("hex")
  })).sort((a, b) => a.score.localeCompare(b.score) || a.code.localeCompare(b.code)).slice(0, count).map(v => v.code);
}
export function cents(value: string) {
  if (!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(value)) throw new BusinessError("请输入有效的 LDC 金额，最多两位小数", 400);
  const [whole, decimal = ""] = value.split(".");
  const result = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  if (result <= 0) throw new BusinessError("金额必须大于 0", 400);
  return result;
}
export const amount = (value: number) => (value / 100).toFixed(2);
