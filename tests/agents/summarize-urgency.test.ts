import { describe, expect, test } from "vitest";
import { renderSummaryMarkdown } from "@/lib/agents/summarize";
import { ticketPrompt } from "@/lib/review/pipeline";
import type { Ticket } from "@/lib/tickets/service";

const base = {
  result: { summary: "요약", fields: {}, fillRate: 1, urgencyNote: null as string | null },
  fields: [],
  generatedFrom: "interview" as const,
  urgency: "normal" as const,
};

describe("정리본 긴급도 참고 문구", () => {
  test("모델이 영어 긴급도 값을 섞어도 한국어로 보이고 같은 말이 반복되지 않는다", () => {
    const md = renderSummaryMarkdown({ ...base, result: { ...base.result, urgencyNote: "요청자가 정한 긴급도: normal" } });
    expect(md).not.toMatch(/\b(low|normal|high|urgent)\b/);
    expect(md.match(/요청자가 정한 긴급도/g)?.length).toBe(1);
    expect(md).toContain("요청자가 정한 긴급도: 보통");
  });

  test("맥락이 있는 참고 문구는 남기고, 영어 값은 한국어로 바꾼다", () => {
    const md = renderSummaryMarkdown({ ...base, result: { ...base.result, urgencyNote: "비슷한 티켓은 주로 high였어요" } });
    expect(md).toContain("> 긴급도 참고: 비슷한 티켓은 주로 높음");
    expect(md).not.toContain("high");
    expect(md).toContain("(요청자가 정한 긴급도: 보통)");
  });

  test("모델에 보내는 티켓 문맥의 긴급도는 한국어 이름이다", () => {
    const p = ticketPrompt({ id: "t1", title: "제목", category: "bug", urgency: "urgent", body: "본문" } as unknown as Ticket);
    expect(p).toContain("긴급도: 긴급");
    expect(p).not.toContain("urgent");
  });
});
