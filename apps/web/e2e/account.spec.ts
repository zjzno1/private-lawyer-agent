import { expect, test, type Page } from "@playwright/test";
import { API, ask, deleteConversations } from "./helpers";

/** A fresh name per test, so that runs do not collide. */
const newName = () => `e2e_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const PASSWORD = "e2e-password-1";

async function fillLogin(page: Page, username: string, mode: "登录" | "注册") {
  await page.goto("/login");
  if (mode === "注册") await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(PASSWORD);
  await page.locator("form").getByRole("button", { name: mode === "注册" ? "注册并登录" : "登录", exact: true }).click();
  await expect(page.getByRole("link", { name: username })).toBeVisible();
}

async function historyTitles(page: Page): Promise<string[]> {
  await page.getByRole("button", { name: "历史对话" }).click();
  const dialog = page.getByRole("dialog");
  // The list has loaded once its status line is there.
  await expect(dialog.getByRole("status")).toBeAttached();
  const titles = await dialog.locator("li").allInnerTexts();
  await page.keyboard.press("Escape");
  return titles;
}

/** Deletes the test account with its conversations; the request carries the page's cookie. */
async function deleteAccount(page: Page) {
  await page.request.delete(`${API}/auth/account`, { data: { password: PASSWORD } });
}

test("a visitor's conversations move into the new account and follow it to another browser", async ({ page, browser }) => {
  const username = newName();
  await page.goto("/");
  await ask(page, "合同里的违约金定得太高，可以要求降低吗？");

  await fillLogin(page, username, "注册");
  expect((await historyTitles(page)).join()).toContain("违约金");

  // Another device: a new browser context has neither the cookie nor the visitor token.
  const other = await browser.newContext();
  const elsewhere = await other.newPage();
  await elsewhere.goto("/");
  expect((await historyTitles(elsewhere)).join()).not.toContain("违约金");
  await fillLogin(elsewhere, username, "登录");
  expect((await historyTitles(elsewhere)).join()).toContain("违约金");

  // Logging out on that device leaves it with a fresh, empty identity.
  await elsewhere.getByRole("link", { name: username }).click();
  await elsewhere.getByRole("button", { name: "退出登录" }).click();
  await expect(elsewhere.getByRole("link", { name: "登录", exact: true })).toBeVisible();
  expect((await historyTitles(elsewhere)).join()).not.toContain("违约金");
  await other.close();

  await deleteAccount(page);
});

test("shows why a login failed and keeps the password field usable", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(newName());
  await page.getByLabel("密码", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: "显示" }).click();
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute("type", "text");
  await page.locator("form").getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("用户名或密码不正确。");
});

test("an answer goes on after a reload when logged in, and is picked up again", async ({ page }) => {
  const username = newName();
  await fillLogin(page, username, "注册");
  await page.getByLabel("你的问题").fill("请慢慢分析：对方收了定金却把房子卖给别人怎么办？");
  await page.getByLabel("你的问题").press("Enter");
  // Wait until the question is stored and the analysis is running, then leave.
  await expect(page).toHaveURL(/\?c=/);
  // The search is done and the (slow) analysis is running.
  await expect(page.getByText(/有效的法条/)).toBeVisible();
  await page.reload();

  const answer = page.locator("li[aria-busy]").last();
  await expect(answer.getByRole("heading", { name: "结论" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await deleteAccount(page);
});

test("reconnects after the connection drops and fetches only the missed events", async ({ page, context }) => {
  // Offline emulation does not cut a connection that is already open, so the drop is made by hand: the first
  // response is cut after two events, and the browser goes offline at that moment.
  await page.route("**/api/v1/chat", async (route) => {
    const response = await route.fetch();
    const events = (await response.text()).split("\n\n").filter((block) => block.includes("data:"));
    await context.setOffline(true);
    await route.fulfill({ response, body: `${events.slice(0, 2).join("\n\n")}\n\n` });
  });
  const resumed = page.waitForRequest(/\/runs\/[\w-]+\/events\?after=2$/);

  await page.goto("/");
  await page.getByLabel("你的问题").fill("请慢慢分析：违约金过分高于损失怎么办？");
  await page.getByLabel("你的问题").press("Enter");

  // It waits for the network instead of giving up.
  await expect(page.getByText(/网络中断，正在重新连接/)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_500);
  await expect(page.getByText(/网络中断，正在重新连接/)).toBeVisible();
  await context.setOffline(false);
  await resumed;

  const answer = page.locator("li[aria-busy=false]").last();
  await expect(answer.getByRole("heading", { name: "结论" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/网络中断/)).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  // Every step once: replayed events were not shown twice.
  await answer.getByText(/检索过程/).click();
  await expect(answer.getByText("理解问题")).toHaveCount(1);
  await page.unroute("**/api/v1/chat");
  await deleteConversations(page);
});
