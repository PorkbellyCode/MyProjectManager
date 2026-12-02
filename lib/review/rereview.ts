import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { ForbiddenError, getMembership } from "@/lib/access";
import { aiJudgments, jobs, ticketEvents, tickets } from "@/lib/db/schema";
import { loadAnswered } from "@/lib/review/records";
import { listAiKeys } from "@/lib/ai/keys";
import { getActiveProfile, MissingProfileError } from "@/lib/agents/profiles";
import { enqueue } from "@/lib/jobs/queue";
import { TicketNotFoundError } from "@/lib/tickets/service";
import { AiUnavailableError } from "./pipeline";

/** 다시 검토할 수 있는 상태: 제출된 티켓 중 종결·철회를 뺀 것. */
export const REREVIEW_STATUSES = ["queued", "assigned", "in_progress", "on_hold", "resolved"] as const;

export const canRereviewStatus = (status: string) => (REREVIEW_STATUSES as readonly string[]).includes(status);

/** summarizer 프로필이 쓰는 제공자의 키가 있는가. 키 평문은 읽지 않는다. */
export async function summarizerReady(db: Db, projectId: string): Promise<boolean> {
  const profile = await getActiveProfile(db, projectId, "summarizer").catch((e: unknown) => {
    if (e instanceof MissingProfileError) return null;
    throw e;
  });
  if (!profile) return false;
  const provider = profile.modelId.split(":")[0];
  return (await listAiKeys(db, projectId)).some((k) => k.provider === provider);
}

/**
 * "AI 다시 검토": 지금 내용으로 AI 검토 결과(요약)만 다시 만든다(`ticket.summarize` 작업, force). 인터뷰는 다시 돌리지 않는다.
 * - 작성자와 리드만, 제출된 티켓(종결·철회 제외)만. summarizer 제공자 키가 없으면 거부한다.
 * - 이 티켓의 요약 작업이 이미 대기·실행 중이면 또 넣지 않는다(`queued: false`, 이벤트도 없음).
 * - 사람 이벤트 `rereview_requested`만 남기고 알림은 없다(요청한 사람이 화면에서 본다). 티켓 자체는 바뀌지 않는다.
 * 작업 큐를 바로 돌리는 것(kickJobs)은 호출하는 쪽(서버 액션) 몫이다.
 */
export async function requestRereview(db: Db, input: { ticketId: string; actorId: string }): Promise<{ queued: boolean }> {
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, input.ticketId));
    if (!t) throw new TicketNotFoundError();
    const m = await getMembership(tx, t.projectId, input.actorId);
    if (!m) throw new ForbiddenError("이 프로젝트의 멤버가 아니에요.");
    if (!(m.role === "lead" || t.authorId === input.actorId)) throw new ForbiddenError("요청자나 리드만 다시 검토할 수 있어요.");
    if (!canRereviewStatus(t.status)) throw new ForbiddenError("제출된 티켓만 다시 검토할 수 있어요. 끝난 티켓은 안 돼요.");
    if (!(await summarizerReady(tx, t.projectId))) throw new AiUnavailableError("AI 검토에는 AI API 키가 필요해요.");
    if ((await loadAnswered(tx, t.id)).length === 0)
      throw new ForbiddenError("AI 인터뷰를 거친 티켓만 다시 검토할 수 있어요.");

    // 같은 티켓의 동시 요청이 둘 다 통과하지 않도록 티켓 단위로 직렬화한다.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"rereview:" + t.id}))`);
    const [active] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.kind, "ticket.summarize"), inArray(jobs.status, ["pending", "running"]), sql`${jobs.payload}->>'ticketId' = ${t.id}`))
      .limit(1);
    if (active) return { queued: false };

    await enqueue(tx, "ticket.summarize", { ticketId: t.id, force: true });
    await tx.insert(ticketEvents).values({ ticketId: t.id, actorId: input.actorId, actorKind: "user", type: "rereview_requested" });
    return { queued: true };
  });
}

/** 이 티켓의 요약 작업이 대기·실행 중인가(화면의 "다시 만드는 중" 표시용). */
export async function hasActiveSummarizeJob(db: Db, ticketId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.kind, "ticket.summarize"), inArray(jobs.status, ["pending", "running"]), sql`${jobs.payload}->>'ticketId' = ${ticketId}`))
    .limit(1);
  return !!row;
}

/**
 * 마지막 AI 검토 결과 만들기가 실패로 끝났으면 그 시각과 고정 문구를, 아니면 null.
 * 기준: summarizer의 가장 최근 판단이 failed이고 지금 결과(있다면)보다 나중. 재시도 중(작업 대기·실행)일 때는 부르는 쪽이 무시한다.
 * 문구는 classifyAiError가 저장한 고정 문구라 키 조각이 없다.
 */
export async function lastSummarizeFailure(
  db: Db,
  ticketId: string,
  summaryCreatedAt: Date | null,
): Promise<{ at: Date; message: string } | null> {
  const [last] = await db
    .select({ status: aiJudgments.status, error: aiJudgments.error, createdAt: aiJudgments.createdAt })
    .from(aiJudgments)
    .where(and(eq(aiJudgments.ticketId, ticketId), eq(aiJudgments.role, "summarizer")))
    .orderBy(desc(aiJudgments.createdAt))
    .limit(1);
  if (!last || last.status !== "failed") return null;
  if (summaryCreatedAt && last.createdAt.getTime() <= summaryCreatedAt.getTime()) return null;
  return { at: last.createdAt, message: last.error ?? "AI 처리 중 문제가 생겼어요." };
}
