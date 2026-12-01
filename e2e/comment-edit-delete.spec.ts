import { expect, test, type Browser, type Page } from "@playwright/test";
import { readSeed, seedTicket } from "./fixtures/seed";

// 댓글 수정·삭제: 작성자 수정, 작성자·리드 삭제(2단계 확인, 소프트 삭제).
type Who = "req" | "lead" | "dev";

test.use({ colorScheme: "light", viewport: { width: 1440, height: 1000 } });

async function as(browser: Browser, who: Who) {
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
const section = (page: Page) => page.getByRole("region", { name: "댓글" });

async function write(page: Page, text: string) {
  const send = section(page).getByRole("button", { name: "댓글 남기기" });
  // 앞 댓글을 보낸 뒤 편집기가 비워지는 것과 겹칠 수 있어, 입력이 반영될 때까지 다시 시도한다.
  await expect(async () => {
    await section(page).getByRole("textbox", { name: "댓글", exact: true }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(text);
    await expect(send).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await send.click();
  // 편집기에 남은 글자가 아니라 목록에 올라온 댓글을 기다린다.
  await expect(section(page).getByTestId("comment").filter({ hasText: text })).toBeVisible();
}

test("작성 → 수정 → (수정됨) → 삭제(2단계) → 삭제된 댓글이에요 · 개수 감소 / 리드는 남의 댓글 삭제 / 남의 댓글에는 수정·삭제 없음", async ({ browser }) => {
  test.setTimeout(120_000);
  const seed = readSeed();
  const t = await seedTicket({ title: "댓글 수정 삭제 시험이에요", target: { kind: "group", groupId: seed.groups.frontend.id } });

  const dev = await as(browser, "dev");
  await dev.page.goto(detail(t.id));
  await write(dev.page, "처음 쓴 댓글");
  await write(dev.page, "리드가 지울 댓글");
  await expect(section(dev.page).getByRole("heading", { name: /^댓글/ })).toContainText("(2)");

  // 수정: 그 자리에서 편집기 → Esc는 취소
  const first = section(dev.page).getByTestId("comment").first(); // 편집 중에는 본문이 바뀌므로 위치로 잡는다
  await first.getByRole("button", { name: "댓글 수정" }).click();
  const editor = first.getByRole("textbox", { name: "댓글 수정" });
  await editor.press("End");
  await editor.pressSequentially(" 취소할 글");
  await editor.press("Escape");
  await expect(first.getByRole("textbox")).toHaveCount(0);
  await expect(first).toContainText("처음 쓴 댓글");
  await expect(first).not.toContainText("취소할 글");
  await expect(first.getByText("(수정됨)")).toHaveCount(0);

  // 수정: 비우면 저장 불가, 고쳐서 저장하면 (수정됨)
  await first.getByRole("button", { name: "댓글 수정" }).click();
  await first.getByRole("textbox", { name: "댓글 수정" }).press("ControlOrMeta+a");
  await first.getByRole("textbox", { name: "댓글 수정" }).press("Delete");
  await expect(first.getByRole("button", { name: "저장" })).toBeDisabled();
  await first.getByRole("textbox", { name: "댓글 수정" }).pressSequentially("고친 댓글");
  await first.getByRole("button", { name: "저장" }).click();
  const edited = section(dev.page).getByTestId("comment").filter({ hasText: "고친 댓글" });
  await expect(edited).toBeVisible();
  await expect(edited.getByText("(수정됨)")).toBeVisible();
  await expect(edited.getByText("(수정됨)")).toHaveAttribute("title", /^수정 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  await dev.page.reload();
  await expect(section(dev.page).getByText("(수정됨)")).toHaveCount(1);

  // 삭제: 한 번 누르면 "정말 삭제"로 바뀌고, 3초 뒤 원래대로
  const mine = section(dev.page).getByTestId("comment").filter({ hasText: "고친 댓글" });
  await mine.getByRole("button", { name: "댓글 삭제" }).click();
  await expect(mine.getByRole("button", { name: "댓글 정말 삭제" })).toBeVisible();
  await expect(mine.getByRole("button", { name: "댓글 삭제" })).toBeVisible({ timeout: 5000 });
  await expect(mine.getByRole("button", { name: "댓글 정말 삭제" })).toHaveCount(0);
  // 다시 눌러 확정
  await mine.getByRole("button", { name: "댓글 삭제" }).click();
  await mine.getByRole("button", { name: "댓글 정말 삭제" }).click();
  await expect(section(dev.page).getByText("삭제된 댓글이에요.")).toHaveCount(1);
  await expect(section(dev.page).getByText("고친 댓글")).toHaveCount(0);
  await expect(section(dev.page).getByRole("heading", { name: /^댓글/ })).toContainText("(1)");
  const gone = section(dev.page).getByTestId("comment").filter({ hasText: "삭제된 댓글이에요." });
  await expect(gone.getByRole("button")).toHaveCount(0);

  // 리드: 남의 댓글에 "삭제"만(수정 없음). 지우면 흐린 한 줄로 남고 개수가 줄어든다.
  const lead = await as(browser, "lead");
  await lead.page.goto(detail(t.id));
  const theirs = section(lead.page).getByTestId("comment").filter({ hasText: "리드가 지울 댓글" });
  await expect(theirs.getByRole("button", { name: "댓글 수정" })).toHaveCount(0);
  await theirs.getByRole("button", { name: "댓글 삭제" }).click();
  await theirs.getByRole("button", { name: "댓글 정말 삭제" }).click();
  await expect(section(lead.page).getByText("삭제된 댓글이에요.")).toHaveCount(2);
  await expect(section(lead.page).getByRole("heading", { name: /^댓글/ })).toContainText("(0)");
  await lead.ctx.close();

  // 개발자는 남의(리드가 쓴) 댓글에 수정·삭제 버튼이 없다
  const lead2 = await as(browser, "lead");
  await lead2.page.goto(detail(t.id));
  await write(lead2.page, "리드가 쓴 댓글");
  await dev.page.reload();
  const others = section(dev.page).getByTestId("comment").filter({ hasText: "리드가 쓴 댓글" });
  await expect(others).toBeVisible();
  await expect(others.getByRole("button")).toHaveCount(0);
  // 리드는 자기 댓글을 고칠 수 있다
  await expect(section(lead2.page).getByTestId("comment").filter({ hasText: "리드가 쓴 댓글" }).getByRole("button", { name: "댓글 수정" })).toBeVisible();

  await dev.ctx.close();
  await lead2.ctx.close();
});
