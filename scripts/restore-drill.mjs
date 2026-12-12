/**
 * 备份恢复演练：解密 backups/*.dump.enc → pg_restore 到临时库 → 校验关键表行数。
 *
 * 用法：
 *   node scripts/restore-drill.mjs <backup.enc> [目标库]
 * 目标库需提前建好（或用 PG_ADMIN_USER / PG_ADMIN_PASSWORD 让脚本自建）：
 *   psql -U postgres -c "CREATE DATABASE onelink_restore OWNER onelink;"
 */
import { spawn } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const source = process.argv[2];
const targetDb = process.argv[3] || "onelink_restore";
if (!source) {
  console.error("用法: node scripts/restore-drill.mjs <backup.enc> [目标库]");
  process.exit(1);
}

const keyHex = process.env.BACKUP_ENCRYPTION_KEY;
if (!keyHex || !/^[a-fA-F0-9]{64}$/.test(keyHex)) {
  console.error("缺少 BACKUP_ENCRYPTION_KEY（32 字节 hex）");
  process.exit(1);
}

const encrypted = readFileSync(source);
const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), encrypted.subarray(0, 12));
decipher.setAuthTag(encrypted.subarray(12, 28));
const plain = Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
const dumpPath = path.join(path.dirname(source), "restore.dump");
writeFileSync(dumpPath, plain);
console.log(`解密完成：${source} → ${dumpPath}（${(plain.length / 1024).toFixed(1)} KiB）`);

const base = new URL(process.env.DATABASE_URL);
const bin = name => path.join(process.env.PG_BIN || "", process.platform === "win32" ? `${name}.exe` : name);
const conn = ["-h", base.hostname, "-p", base.port || "5432"];

function run(binary, argv, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, argv, { stdio: "inherit", env });
    child.on("error", reject);
    child.on("exit", code => (code === 0 ? resolve() : reject(new Error(`${path.basename(binary)} exited ${code}`))));
  });
}

const adminUser = process.env.PG_ADMIN_USER;
const adminEnv = { ...process.env };
if (adminUser && process.env.PG_ADMIN_PASSWORD) adminEnv.PGPASSWORD = process.env.PG_ADMIN_PASSWORD;

try {
  if (adminUser) {
    await run(bin("psql"), [...conn, "-U", adminUser, "-d", "postgres",
      "-c", `DROP DATABASE IF EXISTS ${targetDb};`,
      "-c", `CREATE DATABASE ${targetDb} OWNER ${decodeURIComponent(base.username)};`], adminEnv);
  } else {
    const appEnv = { ...process.env, PGPASSWORD: decodeURIComponent(base.password) };
    await run(bin("psql"), [...conn, "-U", decodeURIComponent(base.username), "-d", targetDb, "-c", "SELECT 1"], appEnv);
  }
  const appEnv = { ...process.env, PGPASSWORD: decodeURIComponent(base.password) };
  await run(bin("pg_restore"), [...conn, "-U", decodeURIComponent(base.username), "--no-owner", "--clean", "--if-exists",
    "-d", targetDb, dumpPath], appEnv);
  await run(bin("psql"), [...conn, "-U", decodeURIComponent(base.username), "-d", targetDb, "-c",
    "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM tasks) AS tasks, (SELECT count(*) FROM submissions) AS submissions, (SELECT count(*) FROM orders) AS orders;"], appEnv);
  console.log("恢复演练完成：请核对上面的行数与备份时生产数据一致。");
} finally {
  unlinkSync(dumpPath);
}
