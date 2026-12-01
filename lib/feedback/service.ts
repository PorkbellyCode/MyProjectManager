import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { getMembership } from "@/lib/access";
import { aiFeedback, aiJudgments, ticketSummaries, tickets } from "@/lib/db/schema";
import type { FeedbackReason, FeedbackRating } from "@/lib/db/schema";
import { TicketNotFoundError } from "@/lib/tickets/service";
import { canSeeTicket } from "@/lib/tickets/visibility";
import { FEEDBACK_RATINGS, FEEDBACK_REASONS, FEEDBACK_REASON_LABEL, NOTE_MAX } from "./constants";

export { FEEDBACK_RATINGS, FEEDBACK_REASONS, FEEDBACK_REASON_LABEL, NOTE_MAX };

export class FeedbackInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedbackInputError";
  }
}

export type MyFeedback = { rating: FeedbackRating; reason: FeedbackReason | null; note: string | null };
export type SummaryFeedback = { judgmentId: string | null; up: number; down: number; mine: MyFeedback | null };

/** 티켓을 볼 수 있는 프로젝트 멤버만 통과한다. 아니면 없는 티켓과 같은 `TicketNotFoundError`. */
async function authorize(db: Db, ticketId: string, userId: string) {
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
  if (!t) throw new TicketNotFoundError();
  if (!(await getMembership(db, t.projectId, userId))) throw new TicketNotFoundError();
  if (!canSeeTicket(t, userId)) throw new TicketNotFoundError();
  return t;
}

/**
 * 평가 대상: 그 티켓의 가장 최근 성공한 summarizer 판단. 요약이 없거나, 판단 기록이 없는 옛 요약이거나,
 * 사람이 고친 옛 요약(editedBy/editedAt)이면 null(평가 불가).
 */
async function ratableJudgmentId(db: Db, ticketId: string): Promise<string | null> {
  const [s] = await db.select({ editedBy: ticketSummaries.editedBy, editedAt: ticketSummaries.editedAt }).from(ticketSummaries).where(eq(ticketSummaries.ticketId, ticketId));
  if (!s || s.editedBy || s.editedAt) return null;
  const [j] = await db
    .select({ id: aiJudgments.id })
    .from(aiJudgments)
    .where(and(eq(aiJudgments.ticketId, ticketId), eq(aiJudgments.role, "summarizer"), eq(aiJudgments.status, "ok")))
    .orderBy(desc(aiJudgments.createdAt))
    .limit(1);
  return j?.id ?? null;
}

/** 평가 개수와 내 평가. 권한은 `authorize`(티켓을 볼 수 있는 멤버). */
export async function getSummaryFeedback(db: Db, ticketId: string, viewerId: string): Promise<SummaryFeedback> {
  await authorize(db, ticketId, viewerId);
  const judgmentId = await ratableJudgmentId(db, ticketId);
  if (!judgmentId) return { judgmentId: null, up: 0, down: 0, mine: null };
  const rows = await db
    .select({ userId: aiFeedback.userId, rating: aiFeedback.rating, reason: aiFeedback.reason, note: aiFeedback.note })
    .from(aiFeedback)
    .where(eq(aiFeedback.judgmentId, judgmentId));
  const mine = rows.find((r) => r.userId === viewerId);
  return {
    judgmentId,
    up: rows.filter((r) => r.rating === "up").length,
    down: rows.filter((r) => r.rating === "down").length,
    mine: mine ? { rating: mine.rating, reason: mine.reason, note: mine.note } : null,
  };
}

/** 평가하기/바꾸기(upsert). up이면 이유·메모를 비운다. 메모는 다듬고 200자 초과를 거부한다. */
export async function setSummaryFeedback(
  db: Db,
  input: { ticketId: string; userId: string; rating: FeedbackRating; reason?: FeedbackReason | null; note?: string | null },
): Promise<void> {
  if (!(FEEDBACK_RATINGS as readonly string[]).includes(input.rating)) throw new FeedbackInputError("평가 값이 올바르지 않아요.");
  if (input.reason != null && !(FEEDBACK_REASONS as readonly string[]).includes(input.reason)) throw new FeedbackInputError("이유 값이 올바르지 않아요.");
  const note = input.rating === "down" ? input.note?.trim() || null : null;
  if (note && note.length > NOTE_MAX) throw new FeedbackInputError(`메모는 ${NOTE_MAX}자까지 적을 수 있어요.`);
  const reason = input.rating === "down" ? (input.reason ?? null) : null;
  await authorize(db, input.ticketId, input.userId);
  const judgmentId = await ratableJudgmentId(db, input.ticketId);
  if (!judgmentId) throw new FeedbackInputError("이 AI 검토 결과는 평가할 수 없어요.");
  await db
    .insert(aiFeedback)
    .values({ ticketId: input.ticketId, judgmentId, userId: input.userId, rating: input.rating, reason, note })
    .onConflictDoUpdate({
      target: [aiFeedback.judgmentId, aiFeedback.userId],
      set: { rating: input.rating, reason, note, updatedAt: sql`now()` },
    });
}

/** 평가 취소(같은 버튼을 다시 누름). 현재 평가 대상 판단에 한한다. 없어도 에러 없음. */
export async function clearSummaryFeedback(db: Db, input: { ticketId: string; userId: string }): Promise<void> {
  await authorize(db, input.ticketId, input.userId);
  const judgmentId = await ratableJudgmentId(db, input.ticketId);
  if (!judgmentId) return;
  await db.delete(aiFeedback).where(and(eq(aiFeedback.judgmentId, judgmentId), eq(aiFeedback.userId, input.userId)));
}
