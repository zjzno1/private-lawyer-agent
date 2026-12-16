import { expect, test } from "@playwright/test";
import { ask, deleteConversations } from "./helpers";

const QUESTION = "对方收了定金却把房子卖给别人，我能要求什么赔偿？";

test.afterEach(async ({ page }) => {
  await deleteConversations(page);
});

test("the panel lists the cited statutes of an answer and opens them in it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await ask(page, QUESTION);
  const toggle = page.getByRole("button", { name: "1 条法条" });
  await toggle.click();
  const panel = page.getByRole("complementary", { name: /引用的法条/ });
  const citation = page.locator("li[aria-busy=false] details").filter({ has: page.locator("q") }).first();
  await expect(citation).not.toHaveAttribute("open");
  await panel.getByRole("listitem").getByRole("button").first().click();
  await expect(citation).toHaveAttribute("open");
  await expect(citation.locator("summary")).toBeFocused();
  await expect(citation.locator("mark")).toBeInViewport();

  await toggle.click();
  await expect(panel).toHaveCount(0);
  await toggle.click();
  await page.getByRole("button", { name: "开启新对话" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByLabel("你的问题")).toBeFocused();
});

test("the sidebar lists a new conversation, finds it by title and deletes it after asking", async ({ page }) => {
  await page.goto("/");
  const history = page.getByRole("navigation", { name: "历史对话" });
  await expect(history.getByText(/还没有对话/)).toBeVisible();
  await ask(page, QUESTION);
  const item = history.getByRole("link", { name: /对方收了定金/ });
  await expect(item).toHaveAttribute("aria-current", "page");
  await expect(history.getByRole("heading", { name: "今天" })).toBeVisible();

  await page.getByRole("button", { name: "搜索对话" }).click();
  const search = page.getByLabel("按标题搜索对话");
  await search.fill("不存在");
  await expect(history.getByText("没有找到相关对话。")).toBeVisible();
  await search.press("Escape");
  await expect(item).toBeVisible();

  await item.hover();
  await history.getByRole("button", { name: /^删除“/ }).click();
  await history.getByRole("button", { name: "保留" }).click();
  await expect(item).toBeVisible();
  await item.hover();
  await history.getByRole("button", { name: /^删除“/ }).click();
  await history.getByRole("button", { name: "删除对话" }).click();
  await expect(item).toHaveCount(0);
  // The open conversation is gone, so the page starts over.
  await expect(page.getByRole("heading", { name: "遇到了什么合同问题？" })).toBeVisible();
});

test("the sidebar stays collapsed after a reload", async ({ page }) => {
  await page.goto("/");
  const history = page.getByRole("navigation", { name: "历史对话" });
  await page.getByRole("button", { name: "收起侧边栏" }).click();
  await expect(history).toBeHidden();
  await page.reload();
  await expect(page.getByLabel("你的问题")).toBeVisible();
  await expect(history).toBeHidden();
  await page.getByRole("button", { name: "打开侧边栏" }).click();
  await expect(history).toBeVisible();
});

test("on a phone the sidebar is a drawer that closes when a conversation is opened", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto("/");
  await ask(page, QUESTION);
  await page.getByRole("button", { name: "开启新对话" }).click();
  await page.getByRole("button", { name: "打开侧边栏" }).click();
  const drawer = page.getByRole("dialog", { name: "侧边栏" });
  await drawer.getByRole("link", { name: /对方收了定金/ }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("heading", { name: "结论" })).toBeVisible();
});

test("copies an answer with its citations, and says so when copying is refused", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await ask(page, QUESTION);
  const copy = page.getByRole("button", { name: "复制回答" });
  await copy.click();
  await expect(copy).toHaveText("已复制");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("结论：");
  expect(text).toContain("民法典");

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  });
  await copy.click();
  await expect(copy).toHaveText("复制失败");
});

test("keeps the chosen theme after a reload and on other pages", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const background = () => page.evaluate(() => getComputedStyle(document.body.parentElement!).backgroundColor);
  const light = await background();
  await page.getByRole("button", { name: "切换深浅色" }).click();
  const dark = await background();
  expect(dark).not.toBe(light);

  await page.reload();
  expect(await background()).toBe(dark);
  await page.getByRole("link", { name: "查法条" }).click();
  await expect(page.getByRole("heading", { name: "查法条" })).toBeVisible();
  expect(await background()).toBe(dark);

  // Back to what the system uses: nothing stays stored, so the page follows the system again.
  await page.getByRole("button", { name: "切换深浅色" }).click();
  expect(await background()).toBe(light);
  expect(await page.evaluate(() => localStorage.getItem("theme"))).toBeNull();
});

test("a stopped answer can be asked again", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("你的问题").fill("请慢慢分析：定金的上限是多少？");
  await page.getByLabel("你的问题").press("Enter");
  await expect(page.getByText(/有效的法条/)).toBeVisible();
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByText("已停止生成。")).toBeVisible();
  await page.getByRole("button", { name: "重新回答" }).click();
  await expect(page.getByRole("heading", { name: "结论" })).toBeVisible({ timeout: 30_000 });
});

for (const width of [320, 375, 768, 1280]) {
  test(`nothing overflows sideways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    for (const path of ["/", "/laws", "/login", "/account"]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBe(width);
    }
    await page.goto("/");
    await ask(page, QUESTION);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(page.getByRole("button", { name: "发送" })).toBeInViewport();
  });
}
