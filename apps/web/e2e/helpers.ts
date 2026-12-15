import { expect, type Page } from "@playwright/test";

export const API = "http://localhost:8797/api/v1";

/** Asks a question in the chat and waits until the answer has been stored. */
export async function ask(page: Page, question: string): Promise<void> {
  // An answer is marked busy while it runs, so counting the settled ones tells when this one has ended.
  const settled = page.locator('li[aria-busy="false"]');
  const before = await settled.count();
  const input = page.getByLabel("你的问题");
  await input.fill(question);
  await input.press("Enter");
  await expect(settled).toHaveCount(before + 1, { timeout: 30_000 });
  // Next.js adds its own route announcer with role "alert", so only the conversation is checked.
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
}

/** Deletes what the test stored, so the development database does not fill up with test conversations. */
export async function deleteConversations(page: Page): Promise<void> {
  // A test that failed early may leave an answer running; it is stored only when it ends.
  await expect(page.locator('li[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 }).catch(() => {});
  const token = await page.evaluate(() => localStorage.getItem("visitor-token")).catch(() => null);
  if (!token) return;
  const headers = { Authorization: `Bearer ${token}` };
  const res = await page.request.get(`${API}/conversations`, { headers });
  if (!res.ok()) return;
  const { conversations } = (await res.json()) as { conversations: { id: string }[] };
  for (const { id } of conversations) await page.request.delete(`${API}/conversations/${id}`, { headers });
}
