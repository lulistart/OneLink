import { spawn } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { key } from "../src/lib/env";

const KEEP_DAYS = Number(process.env.BACKUP_KEEP_DAYS || 14);
const dir = path.resolve(process.env.BACKUP_DIR || "backups");

function dump(target: string) {
  const bin = path.join(process.env.PG_BIN || "", process.platform === "win32" ? "pg_dump.exe" : "pg_dump");
  return new Promise<void>((resolve, reject) => {
    const child = spawn(bin, ["--format=custom", "--no-owner", "--file", target, process.env.DATABASE_URL || ""], { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("exit", code => (code === 0 ? resolve() : reject(new Error(`pg_dump exited with ${code}`))));
  });
}

function encrypt(body: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("BACKUP_ENCRYPTION_KEY"), iv);
  const data = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

async function prune() {
  const files = (await readdir(dir)).filter(name => name.endsWith(".dump.enc"));
  const cutoff = Date.now() - KEEP_DAYS * 86400_000;
  let removed = 0;
  for (const file of files) {
    const info = await stat(path.join(dir, file));
    if (info.mtimeMs < cutoff) { await rm(path.join(dir, file)); removed++; }
  }
  return removed;
}

async function main() {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  await mkdir(dir, { recursive: true });
  const raw = path.join(dir, `backup-${stamp}.dump`);
  const target = `${raw}.enc`;
  await dump(raw);
  const body = await readFile(raw);
  await writeFile(target, encrypt(body));
  await rm(raw);
  const removed = await prune();
  console.log(`backup written: ${target} (${(body.length / 1024).toFixed(1)} KiB encrypted), pruned ${removed}`);
  console.log("恢复：用同一把 BACKUP_ENCRYPTION_KEY 解密后执行 pg_restore；密钥与备份必须分开保存。");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
