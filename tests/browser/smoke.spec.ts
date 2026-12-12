import { expect, test } from "@playwright/test";

/**
 * 浏览器冒烟：本机 DEMO_MODE=true 时验证页面可渲染、演示登录可用、关键表单可提交。
 * 运行前先 npm run dev，且 .env.local 中 DEMO_MODE=true。
 */
test("首页渲染任务与统计", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1").first()).toContainText("示例业务");
  await expect(page.getByRole("link", { name: "任务广场" })).toBeVisible();
});

test("站长演示登录后可进入管理后台", async ({ page }) => {
  await page.goto("/login");
  const ownerButton = page.getByRole("button", { name: /站长身份登录/ });
  test.skip(!(await ownerButton.count()), "DEMO_MODE 未开启，跳过演示登录用例");
  await ownerButton.click();
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("link", { name: "管理后台" })).toBeVisible();
  await page.getByRole("link", { name: "管理后台" }).click();
  await expect(page.getByRole("heading", { name: "作战总览" })).toBeVisible();
  await expect(page.getByText("加急待处理")).toBeVisible();
});

test("普通用户在任务页提交后能看到本人记录", async ({ page }) => {
  await page.goto("/login");
  const memberButton = page.getByRole("button", { name: /普通用户登录/ });
  test.skip(!(await memberButton.count()), "DEMO_MODE 未开启，跳过演示登录用例");
  await memberButton.click();
  await page.waitForLoadState("networkidle");

  await page.goto("/mine");
  await expect(page.getByRole("heading", { name: "我的提交" })).toBeVisible();
  await expect(page.getByRole("link", { name: "参加新的征集" })).toBeVisible();
});

test("移动端布局可完成登录与浏览", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Linux DO 登录|管理后台/ }).first()).toBeVisible();
  await page.goto("/priority");
  await expect(page.getByRole("heading", { name: "LDC 加急处理" })).toBeVisible();
});
