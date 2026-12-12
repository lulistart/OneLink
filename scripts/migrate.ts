import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pool } from "../src/lib/db";

async function main() {
  const dir = new URL("../db/", import.meta.url);
  const files = (await readdir(fileURLToPath(dir))).filter(name => name.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, dir), "utf8");
    await pool.query(sql);
    console.log(`applied ${file}`);
  }
  console.log("Database migration complete");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => pool.end());
