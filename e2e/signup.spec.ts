import { expect, test } from "@playwright/test";
import { readSeed } from "./fixtures/seed";

// 공개 가입(형준 결정 2026-12-01): 로그인 화면에서 가입 → 프로젝트가 없으면 새 프로젝트 만들기로 안내.
test("로그인 화면에서 가입하면 새 프로젝트 만들기 안내로 가고, 이미 있는 이메일은 거절된다", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "가입하기" }).click();
  await page.waitForURL(/\/signup$/);
  await expect(page).toHaveTitle(/가입/);

  const email = `new-${Date.now()}@example.com`;
  await page.getByLabel("이름").fill("새 사용자");
  await page.getByLabel("이메일").fill(email);
  await page.getByLabel("비밀번호").fill("password-1234");
  await page.getByRole("button", { name: "가입하기" }).click();

  await expect(page.getByRole("heading", { name: "참여 중인 프로젝트가 없어요" })).toBeVisible();
  await page.getByRole("link", { name: "새 프로젝트 만들기" }).click();
  await page.waitForURL(/\/projects\/new$/);

  // 로그인한 채로 /signup에 오면 앱으로 보낸다.
  await page.goto("/signup");
  await expect(page).not.toHaveURL(/\/signup$/);

  // 이미 가입한 이메일은 거절된다.
  await page.context().clearCookies();
  await page.goto("/signup");
  await page.getByLabel("이름").fill("중복");
  await page.getByLabel("이메일").fill(readSeed().lead.email);
  await page.getByLabel("비밀번호").fill("password-1234");
  await page.getByRole("button", { name: "가입하기" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "가입하지 못했어요" })).toHaveText("가입하지 못했어요. 이미 가입한 이메일이면 로그인해 주세요.");
});
