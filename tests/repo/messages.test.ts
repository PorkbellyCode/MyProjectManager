import { describe, expect, test } from "vitest";
import { repoFailureText } from "@/lib/repo/messages";

describe("repoFailureText", () => {
  test.each([
    ["source:not_found: x", "레포를 찾을 수 없어요"],
    ["source:unauthorized: x", "토큰 권한을 확인해 주세요"],
    ["source:rate_limited: x", "GitHub 요청 한도를 넘었어요. 잠시 뒤에 다시 분석해 주세요"],
    ["source:unknown: x", "레포 정보를 가져오지 못했어요"],
    ["ai:missing_key: x", "AI API 키가 없어요"],
    ["ai:rejected: x", "AI 키가 거절됐어요"],
    ["ai:timeout: x", "AI 분석 시간이 초과됐어요"],
    ["ai:unknown: x", "AI 분석 중 문제가 생겼어요"],
  ])("%s", (error, text) => expect(repoFailureText(error)).toBe(text));

  test("접두 없는 옛 값은 기존 규칙을 따른다", () => {
    expect(repoFailureText("unauthorized: x")).toBe("토큰 권한을 확인해 주세요");
    expect(repoFailureText("not_found: x")).toBe("레포를 찾을 수 없어요");
    expect(repoFailureText("unknown: x")).toBe("분석 중 문제가 생겼어요. 잠시 뒤에 다시 분석해 주세요");
    expect(repoFailureText("엉뚱한 메시지")).toBe("분석 중 문제가 생겼어요. 잠시 뒤에 다시 분석해 주세요");
    expect(repoFailureText(null)).toBe("분석 중 문제가 생겼어요. 잠시 뒤에 다시 분석해 주세요");
  });
});
