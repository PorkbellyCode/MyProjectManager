import { describe, expect, test } from "vitest";
import { roundIntro } from "@/lib/review/round-intro";

describe("질문 라운드 머리말", () => {
  test("1라운드: 해소 카드를 보지 않았으면 '해소된 건은 없어 보여요'로 시작", () => {
    expect(roundIntro({ round: 1, count: 3, afterResolution: false })).toBe("해소된 건은 없어 보여요. 빨리 처리되도록 몇 가지만 물을게요.");
  });
  test("1라운드: 해소 제안을 본 뒤 '인터뷰 계속'이면 해소 이야기를 다시 하지 않는다", () => {
    expect(roundIntro({ round: 1, count: 2, afterResolution: true })).toBe("좋아요, 빨리 처리되도록 몇 가지만 물을게요.");
  });
  test("질문 수에 맞춰 '한 가지만' / '몇 가지만'", () => {
    expect(roundIntro({ round: 1, count: 1, afterResolution: false })).toBe("해소된 건은 없어 보여요. 빨리 처리되도록 한 가지만 물을게요.");
    expect(roundIntro({ round: 2, count: 1, afterResolution: false })).toBe("거의 다 됐어요. 하나만 더 여쭤볼게요.");
    expect(roundIntro({ round: 2, count: 3, afterResolution: true })).toBe("거의 다 됐어요. 몇 가지만 더 여쭤볼게요.");
  });
});
