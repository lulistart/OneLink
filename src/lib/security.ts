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
export function normalizeDomainEntry(raw: string) {
  const value = raw.trim();
  let hostname = value;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
    let url: URL;
    try { url = new URL(value); }
    catch { throw new BusinessError("请输入有效域名，例如 one.google.com 或 https://one.google.com/"); }
    if (url.protocol !== "https:") throw new BusinessError("允许域名仅支持 HTTPS 地址");
    if (url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash
      || value.includes("?") || value.includes("#")) {
      throw new BusinessError("请只填写域名，不要包含账号密码、端口、路径、查询参数或片段");
    }
    hostname = url.hostname;
  }
  if (/[\s\u0000-\u001f\\/?#@]/.test(hostname))
    throw new BusinessError("请只填写域名，例如 one.google.com；子域名可写 *.example.com");

  const wildcard = hostname.startsWith("*.");
  if (hostname.includes("*") && !wildcard)
    throw new BusinessError("通配符只能写在域名前缀，例如 *.example.com");
  const ascii = domainToASCII((wildcard ? hostname.slice(2) : hostname).toLowerCase().replace(/\.$/, ""));
  const labels = ascii.split(".");
  const validLabels = labels.every(label => label.length > 0 && label.length <= 63
    && /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(label));
  if (!ascii || ascii.length > 253 || !ascii.includes(".") || !validLabels
    || isIP(ascii) || ascii === "localhost" || ascii.endsWith(".localhost") || ascii.endsWith(".local")) {
    throw new BusinessError("不支持本机、内网或 IP 地址；请输入公开域名，例如 one.google.com");
  }
  return `${wildcard ? "*." : ""}${ascii}`;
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
  const allowed = domains.some(domain => {
    const wildcard = domain.startsWith("*.");
    const normalized = domainToASCII((wildcard ? domain.slice(2) : domain).toLowerCase());
    return wildcard ? host.endsWith("." + normalized) : host === normalized;
  });
  if (!allowed) throw new BusinessError("链接域名不在本次任务允许范围内");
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
