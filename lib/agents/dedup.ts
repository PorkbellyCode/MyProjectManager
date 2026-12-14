import { z } from "zod";

/**
 * 중복 판단 기준(제품 책임자 결정). 프로필 지시사항 뒤에 코드에서 덧붙인다.
 * 저장된 기본 프로필 문구와 별개로 항상 적용된다.
 */
export const DEDUP_CRITERIA = `## 중복 판단 기준 (반드시 지킬 것)
- "같은 건"은 같은 문제를 고치면 함께 해결될 티켓입니다. 다음을 모두 만족하면 후보에 넣습니다:
  (1) 같은 화면·기능(모듈·API)에서, (2) 같은 조작을 할 때 생기고, (3) 같은 원인으로 보입니다.
- 증상 표현이 달라도 같은 원인에서 나온 것으로 보이면 같은 건입니다. 예를 들어 페이지 이동에서 "다음 페이지로 안 넘어가요"와 "이전 페이지로 가면 두 페이지 앞으로 가요"는 같은 이동 계산 하나에서 나올 수 있습니다. 이때 reason에 왜 같은 원인으로 보는지, differences에 증상 차이를 적습니다.
- 같은 화면이라도 원인이 다르면 다른 건입니다(예: 같은 목록 화면의 "정렬이 틀려요"와 "필터가 안 먹혀요").
- 한쪽은 결함이고 다른 쪽은 의도된 동작에 대한 질문·불만이면 다른 건입니다.
- 오류 메시지가 비슷해도 다른 화면, 다른 모듈, 다른 API에서 난 것이면 다른 건입니다.
- 후보의 제목만 보지 말고 본문을 읽고 판단합니다. 본문을 확인하지 못했거나 같은 원인인지 애매하면 넣지 않습니다.
- 후보마다 reason(왜 같은 건으로 보는지)과 differences(남아 있는 차이점, 없으면 빈 문자열)를 적습니다.
- 후보는 도구나 미리 찾아 둔 목록으로 실제로 확인한 티켓만, 최대 3개입니다. 같은 건이 없으면 candidates를 빈 배열로 답합니다.`;

export const dedupSchema = z.object({
  candidates: z.array(
    z.object({
      ticketId: z.string().describe("후보 티켓의 id"),
      reason: z.string().describe("같은 건으로 보는 이유"),
      differences: z.string().describe("남아 있는 차이점. 없으면 빈 문자열"),
    }),
  ),
});
export type DedupOutput = z.infer<typeof dedupSchema>;

export const dedupSystem = (instructions: string) =>
  `${instructions}\n\n# 이번 작업: 중복 확인\n검토 중인 티켓과 같은 건인 이미 제출된 티켓이 있는지 찾습니다. searchTickets로 검색하세요.\n\n${DEDUP_CRITERIA}`;

export type DedupPreCandidate = { id: string; number: number; title: string; excerpt: string; matchedBy: string[] };

/**
 * 티켓 프롬프트 뒤에 미리 찾아 둔 비슷한 티켓 목록을 붙인다. 후보가 없으면 원래 프롬프트 그대로.
 * 목록은 힌트일 뿐이라 같은 건인지는 DEDUP_CRITERIA대로 에이전트가 직접 확인해야 한다.
 */
export const dedupPrompt = (ticketPromptText: string, candidates: DedupPreCandidate[]): string => {
  if (candidates.length === 0) return ticketPromptText;
  // 제목의 줄바꿈·연속 공백은 한 칸으로 접는다(한 후보 = 한 줄 목록 모양을 지킨다).
  const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
  const lines = candidates.map((c) => {
    const head = `- #${c.number} ${oneLine(c.title)} (id: ${c.id}, 찾은 방식: ${c.matchedBy.join(", ")})`;
    const body = oneLine(c.excerpt ?? "");
    return body ? `${head}\n  본문: ${body}` : head;
  });
  return `${ticketPromptText}\n\n## 먼저 찾아 둔 비슷한 티켓(같은 건인지는 기준대로 직접 확인)\n${lines.join("\n")}`;
};
