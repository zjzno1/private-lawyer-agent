import { expect, test } from "@playwright/test";

test("finds an article by citation and tells whether it applied on that day", async ({ page }) => {
  await page.goto("/laws");
  await page.getByLabel("关键词或条文").fill("合同法第114条");
  await page.getByLabel("按哪一天的法律").fill("2019-06-01");
  await page.getByRole("button", { name: "检索" }).click();

  const first = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: /合同法第一百一十四条/ }) });
  await expect(first).toContainText("过分高于造成的损失");
  await expect(first).not.toContainText("当日不适用");
  await expect(page).toHaveURL(/asOf=2019-06-01/);

  // Today the Contract Law no longer applies; the article is still shown, marked as such.
  await page.getByLabel("按哪一天的法律").fill("");
  await page.getByRole("button", { name: "检索" }).click();
  await expect(first).toContainText("当日不适用");
});

test("restores a search from the address and offers examples when nothing is found", async ({ page }) => {
  await page.goto(`/laws?q=${encodeURIComponent("民法典第586条")}`);
  await expect(page.getByRole("heading", { name: /民法典第五百八十六条/ })).toBeVisible();

  await page.getByLabel("关键词或条文").fill("区块链智能合约");
  await page.getByRole("button", { name: "检索" }).click();
  await expect(page.getByText(/没有找到与“区块链智能合约”相关的条文/)).toBeVisible();
  await page.getByRole("button", { name: "民法典第586条" }).click();
  await expect(page.getByRole("heading", { name: /民法典第五百八十六条/ })).toBeVisible();
});
