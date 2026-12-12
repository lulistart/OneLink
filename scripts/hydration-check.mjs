/**
 * 浏览器端渲染检查：用干净的 Chromium（无扩展注入）打开各页面，
 * 收集 console 报错与未捕获异常，用于发现真正的 hydration 问题或客户端异常。
 * 用法：node scripts/hydration-check.mjs [baseUrl]
 */
import { chromium } from "@playwright/test";

const base = (process.argv[2] || process.env.APP_URL || "http://localhost:3108").replace(/\/$/, "");

/** 优先用本机安装的 Chrome（无需下载 Playwright 浏览器），失败再退回 Playwright 自带 chromium。 */
async function launch() {
  try {
    return await chromium.launch({ channel: "chrome" });
  } catch {
    return await chromium.launch();
  }
}

const browser = await launch();
const context = await browser.newContext();
const page = await context.newPage();

let issues = 0;
page.on("console", message => {
  const type = message.type();
  if (type !== "error" && type !== "warning") return;
  const text = message.text();
  issues++;
  console.log(`  [${type}] ${text.slice(0, 400)}`);
});
page.on("pageerror", error => {
  issues++;
  console.log(`  [pageerror] ${String(error.message).slice(0, 400)}`);
});

const publicPages = ["/", "/login", "/priority"];
const memberPages = ["/mine", "/orders", "/notifications", "/profile"];
const adminPages = ["/admin", "/admin/tasks", "/admin/queue", "/admin/orders", "/admin/users", "/admin/settings"];

async function visit(path, label) {
  console.log(`\n== ${label} ${path}`);
  const response = await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(600);
  console.log(`  HTTP ${response?.status()}`);
}

async function signIn(person) {
  await page.evaluate(async (who) => {
    await fetch("/api/auth/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "demo", person: who })
    });
  }, person);
}

// 任务详情页：取首页第一个任务链接
await page.goto(base, { waitUntil: "networkidle" });
const taskHref = await page.evaluate(() => {
  const link = Array.from(document.querySelectorAll('a[href^="/tasks/"]')).find(a => !a.getAttribute("href")?.includes("#"));
  return link?.getAttribute("href") || "";
});

for (const path of publicPages) await visit(path, "游客");
if (taskHref) await visit(taskHref, "游客");

await signIn("member");
for (const path of memberPages) await visit(path, "普通用户");

await signIn("owner");
for (const path of adminPages) await visit(path, "站长");

await browser.close();
console.log(`\n共发现 ${issues} 条 console 报错/警告。`);
process.exit(issues ? 1 : 0);
