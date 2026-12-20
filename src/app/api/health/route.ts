import { isActiveStaff, session } from "@/lib/auth";
import { query } from "@/lib/db";
import { demoMode, oauthConfigured, paymentConfigured } from "@/lib/env";
import { jsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    const [{ user }, [row]] = await Promise.all([
      session().catch(() => ({ user: null, csrf: "" })),
      query(`SELECT now() AS at,
        (SELECT count(*)::int FROM jobs WHERE done_at IS NULL) AS jobs,
        (SELECT last_seen_at FROM worker_heartbeats WHERE worker_name='primary') AS worker_last_seen_at,
        (SELECT extract(epoch FROM (now()-last_seen_at))::int FROM worker_heartbeats WHERE worker_name='primary') AS worker_age_seconds`)
    ]);
    const workerAgeSeconds = row.worker_age_seconds === null ? null : Number(row.worker_age_seconds);
    const workerStatus = workerAgeSeconds !== null && workerAgeSeconds <= 30 ? "up" : "stale";

    if (!isActiveStaff(user)) {
      return jsonResponse({
        ok: true,
        database: "up",
        worker: { status: workerStatus }
      });
    }

    return jsonResponse({
      ok: true,
      database: "up",
      latencyMs: Date.now() - started,
      pendingJobs: row.jobs,
      worker: {
        status: workerStatus,
        lastSeenAt: row.worker_last_seen_at,
        ageSeconds: workerAgeSeconds
      },
      oauth: oauthConfigured(),
      payment: paymentConfigured(),
      demo: demoMode(),
      at: row.at
    });
  } catch {
    return jsonResponse({ ok: false, database: "down" }, 503);
  }
}
