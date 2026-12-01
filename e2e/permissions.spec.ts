import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { readSeed } from "./fixtures/seed";

// 멤버 관리 표(member-permissions Task 4). 권한·그룹을 바꾸는 건 Workwrap 프로젝트(리드·개발자)에서만 하고,
// 데모 프로젝트는 읽기만 한다(요청자 줄의 분류 권한 칸, 화면 폭 확인). 다른 spec이 먼저 돌아도 맞도록 새 그룹 이름을 쓴다.
const SCREENS = path.resolve(__dirname, "../.superpowers/sdd/2026-12-01-member-permissions/screens");

test.use({ colorScheme: "light", viewport: { width: 1280, height: 900 } });
test.describe.configure({ mode: "serial", timeout: 120_000 });

async function login(page: Page, who: "lead" | "dev" | "req") {
  const seed = readSeed();
  await page.goto("/login");
  await page.getByLabel("이메일").fill(seed[who].email);
  await page.getByLabel("비밀번호").fill(seed.password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/p\/.+\/tickets/);
}

async function asDev(browser: Browser) {
  const ctx = await browser.newContext({ colorScheme: "light", viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await login(page, "dev");
  return { ctx, page };
}

async function openMembers(page: Page, projectId: string) {
  await page.goto(`/p/${projectId}/admin/members`);
  // 서버 HTML만으로도 표는 보이므로, 핸들러가 붙은 뒤에 조작한다.
  await expect(page.locator("select[data-hydrated]").first()).toBeVisible();
}

test("① 리드가 개발자에게 도메인 지식 편집을 켜면 그 메뉴만 열리고, 끄면 저장이 거부되고 다른 관리자 화면은 403이다", async ({ page, browser }) => {
  const seed = readSeed();
  const pid = seed.claudeProject.id;
  page.on("dialog", (d) => void d.accept());
  await login(page, "lead");
  await openMembers(page, pid);

  const table = page.getByRole("table", { name: "멤버 목록" });
  // 리드 줄(나)은 권한 4칸이 "모든 권한" 한 칸이고, 역할 변경·제외가 막혀 있다.
  const me = table.locator(`[data-member="${seed.lead.email}"]`);
  await expect(me).toContainText("(나)");
  await expect(me).toContainText("모든 권한");
  await expect(me.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByLabel(`${seed.lead.name} 역할`)).toBeDisabled();
  await expect(me.getByRole("button", { name: /프로젝트에서 제외/ })).toBeDisabled();

  const domain = page.getByRole("checkbox", { name: `${seed.dev.name} 도메인 지식 편집` });
  await expect(domain).not.toBeChecked();
  await domain.check();
  await expect(page.getByText("도메인 지식 편집 권한을 켰어요.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: `${seed.dev.name} 도메인 지식 편집` })).toBeChecked();

  // 개발자: 상단에 "관리자"가 보이고, 관리자 메뉴에는 도메인 지식만 있다. 저장도 된다.
  const dev = await asDev(browser);
  await dev.page.goto(`/p/${pid}/tickets`);
  await expect(dev.page.getByRole("link", { name: "관리자" }).first()).toBeVisible();
  await dev.page.goto(`/p/${pid}/admin`);
  await dev.page.waitForURL(/\/admin\/domain$/);
  await expect(dev.page.getByRole("navigation", { name: "관리자 메뉴" }).getByRole("link")).toHaveText(["도메인 지식"]);
  await dev.page.getByRole("textbox", { name: "제목" }).fill("권한 확인용 용어");
  await dev.page.getByRole("button", { name: "항목 추가" }).click();
  await expect(dev.page.getByText("추가했어요.")).toBeVisible();
  await expect(dev.page.getByRole("region", { name: "도메인 지식: 권한 확인용 용어" })).toBeVisible();

  // 리드가 끈다.
  await page.getByRole("checkbox", { name: `${seed.dev.name} 도메인 지식 편집` }).uncheck();
  await expect(page.getByText("도메인 지식 편집 권한을 껐어요.")).toBeVisible();

  // 개발자가 열어 둔 화면에서 다시 저장하면 서버가 거부한다.
  await dev.page.getByRole("textbox", { name: "제목" }).fill("권한 없이 추가");
  await dev.page.getByRole("button", { name: "항목 추가" }).click();
  await expect(dev.page.getByRole("alert").filter({ hasText: /권한/ }).first()).toBeVisible();
  // 다른 관리자 화면에 직접 들어가면 403(권한이 없어요). (원안의 404 문구는 원장 결정대로 403)
  await dev.page.goto(`/p/${pid}/admin/settings`);
  await expect(dev.page.getByRole("heading", { name: "권한이 없어요" })).toBeVisible();
  await dev.page.goto(`/p/${pid}/admin/domain`);
  await expect(dev.page.getByRole("heading", { name: "권한이 없어요" })).toBeVisible();
  await dev.page.goto(`/p/${pid}/tickets`);
  await expect(dev.page.getByRole("navigation").getByRole("link", { name: "관리자" })).toHaveCount(0);
  await dev.ctx.close();
});

test("② 표에서 그룹 칩을 넣고 빼면 그룹 카드의 그룹원 수가 바뀌고, 그룹원 편집 목록과 같은 데이터다", async ({ page }) => {
  const seed = readSeed();
  const pid = seed.claudeProject.id;
  await login(page, "lead");
  await openMembers(page, pid);

  const form = page.getByRole("form", { name: "새 그룹" });
  await form.getByLabel("그룹 이름").fill("운영");
  await form.getByLabel("담당 범위").fill("배포와 모니터링");
  await form.getByRole("button", { name: "그룹 만들기" }).click();
  const card = page.getByRole("region", { name: "그룹 운영" });
  await expect(card.getByTestId("group-member-count")).toHaveText("그룹원 0명");
  // 카드에는 체크칩 목록이 없다.
  await expect(card.getByRole("checkbox")).toHaveCount(0);

  const devRow = page.locator(`[data-member="${seed.dev.email}"]`);
  await page.getByRole("button", { name: `${seed.dev.name} 그룹 고르기` }).click();
  await page.getByRole("combobox", { name: "그룹 검색" }).fill("운영");
  await page.locator('[data-slot="popover-content"]').getByRole("option", { name: /운영/ }).click();
  await expect(page.getByText("운영 그룹에 넣었어요.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(devRow.getByRole("list", { name: `${seed.dev.name} 그룹` })).toContainText("운영");
  await expect(card.getByTestId("group-member-count")).toHaveText("그룹원 1명");

  // 그룹 카드의 "그룹원 편집": 검색되는 멤버 목록에 개발자가 선택된 채로 있고, 리드를 더 넣는다.
  await card.getByRole("button", { name: "운영 그룹원 편집" }).click();
  await expect(page.locator('[data-slot="popover-content"]').getByRole("option", { name: new RegExp(`${seed.dev.name}.*\\(선택됨\\)`) })).toBeVisible();
  await page.locator('[data-slot="popover-content"]').getByRole("option", { name: new RegExp(seed.lead.name) }).click();
  await expect(page.getByText(`${seed.lead.name}님을 그룹원으로 넣었어요.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByTestId("group-member-count")).toHaveText("그룹원 2명");
  await expect(page.locator(`[data-member="${seed.lead.email}"]`)).toContainText("운영");

  // 칩의 X로 빼면 카드 수도 줄고, 새로고침해도 그대로다.
  await page.getByRole("button", { name: `${seed.dev.name}님을 운영 그룹에서 빼기` }).click();
  await expect(page.getByText("운영 그룹에서 뺐어요.")).toBeVisible();
  await expect(card.getByTestId("group-member-count")).toHaveText("그룹원 1명");
  await page.reload();
  await expect(page.getByRole("region", { name: "그룹 운영" }).getByTestId("group-member-count")).toHaveText("그룹원 1명");
  await expect(page.locator(`[data-member="${seed.dev.email}"]`)).not.toContainText("운영");
});

test("③ 검색·역할·그룹 필터, 이름 정렬, 멤버 수, 요청자의 분류 권한 칸", async ({ page }) => {
  const seed = readSeed();
  await login(page, "lead");
  await openMembers(page, seed.demoProject.id);
  const table = page.getByRole("table", { name: "멤버 목록" });
  const rows = table.locator("tbody tr");
  const count = page.getByTestId("member-count");
  await expect(count).toHaveText("멤버 5명");
  await expect(rows).toHaveCount(5);

  // 검색(이름·이메일)
  await page.getByLabel("멤버 검색(이름·이메일)").fill("fe@");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(seed.fe.name);
  await expect(count).toHaveText("멤버 5명 중 1명");
  await page.getByLabel("멤버 검색(이름·이메일)").fill(seed.be.name);
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: "조건 지우기" }).click();
  await expect(rows).toHaveCount(5);

  // 역할 필터
  await page.getByLabel("역할 필터").selectOption("developer");
  await expect(rows).toHaveCount(3);
  await page.getByLabel("역할 필터").selectOption("requester");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(seed.req.name);
  await page.getByLabel("역할 필터").selectOption("");

  // 그룹 필터: 플랫폼 = 김프론트·정백엔드
  await page.getByLabel("그룹 필터").selectOption({ label: "플랫폼" });
  await expect(rows).toHaveCount(2);
  await expect(table).toContainText(seed.fe.name);
  await expect(table).toContainText(seed.be.name);
  await page.getByLabel("그룹 필터").selectOption("");

  // 이름 정렬: 누르면 오름차순, 다시 누르면 내림차순.
  const names = async () => (await rows.locator("td:first-child span.truncate").allInnerTexts()).map((t) => t.replace("(나)", "").trim());
  await table.getByRole("button", { name: /이름/ }).click();
  await expect(table.getByRole("columnheader", { name: /이름/ })).toHaveAttribute("aria-sort", "ascending");
  const asc = await names();
  expect(asc).toEqual([...asc].sort((a, b) => a.localeCompare(b, "ko")));
  await table.getByRole("button", { name: /이름/ }).click();
  await expect(table.getByRole("columnheader", { name: /이름/ })).toHaveAttribute("aria-sort", "descending");
  expect(await names()).toEqual([...asc].reverse());
  // 역할 정렬: 리드 → 개발자 → 요청자
  await table.getByRole("button", { name: /역할/ }).click();
  await expect(rows.first()).toContainText("모든 권한");
  await expect(rows.last()).toHaveAttribute("data-member", seed.req.email);

  // 요청자 줄의 티켓 분류는 켤 수 없고 이유를 알려 준다. 다른 권한은 켤 수 있다.
  const triage = page.getByRole("checkbox", { name: `${seed.req.name} 티켓 분류` });
  await expect(triage).toBeDisabled();
  await expect(triage).toHaveAccessibleDescription("요청자에게는 티켓 분류 권한을 줄 수 없어요");
  await expect(page.getByRole("checkbox", { name: `${seed.req.name} 도메인 지식 편집` })).toBeEnabled();
});

test("④ 화면 폭: 1280에서는 표가 다 보이고, 390에서는 표만 가로로 스크롤되며 이름 칸이 고정된다", async ({ page }) => {
  const seed = readSeed();
  await login(page, "lead");
  await openMembers(page, seed.demoProject.id);
  const members = page.locator("#members");
  await page.waitForTimeout(500);
  await members.screenshot({ path: path.join(SCREENS, "task-4-members-1280.png") });
  await page.screenshot({ path: path.join(SCREENS, "task-4-members-page-1280.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("select[data-hydrated]").first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const scroller = page.getByTestId("member-table-scroll");
  const scrollable = await scroller.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(scrollable).toBe(true);
  await page.waitForTimeout(400);
  await members.screenshot({ path: path.join(SCREENS, "task-4-members-390.png") });

  // 옆으로 밀어도 이름 칸은 왼쪽에 그대로 있다.
  const nameCell = page.locator(`[data-member="${seed.fe.email}"] td`).first();
  const before = await nameCell.boundingBox();
  await scroller.evaluate((el) => el.scrollTo({ left: 400 }));
  await page.waitForTimeout(300);
  const after = await nameCell.boundingBox();
  expect(Math.round(after!.x)).toBe(Math.round(before!.x));
  await members.screenshot({ path: path.join(SCREENS, "task-4-members-390-scrolled.png") });
  await page.screenshot({ path: path.join(SCREENS, "task-4-members-page-390.png"), fullPage: true });
});
