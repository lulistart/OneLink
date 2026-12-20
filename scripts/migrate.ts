import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pool, transaction } from "../src/lib/db";

async function main() {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const applied = new Set(
    (await pool.query<{ filename: string }>("SELECT filename FROM schema_migrations")).rows.map(row => row.filename)
  );
  const dir = new URL("../db/", import.meta.url);
  const files = (await readdir(fileURLToPath(dir))).filter(name => name.endsWith(".sql")).sort();
  for (const file of files) {
    if (applied.has(file)) {
      console.log(`skipped ${file} (already applied)`);
      continue;
    }
    const sql = await readFile(new URL(file, dir), "utf8");
    await transaction(async db => {
      await db.query(sql);
      await db.query("INSERT INTO schema_migrations(filename) VALUES($1) ON CONFLICT DO NOTHING", [file]);
    });
    console.log(`applied ${file}`);
  }
  console.log("Database migration complete");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => pool.end());
