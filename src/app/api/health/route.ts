import { query } from "@/lib/db";
import { demoMode, oauthConfigured, paymentConfigured } from "@/lib/env";
import { jsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    const [row] = await query("SELECT now() AS at,(SELECT count(*)::int FROM jobs WHERE done_at IS NULL) AS jobs");
    return jsonResponse({
      ok: true,
      database: "up",
      latencyMs: Date.now() - started,
      pendingJobs: row.jobs,
      oauth: oauthConfigured(),
      payment: paymentConfigured(),
      demo: demoMode(),
      at: row.at
    });
  } catch {
    return jsonResponse({ ok: false, database: "down" }, 503);
  }
}
