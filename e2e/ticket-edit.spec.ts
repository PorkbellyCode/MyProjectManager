import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readSeed, seedTicket } from "./fixtures/seed";
import { openHistory } from "./fixtures/history";
import { NO_TARGET } from "@/lib/tickets/targets";

// 제출 후 티켓 수정(아무도 맡기 전까지)·수정일·"AI 다시 검토". 티켓은 서비스로 바로 만들고(R4), 나머지는 화면에서 한다.
type Who = "req" | "lead" | "be";

test.use({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });
test.describe.configure({ timeout: 120_000 });

async function as(browser: Browser, who: Who): Promise<{ ctx: BrowserContext; page: Page }> {
  const seed = readSeed();
  const ctx = await browser.newContext({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("이메일").fill(seed[who].email);
  await page.getByLabel("비밀번호").fill(seed.password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/p\/.+\/tickets/);
  return { ctx, page };
}

const detail = (id: string) => `/p/${readSeed().demoProject.id}/tickets/${id}`;
const original = (page: Page) => page.getByRole("region", { name: "원문" });
const summary = (page: Page) => page.getByRole("region", { name: "AI 검토 결과" });
const info = (page: Page) => page.getByRole("complementary", { name: "티켓 정보" });

test("요청자가 큐 대기 티켓을 고친다 → 원문·수정일·'원문이 수정됐어요'·활동 이력, 새 대상에 알림, 다시 검토, 맡은 뒤엔 수정 버튼 없음", async ({ browser }) => {
  const seed = readSeed();
  const t = await seedTicket({ title: "수정 시험용 티켓이에요", body: "처음 본문이에요.", target: { groupId: seed.groups.frontend.id, userId: null } });

  const req = await as(browser, "req");
  await req.page.goto(detail(t.id));
  await expect(info(req.page).getByText("수정", { exact: true })).toHaveCount(0); // 아직 안 고쳤으니 수정일 없음
  await expect(summary(req.page).getByText("원문이 이 결과 이후에 수정됐어요.")).toHaveCount(0);

  // 수정 폼: 카테고리·본문·대상을 바꾸고 저장
  await original(req.page).getByRole("button", { name: "수정" }).click();
  const form = original(req.page).getByRole("form", { name: "티켓 수정" });
  await expect(form.getByRole("textbox", { name: "제목" })).toHaveValue("수정 시험용 티켓이에요");
  await form.getByRole("radio", { name: "개선사항" }).click();
  await form.getByRole("textbox", { name: "본문" }).click();
  await req.page.keyboard.press("Control+End");
  await req.page.keyboard.type(" 고친 문장이에요.");
  await form.getByRole("combobox", { name: "담당 그룹" }).click();
  await req.page.getByRole("option", { name: /^백엔드 / }).click();
  await form.getByRole("button", { name: "저장" }).click();

  // 원문 섹션으로 돌아오고 새 본문, 우측 수정일, 결과 카드 안내
  await expect(original(req.page).getByText("고친 문장이에요.")).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(info(req.page).getByText("수정", { exact: true })).toBeVisible();
  await expect(info(req.page).getByText(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/)).toHaveCount(2); // 생성 + 수정
  await expect(info(req.page).getByText("개선사항")).toBeVisible();
  await expect(info(req.page).getByText("백엔드")).toBeVisible();
  await expect(summary(req.page).getByText("원문이 이 결과 이후에 수정됐어요.")).toBeVisible();

  // 활동 이력: 수정 줄 + 바뀐 항목 요약(본문은 값 없이 이름만)
  await openHistory(req.page);
  const history = req.page.getByRole("region", { name: "활동 이력" });
  await expect(history.getByText("수정했어요")).toBeVisible();
  await expect(history.getByText("카테고리 결함 → 개선사항 · 담당 프론트엔드 그룹 → 백엔드 그룹 · 본문")).toBeVisible();

  // 새 대상(백엔드 그룹원)에게 배치 알림이 한 번
  const be = await as(browser, "be");
  await be.page.goto("/notifications");
  await expect(be.page.getByRole("link", { name: /수정 시험용 티켓이에요/ }).filter({ hasText: "티켓이 배정됐어요" })).toHaveCount(1);
  await expect(be.page.getByRole("link", { name: /수정 시험용 티켓이에요/ }).filter({ hasText: "티켓이 수정됐어요" })).toHaveCount(0);

  // 취소(Esc)는 아무것도 바꾸지 않는다
  await original(req.page).getByRole("button", { name: "수정" }).click();
  await original(req.page).getByRole("textbox", { name: "제목" }).fill("저장하지 않을 제목");
  await req.page.keyboard.press("Escape");
  await expect(original(req.page).getByRole("form", { name: "티켓 수정" })).toHaveCount(0);
  await expect(req.page.getByRole("heading", { level: 1 })).toHaveText("수정 시험용 티켓이에요");

  // AI 다시 검토(가짜 AI): 새 결과로 바뀌고 '원문이 수정됐어요' 안내가 사라진다
  await summary(req.page).getByRole("button", { name: "AI 다시 검토" }).click();
  await expect(summary(req.page).getByText("요청이에요.", { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(summary(req.page).getByText("원문이 이 결과 이후에 수정됐어요.")).toHaveCount(0);
  await expect(summary(req.page).getByRole("button", { name: "AI 다시 검토" })).toBeVisible();
  await openHistory(req.page);
  await expect(history.getByText("AI 다시 검토를 요청했어요")).toBeVisible();

  // 백엔드 개발자가 가져가면 요청자 화면에 수정 버튼이 없다(다시 검토는 그대로 가능)
  await be.page.goto(detail(t.id));
  await be.page.getByRole("region", { name: "처리" }).getByRole("button", { name: "가져가기" }).click();
  await expect(be.page.getByRole("status", { name: "티켓 상태" })).toHaveText("진행중");
  await req.page.reload();
  await expect(req.page.getByRole("status", { name: "티켓 상태" })).toHaveText("진행중");
  await expect(original(req.page).getByRole("button", { name: "수정" })).toHaveCount(0);
  await expect(summary(req.page).getByRole("button", { name: "AI 다시 검토" })).toBeVisible();
  // 개발자에게는 수정도 다시 검토도 없다
  await expect(original(be.page).getByRole("button", { name: "수정" })).toHaveCount(0);
  await expect(summary(be.page).getByRole("button", { name: "AI 다시 검토" })).toHaveCount(0);

  await req.ctx.close();
  await be.ctx.close();
});

test("리드는 큐 대기 티켓의 제목·본문·카테고리를 고칠 수 있고 대상은 폼에 없다", async ({ browser }) => {
  const t = await seedTicket({ title: "리드 분류 정리 시험용 티켓이에요", target: NO_TARGET });
  const lead = await as(browser, "lead");
  await lead.page.goto(detail(t.id));
  await original(lead.page).getByRole("button", { name: "수정" }).click();
  const form = original(lead.page).getByRole("form", { name: "티켓 수정" });
  await expect(form.getByRole("combobox", { name: "담당 그룹" })).toHaveCount(0);
  await form.getByRole("radio", { name: "문의" }).click();
  await form.getByRole("button", { name: "저장" }).click();
  await expect(info(lead.page).getByText("문의", { exact: true })).toBeVisible();
  await expect(info(lead.page).getByText("수정", { exact: true })).toBeVisible();
  // 카테고리만 바꿨으니 이력 요약에 본문·제목은 없다(건드리지 않은 본문이 바뀐 것으로 기록되지 않는다)
  await openHistory(lead.page);
  await expect(lead.page.getByRole("region", { name: "활동 이력" }).getByText("카테고리 결함 → 문의", { exact: true })).toBeVisible();
  await lead.ctx.close();
});
