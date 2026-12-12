/**
 * 探测 Connect 授权页在「经代理的真实 Chrome」里能否打开。
 * 用法：node scripts/probe-authorize.mjs "<authorize url>"
 */
import { chromium } from "@playwright/test";

const url = process.argv[2];
if (!url) {
  console.error("用法: node scripts/probe-authorize.mjs <authorize url>");
  process.exit(1);
}

async function attempt(label, options) {
  const browser = await chromium.launch({ channel: "chrome", headless: true, ...options });
  const page = await browser.newPage();
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    const title = await page.title().catch(() => "");
    const body = (await page.evaluate(() => document.body?.innerText?.slice(0, 300) || "")).replace(/\s+/g, " ");
    console.log(`\n[${label}] HTTP ${response?.status()} 最终地址=${page.url()}`);
    console.log(`  标题: ${title}`);
    console.log(`  正文: ${body}`);
  } catch (error) {
    console.log(`\n[${label}] 打开失败：${error.message.split("\n")[0]}`);
  } finally {
    await browser.close();
  }
}

await attempt("经代理 127.0.0.1:1080", { proxy: { server: "http://127.0.0.1:1080" } });
await attempt("直连（模拟你的浏览器当前状态）", {});
