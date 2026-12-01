import { expect, test, type Browser, type Page } from "@playwright/test";
import { readSeed, seedTicket } from "./fixtures/seed";

// AI 검토 결과 평가(👍/👎). 티켓은 서비스로 바로 만들고 summarizer 판단 기록도 함께 둔다(R4).
type Who = "req" | "lead" | "dev";

test.use({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });

async function login(page: Page, who: Who) {
  const seed = readSeed();
  await page.goto("/login");
  await page.getByLabel("이메일").fill(seed[who].email);
  await page.getByLabel("비밀번호").fill(seed.password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/p\/.+\/tickets/);
}

async function as(browser: Browser, who: Who) {
  const ctx = await browser.newContext({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  await login(page, who);
  return { ctx, page };
}

const detail = (id: string) => `/p/${readSeed().demoProject.id}/tickets/${id}`;
const summary = (page: Page) => page.getByRole("region", { name: "AI 검토 결과" });

test("평가: 👍 → 취소, 👎 + 이유 + 메모 보내기, 다른 사용자 화면에 개수 반영, 평가 불가 티켓은 버튼 숨김", async ({ browser }) => {
  const seed = readSeed();
  const t = await seedTicket({ title: "평가 시험용 티켓이에요", target: { kind: "group", groupId: seed.groups.frontend.id }, judged: true });
  const plain = await seedTicket({ title: "판단 기록 없는 옛 요약이에요", target: { kind: "group", groupId: seed.groups.frontend.id } });

  const req = await as(browser, "req");
  await req.page.goto(detail(t.id));
  const up = summary(req.page).getByRole("button", { name: /^도움이 됐어요/ });
  const down = summary(req.page).getByRole("button", { name: /^아쉬웠어요/ });
  await expect(up).toHaveAttribute("aria-pressed", "false");
  await expect(summary(req.page).getByText("이 AI 검토 결과가 도움이 됐나요?")).toBeVisible();
  await expect(summary(req.page).getByText("어떤 점이 아쉬웠나요?")).toHaveCount(0);

  // 👍: 개수 1, 눌림 표시 / 다시 누르면 취소
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(up).toHaveAccessibleName("도움이 됐어요 1");
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "false");
  await expect(up).toHaveAccessibleName("도움이 됐어요 0");

  // 👎: 이유 영역이 펼쳐지고, 이유 + 메모를 보낸다
  await down.click();
  await expect(down).toHaveAttribute("aria-pressed", "true");
  await expect(summary(req.page).getByText("어떤 점이 아쉬웠나요?")).toBeVisible();
  await summary(req.page).getByRole("button", { name: "빠진 정보" }).click();
  await summary(req.page).getByRole("textbox", { name: "한 줄 메모(선택)" }).fill("재현 환경이 빠졌어요");
  await summary(req.page).getByRole("button", { name: "보내기" }).click();
  await expect(summary(req.page).getByRole("status")).toHaveText("의견 고마워요");

  // 새로 고쳐도 내 평가가 남는다
  await req.page.reload();
  await expect(summary(req.page).getByRole("button", { name: /^아쉬웠어요/ })).toHaveAttribute("aria-pressed", "true");
  await expect(summary(req.page).getByRole("button", { name: "빠진 정보" })).toHaveAttribute("aria-pressed", "true");
  await expect(summary(req.page).getByRole("textbox", { name: "한 줄 메모(선택)" })).toHaveValue("재현 환경이 빠졌어요");

  // 다른 사용자(개발자)는 개수가 반영돼 보이고, 내 평가는 없다. 👍를 누르면 합쳐진다.
  const dev = await as(browser, "dev");
  await dev.page.goto(detail(t.id));
  const devUp = summary(dev.page).getByRole("button", { name: /^도움이 됐어요/ });
  await expect(summary(dev.page).getByRole("button", { name: /^아쉬웠어요/ })).toHaveAccessibleName("아쉬웠어요 1");
  await expect(summary(dev.page).getByRole("button", { name: /^아쉬웠어요/ })).toHaveAttribute("aria-pressed", "false");
  await devUp.click();
  await expect(devUp).toHaveAccessibleName("도움이 됐어요 1");

  // 평가할 수 없는 결과(판단 기록 없음)는 버튼이 없다
  await dev.page.goto(detail(plain.id));
  await expect(summary(dev.page)).toBeVisible();
  await expect(summary(dev.page).getByRole("button", { name: /^도움이 됐어요/ })).toHaveCount(0);

  await req.ctx.close();
  await dev.ctx.close();
});

test("다시 검토가 실패로 끝나면 이전 결과 위에 실패 안내가 보인다", async ({ browser }) => {
  const seed = readSeed();
  const t = await seedTicket({ title: "다시 검토 실패 시험용 티켓이에요", target: { kind: "group", groupId: seed.groups.frontend.id }, failedAfter: true });
  const req = await as(browser, "req");
  await req.page.goto(detail(t.id));
  const alert = summary(req.page).getByRole("alert");
  await expect(alert).toContainText("AI 다시 검토에 실패했어요");
  await expect(alert).toContainText("AI 응답 시간이 초과됐어요.");
  await expect(alert).toContainText("아래는 이전 결과예요.");
  await req.ctx.close();
});
