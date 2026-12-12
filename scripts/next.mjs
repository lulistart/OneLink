/**
 * Next.js 启动包装器。
 *
 * 开发机上项目目录可能是一个目录联接（例如磁盘空间不足时把实体放到别的盘），
 * 此时 Node 的 cwd 仍是联接路径，而模块真实路径在另一处，Next 内部会把两者
 * 拼成非法路径（如 D:\proj\F:\real\.next\routes-manifest.json）。
 * 这里统一把工作目录切到真实路径，保证 dev / build / start 行为一致。
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

const command = process.argv[2];
const extra = process.argv.slice(3);
if (!command) {
  console.error("用法: node scripts/next.mjs <dev|build|start> [...args]");
  process.exit(1);
}

const dir = realpathSync(process.cwd());
const bin = path.join(dir, "node_modules", "next", "dist", "bin", "next");
const child = spawn(process.execPath, [bin, command, ...extra], {
  cwd: dir,
  stdio: "inherit",
  env: process.env
});
child.on("exit", code => process.exit(code ?? 0));
child.on("error", error => { console.error(error); process.exit(1); });
