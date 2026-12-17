import { expect, test, type Page } from "@playwright/test";
import { ask, deleteConversations } from "./helpers";

const KEY = "sk-e2e-visitor-0123456789";
const key = (page: Page) => page.getByRole("textbox", { name: /API key/ });

test("a key is checked, saved in the browser, sent with questions and removed", async ({ page }) => {
  await page.goto("/api-key");
  await key(page).fill("短");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("不像一个 API key");
  await expect(key(page)).toBeFocused();

  await key(page).fill(KEY);
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("已保存在这个浏览器里")).toBeVisible();
  // Only the end is shown again.
  await expect(page.getByText(`…${KEY.slice(-4)}`)).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(KEY);

  await page.getByRole("link", { name: "开始提问" }).click();
  const request = page.waitForRequest((r) => r.url().endsWith("/api/v1/chat"));
  await ask(page, "对方收了定金却把房子卖给别人，我能要求什么赔偿？");
  expect((await request).headers()["x-llm-api-key"]).toBe(KEY);
  await deleteConversations(page);

  await page.goto("/api-key");
  await page.getByRole("button", { name: "删除已保存的 key" }).click();
  await expect(page.getByText("已从这个浏览器删除")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("llm-api-key"))).toBeNull();
});

test("without a server key, asking waits for the visitor's key", async ({ page }) => {
  await page.route("**/api/v1/model", (route) =>
    route.fulfill({ json: { model: "deepseek-flash", host: "api.deepseek.com", keyRequired: true } }),
  );
  await page.goto("/");
  await page.getByLabel("你的问题").fill("违约金太高怎么办？");
  await expect(page.getByRole("button", { name: "发送" })).toBeDisabled();

  await page.getByRole("link", { name: "填写你自己的 API key" }).click();
  await expect(page.getByRole("link", { name: "去 DeepSeek 创建 key" })).toBeVisible();
  await key(page).fill(KEY);
  await page.getByRole("button", { name: "保存" }).click();
  await page.getByRole("link", { name: "开始提问" }).click();
  await page.getByLabel("你的问题").fill("违约金太高怎么办？");
  await expect(page.getByRole("button", { name: "发送" })).toBeEnabled();
});

test("a rejected key leads to the page where it can be changed", async ({ page }) => {
  await page.route("**/api/v1/chat", (route) =>
    route.fulfill({ status: 400, json: { error: { code: "api_key_invalid", message: "API key 的格式不正确，请重新填写。" } } }),
  );
  await page.goto("/");
  await page.getByLabel("你的问题").fill("违约金太高怎么办？");
  await page.getByLabel("你的问题").press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("格式不正确");
  await page.getByRole("link", { name: "填写 API key", exact: true }).click();
  await expect(page).toHaveURL(/\/api-key$/);
});
