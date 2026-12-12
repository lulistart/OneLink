/**
 * 文本编码体检：扫描库里被双重编码（mojibake）污染的字段。
 * UTF-8 被当作 Latin-1 再编码一次时会出现 Ã / Â / â€ / ï¼ 等特征。
 * 用法：npx tsx scripts/check-text.ts [--fix]
 */
import "../src/lib/env";
import { query } from "../src/lib/db";

const MOJIBAKE = /Ã|Â|â€|ï¼|ã€|\uFFFD/;
const DEFAULT_ANNOUNCEMENT = "每一次提交，都值得被认真处理。";

type Probe = { table: string; column: string; id: string; value: string };
const probes = [
  { table: "settings", column: "site_name", id: "1" },
  { table: "settings", column: "announcement", id: "1" },
  { table: "tasks", column: "title", id: "id" },
  { table: "tasks", column: "description", id: "id" },
  { table: "tasks", column: "announcement", id: "id" },
  { table: "tasks", column: "cancel_reason", id: "id" },
  { table: "submissions", column: "note", id: "id" },
  { table: "submission_events", column: "body", id: "id" },
  { table: "notifications", column: "title", id: "id" },
  { table: "notifications", column: "body", id: "id" },
  { table: "audit", column: "action", id: "id" }
];

async function main() {
  const fix = process.argv.includes("--fix");
  let hits = 0;
  for (const probe of probes) {
    const rows = await query<{ id: string; value: string | null }>(
      `SELECT ${probe.id === "id" ? "id::text" : "id::text"} AS id, ${probe.column} AS value
       FROM ${probe.table} WHERE ${probe.column} ~ 'Ã|Â|â€|ï¼|ã€' LIMIT 20`);
    for (const row of rows) {
      hits++;
      console.log(`[污染] ${probe.table}.${probe.column} id=${row.id}：${String(row.value).slice(0, 120)}`);
    }
  }
  if (!hits) console.log("未发现 mojibake 字段 ✓");

  const [settings] = await query<{ announcement: string; site_name: string }>("SELECT announcement,site_name FROM settings WHERE id=1");
  const broken = !settings?.announcement || MOJIBAKE.test(settings.announcement);
  console.log(`\nsettings.site_name = ${settings?.site_name}`);
  console.log(`settings.announcement = ${settings?.announcement}`);
  if (broken && fix) {
    await query("UPDATE settings SET announcement=$1 WHERE id=1", [DEFAULT_ANNOUNCEMENT]);
    console.log(`\n已把 announcement 恢复为默认文案：${DEFAULT_ANNOUNCEMENT}`);
  } else if (broken) {
    console.log("\n公告为空或含乱码，加 --fix 可恢复为默认文案。");
  }
}

main()
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(async () => { const { pool } = await import("../src/lib/db"); await pool.end(); });
