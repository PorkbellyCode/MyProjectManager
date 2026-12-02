import type { Db } from "@/lib/db";
import { ticketReviewTurns } from "@/lib/db/schema";
import type { QuestionsPayload, QuestionsResponse } from "@/lib/review/records";

/** 인터뷰 질문 1개와 그 답변 1개를 가진, 응답이 끝난 질문 카드를 넣는다. */
export async function seedAnsweredInterview(db: Db, ticketId: string, answer = "매일 아침 겪어요") {
  const payload: QuestionsPayload = {
    round: 1,
    questions: [{ id: "q1", fillsKey: "current_pain", type: "text", prompt: "어떤 점이 불편한가요?", why: "문제를 이해하려고요", justification: "자유 서술이 필요해요" }],
  };
  const response: QuestionsResponse = { answers: [{ questionId: "q1", value: answer }] };
  await db.insert(ticketReviewTurns).values({ ticketId, stage: "interview", round: 1, kind: "questions", payload, response, respondedAt: new Date() });
}
