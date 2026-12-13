import { describe, expect, test } from "vitest";
import { reindexResultText } from "@/lib/search/reindex-copy";

describe("검색 색인 다시 만들기 결과 문구", () => {
  test("새로 넣은 것만", () => {
    expect(reindexResultText({ queued: 18, alreadyQueued: 0 })).toBe("티켓 18건을 색인 대기열에 넣었어요.");
  });
  test("새로 넣은 것 + 이미 대기 중", () => {
    expect(reindexResultText({ queued: 2, alreadyQueued: 16 })).toBe("티켓 2건을 색인 대기열에 넣었어요. 16건은 이미 대기 중이에요.");
  });
  test("모두 이미 대기 중(연달아 누른 경우)", () => {
    expect(reindexResultText({ queued: 0, alreadyQueued: 18 })).toBe("이미 색인 대기 중인 티켓이 18건 있어요. 곧 끝나요.");
  });
  test("색인할 티켓이 없음", () => {
    expect(reindexResultText({ queued: 0, alreadyQueued: 0 })).toBe("색인할 티켓이 없어요.");
  });
});
