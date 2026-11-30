import { describe, expect, test } from "vitest";
import { DEFAULT_REQUIRED_FIELDS, interviewSystem } from "@/lib/agents/interview";

describe("인터뷰 지시: 단일·복수 선택 기준", () => {
  const system = interviewSystem("지시", { round: 1, fields: DEFAULT_REQUIRED_FIELDS.defect, filled: new Set() });

  test("여러 개가 해당할 수 있으면 multi로, '모두 골라 주세요'로 묻게 한다", () => {
    expect(system).toContain("동시에 해당할 수 있으면 multi");
    expect(system).toContain("해당하는 것을 모두 골라 주세요");
  });

  test("서로 겹칠 수 없을 때만 single, '가장 ~' 식으로 하나만 고르게 묻지 않는다", () => {
    expect(system).toContain("서로 겹칠 수 없을 때만 single");
    expect(system).toContain("가장");
  });
});
