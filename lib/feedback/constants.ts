import type { FeedbackRating, FeedbackReason } from "@/lib/db/schema/review";

/** 화면과 서버가 함께 쓰는 값(DB 의존 없음). */
export const NOTE_MAX = 200;
export const FEEDBACK_RATINGS = ["up", "down"] as const satisfies readonly FeedbackRating[];
export const FEEDBACK_REASONS = ["wrong", "missing", "unneeded", "other"] as const satisfies readonly FeedbackReason[];
export const FEEDBACK_REASON_LABEL: Record<FeedbackReason, string> = {
  wrong: "사실과 다름",
  missing: "빠진 정보",
  unneeded: "불필요한 내용",
  other: "기타",
};
