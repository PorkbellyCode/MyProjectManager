import { expect, test, type Page } from "@playwright/test";
import { readSeed } from "./fixtures/seed";

// 티켓 상세 본문 칼럼: 원문 → 활동 이력(기본 접힘, AI 검토는 한 줄로 묶음) → 댓글(입력창은 맨 아래). MPM_FAKE_AI=1의 규칙 표로 검토가 결정적으로 흐른다.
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

test("AI 검토를 거친 티켓: 이력은 기본 접힘, 펼치면 묶음 요약, 댓글 섹션엔 댓글만, 입력창은 맨 아래", async ({ page }) => {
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

  const history = page.getByRole("region", { name: "활동 이력" });
  const comments = page.getByRole("region", { name: "댓글" });

  // 섹션 순서: 원문 → 활동 이력 → 댓글
  const ys = [];
  for (const r of [page.getByRole("region", { name: /^(원문|본문)$/ }), history, comments]) ys.push((await r.boundingBox())!.y);
  expect(ys[0]).toBeLessThan(ys[1]);
  expect(ys[1]).toBeLessThan(ys[2]);

  // 이력은 기본 접힘: 머리(제목+개수)는 보이고 안쪽은 숨는다
  const toggle = history.getByRole("button", { name: "펼치기" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(history.getByRole("heading", { name: /활동 이력 \(\d+\)/ })).toBeVisible();
  await expect(history.getByText("AI 검토를 요청했어요")).toBeHidden();

  // 키보드로 펼치면 묶음 요약과 사람 행동이 보이고, 최신(철회)이 요약보다 위
  await toggle.focus();
  await page.keyboard.press("Enter");
  const open = history.getByRole("button", { name: "접기" });
  await expect(open).toHaveAttribute("aria-expanded", "true");
  const fold = history.getByRole("button", { name: /AI 검토 · 판단/ });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(history.getByText(/판단을 마쳤어요/)).toBeHidden();
  await expect(history.getByText("AI 검토를 요청했어요")).toBeVisible();
  const withdraw = history.getByText("철회했어요");
  await expect(withdraw).toBeVisible();
  expect((await withdraw.boundingBox())!.y).toBeLessThan((await fold.boundingBox())!.y);
  await fold.click();
  await expect(history.getByText(/판단을 마쳤어요/).first()).toBeVisible();
  // 요청자에게도 에이전트 이름은 보이지만 링크는 아니다.
  await expect(history.getByText(/Claude · 해소 검사/).first()).toBeVisible();
  await expect(history.getByRole("link", { name: "해소 검사" })).toHaveCount(0);

  // 댓글 섹션: 아직 댓글이 없으면 안내 한 줄, 이력의 행동은 없다
  await expect(comments.getByText("아직 댓글이 없어요.")).toBeVisible();
  await expect(comments.getByText("철회했어요")).toHaveCount(0);

  // 댓글을 남기면 댓글 섹션에만 생기고, 입력창은 섹션 맨 아래
  const box = comments.getByRole("textbox", { name: "댓글" });
  await box.click();
  await page.keyboard.type("확인했어요.");
  await comments.getByRole("button", { name: "댓글 남기기" }).click();
  const mine = comments.getByText("확인했어요.");
  await expect(mine).toBeVisible();
  await expect(history.getByText("확인했어요.")).toHaveCount(0);
  await expect(comments.getByRole("heading", { name: /댓글 \(1\)/ })).toBeVisible();
  expect((await mine.boundingBox())!.y).toBeLessThan((await box.boundingBox())!.y);
});
