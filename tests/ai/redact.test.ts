import { describe, expect, test } from "vitest";
import { redactSecrets } from "@/lib/ai/redact";

describe("redactSecrets", () => {
  test("가려진 형태의 OpenAI 키(끝 4자리)도 가린다", () => {
    const out = redactSecrets("Incorrect API key provided: sk-proj-****…Ab1c.");
    expect(out).not.toContain("Ab1c");
    expect(out).toContain("[가림]");
    expect(redactSecrets("sk-****Zz9y and sk-ant-***...Q7rs")).not.toMatch(/Zz9y|Q7rs/);
  });
  test("sk-가 들어간 일반 단어는 건드리지 않는다", () => {
    expect(redactSecrets("task-queue* risk-aware")).toBe("task-queue* risk-aware");
  });
  test("Anthropic·OpenAI 키를 가린다", () => {
    const out = redactSecrets("bad key sk-ant-api03-abcdefghij and sk-proj_12345678abcd");
    expect(out).not.toContain("sk-ant");
    expect(out).not.toContain("sk-proj");
    expect(out).toContain("[가림]");
  });
  test("Google·GitHub 키를 가린다", () => {
    const g = "AIza" + "a".repeat(24);
    const gh = "ghp_" + "b".repeat(24);
    const pat = "github_pat_" + "c".repeat(30);
    const out = redactSecrets(`g=${g} gh=${gh} pat=${pat}`);
    expect(out).not.toContain("AIza");
    expect(out).not.toContain("ghp_");
    expect(out).not.toContain("github_pat_");
  });
  test("일반 문장은 그대로", () => {
    const t = "키가 올바르지 않거나 권한이 없어요. sk 는 그냥 글자";
    expect(redactSecrets(t)).toBe(t);
  });
});
