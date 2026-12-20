import { expect, test } from "@playwright/test";

/**
 * 浏览器冒烟：本机 DEMO_MODE=true 时验证页面可渲染、演示登录可用、关键导航与入口正常。
 * 运行前先 npm run dev，且 .env.local 中 DEMO_MODE=true。
 */
test("首页渲染征集广场与导航", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "链接征集" })).toBeVisible();
  await expect(page.getByRole("link", { name: "任务广场" })).toBeVisible();
});

test("站长演示登录后可进入管理后台", async ({ page }) => {
  await page.goto("/login");
  const ownerButton = page.getByRole("button", { name: /站长身份登录/ });
  test.skip(!(await ownerButton.count()), "DEMO_MODE 未开启，跳过演示登录用例");
  await ownerButton.click();
  await page.waitForURL("**/admin");
  await expect(page.getByRole("heading", { name: "链接收件箱" })).toBeVisible();
  await expect(page.getByText("已付款加急", { exact: true })).toBeVisible();
});

test("普通用户演示登录后能进入我的提交页", async ({ page }) => {
  await page.goto("/login");
  const memberButton = page.getByRole("button", { name: /普通用户登录/ });
  test.skip(!(await memberButton.count()), "DEMO_MODE 未开启，跳过演示登录用例");
  await memberButton.click();
  await page.waitForURL(url => !url.pathname.startsWith("/login"));

  await page.goto("/mine");
  await expect(page.getByRole("heading", { name: "我的提交" })).toBeVisible();
  await expect(page.getByRole("link", { name: "提交加急" })).toBeVisible();
});

test("移动端布局可完成浏览与登录跳转", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Linux DO 登录|管理后台/ }).first()).toBeVisible();
  await page.goto("/priority");
  await expect(page).toHaveURL(/\/login|\/priority/);
});
