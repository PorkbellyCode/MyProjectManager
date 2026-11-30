import { expect, test, type Page } from "@playwright/test";
import { readSeed, seedTicket } from "./fixtures/seed";

test.use({ colorScheme: "light" });

async function loginFe(page: Page) {
  const seed = readSeed();
  await page.goto("/login");
  await page.getByLabel("이메일").fill(seed.fe.email);
  await page.getByLabel("비밀번호").fill(seed.password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/p\/.+\/tickets/);
  await page.locator("html[data-shell-ready]").waitFor({ state: "attached" });
}

const bell = (page: Page) => page.getByRole("button", { name: /^알림/ });
const popover = (page: Page) => page.getByRole("dialog", { name: "알림" });
const unreadCount = async (page: Page) => Number(/(\d+)건/.exec((await bell(page).getAttribute("aria-label")) ?? "")?.[1] ?? 0);

test("종을 누르면 이동 없이 팝오버가 열리고, 알림을 누르면 읽고 티켓으로 가며, 전체 보기와 Esc가 동작한다", async ({ page }) => {
  const seed = readSeed();
  const t = await seedTicket({ title: "팝오버로 열어 보는 알림 시험", target: { kind: "group", groupId: seed.groups.frontend.id } });
  await loginFe(page);
  const before = await unreadCount(page);
  expect(before).toBeGreaterThan(0);
  const startUrl = page.url();

  await bell(page).click();
  await expect(popover(page)).toBeVisible();
  expect(page.url()).toBe(startUrl);
  await expect(popover(page).getByRole("heading", { name: "알림" })).toBeVisible();
  const item = popover(page).getByRole("link", { name: new RegExp(t.title) });
  await expect(item).toBeVisible();
  await expect(item).toContainText("새 티켓이 들어왔어요");

  await item.click();
  await page.waitForURL(`**/p/${seed.demoProject.id}/tickets/${t.id}`);
  await expect(popover(page)).toHaveCount(0);
  await expect.poll(() => unreadCount(page)).toBe(before - 1);

  await bell(page).click();
  await popover(page).getByRole("link", { name: "전체 알림 보기" }).click();
  await expect(page).toHaveURL(/\/notifications$/);

  await bell(page).click();
  await expect(popover(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);
});

test("모두 읽음은 읽지 않은 알림을 모두 읽음으로 바꾸고 비활성이 된다", async ({ page }) => {
  const seed = readSeed();
  await seedTicket({ title: "모두 읽음 시험 티켓", target: { kind: "group", groupId: seed.groups.frontend.id } });
  await loginFe(page);
  await bell(page).click();
  const readAll = popover(page).getByRole("button", { name: "모두 읽음" });
  await expect(readAll).toBeEnabled();
  await readAll.click();
  await expect(readAll).toBeDisabled();
  await expect.poll(() => unreadCount(page)).toBe(0);
});

test("불러오기에 실패하면 안내와 다시 시도가 나오고, 다시 시도하면 목록이 뜬다", async ({ page }) => {
  const seed = readSeed();
  const t = await seedTicket({ title: "다시 시도 시험 티켓", target: { kind: "group", groupId: seed.groups.frontend.id } });
  await loginFe(page);
  await page.route("**/api/notifications", (route) => route.fulfill({ status: 500, body: "{}" }));
  await bell(page).click();
  await expect(popover(page).getByText("알림을 불러오지 못했어요")).toBeVisible();
  await page.unroute("**/api/notifications");
  await popover(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(popover(page).getByRole("link", { name: new RegExp(t.title) })).toBeVisible();
});
