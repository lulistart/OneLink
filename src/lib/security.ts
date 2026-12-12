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
  const [iv, tag, body] = text.split(".").map(v => Buffer.from(v, "base64url"));
  const cipher = createDecipheriv("aes-256-gcm", key("LINK_ENCRYPTION_KEY"), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(body), cipher.final()]).toString("utf8");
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
  if (!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(value)) throw new Error("请输入有效的 LDC 金额，最多两位小数");
  const [whole, decimal = ""] = value.split(".");
  const result = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  if (result <= 0) throw new Error("金额必须大于 0");
  return result;
}
export const amount = (value: number) => (value / 100).toFixed(2);
