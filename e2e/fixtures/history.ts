import { expect, type Page } from "@playwright/test";

/** 활동 이력 섹션은 기본 접힘이다. 안쪽 행을 확인하기 전에 펼친다(이미 펼쳐져 있으면 그대로). */
export async function openHistory(page: Page) {
  const toggle = page.getByRole("region", { name: "활동 이력" }).getByRole("button", { name: /^(펼치기|접기)$/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
