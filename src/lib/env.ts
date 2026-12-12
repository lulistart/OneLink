import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
config({ quiet: true });

import { setupProxy } from "./proxy";

// 必须在任何外部请求发生前启用（auth 的 token 交换、gateway 的查单/退款都依赖全局 fetch）。
setupProxy();

export const production = process.env.NODE_ENV === "production";
export const demoMode = () => !production && process.env.DEMO_MODE === "true";
export const appUrl = () => (process.env.APP_URL || "http://localhost:3108").replace(/\/$/, "");
export const oauthConfigured = () => !!(process.env.LINUXDO_CLIENT_ID && process.env.LINUXDO_CLIENT_SECRET);
export function ldcDistributionCredentials() {
  const clientId = process.env.LDC_DISTRIBUTE_CLIENT_ID || "";
  const clientSecret = process.env.LDC_DISTRIBUTE_CLIENT_SECRET || "";
  if (clientId || clientSecret) {
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }
  const fallbackId = process.env.LDC_PID || "";
  const fallbackSecret = process.env.LDC_KEY || "";
  return fallbackId && fallbackSecret ? { clientId: fallbackId, clientSecret: fallbackSecret } : null;
}

export const paymentConfigured = () => !!(
  process.env.LDC_PID && process.env.LDC_KEY && ldcDistributionCredentials() &&
  process.env.LDC_ADMIN_USER_ID && /^[0-9]+$/.test(process.env.LDC_ADMIN_USER_ID) &&
  process.env.LDC_ADMIN_USERNAME
);

export function key(name: string) {
  const value = process.env[name];
  if (!value || !/^[a-fA-F0-9]{64}$/.test(value)) throw new Error(`${name} must be 32 bytes encoded as hex`);
  return Buffer.from(value, "hex");
}
