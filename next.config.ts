import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "connect-src 'self'",
  "form-action 'self'"
].join("; ");

const config: NextConfig = {
  // 生产容器构建时用 BUILD_STANDALONE=1 打开独立产物；本地开发保持 next start 可用。
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  poweredByHeader: false,
  experimental: { cpus: 1 },
  serverExternalPackages: ["pg"],
  async headers() {
    const baseHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      // Same-origin form POSTs need a real Origin header for CSRF checks.
      // Sensitive payment handoffs set no-referrer on their own response.
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : [])
    ];
    return [
      { source: "/:path*", headers: baseHeaders },
      // Checkout handoff route sets its own stricter hash-based CSP with LDC form-action.
      { source: "/((?!api/orders/[^/]+/checkout).*)", headers: [{ key: "Content-Security-Policy", value: csp }] }
    ];
  }
};
export default config;
