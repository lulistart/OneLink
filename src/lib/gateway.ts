import { createHash } from "node:crypto";
import { amount, cents, equal } from "./security";
import { appUrl, production } from "./env";
import { BusinessError } from "./auth";

export type Merchant = { pid: string; key: string };
export type DistributionClient = { clientId: string; clientSecret: string };
export type GatewayOrder = { state: "PAID" | "UNKNOWN"; tradeNo?: string; orderNo?: string; amountCents?: number; pid?: string };
export function merchant(version = process.env.LDC_CONFIG_VERSION || "v1"): Merchant {
  if (version === (process.env.LDC_CONFIG_VERSION || "v1") && process.env.LDC_PID && process.env.LDC_KEY)
    return { pid: process.env.LDC_PID, key: process.env.LDC_KEY };
  let previous: Record<string, Merchant> = {};
  try { previous = JSON.parse(process.env.LDC_PREVIOUS_CONFIGS || "{}"); } catch { /* Configuration failure remains closed. */ }
  if (previous[version]?.pid && previous[version]?.key) return previous[version];
  throw new BusinessError("该订单的商户配置尚未就绪，请联系站长", 503);
}
export function sign(params: Record<string, string>, secret: string) {
  const text = Object.keys(params).filter(k => !["sign", "sign_type"].includes(k) && params[k] !== "")
    .sort().map(k => `${k}=${params[k]}`).join("&");
  return createHash("md5").update(text + secret).digest("hex");
}
export function verifySignature(params: Record<string, string>, secret: string) {
  return !!params.sign && (!params.sign_type || params.sign_type === "MD5") && equal(sign(params, secret), params.sign.toLowerCase());
}
const base = "https://credit.linux.do/epay";
const MAX_CALLBACK_URL_LENGTH = 100;

function callbackBaseUrl() {
  try {
    const root = new URL(`${appUrl().replace(/\/+$/, "")}/`);
    if (!(root.protocol === "https:" || root.protocol === "http:")
      || root.username || root.password || root.search || root.hash) throw new Error("invalid APP_URL");
    if (production && root.protocol !== "https:") throw new BusinessError("生产环境的 LDC 回调地址必须使用 HTTPS", 500);
    return root;
  } catch (error) {
    if (error instanceof BusinessError) throw error;
    throw new BusinessError("APP_URL 必须是有效的绝对站点地址", 500);
  }
}

function callbackUrl(path: string | URL) {
  const root = callbackBaseUrl();
  let url: URL;
  try {
    url = new URL(path, root);
  } catch {
    throw new BusinessError("LDC 回调地址必须是有效的 HTTP(S) URL", 500);
  }
  if (!(url.protocol === "https:" || url.protocol === "http:")
    || url.origin !== root.origin || url.username || url.password || url.hash) {
    throw new BusinessError("LDC 回调地址必须是有效的 HTTP(S) URL", 500);
  }
  if (production && url.protocol !== "https:") {
    throw new BusinessError("生产环境的 LDC 回调地址必须使用 HTTPS", 500);
  }
  const value = url.toString();
  if (value.length > MAX_CALLBACK_URL_LENGTH) {
    throw new BusinessError(`LDC 回调地址不能超过 ${MAX_CALLBACK_URL_LENGTH} 个字符`, 500);
  }
  return value;
}

export function checkoutFields(orderNo: string, value: number, config: Merchant) {
  const returnUrl = new URL("orders", callbackBaseUrl());
  returnUrl.searchParams.set("payment", orderNo);
  const params: Record<string, string> = {
    pid: config.pid, type: "epay", out_trade_no: orderNo, name: "OneLink 加急处理",
    money: amount(value), notify_url: callbackUrl("api/payments/notify"), return_url: callbackUrl(returnUrl.toString())
  };
  params.sign = sign(params, config.key); params.sign_type = "MD5";
  return { action: `${base}/pay/submit.php`, fields: params };
}
export function checkout(orderId: string) {
  return `${appUrl()}/api/orders/${encodeURIComponent(orderId)}/checkout`;
}
export async function queryGateway(orderNo: string, config: Merchant): Promise<GatewayOrder> {
  const url = new URL(`${base}/api.php`);
  url.search = new URLSearchParams({ act: "order", pid: config.pid, key: config.key, out_trade_no: orderNo }).toString();
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000), redirect: "error" });
  if (!response.ok) return { state: "UNKNOWN" };
  let data: Record<string, unknown>;
  try { data = await response.json(); } catch { return { state: "UNKNOWN" }; }
  if (Number(data.code) !== 1 || Number(data.status) !== 1 || String(data.type || "") !== "epay"
    || String(data.pid || "") !== config.pid
    || String(data.out_trade_no || "") !== orderNo
    || !String(data.trade_no || "")) return { state: "UNKNOWN" };
  let parsed: number;
  try { parsed = cents(String(data.money)); } catch { return { state: "UNKNOWN" }; }
  return {
    state: "PAID", tradeNo: String(data.trade_no), orderNo: String(data.out_trade_no),
    amountCents: parsed, pid: String(data.pid)
  };
}
export async function refundGateway(tradeNo: string, value: number, config: Merchant, orderNo?: string) {
  const fields: Record<string, string> = {
    pid: config.pid, key: config.key, trade_no: tradeNo, money: amount(value)
  };
  if (orderNo) fields.out_trade_no = orderNo;
  const response = await fetch(`${base}/api.php`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields)
  });
  if (!response.ok) return false;
  const data = await response.json();
  return Number(data.code) === 1;
}

export type DistributionResult = { state: "SUCCEEDED" | "UNKNOWN"; tradeNo?: string; requestNo?: string };

/** LDC 分账只发起一次。调用超时或响应不完整时由上层转 REVIEW，避免重复转账。 */
export async function distributeGateway(input: {
  recipientId: string; username: string; amountCents: number; requestNo: string;
}, config: DistributionClient): Promise<DistributionResult> {
  const response = await fetch("https://credit.linux.do/lpay/distribute", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: {
      authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      user_id: Number(input.recipientId), username: input.username,
      amount: amount(input.amountCents), out_trade_no: input.requestNo
    })
  });
  if (!response.ok) return { state: "UNKNOWN" };
  let data: Record<string, any>;
  try { data = await response.json(); } catch { return { state: "UNKNOWN" }; }
  const result = data?.data;
  if (!result || typeof result !== "object") return { state: "UNKNOWN", requestNo: input.requestNo };
  const tradeNo = String((result as Record<string, unknown>).trade_no || "");
  const returnedRequest = String((result as Record<string, unknown>).out_trade_no || "");
  if (Number(data?.code) !== 1 || !tradeNo || returnedRequest !== input.requestNo)
    return { state: "UNKNOWN" };
  return { state: "SUCCEEDED", tradeNo, requestNo: returnedRequest };
}
