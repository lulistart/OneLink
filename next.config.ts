import type { NextConfig } from "next";

const config: NextConfig = {
  // 生产容器构建时用 BUILD_STANDALONE=1 打开独立产物；本地开发保持 next start 可用。
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  poweredByHeader: false,
  experimental: { cpus: 1 },
  serverExternalPackages: ["pg"],
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        // Same-origin form POSTs need a real Origin header for CSRF checks.
        // Sensitive payment handoffs set no-referrer on their own response.
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
      ]
    }];
  }
};
export default config;
