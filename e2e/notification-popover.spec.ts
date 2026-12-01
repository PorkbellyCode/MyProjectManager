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

test("목록 10건이 모두 읽음이어도 읽지 않은 알림이 더 있으면 모두 읽음이 켜져 있다", async ({ page }) => {
  await loginFe(page);
  await page.route("**/api/notifications", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { items: { read: boolean }[]; unreadTotal: number };
    await route.fulfill({ response: res, json: { items: body.items.map((i) => ({ ...i, read: true })), unreadTotal: 3 } });
  });
  await bell(page).click();
  await expect(popover(page).getByRole("button", { name: "모두 읽음" })).toBeEnabled();
});

test("뒤로 가기로 화면이 바뀌면 열려 있던 팝오버가 닫힌다", async ({ page }) => {
  await loginFe(page);
  await page.goto("/notifications");
  await page.locator("html[data-shell-ready]").waitFor({ state: "attached" });
  await bell(page).click();
  await expect(popover(page)).toBeVisible();
  await page.goBack();
  await page.waitForURL(/\/p\/.+\/tickets/);
  await expect(popover(page)).toHaveCount(0);
});

test("새 알림 토스트의 보기를 누르면 팝오버가 열린다", async ({ page }) => {
  await page.clock.install(); // 폴링 타이머가 만들어지기 전에 가짜 시계를 깐다
  await loginFe(page);
  const current = await unreadCount(page);
  await page.route("**/api/notifications/unread", (route) => route.fulfill({ json: { count: current + 2 } }));
  await page.clock.fastForward(31_000);
  await expect(page.getByText("새 알림이 2건 도착했어요")).toBeVisible();
  await page.getByRole("button", { name: "보기" }).click();
  await expect(popover(page)).toBeVisible();
  expect(page.url()).not.toMatch(/\/notifications$/);
});

test("알림 하나를 읽음으로 표시하고 지울 수 있고, 알림 화면에서 읽은 알림을 한꺼번에 지운다", async ({ page }) => {
  const seed = readSeed();
  const a = await seedTicket({ title: "읽음 표시 시험 알림", target: { kind: "group", groupId: seed.groups.frontend.id } });
  const b = await seedTicket({ title: "삭제 시험 알림", target: { kind: "group", groupId: seed.groups.frontend.id } });
  await loginFe(page);
  const before = await unreadCount(page);

  // 팝오버: 읽음으로 표시(이동하지 않음) → 배지 1 감소
  await bell(page).click();
  const startUrl = page.url();
  await popover(page).getByRole("link", { name: new RegExp(a.title) }).hover();
  await popover(page).getByRole("button", { name: `#${a.number} 새 티켓이 들어왔어요 알림 읽음으로 표시` }).click();
  await expect.poll(() => unreadCount(page)).toBe(before - 1);
  expect(page.url()).toBe(startUrl);

  // 팝오버: 삭제 → 목록에서 사라짐
  const bRow = popover(page).getByRole("link", { name: new RegExp(b.title) });
  await bRow.hover();
  await popover(page).getByRole("button", { name: `#${b.number} 새 티켓이 들어왔어요 알림 삭제` }).click();
  await expect(bRow).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 알림 화면: 읽은 알림 삭제 → 읽은 것(a 포함)이 사라지고 읽지 않은 것은 남는다
  await page.goto("/notifications");
  await expect(page.getByRole("link", { name: new RegExp(a.title) })).toHaveCount(1);
  await page.getByRole("button", { name: "읽은 알림 삭제" }).click();
  await expect(page.getByText(/읽은 알림 \d+건을 삭제했어요/)).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(a.title) })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("link", { name: new RegExp(a.title) })).toHaveCount(0);
  await expect(page.getByRole("link", { name: new RegExp(b.title) })).toHaveCount(0);
});
