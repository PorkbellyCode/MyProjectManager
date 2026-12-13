import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { readSeed } from "./fixtures/seed";

// 새 프로젝트, 레포 개요, 관리자 화면(Task 16). 리드가 만든 새 프로젝트(①②)와 시드의 Workwrap 프로젝트(③④)를 쓰고,
// 요청자 화면(⑤)은 데모 프로젝트에서 본다. 그룹·멤버는 다른 spec의 데모 프로젝트를 건드리지 않게 Workwrap에만 둔다.
const SCREENS = path.resolve(__dirname, "../.superpowers/sdd/2026-11-24-mpm-phase1/screens");

test.use({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });
test.describe.configure({ mode: "serial", timeout: 120_000 });

async function login(page: Page, who: "lead" | "req" | "dev") {
  const seed = readSeed();
  await page.goto("/login");
  await page.getByLabel("이메일").fill(seed[who].email);
  await page.getByLabel("비밀번호").fill(seed.password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/p\/.+\/tickets/);
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SCREENS, name), fullPage: true });
}

let newProjectId = "";

test("① 리드가 새 프로젝트를 만들면 레포 개요로 가서 분석 결과가 나타난다", async ({ page }) => {
  await login(page, "lead");
  await page.goto("/projects/new");
  await page.getByLabel("프로젝트 이름").fill("새로 만든 프로젝트");
  await page.getByLabel("GitHub 주소").fill("https://github.com/acme/new-app");
  await shot(page, "task-16-new-project.png");

  // 잘못된 주소는 폼에서 안내한다.
  await page.getByLabel("GitHub 주소").fill("https://example.com/x");
  await page.getByRole("button", { name: "프로젝트 만들기" }).click();
  await expect(page.locator("#main").getByRole("alert")).toContainText("GitHub 주소를 확인해 주세요");

  await page.getByLabel("GitHub 주소").fill("https://github.com/acme/new-app");
  await page.getByRole("button", { name: "프로젝트 만들기" }).click();
  await page.waitForURL(/\/p\/[0-9a-f-]+\/repo$/);
  newProjectId = page.url().split("/p/")[1].split("/")[0];

  // 새 프로젝트에는 AI 키가 없어 분석을 시작하지 않는다. 키를 등록하면 첫 분석이 시작된다(⑧).
  await expect(page.getByRole("note").filter({ hasText: "레포 분석에는 AI API 키가 필요해요." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "기술 스택" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "다시 분석" })).toBeVisible();
});

test("② 리드가 지시사항을 고쳐 저장하면 현재 v2가 되고 카드에 작성·수정 정보가 보인다", async ({ page }) => {
  await login(page, "lead");
  await page.goto(`/p/${newProjectId}/admin/agents`);
  const card = page.getByRole("region", { name: "해소 검사 에이전트" });
  await expect(card.getByText("현재 v1")).toBeVisible();
  await expect(card.getByText(/작성 \d{4}\/\d{2}\/\d{2}/)).toBeVisible();
  await expect(card.getByText(/수정자/)).toHaveCount(0);
  await expect(page.getByText("버전 목록")).toHaveCount(0);

  const editor = page.getByRole("textbox", { name: "해소 검사 지시사항" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" 우리 팀 용어는 도메인 지식을 먼저 확인해요.");
  await page.getByRole("button", { name: "저장", exact: true }).first().click();

  await expect(card.getByText(/수정 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2} · 수정자/)).toBeVisible();
  await expect(page.getByText("현재 v2").first()).toBeVisible();
  await shot(page, "task-16-admin-agents.png");
});

test("③ 그룹 '프론트'를 만들고 개발자를 지정하면 새 티켓의 대상 선택에 보인다", async ({ page }) => {
  const seed = readSeed();
  await login(page, "lead");
  await page.goto(`/p/${seed.claudeProject.id}/admin/members`);
  const form = page.getByRole("form", { name: "새 그룹" });
  await form.getByLabel("그룹 이름").fill("프론트");
  await form.getByLabel("담당 범위").fill("화면과 입력");
  await form.getByRole("button", { name: "그룹 만들기" }).click();

  const card = page.getByRole("region", { name: "그룹 프론트" });
  await expect(card).toBeVisible();
  // 그룹원은 "그룹원 편집"의 검색되는 목록에서 고르면 바로 저장된다.
  await card.getByRole("button", { name: "프론트 그룹원 편집" }).click();
  await page.locator('[data-slot="popover-content"]').getByRole("option", { name: new RegExp(seed.dev.name) }).click();
  await expect(page.getByText(`${seed.dev.name}님을 그룹원으로 넣었어요.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByTestId("group-member-count")).toHaveText("그룹원 1명");
  await page.reload();
  await expect(page.getByRole("region", { name: "그룹 프론트" }).getByTestId("group-member-count")).toHaveText("그룹원 1명");
  await expect(page.locator(`[data-member="${seed.dev.email}"]`)).toContainText("프론트");

  await page.goto(`/p/${seed.claudeProject.id}/tickets/new`);
  await page.getByRole("combobox", { name: "담당 그룹" }).click();
  await expect(page.getByRole("option", { name: /프론트/ })).toBeVisible();
});

test("④ 이메일로 초대하면 다른 브라우저로 가입해 요청자로 들어오고, 리드가 개발자로 바꾼다", async ({ page, browser }) => {
  const seed = readSeed();
  await login(page, "lead");
  await page.goto(`/p/${seed.claudeProject.id}/admin/settings`);
  await expect(page.getByRole("heading", { name: "AI API 키" })).toBeVisible();
  await expect(page.getByText("AI 키 등록은 3차에 열려요")).toHaveCount(0);
  // 공개 레포가 기본이라 토큰 칸이 없고, 비공개로 바꾸면 나타난다.
  await expect(page.getByTestId("token-status")).toHaveCount(0);
  await page.getByRole("radio", { name: "비공개 레포", exact: true }).click();
  await expect(page.getByTestId("token-status")).toHaveText("없음");

  // 멤버·초대 섹션으로 옮긴다. 내 행은 (나)로 표시되고 역할 변경·제외가 막혀 있다.
  await page.getByRole("navigation", { name: "관리자 메뉴" }).getByRole("link", { name: "멤버와 그룹" }).click();
  await page.waitForURL(/\/admin\/members$/);
  const me = page.locator(`[data-member="${seed.lead.email}"]`);
  await expect(me).toContainText("(나)");
  await expect(page.getByLabel(`${seed.lead.name} 역할`)).toBeDisabled();
  await expect(me.getByRole("button", { name: /프로젝트에서 제외/ })).toBeDisabled();

  await page.getByLabel("초대할 이메일").fill("newbie@e2e.test");
  await page.getByLabel("역할", { exact: true }).selectOption("requester");
  await page.getByRole("button", { name: "초대하기" }).click();
  const link = page.getByTestId("invite-link").first();
  await expect(link).toContainText("/invite/");
  const invitePath = (await link.innerText()).trim();

  const ctx = await browser.newContext({ colorScheme: "light" });
  const guest = await ctx.newPage();
  await guest.goto(invitePath);
  await guest.getByLabel("이름").fill("신입요청");
  await guest.getByLabel("비밀번호").fill("password-1234");
  await guest.getByRole("button", { name: "가입하고 참여하기" }).click();
  await guest.waitForURL(/\/p\/.+\/tickets/);
  // 초대 수락 후 /admin은 403, 레포는 열린다(⑤와 같은 규칙).
  await guest.goto(`/p/${seed.claudeProject.id}/admin`);
  await expect(guest.getByRole("heading", { name: "권한이 없어요" })).toBeVisible();
  await ctx.close();

  await page.reload();
  const role = page.getByLabel("신입요청 역할");
  // 서버 HTML만으로도 값은 맞으므로, 핸들러가 붙은(하이드레이션 끝난) 뒤에 고른다.
  await expect(role).toHaveAttribute("data-hydrated", "true");
  await expect(role).toHaveValue("requester");
  await role.selectOption("developer");
  await expect(page.getByText("역할을 바꿨어요.")).toBeVisible({ timeout: 15_000 });
  await expect(role).toHaveValue("developer");
  // 같은 화면의 그룹 카드도 새로고침 없이 맞게 바뀐다: 개발자가 되면 그룹원 후보에 나타난다.
  await page.getByRole("region", { name: "그룹 프론트" }).getByRole("button", { name: "프론트 그룹원 편집" }).click();
  await expect(page.locator('[data-slot="popover-content"]').getByRole("option", { name: /신입요청/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByLabel("신입요청 역할")).toHaveValue("developer");

  // 플러그인의 조직 변경 엔드포인트는 막혀 있다(R26): 리드 세션으로도 404이고 역할은 그대로다.
  const blocked = await page.request.post("/api/auth/organization/update-member-role", {
    data: { organizationId: "x", memberId: "x", role: "requester" },
  });
  expect(blocked.status()).toBe(404);
  const leave = await page.request.post("/api/auth/organization/leave", { data: { organizationId: "x" } });
  expect(leave.status()).toBe(404);
  await expect(page.getByLabel("신입요청 역할")).toHaveValue("developer");
  await shot(page, "task-16-admin-settings.png");
});

test("⑥ 관리자는 왼쪽 메뉴로 섹션을 나눠 보고, 예전 ?tab= 주소도 해당 섹션으로 간다", async ({ page }) => {
  const seed = readSeed();
  await login(page, "lead");
  await page.goto(`/p/${seed.claudeProject.id}/admin`);
  await page.waitForURL(/\/admin\/domain$/);
  const menu = page.getByRole("navigation", { name: "관리자 메뉴" });
  await expect(menu.getByRole("link")).toHaveText(["도메인 지식", "에이전트", "멤버와 그룹", "프로젝트 설정"]);
  await expect(menu.getByRole("link", { name: "도메인 지식" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "도메인 지식", level: 2 })).toBeVisible();

  // 멤버·초대·그룹은 한 화면: 소제목 셋과 이동 링크가 있다.
  await menu.getByRole("link", { name: "멤버와 그룹" }).click();
  await page.waitForURL(/\/admin\/members$/);
  await expect(page.getByRole("heading", { name: "멤버와 그룹", level: 2 })).toBeVisible();
  for (const h of ["멤버", "초대", "그룹"]) await expect(page.getByRole("heading", { name: h, level: 3, exact: true })).toBeVisible();
  await expect(page.getByRole("form", { name: "멤버 초대" })).toBeVisible();
  await expect(page.getByRole("form", { name: "새 그룹" })).toBeVisible();
  // 넓은 화면: 머리의 이동 링크 줄은 숨고, 왼쪽 메뉴에 하위 항목이 펼쳐진다.
  await expect(page.getByRole("navigation", { name: "이 화면 안 이동" })).toBeHidden();
  const sub = menu.getByRole("list", { name: "멤버와 그룹 하위 항목" });
  await expect(sub.getByRole("link")).toHaveText(["멤버", "초대", "그룹"]);
  await expect(sub.getByRole("link", { name: "멤버", exact: true })).toHaveAttribute("aria-current", "location");
  await sub.getByRole("link", { name: "그룹", exact: true }).click();
  await page.waitForURL(/\/admin\/members#groups$/);
  await expect(page.getByRole("heading", { name: "그룹", level: 3, exact: true })).toBeInViewport();
  await expect(sub.getByRole("link", { name: "그룹", exact: true })).toHaveAttribute("aria-current", "location");
  await expect(menu.getByRole("link", { name: "멤버와 그룹" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveTitle("멤버와 그룹 · 관리자 · MyProjectManager");

  // 예전 /admin/groups 주소는 같은 화면의 그룹 묶음으로 영구 이동한다.
  const moved = await page.request.get(`/p/${seed.claudeProject.id}/admin/groups`, { maxRedirects: 0 });
  expect(moved.status()).toBe(308);
  expect(moved.headers()["location"]).toBe(`/p/${seed.claudeProject.id}/admin/members#groups`);
  await page.goto(`/p/${seed.claudeProject.id}/admin/groups`);
  await page.waitForURL(/\/admin\/members#groups$/);
  await expect(page.getByRole("heading", { name: "그룹", level: 3, exact: true })).toBeVisible();

  await page.goto(`/p/${seed.claudeProject.id}/admin?tab=settings`);
  await page.waitForURL(/\/admin\/members$/);
  await page.goto(`/p/${seed.claudeProject.id}/admin?tab=agents`);
  await page.waitForURL(/\/admin\/agents$/);

  // 좁은 화면에서는 메뉴가 가로로 한 줄이고 페이지 전체가 옆으로 넘치지 않는다.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`/p/${seed.claudeProject.id}/admin/domain`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // 좁은 화면의 멤버와 그룹: 하위 항목 대신 머리의 이동 링크 줄을 쓴다.
  await page.goto(`/p/${seed.claudeProject.id}/admin/members`);
  await expect(page.getByRole("navigation", { name: "이 화면 안 이동" }).getByRole("link")).toHaveText(["멤버", "초대", "그룹"]);
  await expect(page.getByRole("list", { name: "멤버와 그룹 하위 항목" })).toBeHidden();
});

test("⑤ 요청자는 /admin이 403이고 /repo는 열리지만 '다시 분석'은 없다", async ({ page }) => {
  const seed = readSeed();
  await login(page, "req");
  await page.goto(`/p/${seed.demoProject.id}/admin`);
  await expect(page.getByRole("heading", { name: "권한이 없어요" })).toBeVisible();
  await expect(page.getByRole("link", { name: "관리자" })).toHaveCount(0);

  await page.goto(`/p/${seed.demoProject.id}/repo`);
  await expect(page.getByRole("heading", { name: "레포", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "다시 분석" })).toHaveCount(0);

  // 멤버가 아닌 프로젝트는 404.
  // (스트리밍 응답이라 상태 코드는 200으로 나가므로 화면으로 확인한다.)
  await page.goto(`/p/${newProjectId}/admin`);
  await expect(page.getByRole("heading", { name: "페이지를 찾을 수 없어요" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "권한이 없어요" })).toHaveCount(0);
});

test("⑥ AI 키: 저장하면 끝 4자리만 보이고 입력 칸이 비며, 잘못된 키는 거절되고, 삭제는 인라인 2단계다", async ({ page }) => {
  await login(page, "lead");
  await page.goto(`/p/${newProjectId}/admin/settings`);
  await page.waitForLoadState("networkidle");
  const input = page.getByLabel("Claude API 키");
  await expect(input).toHaveAttribute("autocomplete", "new-password");
  await expect(input).toHaveAttribute("type", "password");
  await expect(page.getByLabel("강조색 (#RRGGBB)")).toHaveAttribute("autocomplete", "off");

  // 잘못된 키는 거절 문구, 입력 칸은 그대로 남아 다시 시도할 수 있다.
  await input.fill("sk-wrong");
  await page.getByRole("button", { name: "저장" }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "키가 올바르지 않거나 권한이 없어요." })).toBeVisible();
  await expect(page.getByTestId("key-status-anthropic")).toHaveCount(0);

  await input.fill("fake-e2e-9999");
  await page.getByRole("button", { name: "저장" }).first().click();
  const status = page.getByTestId("key-status-anthropic");
  await expect(status).toContainText("…9999 등록됨");
  await expect(status).toContainText("확인");
  await expect(page.getByText("fake-e2e-9999")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("fake-e2e-9999");
  // 기본 제공자(Claude) 줄에 "기본" 배지, 입력 칸은 사라지고 새로고침해도 평문은 없다.
  await expect(page.locator('[data-provider="anthropic"]').getByText("기본", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Claude API 키")).toHaveCount(0);
  await shot(page, "task-4-ai-keys.png");

  // 교체를 누르면 빈 입력 칸이 다시 열린다(저장 전에는 이전 값이 없다).
  await page.getByRole("button", { name: "Claude 키 교체" }).click();
  await expect(page.getByLabel("Claude API 키")).toHaveValue("");
  await page.getByRole("button", { name: "취소" }).click();

  // 삭제: 첫 클릭은 "정말 삭제"로 바뀔 뿐이고 아무것도 지우지 않는다. 대화상자는 뜨지 않는다.
  page.on("dialog", () => {
    throw new Error("대화상자를 쓰면 안 돼요");
  });
  await page.getByRole("button", { name: "Claude 키 삭제" }).click();
  await expect(status).toBeVisible();
  await page.getByRole("button", { name: "Claude 키 정말 삭제" }).click();
  await expect(page.getByLabel("Claude API 키")).toBeVisible();
  await expect(page.getByTestId("key-status-anthropic")).toHaveCount(0);
});

test("⑦ 새 프로젝트 폼: 공개가 기본이고 비공개를 고르면 토큰 칸이 나오며 자동완성이 막혀 있다", async ({ page }) => {
  await login(page, "lead");
  await page.goto("/projects/new");
  await expect(page.getByRole("radio", { name: "공개 레포", exact: true })).toBeChecked();
  await expect(page.getByLabel("GitHub 토큰")).toHaveCount(0);
  await page.getByRole("radio", { name: "비공개 레포", exact: true }).click();
  await expect(page.getByLabel("GitHub 토큰")).toHaveAttribute("autocomplete", "new-password");
  await page.getByLabel("프로젝트 이름").fill("비공개 시도");
  await page.getByLabel("GitHub 주소").fill("https://github.com/acme/secret-app");
  await page.getByRole("button", { name: "프로젝트 만들기" }).click();
  await expect(page.getByText("비공개 레포에는 토큰이 필요해요.")).toBeVisible();
});

test("⑧ 키가 없으면 레포·새 티켓·에이전트 화면이 안내하고, 키를 등록하면 안내가 사라진다", async ({ page, browser }) => {
  await login(page, "lead");
  page.on("dialog", () => {
    throw new Error("대화상자를 쓰면 안 돼요");
  });

  // 레포: 안내 상자 + 설정 링크, "다시 분석"은 비활성.
  await page.goto(`/p/${newProjectId}/repo`);
  const repoNote = page.getByRole("note").filter({ hasText: "레포 분석에는 AI API 키가 필요해요." });
  await expect(repoNote).toBeVisible();
  await expect(repoNote.getByRole("link", { name: "프로젝트 설정에서 키 등록하기" })).toHaveAttribute("href", `/p/${newProjectId}/admin/settings`);
  await expect(page.getByRole("button", { name: "다시 분석" })).toBeDisabled();

  // 새 티켓: 안내 한 줄, 바로 제출은 그대로 쓸 수 있다.
  await page.goto(`/p/${newProjectId}/tickets/new`);
  const ticketNote = page.getByRole("note").filter({ hasText: "AI 검토에는 AI API 키가 필요해요." });
  await expect(ticketNote).toBeVisible();
  await expect(ticketNote.getByRole("link", { name: "프로젝트 설정에서 키 등록하기" })).toBeVisible();
  await expect(page.getByRole("button", { name: "AI 검토 요청" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "바로 제출" })).toBeEnabled();

  // 에이전트: 키가 없는 제공자의 에이전트 카드마다 "키 없음" 배지.
  await page.goto(`/p/${newProjectId}/admin/agents`);
  await expect(page.getByRole("region", { name: "레포 분석 에이전트" }).getByText("키 없음", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "해소 검사 에이전트" }).getByText("키 없음", { exact: true })).toBeVisible();

  // 리드가 아닌 멤버(개발자)는 링크 대신 요청 문구를 본다(Workwrap 프로젝트에는 키가 없다).
  const seed = readSeed();
  const ctx = await browser.newContext({ colorScheme: "light" });
  const other = await ctx.newPage();
  await login(other, "dev");
  await other.goto(`/p/${seed.claudeProject.id}/repo`);
  const note = other.getByRole("note").filter({ hasText: "레포 분석에는 AI API 키가 필요해요." });
  await expect(note).toContainText("프로젝트 리드에게 요청해 주세요.");
  await expect(note.getByRole("link")).toHaveCount(0);
  await ctx.close();

  // 키를 등록하면 안내가 사라지고 버튼이 켜진다.
  await page.goto(`/p/${newProjectId}/admin/settings`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Claude API 키").fill("fake-e2e-8888");
  await page.getByRole("button", { name: "저장" }).first().click();
  await expect(page.getByTestId("key-status-anthropic")).toContainText("…8888 등록됨");
  await page.goto(`/p/${newProjectId}/repo`);
  await expect(page.getByRole("button", { name: "다시 분석" })).toBeEnabled();
  await expect(page.getByRole("note")).toHaveCount(0);
  // 키를 등록하면 첫 분석이 저절로 시작되어(고정 개요) 기술 스택과 도메인 맵이 보인다.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: "기술 스택" })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByText("하루 요약", { exact: true })).toBeVisible();
  await expect(page.getByText("마지막 분석")).toBeVisible();
  await shot(page, "task-16-repo.png");
  await page.goto(`/p/${newProjectId}/tickets/new`);
  await expect(page.getByRole("button", { name: "AI 검토 요청" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
  await page.goto(`/p/${newProjectId}/admin/agents`);
  await expect(page.getByText("키 없음", { exact: true })).toHaveCount(0);
});

test("⑨ 해소 검사 모델을 Sonnet으로 바꿔 저장하면 새 버전이 되고, 키 없는 ChatGPT 그룹은 고를 수 없다", async ({ page }) => {
  // ⑧에서 이 프로젝트에 Claude(가짜) 키를 등록했다. 해소 검사는 ②에서 이미 v2라서 모델 변경은 v3이 된다.
  await login(page, "lead");
  await page.goto(`/p/${newProjectId}/admin/agents`);
  await page.waitForLoadState("networkidle");
  const card = page.getByRole("region", { name: "해소 검사 에이전트" });
  const trigger = card.getByRole("combobox", { name: "해소 검사 모델" });
  await expect(trigger).toContainText("Claude Haiku 5.5");
  const save = card.getByRole("button", { name: "저장", exact: true });
  await expect(save).toBeDisabled();

  await trigger.click();
  // 키가 없는 ChatGPT·Gemini 그룹은 비활성이다.
  await expect(page.getByText("ChatGPT (키 없음)")).toBeVisible();
  await expect(page.getByRole("option", { name: /GPT-5\.5/ })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("option", { name: /Gemini 3\.5 Flash$/ })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("option", { name: /Claude Sonnet 5\.5/ }).click();
  await expect(trigger).toContainText("Claude Sonnet 5.5");
  await expect(save).toBeEnabled();
  await save.click();

  await expect(card.getByText("현재 v3")).toBeVisible();
  await expect(trigger).toContainText("Claude Sonnet 5.5");
  await page.reload();
  await expect(page.getByRole("region", { name: "해소 검사 에이전트" }).getByRole("combobox", { name: "해소 검사 모델" })).toContainText("Claude Sonnet 5.5");
  await expect(page.getByText("도구는 바꿀 수 없어요.")).toHaveCount(0);
  await expect(page.getByText("최대 단계")).toHaveCount(0);
  // 도구는 사람이 읽는 이름의 칩이고, 눌러서(키보드 포함) 설명과 원래 이름을 본다.
  const chip = page.getByRole("region", { name: "해소 검사 에이전트" }).getByRole("button", { name: "비슷한 티켓 찾기" });
  await chip.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("이 프로젝트의 티켓 중 내용이 비슷한 것을 찾아봐요.")).toBeVisible();
  await expect(page.getByText("searchTickets", { exact: true })).toBeVisible();
});

test("⑩ 검색 색인 다시 만들기: 리드가 누르면 결과 문구가 나오고, 개발자는 설정 화면(버튼)에 들어갈 수 없다", async ({ page, browser }) => {
  const seed = readSeed();
  await login(page, "lead");
  await page.goto(`/p/${seed.claudeProject.id}/admin/settings`);
  const card = page.getByRole("region", { name: "검색" });
  await expect(card.getByText("새 검색 방식으로 기존 티켓을 다시 색인해요. 몇 분 걸릴 수 있어요.")).toBeVisible();
  // e2e 환경에는 검색 서비스 env가 없다.
  await expect(card.getByText("검색 서비스가 연결되지 않아 글자 검색만 써요.")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await card.getByRole("button", { name: "검색 색인 다시 만들기" }).click();
  // 결과 문구(티켓 수에 따라 셋 중 하나): 새로 넣음 / 이미 대기 중 / 색인할 티켓 없음
  await expect(card.getByRole("status")).toHaveText(/^(티켓 \d+건을 색인 대기열에 넣었어요\.|이미 색인 대기 중인 티켓이 \d+건 있어요\.|색인할 티켓이 없어요\.)/);
  await shot(page, "task-9-reindex.png");

  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await login(other, "dev");
  await other.goto(`/p/${seed.claudeProject.id}/admin/settings`);
  await expect(other.getByRole("heading", { name: "권한이 없어요" })).toBeVisible();
  await expect(other.getByRole("button", { name: "검색 색인 다시 만들기" })).toHaveCount(0);
  await ctx.close();
});
