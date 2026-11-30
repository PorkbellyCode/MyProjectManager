import { expect, test, type Page } from "@playwright/test";
import { readSeed } from "./fixtures/seed";

// 티켓 상세 활동 영역: 댓글 입력창이 맨 위, AI 검토는 한 줄로 묶여 접혀 있다. MPM_FAKE_AI=1의 규칙 표로 검토가 결정적으로 흐른다.
const AI_WAIT = { timeout: 30_000 };

test.use({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });

async function login(page: Page) {
  const seed = readSeed();
  await page.goto("/login");
  await page.getByLabel("이메일").fill(seed.req.email);
  await page.getByLabel("비밀번호").fill(seed.password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/p\/.+\/tickets/);
}

test("AI 검토를 거친 티켓: 댓글 입력창이 활동 맨 위, 검토는 접힌 한 줄, 펼치면 판단 행", async ({ page }) => {
  await login(page);
  await page.goto(`/p/${readSeed().demoProject.id}/tickets/new`);
  await page.getByRole("textbox", { name: "제목" }).fill("활동 묶음 확인용 티켓");
  const body = page.getByRole("textbox", { name: "본문" });
  await body.click();
  await page.keyboard.type("중복으로 들어가는 것 같아요. 어제도 그랬어요.");
  await page.getByRole("button", { name: "AI 검토 요청" }).click();
  await page.waitForURL(/\/tickets\/[0-9a-f-]{36}$/);

  const card = page.getByRole("region", { name: "중복 확인 결과" });
  await expect(card).toBeVisible(AI_WAIT);
  await card.getByRole("button", { name: "같은 건이에요" }).click();
  await expect(page.getByRole("status", { name: "티켓 상태" })).toHaveText("철회(AI 해소)");

  const activity = page.getByRole("region", { name: "활동" });
  // 댓글 입력창이 타임라인보다 위(제목 바로 아래)
  const commentBox = activity.getByRole("textbox", { name: "댓글" });
  const firstRow = activity.getByRole("list").first();
  await expect(commentBox).toBeVisible();
  const [boxY, listY] = [(await commentBox.boundingBox())!.y, (await firstRow.boundingBox())!.y];
  expect(boxY).toBeLessThan(listY);

  // 검토는 접힌 한 줄 요약
  const fold = activity.getByRole("button", { name: /AI 검토 · 판단/ });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(activity.getByText(/판단을 마쳤어요/)).toBeHidden();

  // 키보드로 펼치면 판단 행이 보인다
  await fold.focus();
  await page.keyboard.press("Enter");
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await expect(activity.getByText(/판단을 마쳤어요/).first()).toBeVisible();

  // 사람 행동(요청·철회)은 늘 보이고, 최신(철회)이 요약보다 위
  const withdraw = activity.getByText(/철회했어요/);
  await expect(withdraw).toBeVisible();
  await expect(activity.getByText("AI 검토를 요청했어요")).toBeVisible();
  expect((await withdraw.boundingBox())!.y).toBeLessThan((await fold.boundingBox())!.y);
});
